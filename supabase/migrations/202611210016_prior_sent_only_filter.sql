-- Apply after 202611210015_campaign_duplication.sql before deploying "Only prior sent" table filtering.
-- Additive and non-destructive.
BEGIN;

-- Server-side directory filter returning ONLY contacts whose email was sent or scheduled in a campaign lineage.
-- SECURITY INVOKER ensures caller RLS on campaigns, campaign_recipients, and close_contact_directory is enforced.
CREATE OR REPLACE FUNCTION public.close_contact_directory_only_campaign(p_source_campaign_id UUID)
RETURNS SETOF public.close_contact_directory
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
    WITH prior AS (
        SELECT normalized_email
        FROM public.get_campaign_lineage_prior_emails(p_source_campaign_id)
    )
    SELECT d.*
    FROM public.close_contact_directory d
    WHERE d.email IS NOT NULL
      AND EXISTS (
          SELECT 1
          FROM prior p
          WHERE p.normalized_email = lower(btrim(d.email))
      );
$$;

REVOKE ALL ON FUNCTION public.close_contact_directory_only_campaign(UUID)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.close_contact_directory_only_campaign(UUID)
    TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
