-- Apply after 202611160010_close_lead_sync.sql before deploying HTML email support.
BEGIN;

ALTER TABLE public.campaigns ADD COLUMN inline_attachment_ids UUID[] NOT NULL DEFAULT '{}';

CREATE FUNCTION public.validate_outreach_delivery_v2(
    p_user_id UUID,
    p_cc TEXT[],
    p_ids UUID[],
    p_inline_ids UUID[],
    p_to TEXT DEFAULT NULL,
    p_suppression BOOLEAN DEFAULT FALSE
) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    all_ids UUID[];
    n INTEGER;
    total BIGINT;
BEGIN
    IF p_cc IS NULL OR p_ids IS NULL OR p_inline_ids IS NULL
       OR cardinality(p_cc) > 50
       OR cardinality(p_ids) + cardinality(p_inline_ids) > 20 THEN
        RAISE EXCEPTION 'Invalid delivery lists';
    END IF;
    IF EXISTS (
        SELECT 1 FROM unnest(p_cc) x
        WHERE x IS NULL OR length(x) > 254 OR x <> lower(btrim(x))
           OR x !~ '^[A-Za-z0-9.!#$%&''*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z0-9-]+$'
           OR length(split_part(x, '@', 1)) > 64 OR split_part(x, '@', 1) ~ '^\.|\.$|\.\.'
           OR EXISTS (
               SELECT 1 FROM unnest(string_to_array(split_part(x, '@', 2), '.')) part
               WHERE length(part) > 63 OR part !~ '^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$'
           )
    ) OR (SELECT count(DISTINCT x) FROM unnest(p_cc) x) <> cardinality(p_cc) THEN
        RAISE EXCEPTION 'Invalid or duplicate CC addresses';
    END IF;
    all_ids := p_ids || p_inline_ids;
    IF (SELECT count(DISTINCT x) FROM unnest(all_ids) x) <> cardinality(all_ids) THEN
        RAISE EXCEPTION 'Invalid or duplicate attachment IDs';
    END IF;
    -- Lock attachment rows in deterministic order to avoid deadlocks with cleanup.
    PERFORM 1 FROM public.outreach_attachments WHERE id = ANY(all_ids) ORDER BY id FOR UPDATE;
    SELECT count(*), coalesce(sum(size_bytes), 0) INTO n, total
    FROM public.outreach_attachments
    WHERE id = ANY(all_ids) AND created_by = p_user_id AND status = 'ready';
    IF n <> cardinality(all_ids) THEN
        RAISE EXCEPTION 'Attachment unavailable or not owned';
    END IF;
    IF total > 25000000 THEN
        RAISE EXCEPTION 'Attachments exceed 25 MB per email';
    END IF;
    IF (SELECT count(DISTINCT lower(name)) FROM public.outreach_attachments WHERE id = ANY(all_ids)) <> n THEN
        RAISE EXCEPTION 'Attachment filenames must be distinct per email';
    END IF;
    IF cardinality(p_inline_ids) > 0 AND EXISTS (
        SELECT 1 FROM public.outreach_attachments
        WHERE id = ANY(p_inline_ids)
          AND lower(btrim(split_part(content_type, ';', 1))) NOT IN (
              'image/gif', 'image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'
          )
    ) THEN
        RAISE EXCEPTION 'Inline visual must be GIF, PNG, JPEG, WebP, or SVG';
    END IF;
    IF p_suppression AND EXISTS (
        SELECT 1 FROM public.email_suppressions
        WHERE normalized_email = ANY(p_cc)
          AND normalized_email IS DISTINCT FROM lower(btrim(p_to))
    ) THEN
        RAISE EXCEPTION 'CC address is suppressed';
    END IF;
    UPDATE public.outreach_attachments SET ever_linked = TRUE
    WHERE id = ANY(all_ids) AND NOT ever_linked;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_outreach_delivery(
    p_user_id UUID, p_cc TEXT[], p_ids UUID[], p_to TEXT DEFAULT NULL, p_suppression BOOLEAN DEFAULT FALSE
) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    PERFORM public.validate_outreach_delivery_v2(p_user_id, p_cc, p_ids, '{}'::uuid[], p_to, p_suppression);
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_campaign_delivery() RETURNS TRIGGER LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.status <> 'draft' AND
       ROW(NEW.default_cc, NEW.default_attachment_ids, NEW.inline_attachment_ids)
       IS DISTINCT FROM
       ROW(OLD.default_cc, OLD.default_attachment_ids, OLD.inline_attachment_ids) THEN
        RAISE EXCEPTION 'Finalized delivery is immutable';
    END IF;
    IF NEW.status = 'draft' AND NEW.app_request IS NOT NULL THEN
        NEW.default_cc := ARRAY(SELECT jsonb_array_elements_text(coalesce(NEW.app_request->'cc', '[]')));
        NEW.default_attachment_ids := ARRAY(SELECT jsonb_array_elements_text(coalesce(NEW.app_request->'attachmentIds', '[]'))::uuid);
        NEW.inline_attachment_ids := ARRAY(SELECT jsonb_array_elements_text(coalesce(NEW.app_request->'inlineAttachmentIds', '[]'))::uuid);
    END IF;
    IF NOT NEW.is_html AND cardinality(NEW.inline_attachment_ids) > 0 THEN
        RAISE EXCEPTION 'Inline visuals require HTML mode';
    END IF;
    PERFORM public.validate_outreach_delivery_v2(
        NEW.created_by, NEW.default_cc, NEW.default_attachment_ids, NEW.inline_attachment_ids
    );
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_recipient_delivery() RETURNS TRIGGER LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE c public.campaigns%ROWTYPE;
BEGIN
    SELECT * INTO c FROM public.campaigns WHERE id = NEW.campaign_id FOR UPDATE;
    IF TG_OP = 'UPDATE' AND c.status <> 'draft' AND
       ROW(NEW.cc_override, NEW.attachment_ids_override)
       IS DISTINCT FROM
       ROW(OLD.cc_override, OLD.attachment_ids_override) THEN
        RAISE EXCEPTION 'Finalized delivery is immutable';
    END IF;
    IF TG_OP = 'INSERT' OR
       ROW(NEW.cc_override, NEW.attachment_ids_override, NEW.recipient_email)
       IS DISTINCT FROM
       ROW(OLD.cc_override, OLD.attachment_ids_override, OLD.recipient_email) THEN
        PERFORM public.validate_outreach_delivery_v2(
            c.created_by,
            coalesce(NEW.cc_override, c.default_cc),
            coalesce(NEW.attachment_ids_override, c.default_attachment_ids),
            c.inline_attachment_ids,
            NEW.recipient_email,
            FALSE
        );
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.check_campaign_delivery() RETURNS TRIGGER LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE r RECORD;
BEGIN
    IF ROW(NEW.default_cc, NEW.default_attachment_ids, NEW.inline_attachment_ids, NEW.status)
       IS DISTINCT FROM
       ROW(OLD.default_cc, OLD.default_attachment_ids, OLD.inline_attachment_ids, OLD.status) THEN
        FOR r IN SELECT * FROM public.campaign_recipients WHERE campaign_id = NEW.id LOOP
            PERFORM public.validate_outreach_delivery_v2(
                NEW.created_by,
                coalesce(r.cc_override, NEW.default_cc),
                coalesce(r.attachment_ids_override, NEW.default_attachment_ids),
                NEW.inline_attachment_ids,
                r.recipient_email,
                OLD.status = 'draft' AND NEW.status <> 'draft'
            );
        END LOOP;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_app_preview(
    p_user_id UUID, p_request_id TEXT, p_sender_connection_id UUID,
    p_subject_template TEXT, p_body_template TEXT, p_recipients JSONB,
    p_app_request JSONB, p_exclusions JSONB
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_id UUID;
    v_request JSONB;
    v_is_html BOOLEAN;
BEGIN
    PERFORM 1 FROM public.outreach_members WHERE user_id = p_user_id AND is_active;
    IF NOT FOUND THEN RAISE EXCEPTION 'Membership required'; END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text || ':' || p_request_id, 0));
    SELECT id, app_request INTO v_id, v_request FROM public.campaigns
    WHERE created_by = p_user_id AND request_id = p_request_id;
    IF FOUND THEN
        IF v_request IS DISTINCT FROM p_app_request THEN RAISE EXCEPTION 'Request ID conflict'; END IF;
        RETURN v_id;
    END IF;
    v_is_html := COALESCE((p_app_request->>'isHtml')::boolean, FALSE);
    v_id := public.prepare_outreach_preview(
        p_user_id, p_request_id, p_sender_connection_id,
        p_subject_template, p_body_template, v_is_html, p_recipients
    );
    UPDATE public.campaigns SET app_request = p_app_request, preview_exclusions = p_exclusions WHERE id = v_id;
    RETURN v_id;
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
            WHERE x.close_lead_id = old.close_lead_id AND x.recipient_email = old.recipient_email
        );
        UPDATE public.campaign_recipients old SET
            recipient_name = x.recipient_name,
            company_name = x.company_name,
            template_subject = x.rendered_subject,
            template_body = x.rendered_body,
            rendered_subject = CASE WHEN old.customized AND c.is_html = v_is_html THEN old.rendered_subject ELSE x.rendered_subject END,
            rendered_body = CASE WHEN old.customized AND c.is_html = v_is_html THEN old.rendered_body ELSE x.rendered_body END,
            customized = CASE WHEN c.is_html = v_is_html THEN old.customized ELSE FALSE END
        FROM jsonb_to_recordset(r) AS x(
            close_lead_id TEXT, recipient_email TEXT, recipient_name TEXT,
            company_name TEXT, rendered_subject TEXT, rendered_body TEXT
        )
        WHERE old.campaign_id = c.id AND old.close_lead_id = x.close_lead_id AND old.recipient_email = x.recipient_email;
        INSERT INTO public.campaign_recipients(
            campaign_id, close_lead_id, recipient_email, recipient_name, company_name, rendered_subject, rendered_body
        )
        SELECT c.id, x.close_lead_id, x.recipient_email, x.recipient_name, x.company_name, x.rendered_subject, x.rendered_body
        FROM jsonb_to_recordset(r) AS x(
            close_lead_id TEXT, recipient_email TEXT, recipient_name TEXT,
            company_name TEXT, rendered_subject TEXT, rendered_body TEXT
        )
        WHERE NOT EXISTS (
            SELECT 1 FROM public.campaign_recipients old
            WHERE old.campaign_id = c.id AND old.close_lead_id = x.close_lead_id AND old.recipient_email = x.recipient_email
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

CREATE OR REPLACE FUNCTION public.prepare_outreach_delivery(
    p_user_id UUID, p_attempt_id UUID, p_claim_token UUID
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    c public.campaigns%ROWTYPE;
    r public.campaign_recipients%ROWTYPE;
    a public.outreach_attempts%ROWTYPE;
    cc TEXT[];
    ids UUID[];
    inline_ids UUID[];
    files JSONB;
    inline_files JSONB;
BEGIN
    SELECT x.* INTO c FROM public.campaigns x
    JOIN public.campaign_recipients y ON y.campaign_id = x.id
    JOIN public.outreach_attempts z ON z.recipient_id = y.id
    JOIN public.outreach_members m ON m.user_id = x.created_by AND m.is_active
    WHERE z.id = p_attempt_id AND x.created_by = p_user_id FOR UPDATE OF x;
    IF NOT FOUND THEN RAISE EXCEPTION 'Attempt unavailable'; END IF;
    SELECT * INTO a FROM public.outreach_attempts WHERE id = p_attempt_id FOR UPDATE;
    SELECT * INTO r FROM public.campaign_recipients WHERE id = a.recipient_id FOR UPDATE;
    IF a.claim_token IS DISTINCT FROM p_claim_token OR r.claim_token IS DISTINCT FROM p_claim_token THEN
        RAISE EXCEPTION 'Claim token mismatch';
    END IF;
    IF a.status <> 'sending' OR r.status <> 'sending' OR a.dispatch_started_at IS NOT NULL THEN
        RETURN jsonb_build_object('authorized', false);
    END IF;
    IF c.status <> 'submitted' THEN
        RAISE EXCEPTION 'Campaign is not eligible';
    END IF;
    cc := ARRAY(SELECT x FROM unnest(coalesce(r.cc_override, c.default_cc)) x WHERE x <> r.normalized_email);
    ids := coalesce(r.attachment_ids_override, c.default_attachment_ids);
    inline_ids := CASE WHEN c.is_html THEN c.inline_attachment_ids ELSE '{}'::uuid[] END;
    PERFORM public.validate_outreach_delivery_v2(p_user_id, cc, ids, inline_ids, r.recipient_email, TRUE);
    IF EXISTS (SELECT 1 FROM public.email_suppressions WHERE normalized_email = r.normalized_email) THEN
        RAISE EXCEPTION 'Recipient is suppressed';
    END IF;
    PERFORM 1 FROM public.outlook_connections o
    WHERE o.id = c.sender_connection_id AND o.user_id = p_user_id AND o.status = 'active'
      AND o.composio_entity_id = c.sender_entity_snapshot
      AND o.composio_connected_account_id = c.sender_account_snapshot
      AND lower(btrim(o.mailbox_email)) = lower(btrim(c.sender_mailbox_snapshot))
    FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Reviewed sender is no longer available'; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', f.id,
        'name', f.name,
        'size_bytes', f.size_bytes,
        'content_type', f.content_type,
        'sha256', f.sha256,
        'path', 'files/' || f.created_by || '/' || f.id
    ) ORDER BY u.ord), '[]'::jsonb) INTO files
    FROM unnest(ids) WITH ORDINALITY u(id, ord)
    JOIN public.outreach_attachments f ON f.id = u.id;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', f.id,
        'name', f.name,
        'size_bytes', f.size_bytes,
        'content_type', f.content_type,
        'sha256', f.sha256,
        'path', 'files/' || f.created_by || '/' || f.id,
        'is_inline', true,
        'content_id', 'media-' || f.id::text
    ) ORDER BY u.ord), '[]'::jsonb) INTO inline_files
    FROM unnest(inline_ids) WITH ORDINALITY u(id, ord)
    JOIN public.outreach_attachments f ON f.id = u.id
    WHERE position('cid:media-' || lower(f.id::text) IN lower(r.rendered_body)) > 0;
    RETURN jsonb_build_object(
        'authorized', true,
        'campaign_id', c.id,
        'recipient_id', r.id,
        'entity_id', c.sender_entity_snapshot,
        'connected_account_id', c.sender_account_snapshot,
        'sender_email', c.sender_mailbox_snapshot,
        'recipient_email', r.recipient_email,
        'subject', r.rendered_subject,
        'body', r.rendered_body,
        'is_html', c.is_html,
        'cc', cc,
        'attachments', files,
        'inline_attachments', inline_files
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.begin_outreach_dispatch(
    p_user_id UUID, p_attempt_id UUID, p_claim_token UUID
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_campaign_id UUID;
    v_campaign public.campaigns%ROWTYPE;
    v_recipient public.campaign_recipients%ROWTYPE;
    v_attempt public.outreach_attempts%ROWTYPE;
BEGIN
    SELECT c.id INTO v_campaign_id FROM public.outreach_attempts a
    JOIN public.campaign_recipients r ON r.id = a.recipient_id
    JOIN public.campaigns c ON c.id = r.campaign_id
    JOIN public.outreach_members m ON m.user_id = c.created_by AND m.is_active
    WHERE a.id = p_attempt_id AND c.created_by = p_user_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Attempt unavailable'; END IF;
    SELECT * INTO v_campaign FROM public.campaigns WHERE id = v_campaign_id FOR UPDATE;
    SELECT r.* INTO v_recipient FROM public.campaign_recipients r
    JOIN public.outreach_attempts a ON a.recipient_id = r.id
    WHERE a.id = p_attempt_id FOR UPDATE OF r;
    SELECT * INTO v_attempt FROM public.outreach_attempts WHERE id = p_attempt_id FOR UPDATE;
    IF v_attempt.claim_token IS DISTINCT FROM p_claim_token
       OR v_recipient.claim_token IS DISTINCT FROM p_claim_token THEN
        RAISE EXCEPTION 'Claim token mismatch';
    END IF;
    IF v_attempt.status <> 'sending' OR v_recipient.status <> 'sending'
       OR v_attempt.dispatch_started_at IS NOT NULL THEN
        RETURN jsonb_build_object(
            'authorized', false,
            'attempt_status', v_attempt.status,
            'dispatch_started_at', v_attempt.dispatch_started_at
        );
    END IF;
    IF v_campaign.status <> 'submitted' THEN
        RAISE EXCEPTION 'Campaign is not an eligible submission';
    END IF;
    IF EXISTS (SELECT 1 FROM public.email_suppressions WHERE normalized_email = v_recipient.normalized_email) THEN
        RAISE EXCEPTION 'Recipient is suppressed';
    END IF;
    PERFORM 1 FROM public.outlook_connections o
    WHERE o.id = v_campaign.sender_connection_id AND o.user_id = p_user_id AND o.status = 'active'
      AND o.composio_entity_id = v_campaign.sender_entity_snapshot
      AND o.composio_connected_account_id = v_campaign.sender_account_snapshot
      AND lower(btrim(o.mailbox_email)) = lower(btrim(v_campaign.sender_mailbox_snapshot))
    FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Reviewed sender is no longer available'; END IF;
    UPDATE public.outreach_attempts SET dispatch_started_at = NOW() WHERE id = p_attempt_id;
    RETURN jsonb_build_object(
        'authorized', true,
        'campaign_id', v_campaign.id,
        'recipient_id', v_recipient.id,
        'entity_id', v_campaign.sender_entity_snapshot,
        'connected_account_id', v_campaign.sender_account_snapshot,
        'sender_email', v_campaign.sender_mailbox_snapshot,
        'recipient_email', v_recipient.recipient_email,
        'subject', v_recipient.rendered_subject,
        'body', v_recipient.rendered_body,
        'is_html', v_campaign.is_html
    );
END;
$$;

-- Legacy entry point continues to block HTML, CC, regular, and inline attachments.
CREATE OR REPLACE FUNCTION public.begin_outreach_send(
    p_user_id UUID, p_attempt_id UUID, p_claim_token UUID
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE job JSONB;
BEGIN
    job := public.prepare_outreach_delivery(p_user_id, p_attempt_id, p_claim_token);
    IF job->>'authorized' = 'true' AND (
        (job->>'is_html') = 'true'
        OR jsonb_array_length(job->'cc') > 0
        OR jsonb_array_length(job->'attachments') > 0
        OR jsonb_array_length(job->'inline_attachments') > 0
    ) THEN
        RAISE EXCEPTION 'Updated delivery worker required';
    END IF;
    RETURN public.begin_outreach_dispatch(p_user_id, p_attempt_id, p_claim_token);
END;
$$;

CREATE OR REPLACE FUNCTION public.collect_outreach_uploads() RETURNS SETOF public.outreach_attachments
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    RETURN QUERY WITH candidates AS (
        SELECT id FROM public.outreach_attachments
        WHERE created_at < now() - interval '24 hours' AND NOT ever_linked
        ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED
    )
    UPDATE public.outreach_attachments a SET status = 'deleting'
    WHERE a.id IN (SELECT id FROM candidates)
      AND NOT a.ever_linked
      AND NOT EXISTS (SELECT 1 FROM public.campaigns c WHERE a.id = ANY(c.default_attachment_ids))
      AND NOT EXISTS (SELECT 1 FROM public.campaigns c WHERE a.id = ANY(c.inline_attachment_ids))
      AND NOT EXISTS (SELECT 1 FROM public.campaign_recipients r WHERE a.id = ANY(r.attachment_ids_override))
    RETURNING a.*;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_outreach_delivery_v2(UUID, TEXT[], UUID[], UUID[], TEXT, BOOLEAN)
    FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.edit_outreach_text(UUID, UUID, INTEGER, JSONB),
    public.begin_outreach_dispatch(UUID, UUID, UUID)
    FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.prepare_app_preview(UUID, TEXT, UUID, TEXT, TEXT, JSONB, JSONB, JSONB),
    public.prepare_outreach_delivery(UUID, UUID, UUID),
    public.begin_outreach_send(UUID, UUID, UUID),
    public.collect_outreach_uploads()
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_app_preview(UUID, TEXT, UUID, TEXT, TEXT, JSONB, JSONB, JSONB),
    public.prepare_outreach_delivery(UUID, UUID, UUID),
    public.begin_outreach_send(UUID, UUID, UUID),
    public.collect_outreach_uploads()
    TO service_role;

COMMIT;
