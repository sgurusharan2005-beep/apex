-- 022: remove admin two-step verification (added in 021) at the product owner's request.
-- Admins sign in with email + password only again. The functions go back to their
-- 006 definitions, and the authenticator secrets and backup codes are deleted.

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.admin_users WHERE user_id = auth.uid() AND is_active);
$$;

CREATE OR REPLACE FUNCTION public.has_admin_permission(p_perm TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admin_users a
    JOIN public.admin_roles r ON r.id = a.role_id
    WHERE a.user_id = auth.uid() AND a.is_active
      AND ('*' = ANY (r.permissions) OR p_perm = ANY (r.permissions))
  );
$$;

CREATE OR REPLACE FUNCTION public.admin_whoami()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v JSONB;
BEGIN
  SELECT jsonb_build_object('user_id', a.user_id, 'email', a.email, 'full_name', a.full_name,
         'role_id', a.role_id, 'role_name', r.name, 'permissions', to_jsonb(r.permissions))
    INTO v
    FROM public.admin_users a JOIN public.admin_roles r ON r.id = a.role_id
   WHERE a.user_id = auth.uid() AND a.is_active;
  IF v IS NULL THEN RAISE EXCEPTION 'Not an APEX admin' USING ERRCODE = '42501'; END IF;
  RETURN v;
END;
$$;

DROP FUNCTION IF EXISTS public.apex_session_is_aal2();
DROP TABLE IF EXISTS apex_auth.mfa_recovery_codes;
DROP TABLE IF EXISTS apex_auth.mfa_factors;
ALTER TABLE apex_auth.sessions DROP CONSTRAINT IF EXISTS sessions_aal_check;
