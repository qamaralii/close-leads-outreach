-- Apply after 202611210016_prior_sent_only_filter.sql before deploying autosaved duplicate drafts & draft deletion.
-- Additive and safe; includes an idempotent backfill combining Prinkan's two submitted New Year 2027 campaigns (deduped).
BEGIN;

-- Allow 0-recipient drafts (autosaved when clicking Duplicate), while scheduled/submitted strictly require > 0 recipients.
ALTER TABLE public.campaigns
    DROP CONSTRAINT IF EXISTS campaigns_expected_recipient_count_check;
ALTER TABLE public.campaigns
    ADD CONSTRAINT campaigns_expected_recipient_count_check
    CHECK ((status = 'draft' AND expected_recipient_count >= 0) OR expected_recipient_count > 0);

-- Autosave a new editable draft when duplicating an existing campaign.
CREATE OR REPLACE FUNCTION public.duplicate_outreach_campaign(
    p_user_id UUID,
    p_source_campaign_id UUID,
    p_request_id TEXT
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_source public.campaigns%ROWTYPE;
    v_connection public.outlook_connections%ROWTYPE;
    v_existing_id UUID;
    v_new_id UUID;
    v_valid_attach UUID[];
    v_valid_inline UUID[];
    v_app_request JSONB;
BEGIN
    IF p_request_id IS NULL OR btrim(p_request_id) = '' THEN
        RAISE EXCEPTION 'Request ID is required';
    END IF;
    PERFORM 1 FROM public.outreach_members WHERE user_id = p_user_id AND is_active;
    IF NOT FOUND THEN RAISE EXCEPTION 'Membership required'; END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(p_user_id::text || ':dup:' || p_request_id, 0)
    );
    SELECT id INTO v_existing_id
    FROM public.campaigns
    WHERE created_by = p_user_id AND request_id = p_request_id;
    IF FOUND THEN RETURN v_existing_id; END IF;

    SELECT * INTO v_source
    FROM public.campaigns
    WHERE id = p_source_campaign_id AND created_by = p_user_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Source campaign unavailable'; END IF;

    SELECT o.* INTO v_connection
    FROM public.outlook_connections o
    WHERE o.user_id = p_user_id AND o.status = 'active'
    FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Sender connection unavailable'; END IF;

    SELECT COALESCE(array_agg(a.id ORDER BY u.ord), '{}')
    INTO v_valid_attach
    FROM unnest(v_source.default_attachment_ids) WITH ORDINALITY AS u(id, ord)
    JOIN public.outreach_attachments a
      ON a.id = u.id AND a.created_by = p_user_id AND a.status = 'ready';

    IF v_source.is_html THEN
        SELECT COALESCE(array_agg(a.id ORDER BY u.ord), '{}')
        INTO v_valid_inline
        FROM unnest(v_source.inline_attachment_ids) WITH ORDINALITY AS u(id, ord)
        JOIN public.outreach_attachments a
          ON a.id = u.id AND a.created_by = p_user_id AND a.status = 'ready';
    ELSE
        v_valid_inline := '{}'::uuid[];
    END IF;

    v_app_request := jsonb_build_object(
        'requestId', p_request_id,
        'leadIds', '[]'::jsonb,
        'allowUnsubscribedIds', '[]'::jsonb,
        'sourceCampaignId', v_source.id,
        'excludePriorSent', TRUE,
        'subject', v_source.subject_template,
        'body', v_source.body_template,
        'isHtml', v_source.is_html,
        'cc', to_jsonb(COALESCE(v_source.default_cc, '{}'::text[])),
        'attachmentIds', to_jsonb(v_valid_attach),
        'inlineAttachmentIds', to_jsonb(v_valid_inline)
    );

    INSERT INTO public.campaigns(
        created_by,
        request_id,
        sender_connection_id,
        sender_mailbox_snapshot,
        sender_entity_snapshot,
        sender_account_snapshot,
        subject_template,
        body_template,
        is_html,
        expected_recipient_count,
        preview_ready_at,
        status,
        app_request,
        preview_exclusions,
        source_campaign_id
    ) VALUES (
        p_user_id,
        p_request_id,
        v_connection.id,
        v_connection.mailbox_email,
        v_connection.composio_entity_id,
        v_connection.composio_connected_account_id,
        v_source.subject_template,
        v_source.body_template,
        v_source.is_html,
        0,
        NULL,
        'draft',
        v_app_request,
        '[]'::jsonb,
        v_source.id
    ) RETURNING id INTO v_new_id;

    RETURN v_new_id;
END;
$$;

-- Permanently delete an unsent draft campaign (strictly forbids scheduled or submitted campaigns).
CREATE OR REPLACE FUNCTION public.delete_outreach_draft(
    p_user_id UUID,
    p_campaign_id UUID
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    c public.campaigns%ROWTYPE;
BEGIN
    SELECT x.* INTO c
    FROM public.campaigns x
    JOIN public.outreach_members m ON m.user_id = x.created_by AND m.is_active
    WHERE x.id = p_campaign_id AND x.created_by = p_user_id
    FOR UPDATE OF x;

    IF NOT FOUND THEN RAISE EXCEPTION 'Campaign unavailable'; END IF;
    IF c.status <> 'draft' THEN
        RAISE EXCEPTION 'Only draft campaigns can be deleted';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM public.outreach_attempts a
        JOIN public.campaign_recipients r ON r.id = a.recipient_id
        WHERE r.campaign_id = c.id
    ) THEN
        RAISE EXCEPTION 'Campaign has delivery attempts and cannot be deleted';
    END IF;

    DELETE FROM public.campaign_recipients WHERE campaign_id = c.id;
    DELETE FROM public.campaigns WHERE id = c.id;
    RETURN c.id;
END;
$$;

REVOKE ALL ON FUNCTION
    public.duplicate_outreach_campaign(UUID, UUID, TEXT),
    public.delete_outreach_draft(UUID, UUID)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
    public.duplicate_outreach_campaign(UUID, UUID, TEXT),
    public.delete_outreach_draft(UUID, UUID)
    TO service_role;

-- Idempotent backend merge for Prinkan's two submitted "Wishing you a successful and happy 2027" campaigns (123 + 105 -> deduped submitted).
DO $$
DECLARE
    v_primary_id CONSTANT UUID := '31877c36-1054-4491-8752-eddf0de69b8c';
    v_secondary_id CONSTANT UUID := '7aa3d097-7160-4b7d-860c-5ad565b21d81';
    v_req_id CONSTANT TEXT := '00000000-0000-4000-8000-202700000228';
    v_src public.campaigns%ROWTYPE;
    v_other public.campaigns%ROWTYPE;
    v_new_id UUID;
    v_count INTEGER;
    v_lead_ids JSONB;
    v_app_request JSONB;
BEGIN
    SELECT * INTO v_src FROM public.campaigns WHERE id = v_primary_id AND status = 'submitted';
    SELECT * INTO v_other FROM public.campaigns WHERE id = v_secondary_id AND status = 'submitted';
    IF v_src.id IS NULL OR v_other.id IS NULL THEN
        RETURN;
    END IF;
    IF v_src.created_by IS DISTINCT FROM v_other.created_by THEN
        RETURN;
    END IF;
    IF EXISTS (
        SELECT 1 FROM public.campaigns
        WHERE created_by = v_src.created_by AND request_id = v_req_id
    ) THEN
        RETURN;
    END IF;

    SELECT
        count(*)::integer,
        COALESCE(jsonb_agg(COALESCE(contact_key, close_lead_id)), '[]'::jsonb)
    INTO v_count, v_lead_ids
    FROM (
        SELECT DISTINCT ON (r.normalized_email)
            r.contact_key,
            r.close_lead_id
        FROM public.campaign_recipients r
        WHERE r.campaign_id IN (v_primary_id, v_secondary_id)
        ORDER BY
            r.normalized_email,
            CASE WHEN r.campaign_id = v_primary_id THEN 0 ELSE 1 END,
            r.submitted_at DESC NULLS LAST,
            r.id
    ) deduped;

    IF v_count < 1 THEN
        RETURN;
    END IF;

    v_app_request := jsonb_build_object(
        'requestId', v_req_id,
        'leadIds', v_lead_ids,
        'allowUnsubscribedIds', '[]'::jsonb,
        'subject', v_src.subject_template,
        'body', v_src.body_template,
        'isHtml', v_src.is_html,
        'cc', to_jsonb(COALESCE(v_src.default_cc, '{}'::text[])),
        'attachmentIds', to_jsonb(COALESCE(v_src.default_attachment_ids, '{}'::uuid[])),
        'inlineAttachmentIds', to_jsonb(COALESCE(v_src.inline_attachment_ids, '{}'::uuid[]))
    );

    -- Insert as draft inside this transaction so guard_recipient_snapshot permits recipient insertion,
    -- insert all deduped recipients directly as 'submitted' (never 'queued'), then mark campaign 'submitted'.
    INSERT INTO public.campaigns(
        created_by,
        request_id,
        sender_connection_id,
        sender_mailbox_snapshot,
        sender_entity_snapshot,
        sender_account_snapshot,
        subject_template,
        body_template,
        is_html,
        expected_recipient_count,
        preview_ready_at,
        status,
        app_request,
        preview_exclusions
    ) VALUES (
        v_src.created_by,
        v_req_id,
        v_src.sender_connection_id,
        v_src.sender_mailbox_snapshot,
        v_src.sender_entity_snapshot,
        v_src.sender_account_snapshot,
        v_src.subject_template,
        v_src.body_template,
        v_src.is_html,
        v_count,
        NOW(),
        'draft',
        v_app_request,
        '[]'::jsonb
    ) RETURNING id INTO v_new_id;

    INSERT INTO public.campaign_recipients(
        campaign_id,
        close_lead_id,
        close_contact_id,
        contact_key,
        recipient_email,
        recipient_name,
        company_name,
        rendered_subject,
        rendered_body,
        template_subject,
        template_body,
        customized,
        cc_override,
        attachment_ids_override,
        status,
        submitted_at,
        provider_status_code,
        provider_message_id
    )
    SELECT
        v_new_id,
        d.close_lead_id,
        d.close_contact_id,
        d.contact_key,
        d.recipient_email,
        d.recipient_name,
        d.company_name,
        d.rendered_subject,
        d.rendered_body,
        d.template_subject,
        d.template_body,
        d.customized,
        d.cc_override,
        d.attachment_ids_override,
        'submitted',
        COALESCE(d.submitted_at, NOW()),
        d.provider_status_code,
        d.provider_message_id
    FROM (
        SELECT DISTINCT ON (r.normalized_email) r.*
        FROM public.campaign_recipients r
        WHERE r.campaign_id IN (v_primary_id, v_secondary_id)
        ORDER BY
            r.normalized_email,
            CASE WHEN r.campaign_id = v_primary_id THEN 0 ELSE 1 END,
            r.submitted_at DESC NULLS LAST,
            r.id
    ) d;

    UPDATE public.campaigns
    SET status = 'submitted',
        submitted_at = GREATEST(v_src.submitted_at, v_other.submitted_at, NOW())
    WHERE id = v_new_id;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
