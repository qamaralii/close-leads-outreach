-- Apply after 202611190013_team_admin_roles.sql before deploying multi-filter directory & expanded merge variables.
-- Additive and non-destructive: backfills all existing leads and contact-email rows directly from close_leads.source_data.
BEGIN;

ALTER TABLE public.close_leads
    ADD COLUMN created_by_name TEXT,
    ADD COLUMN updated_by_name TEXT,
    ADD COLUMN html_url TEXT,
    ADD COLUMN description TEXT,
    ADD COLUMN referral_source TEXT,
    ADD COLUMN job_function TEXT,
    ADD COLUMN seniority_level TEXT,
    ADD COLUMN country TEXT,
    ADD COLUMN city TEXT,
    ADD COLUMN state TEXT,
    ADD COLUMN has_opportunity BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN opportunity_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN active_opportunity_stage TEXT,
    ADD COLUMN opportunity_stages TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN opportunity_status_types TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN opportunity_owners TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN owners TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE public.close_contact_emails
    ADD COLUMN is_unsubscribed BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN has_phone BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN primary_phone TEXT,
    ADD COLUMN phones JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN linkedin_url TEXT,
    ADD COLUMN urls JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN contact_created_at TIMESTAMPTZ,
    ADD COLUMN contact_updated_at TIMESTAMPTZ;

-- Backfill close_leads metadata, custom fields, primary address, and opportunity rollups from source_data.
UPDATE public.close_leads l
SET
    created_by_name = nullif(btrim(l.source_data->>'created_by_name'), ''),
    updated_by_name = nullif(btrim(l.source_data->>'updated_by_name'), ''),
    html_url = nullif(btrim(l.source_data->>'html_url'), ''),
    description = nullif(btrim(l.source_data->>'description'), ''),
    industry = COALESCE(
        nullif(btrim(l.industry), ''),
        nullif(btrim(l.source_data->'custom'->>'Industry'), ''),
        nullif(btrim(l.source_data->>'custom.Industry'), '')
    ),
    referral_source = COALESCE(
        nullif(btrim(l.source_data->'custom'->>'Referral Source'), ''),
        nullif(btrim(l.source_data->>'custom.Referral Source'), '')
    ),
    job_function = COALESCE(
        nullif(btrim(l.source_data->'custom'->>'Job_Function'), ''),
        nullif(btrim(l.source_data->>'custom.Job_Function'), '')
    ),
    seniority_level = COALESCE(
        nullif(btrim(l.source_data->'custom'->>'Seniority_Level'), ''),
        nullif(btrim(l.source_data->>'custom.Seniority_Level'), '')
    ),
    country = CASE
        WHEN jsonb_typeof(l.source_data->'addresses') = 'array' AND jsonb_array_length(l.source_data->'addresses') > 0
        THEN nullif(btrim(l.source_data->'addresses'->0->>'country'), '')
        ELSE NULL
    END,
    city = CASE
        WHEN jsonb_typeof(l.source_data->'addresses') = 'array' AND jsonb_array_length(l.source_data->'addresses') > 0
        THEN nullif(btrim(l.source_data->'addresses'->0->>'city'), '')
        ELSE NULL
    END,
    state = CASE
        WHEN jsonb_typeof(l.source_data->'addresses') = 'array' AND jsonb_array_length(l.source_data->'addresses') > 0
        THEN nullif(btrim(l.source_data->'addresses'->0->>'state'), '')
        ELSE NULL
    END,
    has_opportunity = CASE
        WHEN jsonb_typeof(l.source_data->'opportunities') = 'array'
        THEN jsonb_array_length(l.source_data->'opportunities') > 0
        ELSE FALSE
    END,
    opportunity_count = CASE
        WHEN jsonb_typeof(l.source_data->'opportunities') = 'array'
        THEN jsonb_array_length(l.source_data->'opportunities')
        ELSE 0
    END,
    active_opportunity_stage = CASE
        WHEN jsonb_typeof(l.source_data->'opportunities') = 'array' THEN (
            SELECT nullif(btrim(o->>'status_label'), '')
            FROM jsonb_array_elements(l.source_data->'opportunities') WITH ORDINALITY AS t(o, ord)
            WHERE lower(coalesce(o->>'status_type', '')) = 'active'
              AND nullif(btrim(o->>'status_label'), '') IS NOT NULL
            ORDER BY public.close_creation_timestamp(o->>'date_updated') DESC NULLS LAST, ord ASC
            LIMIT 1
        )
        ELSE NULL
    END,
    opportunity_stages = CASE
        WHEN jsonb_typeof(l.source_data->'opportunities') = 'array' THEN COALESCE((
            SELECT array_agg(DISTINCT nullif(btrim(o->>'status_label'), '') ORDER BY nullif(btrim(o->>'status_label'), ''))
            FROM jsonb_array_elements(l.source_data->'opportunities') AS o
            WHERE nullif(btrim(o->>'status_label'), '') IS NOT NULL
        ), '{}')
        ELSE '{}'
    END,
    opportunity_status_types = CASE
        WHEN jsonb_typeof(l.source_data->'opportunities') = 'array' THEN COALESCE((
            SELECT array_agg(DISTINCT lower(btrim(o->>'status_type')) ORDER BY lower(btrim(o->>'status_type')))
            FROM jsonb_array_elements(l.source_data->'opportunities') AS o
            WHERE nullif(btrim(o->>'status_type'), '') IS NOT NULL
        ), '{}')
        ELSE '{}'
    END,
    opportunity_owners = CASE
        WHEN jsonb_typeof(l.source_data->'opportunities') = 'array' THEN COALESCE((
            SELECT array_agg(DISTINCT nullif(btrim(o->>'user_name'), '') ORDER BY nullif(btrim(o->>'user_name'), ''))
            FROM jsonb_array_elements(l.source_data->'opportunities') AS o
            WHERE nullif(btrim(o->>'user_name'), '') IS NOT NULL
        ), '{}')
        ELSE '{}'
    END;

UPDATE public.close_leads
SET owners = COALESCE((
    SELECT array_agg(DISTINCT owner_name ORDER BY owner_name)
    FROM unnest(
        CASE WHEN created_by_name IS NOT NULL THEN ARRAY[created_by_name] ELSE '{}'::TEXT[] END
        || opportunity_owners
    ) AS owner_name
    WHERE owner_name IS NOT NULL AND btrim(owner_name) <> ''
), '{}');

-- Backfill per-contact phones, URLs, LinkedIn, timestamps, and per-email is_unsubscribed from source_data.contacts[].
WITH matched_contacts AS (
    SELECT
        ce.contact_key,
        ce.normalized_email,
        ct.obj
    FROM public.close_contact_emails ce
    JOIN public.close_leads l ON l.close_lead_id = ce.close_lead_id
    CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(l.source_data->'contacts') = 'array' THEN l.source_data->'contacts' ELSE '[]'::jsonb END
    ) WITH ORDINALITY AS ct(obj, ord)
    WHERE COALESCE(nullif(btrim(ct.obj->>'id'), ''), l.close_lead_id || '_c' || (ct.ord - 1)::text) = ce.close_contact_id
),
extracted AS (
    SELECT
        mc.contact_key,
        COALESCE((
            SELECT bool_or(COALESCE((em->>'is_unsubscribed')::boolean, FALSE))
            FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(mc.obj->'emails') = 'array' THEN mc.obj->'emails' ELSE '[]'::jsonb END
            ) AS em
            WHERE mc.normalized_email IS NOT NULL
              AND lower(btrim(COALESCE(em->>'email', ''))) = mc.normalized_email
        ), FALSE) AS is_unsubscribed,
        CASE WHEN jsonb_typeof(mc.obj->'phones') = 'array' THEN mc.obj->'phones' ELSE '[]'::jsonb END AS phones,
        (
            SELECT COALESCE(nullif(btrim(ph->>'phone_formatted'), ''), nullif(btrim(ph->>'phone'), ''))
            FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(mc.obj->'phones') = 'array' THEN mc.obj->'phones' ELSE '[]'::jsonb END
            ) WITH ORDINALITY AS pt(ph, pord)
            WHERE COALESCE(nullif(btrim(ph->>'phone_formatted'), ''), nullif(btrim(ph->>'phone'), '')) IS NOT NULL
            ORDER BY pord ASC
            LIMIT 1
        ) AS primary_phone,
        CASE WHEN jsonb_typeof(mc.obj->'urls') = 'array' THEN mc.obj->'urls' ELSE '[]'::jsonb END AS urls,
        (
            SELECT nullif(btrim(ur->>'url'), '')
            FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(mc.obj->'urls') = 'array' THEN mc.obj->'urls' ELSE '[]'::jsonb END
            ) WITH ORDINALITY AS ut(ur, uord)
            WHERE lower(COALESCE(ur->>'url', '')) LIKE '%linkedin.com%'
            ORDER BY uord ASC
            LIMIT 1
        ) AS linkedin_url,
        public.close_creation_timestamp(mc.obj->>'date_created') AS contact_created_at,
        public.close_creation_timestamp(mc.obj->>'date_updated') AS contact_updated_at
    FROM matched_contacts mc
)
UPDATE public.close_contact_emails ce
SET
    is_unsubscribed = e.is_unsubscribed,
    phones = e.phones,
    primary_phone = e.primary_phone,
    has_phone = (e.primary_phone IS NOT NULL),
    urls = e.urls,
    linkedin_url = e.linkedin_url,
    contact_created_at = e.contact_created_at,
    contact_updated_at = e.contact_updated_at
FROM extracted e
WHERE ce.contact_key = e.contact_key;

-- Filter and facet indexes.
CREATE INDEX close_leads_status_idx ON public.close_leads(lead_status);
CREATE INDEX close_leads_created_by_idx ON public.close_leads(created_by_name);
CREATE INDEX close_leads_referral_idx ON public.close_leads(referral_source);
CREATE INDEX close_leads_job_function_idx ON public.close_leads(job_function);
CREATE INDEX close_leads_seniority_idx ON public.close_leads(seniority_level);
CREATE INDEX close_leads_industry_idx ON public.close_leads(industry);
CREATE INDEX close_leads_country_idx ON public.close_leads(country);
CREATE INDEX close_leads_has_opp_idx ON public.close_leads(has_opportunity);
CREATE INDEX close_leads_opp_stages_gin ON public.close_leads USING gin(opportunity_stages);
CREATE INDEX close_leads_opp_types_gin ON public.close_leads USING gin(opportunity_status_types);
CREATE INDEX close_leads_owners_gin ON public.close_leads USING gin(owners);
CREATE INDEX close_contact_emails_unsub_idx ON public.close_contact_emails(is_unsubscribed);
CREATE INDEX close_contact_emails_phone_idx ON public.close_contact_emails(has_phone);
CREATE INDEX close_contact_emails_primary_idx ON public.close_contact_emails(is_primary_contact);

-- Keep the first 13 columns identical to migration 012 and append filter & merge fields.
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
    c.is_primary_contact,
    c.last_name,
    c.is_unsubscribed,
    c.has_phone,
    c.primary_phone,
    c.linkedin_url,
    l.lead_status,
    l.industry,
    l.referral_source,
    l.job_function,
    l.seniority_level,
    l.country,
    l.city,
    l.state,
    l.created_by_name,
    l.has_opportunity,
    l.opportunity_count,
    l.active_opportunity_stage,
    l.opportunity_stages,
    l.opportunity_status_types,
    l.owners,
    l.html_url,
    l.company_url
FROM public.close_contact_emails c
JOIN public.close_leads l ON l.close_lead_id = c.close_lead_id;

REVOKE ALL ON public.close_contact_directory FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.close_contact_directory TO authenticated, service_role;

-- Dynamic filter dropdown options respecting underlying RLS via SECURITY INVOKER.
CREATE OR REPLACE FUNCTION public.get_close_directory_facets()
RETURNS JSONB LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
    SELECT jsonb_build_object(
        'lead_statuses', COALESCE((
            SELECT jsonb_agg(v ORDER BY v)
            FROM (SELECT DISTINCT nullif(btrim(lead_status), '') AS v FROM public.close_leads) s
            WHERE v IS NOT NULL
        ), '[]'::jsonb),
        'opportunity_stages', COALESCE((
            SELECT jsonb_agg(v ORDER BY v)
            FROM (SELECT DISTINCT unnest(opportunity_stages) AS v FROM public.close_leads) s
            WHERE v IS NOT NULL AND btrim(v) <> ''
        ), '[]'::jsonb),
        'opportunity_status_types', COALESCE((
            SELECT jsonb_agg(v ORDER BY v)
            FROM (SELECT DISTINCT unnest(opportunity_status_types) AS v FROM public.close_leads) s
            WHERE v IS NOT NULL AND btrim(v) <> ''
        ), '[]'::jsonb),
        'owners', COALESCE((
            SELECT jsonb_agg(v ORDER BY v)
            FROM (SELECT DISTINCT unnest(owners) AS v FROM public.close_leads) s
            WHERE v IS NOT NULL AND btrim(v) <> ''
        ), '[]'::jsonb),
        'referral_sources', COALESCE((
            SELECT jsonb_agg(v ORDER BY v)
            FROM (SELECT DISTINCT nullif(btrim(referral_source), '') AS v FROM public.close_leads) s
            WHERE v IS NOT NULL
        ), '[]'::jsonb),
        'job_functions', COALESCE((
            SELECT jsonb_agg(v ORDER BY v)
            FROM (SELECT DISTINCT nullif(btrim(job_function), '') AS v FROM public.close_leads) s
            WHERE v IS NOT NULL
        ), '[]'::jsonb),
        'seniority_levels', COALESCE((
            SELECT jsonb_agg(v ORDER BY v)
            FROM (SELECT DISTINCT nullif(btrim(seniority_level), '') AS v FROM public.close_leads) s
            WHERE v IS NOT NULL
        ), '[]'::jsonb),
        'industries', COALESCE((
            SELECT jsonb_agg(v ORDER BY v)
            FROM (SELECT DISTINCT nullif(btrim(industry), '') AS v FROM public.close_leads) s
            WHERE v IS NOT NULL
        ), '[]'::jsonb),
        'countries', COALESCE((
            SELECT jsonb_agg(v ORDER BY v)
            FROM (SELECT DISTINCT nullif(btrim(country), '') AS v FROM public.close_leads) s
            WHERE v IS NOT NULL
        ), '[]'::jsonb)
    );
$$;

REVOKE ALL ON FUNCTION public.get_close_directory_facets() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_close_directory_facets() TO authenticated, service_role;

-- Update import_close_lead_batch to persist expanded lead & contact fields atomically.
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
        last_name, contact_title, email, lead_status, industry,
        created_by_name, updated_by_name, html_url, description,
        referral_source, job_function, seniority_level,
        country, city, state,
        has_opportunity, opportunity_count, active_opportunity_stage,
        opportunity_stages, opportunity_status_types, opportunity_owners, owners,
        source_data, last_synced_at
    )
    SELECT
        x.close_lead_id,
        x.company_name,
        x.company_url,
        x.contact_name,
        x.first_name,
        x.last_name,
        x.contact_title,
        x.email,
        x.lead_status,
        x.industry,
        nullif(btrim(x.created_by_name), ''),
        nullif(btrim(x.updated_by_name), ''),
        nullif(btrim(x.html_url), ''),
        nullif(btrim(x.description), ''),
        nullif(btrim(x.referral_source), ''),
        nullif(btrim(x.job_function), ''),
        nullif(btrim(x.seniority_level), ''),
        nullif(btrim(x.country), ''),
        nullif(btrim(x.city), ''),
        nullif(btrim(x.state), ''),
        COALESCE(x.has_opportunity, FALSE),
        COALESCE(x.opportunity_count, 0),
        nullif(btrim(x.active_opportunity_stage), ''),
        COALESCE(x.opportunity_stages, '{}'),
        COALESCE(x.opportunity_status_types, '{}'),
        COALESCE(x.opportunity_owners, '{}'),
        COALESCE(x.owners, '{}'),
        x.source_data,
        j.synced_at
    FROM jsonb_to_recordset(p_rows) AS x(
        close_lead_id TEXT, company_name TEXT, company_url TEXT, contact_name TEXT, first_name TEXT,
        last_name TEXT, contact_title TEXT, email TEXT, lead_status TEXT, industry TEXT,
        created_by_name TEXT, updated_by_name TEXT, html_url TEXT, description TEXT,
        referral_source TEXT, job_function TEXT, seniority_level TEXT,
        country TEXT, city TEXT, state TEXT,
        has_opportunity BOOLEAN, opportunity_count INTEGER, active_opportunity_stage TEXT,
        opportunity_stages TEXT[], opportunity_status_types TEXT[], opportunity_owners TEXT[], owners TEXT[],
        source_data JSONB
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
        created_by_name = excluded.created_by_name,
        updated_by_name = excluded.updated_by_name,
        html_url = excluded.html_url,
        description = excluded.description,
        referral_source = excluded.referral_source,
        job_function = excluded.job_function,
        seniority_level = excluded.seniority_level,
        country = excluded.country,
        city = excluded.city,
        state = excluded.state,
        has_opportunity = excluded.has_opportunity,
        opportunity_count = excluded.opportunity_count,
        active_opportunity_stage = excluded.active_opportunity_stage,
        opportunity_stages = excluded.opportunity_stages,
        opportunity_status_types = excluded.opportunity_status_types,
        opportunity_owners = excluded.opportunity_owners,
        owners = excluded.owners,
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
                    last_name, contact_title, email, email_type, is_primary_contact,
                    is_unsubscribed, has_phone, primary_phone, phones,
                    linkedin_url, urls, contact_created_at, contact_updated_at,
                    last_synced_at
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
                    COALESCE(c.is_primary_contact, FALSE),
                    COALESCE(c.is_unsubscribed, FALSE),
                    COALESCE(c.has_phone, nullif(btrim(c.primary_phone), '') IS NOT NULL),
                    nullif(btrim(c.primary_phone), ''),
                    CASE WHEN jsonb_typeof(c.phones) = 'array' THEN c.phones ELSE '[]'::jsonb END,
                    nullif(btrim(c.linkedin_url), ''),
                    CASE WHEN jsonb_typeof(c.urls) = 'array' THEN c.urls ELSE '[]'::jsonb END,
                    public.close_creation_timestamp(c.contact_created_at),
                    public.close_creation_timestamp(c.contact_updated_at),
                    j.synced_at
                FROM jsonb_to_recordset(lead_row->'contacts') AS c(
                    close_contact_id TEXT, contact_name TEXT, first_name TEXT,
                    last_name TEXT, contact_title TEXT, email TEXT,
                    email_type TEXT, is_primary_contact BOOLEAN,
                    is_unsubscribed BOOLEAN, has_phone BOOLEAN, primary_phone TEXT, phones JSONB,
                    linkedin_url TEXT, urls JSONB, contact_created_at TEXT, contact_updated_at TEXT
                )
                ON CONFLICT (contact_key) DO UPDATE SET
                    contact_name = excluded.contact_name,
                    first_name = excluded.first_name,
                    last_name = excluded.last_name,
                    contact_title = excluded.contact_title,
                    email = excluded.email,
                    email_type = excluded.email_type,
                    is_primary_contact = excluded.is_primary_contact,
                    is_unsubscribed = excluded.is_unsubscribed,
                    has_phone = excluded.has_phone,
                    primary_phone = excluded.primary_phone,
                    phones = excluded.phones,
                    linkedin_url = excluded.linkedin_url,
                    urls = excluded.urls,
                    contact_created_at = excluded.contact_created_at,
                    contact_updated_at = excluded.contact_updated_at,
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

REVOKE ALL ON FUNCTION public.import_close_lead_batch(UUID, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.import_close_lead_batch(UUID, UUID, INTEGER, JSONB)
    TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
