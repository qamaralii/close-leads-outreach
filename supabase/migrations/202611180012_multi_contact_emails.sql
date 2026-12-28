-- Apply after 202611170011_html_inline_media.sql before deploying multi-contact sync & selection.
-- Additive and non-destructive: preserves all existing close_leads, campaigns, and snapshots.
BEGIN;

CREATE FUNCTION public.close_contact_email_key(p_lead_id TEXT, p_contact_id TEXT, p_email TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
    SELECT 'ce_' || left(
        pg_catalog.encode(
            pg_catalog.sha256(
                pg_catalog.convert_to(
                    coalesce(p_lead_id, '') || '|' || coalesce(p_contact_id, '') || '|' || coalesce(lower(btrim(p_email)), ''),
                    'UTF8'
                )
            ),
            'hex'
        ),
        32
    );
$$;
REVOKE ALL ON FUNCTION public.close_contact_email_key(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.close_contact_emails (
    contact_key TEXT PRIMARY KEY CHECK (contact_key ~ '^ce_[a-f0-9]{32}$'),
    close_lead_id TEXT NOT NULL REFERENCES public.close_leads(close_lead_id) ON DELETE CASCADE,
    close_contact_id TEXT NOT NULL CHECK (btrim(close_contact_id) <> ''),
    contact_name TEXT,
    first_name TEXT,
    last_name TEXT,
    contact_title TEXT,
    email TEXT,
    email_type TEXT,
    normalized_email TEXT GENERATED ALWAYS AS (nullif(lower(btrim(email)), '')) STORED,
    is_primary_contact BOOLEAN NOT NULL DEFAULT FALSE,
    last_synced_at TIMESTAMPTZ
);
CREATE INDEX close_contact_emails_lead_idx ON public.close_contact_emails(close_lead_id);
CREATE INDEX close_contact_emails_email_idx ON public.close_contact_emails(normalized_email);

ALTER TABLE public.close_contact_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.close_contact_emails FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.close_contact_emails TO authenticated, service_role;
CREATE POLICY close_contact_emails_read_team ON public.close_contact_emails
    FOR SELECT TO authenticated USING (public.is_outreach_member());

-- Backfill existing close_leads so the directory immediately works before the next Close sync.
INSERT INTO public.close_contact_emails (
    contact_key, close_lead_id, close_contact_id, contact_name, first_name,
    last_name, contact_title, email, email_type, is_primary_contact, last_synced_at
)
SELECT
    public.close_contact_email_key(l.close_lead_id, l.close_lead_id, l.email),
    l.close_lead_id,
    l.close_lead_id,
    nullif(btrim(l.contact_name), ''),
    nullif(btrim(l.first_name), ''),
    nullif(btrim(l.last_name), ''),
    nullif(btrim(l.contact_title), ''),
    nullif(btrim(l.email), ''),
    nullif(btrim(l.source_data->>'primary_contact_primary_email_type'), ''),
    TRUE,
    l.last_synced_at
FROM public.close_leads l
ON CONFLICT (contact_key) DO NOTHING;

-- Keep the first 7 columns identical so existing queries keep working during rollout.
CREATE OR REPLACE VIEW public.close_contact_directory WITH (security_invoker = true) AS
SELECT
    c.close_lead_id,
    c.contact_name,
    l.company_name,
    c.email,
    nullif(lower(btrim(c.contact_name)), '') AS name_sort,
    nullif(lower(btrim(l.company_name)), '') AS company_sort,
    public.close_creation_timestamp(l.source_data->>'date_created') AS close_created_at,
    c.contact_key,
    c.close_contact_id,
    c.first_name,
    c.contact_title,
    c.email_type,
    c.is_primary_contact
FROM public.close_contact_emails c
JOIN public.close_leads l ON l.close_lead_id = c.close_lead_id;

REVOKE ALL ON public.close_contact_directory FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.close_contact_directory TO authenticated, service_role;

-- Allow selecting multiple contacts/emails belonging to the same Close lead in one campaign.
-- UNIQUE (campaign_id, normalized_email, step_number) remains enforced.
ALTER TABLE public.campaign_recipients
    DROP CONSTRAINT IF EXISTS campaign_recipients_campaign_id_close_lead_id_step_number_key;
ALTER TABLE public.campaign_recipients ADD COLUMN close_contact_id TEXT;
ALTER TABLE public.campaign_recipients ADD COLUMN contact_key TEXT;

CREATE OR REPLACE FUNCTION public.guard_recipient_snapshot()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_status TEXT;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.campaign_id IS DISTINCT FROM OLD.campaign_id THEN
        RAISE EXCEPTION 'Recipient campaign cannot change';
    END IF;
    SELECT status INTO v_status FROM public.campaigns
    WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.campaign_id ELSE NEW.campaign_id END FOR UPDATE;
    IF v_status <> 'draft' THEN
        IF TG_OP IN ('INSERT', 'DELETE') THEN RAISE EXCEPTION 'Finalized recipient set is immutable'; END IF;
        IF ROW(NEW.close_lead_id, NEW.close_contact_id, NEW.contact_key, NEW.recipient_email, NEW.recipient_name, NEW.company_name,
               NEW.rendered_subject, NEW.rendered_body, NEW.step_number, NEW.customized, NEW.template_subject, NEW.template_body)
           IS DISTINCT FROM ROW(OLD.close_lead_id, OLD.close_contact_id, OLD.contact_key, OLD.recipient_email, OLD.recipient_name, OLD.company_name,
               OLD.rendered_subject, OLD.rendered_body, OLD.step_number, OLD.customized, OLD.template_subject, OLD.template_body) THEN
            RAISE EXCEPTION 'Finalized recipient snapshot is immutable';
        END IF;
    END IF;
    IF TG_OP = 'INSERT' THEN
        NEW.template_subject := COALESCE(NEW.template_subject, NEW.rendered_subject);
        NEW.template_body := COALESCE(NEW.template_body, NEW.rendered_body);
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_outreach_preview(
    p_user_id UUID, p_request_id TEXT, p_sender_connection_id UUID,
    p_subject_template TEXT, p_body_template TEXT, p_is_html BOOLEAN,
    p_recipients JSONB
)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_connection public.outlook_connections%ROWTYPE;
    v_campaign_id UUID;
    v_expected INTEGER;
    v_inserted INTEGER;
BEGIN
    IF p_request_id IS NULL OR btrim(p_request_id) = ''
       OR p_subject_template IS NULL OR btrim(p_subject_template) = ''
       OR p_body_template IS NULL OR btrim(p_body_template) = '' THEN
        RAISE EXCEPTION 'Request ID, subject, and body are required';
    END IF;
    IF p_recipients IS NULL OR jsonb_typeof(p_recipients) <> 'array' THEN
        RAISE EXCEPTION 'Recipients must be a JSON array';
    END IF;
    v_expected := jsonb_array_length(p_recipients);
    IF v_expected = 0 THEN RAISE EXCEPTION 'At least one recipient is required'; END IF;
    SELECT o.* INTO v_connection FROM public.outlook_connections o
    JOIN public.outreach_members m ON m.user_id = o.user_id AND m.is_active
    WHERE o.id = p_sender_connection_id AND o.user_id = p_user_id
      AND o.status = 'active' FOR SHARE OF o;
    IF NOT FOUND THEN RAISE EXCEPTION 'Sender connection unavailable'; END IF;
    INSERT INTO public.campaigns(
        created_by, request_id, sender_connection_id, sender_mailbox_snapshot,
        sender_entity_snapshot, sender_account_snapshot, subject_template,
        body_template, is_html, expected_recipient_count
    ) VALUES (
        p_user_id, p_request_id, p_sender_connection_id, v_connection.mailbox_email,
        v_connection.composio_entity_id, v_connection.composio_connected_account_id,
        p_subject_template, p_body_template, COALESCE(p_is_html, FALSE), v_expected
    ) RETURNING id INTO v_campaign_id;
    INSERT INTO public.campaign_recipients(
        campaign_id, close_lead_id, close_contact_id, contact_key,
        recipient_email, recipient_name, company_name, rendered_subject, rendered_body
    )
    SELECT v_campaign_id, x.close_lead_id, x.close_contact_id, x.contact_key,
           x.recipient_email, x.recipient_name, x.company_name, x.rendered_subject, x.rendered_body
    FROM jsonb_to_recordset(p_recipients) AS x(
        close_lead_id TEXT, close_contact_id TEXT, contact_key TEXT,
        recipient_email TEXT, recipient_name TEXT, company_name TEXT,
        rendered_subject TEXT, rendered_body TEXT
    );
    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    IF v_inserted <> v_expected THEN
        RAISE EXCEPTION 'Expected % recipients, inserted %', v_expected, v_inserted;
    END IF;
    UPDATE public.campaigns SET preview_ready_at = NOW() WHERE id = v_campaign_id;
    RETURN v_campaign_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.edit_outreach_text(
    p_user_id UUID, p_campaign_id UUID, p_revision INTEGER, p_edit JSONB
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    c public.campaigns%ROWTYPE;
    r JSONB;
    n INTEGER;
    v_is_html BOOLEAN;
BEGIN
    SELECT x.* INTO c FROM public.campaigns x
    JOIN public.outreach_members m ON m.user_id = x.created_by AND m.is_active
    WHERE x.id = p_campaign_id AND x.created_by = p_user_id FOR UPDATE OF x;
    IF NOT FOUND THEN RAISE EXCEPTION 'Campaign unavailable'; END IF;
    IF c.status <> 'draft' THEN RAISE EXCEPTION 'Campaign already submitted'; END IF;
    IF jsonb_typeof(p_edit) IS DISTINCT FROM 'object' OR p_edit->>'editId' IS NULL THEN RAISE EXCEPTION 'Invalid edit'; END IF;
    IF c.last_edit = p_edit THEN RETURN c.id; END IF;
    IF c.last_edit->>'editId' = p_edit->>'editId' THEN RAISE EXCEPTION 'Edit ID conflict'; END IF;
    IF c.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'Draft changed. Refresh before editing or confirming'; END IF;
    IF p_edit->>'operation' = 'campaign' THEN
        r := p_edit->'recipients';
        IF jsonb_typeof(r) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid recipients'; END IF;
        n := jsonb_array_length(r);
        IF n < 1 OR n > 1000 OR btrim(p_edit->'request'->>'subject') = '' OR btrim(p_edit->'request'->>'body') = '' THEN
            RAISE EXCEPTION 'Invalid campaign';
        END IF;
        v_is_html := COALESCE((p_edit->'request'->>'isHtml')::boolean, FALSE);
        DELETE FROM public.campaign_recipients old
        WHERE old.campaign_id = c.id AND NOT EXISTS (
            SELECT 1 FROM jsonb_to_recordset(r) AS x(close_lead_id TEXT, recipient_email TEXT)
            WHERE x.close_lead_id = old.close_lead_id AND lower(btrim(x.recipient_email)) = old.normalized_email
        );
        UPDATE public.campaign_recipients old SET
            close_contact_id = COALESCE(x.close_contact_id, old.close_contact_id),
            contact_key = COALESCE(x.contact_key, old.contact_key),
            recipient_name = x.recipient_name,
            company_name = x.company_name,
            template_subject = x.rendered_subject,
            template_body = x.rendered_body,
            rendered_subject = CASE WHEN old.customized AND c.is_html = v_is_html THEN old.rendered_subject ELSE x.rendered_subject END,
            rendered_body = CASE WHEN old.customized AND c.is_html = v_is_html THEN old.rendered_body ELSE x.rendered_body END,
            customized = CASE WHEN c.is_html = v_is_html THEN old.customized ELSE FALSE END
        FROM jsonb_to_recordset(r) AS x(
            close_lead_id TEXT, close_contact_id TEXT, contact_key TEXT,
            recipient_email TEXT, recipient_name TEXT, company_name TEXT,
            rendered_subject TEXT, rendered_body TEXT
        )
        WHERE old.campaign_id = c.id
          AND old.close_lead_id = x.close_lead_id
          AND old.normalized_email = lower(btrim(x.recipient_email));
        INSERT INTO public.campaign_recipients(
            campaign_id, close_lead_id, close_contact_id, contact_key,
            recipient_email, recipient_name, company_name, rendered_subject, rendered_body
        )
        SELECT c.id, x.close_lead_id, x.close_contact_id, x.contact_key,
               x.recipient_email, x.recipient_name, x.company_name, x.rendered_subject, x.rendered_body
        FROM jsonb_to_recordset(r) AS x(
            close_lead_id TEXT, close_contact_id TEXT, contact_key TEXT,
            recipient_email TEXT, recipient_name TEXT, company_name TEXT,
            rendered_subject TEXT, rendered_body TEXT
        )
        WHERE NOT EXISTS (
            SELECT 1 FROM public.campaign_recipients old
            WHERE old.campaign_id = c.id
              AND old.close_lead_id = x.close_lead_id
              AND old.normalized_email = lower(btrim(x.recipient_email))
        );
        IF (SELECT count(*) FROM public.campaign_recipients WHERE campaign_id = c.id AND status = 'ready') <> n THEN
            RAISE EXCEPTION 'Invalid recipient set';
        END IF;
        UPDATE public.campaigns SET
            subject_template = p_edit->'request'->>'subject',
            body_template = p_edit->'request'->>'body',
            is_html = v_is_html,
            app_request = p_edit->'request',
            preview_exclusions = p_edit->'exclusions',
            expected_recipient_count = n
        WHERE id = c.id;
    ELSIF p_edit->>'operation' IN ('message', 'reset') THEN
        UPDATE public.campaign_recipients SET
            rendered_subject = CASE WHEN p_edit->>'operation' = 'reset' THEN template_subject ELSE p_edit->>'subject' END,
            rendered_body = CASE WHEN p_edit->>'operation' = 'reset' THEN template_body ELSE p_edit->>'body' END,
            customized = p_edit->>'operation' = 'message'
        WHERE campaign_id = c.id AND id = (p_edit->>'recipientId')::uuid AND status = 'ready';
        IF NOT FOUND THEN RAISE EXCEPTION 'Recipient unavailable'; END IF;
    ELSE
        RAISE EXCEPTION 'Invalid operation';
    END IF;
    UPDATE public.campaigns SET revision = revision + 1, last_edit = p_edit, preview_ready_at = now() WHERE id = c.id;
    RETURN c.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.import_close_lead_batch(p_job_id UUID, p_token UUID, p_offset INTEGER, p_rows JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    j public.close_lead_sync_jobs%ROWTYPE;
    n INTEGER;
    hash TEXT;
    lead_row JSONB;
    lead_id TEXT;
BEGIN
    j := public.check_close_sync_lease(p_job_id, p_token);
    IF j.phase <> 'importing' OR j.csv_sha256 IS NULL OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Invalid import batch';
    END IF;
    n := jsonb_array_length(p_rows);
    hash := md5(p_rows::text);
    IF n < 1 OR n > 1000 OR p_offset IS NULL OR p_offset < 0 THEN
        RAISE EXCEPTION 'Invalid import batch';
    END IF;
    IF j.last_batch_offset = p_offset AND j.last_batch_size = n AND j.last_batch_hash = hash AND j.rows_processed = p_offset + n THEN
        RETURN to_jsonb(j);
    END IF;
    IF p_offset <> j.rows_processed OR p_offset + n > j.total_rows THEN
        RAISE EXCEPTION 'Import checkpoint changed';
    END IF;
    IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_rows) x
        WHERE jsonb_typeof(x) IS DISTINCT FROM 'object'
           OR x->>'close_lead_id' IS NULL
           OR btrim(x->>'close_lead_id') = ''
           OR jsonb_typeof(x->'source_data') IS DISTINCT FROM 'object'
           OR btrim(x->'source_data'->>'id') IS DISTINCT FROM x->>'close_lead_id'
    ) OR (SELECT count(DISTINCT x->>'close_lead_id') FROM jsonb_array_elements(p_rows) x) <> n THEN
        RAISE EXCEPTION 'Invalid or duplicate Close lead IDs';
    END IF;

    INSERT INTO public.close_leads(
        close_lead_id, company_name, company_url, contact_name, first_name,
        last_name, contact_title, email, lead_status, industry, source_data, last_synced_at
    )
    SELECT x.close_lead_id, x.company_name, x.company_url, x.contact_name, x.first_name,
           x.last_name, x.contact_title, x.email, x.lead_status, x.industry, x.source_data, j.synced_at
    FROM jsonb_to_recordset(p_rows) AS x(
        close_lead_id TEXT, company_name TEXT, company_url TEXT, contact_name TEXT, first_name TEXT,
        last_name TEXT, contact_title TEXT, email TEXT, lead_status TEXT, industry TEXT, source_data JSONB
    )
    ON CONFLICT (close_lead_id) DO UPDATE SET
        company_name = excluded.company_name,
        company_url = excluded.company_url,
        contact_name = excluded.contact_name,
        first_name = excluded.first_name,
        last_name = excluded.last_name,
        contact_title = excluded.contact_title,
        email = excluded.email,
        lead_status = excluded.lead_status,
        industry = excluded.industry,
        source_data = excluded.source_data,
        last_synced_at = excluded.last_synced_at;

    -- Refresh associated contact-email rows per synced lead (retaining absent leads).
    FOR lead_row IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
        lead_id := lead_row->>'close_lead_id';
        IF jsonb_typeof(lead_row->'contacts') = 'array' THEN
            DELETE FROM public.close_contact_emails WHERE close_lead_id = lead_id;
            IF jsonb_array_length(lead_row->'contacts') > 0 THEN
                INSERT INTO public.close_contact_emails(
                    contact_key, close_lead_id, close_contact_id, contact_name, first_name,
                    last_name, contact_title, email, email_type, is_primary_contact, last_synced_at
                )
                SELECT
                    public.close_contact_email_key(lead_id, c.close_contact_id, c.email),
                    lead_id,
                    c.close_contact_id,
                    nullif(btrim(c.contact_name), ''),
                    nullif(btrim(c.first_name), ''),
                    nullif(btrim(c.last_name), ''),
                    nullif(btrim(c.contact_title), ''),
                    nullif(btrim(c.email), ''),
                    nullif(btrim(c.email_type), ''),
                    coalesce(c.is_primary_contact, FALSE),
                    j.synced_at
                FROM jsonb_to_recordset(lead_row->'contacts') AS c(
                    close_contact_id TEXT, contact_name TEXT, first_name TEXT,
                    last_name TEXT, contact_title TEXT, email TEXT,
                    email_type TEXT, is_primary_contact BOOLEAN
                )
                ON CONFLICT (contact_key) DO UPDATE SET
                    contact_name = excluded.contact_name,
                    first_name = excluded.first_name,
                    last_name = excluded.last_name,
                    contact_title = excluded.contact_title,
                    email = excluded.email,
                    email_type = excluded.email_type,
                    is_primary_contact = excluded.is_primary_contact,
                    last_synced_at = excluded.last_synced_at;
            ELSE
                INSERT INTO public.close_contact_emails(
                    contact_key, close_lead_id, close_contact_id, is_primary_contact, last_synced_at
                ) VALUES (
                    public.close_contact_email_key(lead_id, lead_id, NULL),
                    lead_id, lead_id, TRUE, j.synced_at
                )
                ON CONFLICT (contact_key) DO UPDATE SET last_synced_at = excluded.last_synced_at;
            END IF;
        ELSE
            -- Backwards-compatible fallback for legacy CSV batches without a contacts array.
            DELETE FROM public.close_contact_emails WHERE close_lead_id = lead_id AND close_contact_id = lead_id;
            INSERT INTO public.close_contact_emails(
                contact_key, close_lead_id, close_contact_id, contact_name, first_name,
                last_name, contact_title, email, email_type, is_primary_contact, last_synced_at
            ) VALUES (
                public.close_contact_email_key(lead_id, lead_id, lead_row->>'email'),
                lead_id,
                lead_id,
                nullif(btrim(lead_row->>'contact_name'), ''),
                nullif(btrim(lead_row->>'first_name'), ''),
                nullif(btrim(lead_row->>'last_name'), ''),
                nullif(btrim(lead_row->>'contact_title'), ''),
                nullif(btrim(lead_row->>'email'), ''),
                nullif(btrim(lead_row->'source_data'->>'primary_contact_primary_email_type'), ''),
                TRUE,
                j.synced_at
            )
            ON CONFLICT (contact_key) DO UPDATE SET
                contact_name = excluded.contact_name,
                first_name = excluded.first_name,
                last_name = excluded.last_name,
                contact_title = excluded.contact_title,
                email = excluded.email,
                email_type = excluded.email_type,
                last_synced_at = excluded.last_synced_at;
        END IF;
    END LOOP;

    UPDATE public.close_lead_sync_jobs SET
        rows_processed = p_offset + n,
        last_batch_offset = p_offset,
        last_batch_size = n,
        last_batch_hash = hash,
        updated_at = clock_timestamp(),
        lease_until = clock_timestamp() + interval '180 seconds',
        error = NULL
    WHERE id = j.id
    RETURNING * INTO j;
    RETURN to_jsonb(j);
END;
$$;

REVOKE ALL ON FUNCTION public.edit_outreach_text(UUID, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.prepare_outreach_preview(UUID, TEXT, UUID, TEXT, TEXT, BOOLEAN, JSONB),
    public.import_close_lead_batch(UUID, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_outreach_preview(UUID, TEXT, UUID, TEXT, TEXT, BOOLEAN, JSONB),
    public.import_close_lead_batch(UUID, UUID, INTEGER, JSONB)
    TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
