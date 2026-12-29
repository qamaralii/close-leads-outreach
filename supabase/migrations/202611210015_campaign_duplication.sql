-- Apply after 202611200014_close_filter_fields.sql before deploying campaign duplication & prior-recipient tracking.
-- Additive and non-destructive.
BEGIN;

ALTER TABLE public.campaigns
    ADD COLUMN source_campaign_id UUID REFERENCES public.campaigns(id) ON DELETE SET NULL;

CREATE INDEX campaigns_source_campaign_idx
    ON public.campaigns(source_campaign_id)
    WHERE source_campaign_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.prepare_app_preview(
    p_user_id UUID, p_request_id TEXT, p_sender_connection_id UUID,
    p_subject_template TEXT, p_body_template TEXT, p_recipients JSONB,
    p_app_request JSONB, p_exclusions JSONB
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_id UUID;
    v_request JSONB;
    v_is_html BOOLEAN;
    v_source_raw TEXT;
    v_source_id UUID;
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
    v_source_raw := nullif(btrim(coalesce(p_app_request->>'sourceCampaignId', '')), '');
    IF v_source_raw IS NOT NULL THEN
        v_source_id := v_source_raw::uuid;
        PERFORM 1 FROM public.campaigns WHERE id = v_source_id AND created_by = p_user_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'Source campaign unavailable'; END IF;
    END IF;
    v_is_html := COALESCE((p_app_request->>'isHtml')::boolean, FALSE);
    v_id := public.prepare_outreach_preview(
        p_user_id, p_request_id, p_sender_connection_id,
        p_subject_template, p_body_template, v_is_html, p_recipients
    );
    UPDATE public.campaigns
    SET app_request = p_app_request,
        preview_exclusions = p_exclusions,
        source_campaign_id = v_source_id
    WHERE id = v_id;
    RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.prepare_app_preview(UUID, TEXT, UUID, TEXT, TEXT, JSONB, JSONB, JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_app_preview(UUID, TEXT, UUID, TEXT, TEXT, JSONB, JSONB, JSONB)
    TO service_role;

-- Returns distinct normalized emails sent or scheduled across a campaign and its entire source_campaign_id chain.
-- SECURITY INVOKER ensures caller RLS on campaigns and campaign_recipients is always enforced.
CREATE OR REPLACE FUNCTION public.get_campaign_lineage_prior_emails(p_source_campaign_id UUID)
RETURNS TABLE (normalized_email TEXT)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
    WITH RECURSIVE lineage(id, source_campaign_id, depth, path) AS (
        SELECT c.id, c.source_campaign_id, 1, ARRAY[c.id]
        FROM public.campaigns c
        WHERE c.id = p_source_campaign_id
        UNION ALL
        SELECT parent.id, parent.source_campaign_id, l.depth + 1, l.path || parent.id
        FROM lineage l
        JOIN public.campaigns parent ON parent.id = l.source_campaign_id
        WHERE l.depth < 50
          AND NOT (parent.id = ANY(l.path))
    )
    SELECT DISTINCT r.normalized_email
    FROM public.campaign_recipients r
    JOIN lineage l ON l.id = r.campaign_id
    WHERE r.status IN ('submitted', 'queued', 'sending')
      AND r.normalized_email IS NOT NULL;
$$;

-- Returns metadata and distinct prior sent/scheduled emails for a campaign lineage.
CREATE OR REPLACE FUNCTION public.get_campaign_lineage_summary(p_source_campaign_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
    WITH RECURSIVE lineage(id, source_campaign_id, depth, path) AS (
        SELECT c.id, c.source_campaign_id, 1, ARRAY[c.id]
        FROM public.campaigns c
        WHERE c.id = p_source_campaign_id
        UNION ALL
        SELECT parent.id, parent.source_campaign_id, l.depth + 1, l.path || parent.id
        FROM lineage l
        JOIN public.campaigns parent ON parent.id = l.source_campaign_id
        WHERE l.depth < 50
          AND NOT (parent.id = ANY(l.path))
    ),
    source_row AS (
        SELECT id, subject_template, status, created_at
        FROM public.campaigns
        WHERE id = p_source_campaign_id
    ),
    prior AS (
        SELECT DISTINCT r.normalized_email
        FROM public.campaign_recipients r
        JOIN lineage l ON l.id = r.campaign_id
        WHERE r.status IN ('submitted', 'queued', 'sending')
          AND r.normalized_email IS NOT NULL
    )
    SELECT jsonb_build_object(
        'source_campaign_id', s.id,
        'source_subject', s.subject_template,
        'source_status', s.status,
        'source_created_at', s.created_at,
        'chain_depth', (SELECT count(*)::integer FROM lineage),
        'prior_email_count', (SELECT count(*)::integer FROM prior),
        'prior_emails', COALESCE((SELECT jsonb_agg(normalized_email ORDER BY normalized_email) FROM prior), '[]'::jsonb)
    )
    FROM source_row s;
$$;

-- Server-side directory filter excluding prior-sent lineage emails without URL-length limits.
CREATE OR REPLACE FUNCTION public.close_contact_directory_excluding_campaign(p_source_campaign_id UUID)
RETURNS SETOF public.close_contact_directory
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
    WITH prior AS (
        SELECT normalized_email
        FROM public.get_campaign_lineage_prior_emails(p_source_campaign_id)
    )
    SELECT d.*
    FROM public.close_contact_directory d
    WHERE d.email IS NULL
       OR NOT EXISTS (
           SELECT 1
           FROM prior p
           WHERE p.normalized_email = lower(btrim(d.email))
       );
$$;

REVOKE ALL ON FUNCTION
    public.get_campaign_lineage_prior_emails(UUID),
    public.get_campaign_lineage_summary(UUID),
    public.close_contact_directory_excluding_campaign(UUID)
    FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.get_campaign_lineage_prior_emails(UUID),
    public.get_campaign_lineage_summary(UUID),
    public.close_contact_directory_excluding_campaign(UUID)
    TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
