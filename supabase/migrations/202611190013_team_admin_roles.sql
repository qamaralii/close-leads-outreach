-- Apply after 202611180012_multi_contact_emails.sql before deploying Team admin controls.
-- Additive and non-destructive: existing members stay active with default role 'member'.
BEGIN;

ALTER TABLE public.outreach_members
    ADD COLUMN role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member'));

-- Seed initial workspace admins when auth.users.email is present (live Supabase).
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'auth' AND table_name = 'users' AND column_name = 'email'
    ) THEN
        EXECUTE $sql$
            UPDATE public.outreach_members m
            SET role = 'admin'
            FROM auth.users u
            WHERE u.id = m.user_id
              AND lower(u.email) IN ('qamar.ali@intugle.ai', 'prinkan@intugle.ai')
        $sql$;
    END IF;
END
$$;

CREATE FUNCTION public.set_outreach_member_access(
    p_actor_id UUID,
    p_target_user_id UUID,
    p_role TEXT,
    p_is_active BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_actor public.outreach_members%ROWTYPE;
    v_target public.outreach_members%ROWTYPE;
    v_other_admins INTEGER;
BEGIN
    IF p_actor_id IS NULL OR p_target_user_id IS NULL
       OR p_role IS NULL OR p_role NOT IN ('admin', 'member')
       OR p_is_active IS NULL THEN
        RAISE EXCEPTION 'Invalid member access parameters';
    END IF;

    -- Lock relevant rows + active admins in deterministic order to prevent concurrent last-admin removal.
    PERFORM 1 FROM public.outreach_members m
    WHERE m.user_id IN (p_actor_id, p_target_user_id)
       OR (m.role = 'admin' AND m.is_active)
    ORDER BY m.user_id
    FOR UPDATE;

    SELECT * INTO v_actor FROM public.outreach_members m WHERE m.user_id = p_actor_id;
    IF NOT FOUND OR NOT v_actor.is_active OR v_actor.role <> 'admin' THEN
        RAISE EXCEPTION 'Admin access required';
    END IF;

    IF p_actor_id = p_target_user_id AND (NOT p_is_active OR p_role <> 'admin') THEN
        RAISE EXCEPTION 'Cannot remove your own admin access';
    END IF;

    SELECT * INTO v_target FROM public.outreach_members m WHERE m.user_id = p_target_user_id;
    IF FOUND AND v_target.is_active AND v_target.role = 'admin' AND (NOT p_is_active OR p_role <> 'admin') THEN
        SELECT count(*) INTO v_other_admins
        FROM public.outreach_members m
        WHERE m.user_id <> p_target_user_id AND m.is_active AND m.role = 'admin';
        IF v_other_admins < 1 THEN
            RAISE EXCEPTION 'At least one active admin is required';
        END IF;
    END IF;

    INSERT INTO public.outreach_members(user_id, role, is_active)
    VALUES (p_target_user_id, p_role, p_is_active)
    ON CONFLICT (user_id) DO UPDATE SET
        role = excluded.role,
        is_active = excluded.is_active;

    RETURN jsonb_build_object(
        'user_id', p_target_user_id,
        'role', p_role,
        'is_active', p_is_active
    );
END;
$$;

REVOKE ALL ON FUNCTION public.set_outreach_member_access(UUID, UUID, TEXT, BOOLEAN)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_outreach_member_access(UUID, UUID, TEXT, BOOLEAN)
    TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
