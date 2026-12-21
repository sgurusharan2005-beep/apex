-- 021: two-step verification for admins.
--
-- After the password, an admin enters a 6-digit code from an authenticator app
-- (or a one-time backup code). The backend then marks the session aal2 and puts
-- aal = 'aal2' in the access token. Every admin power goes through is_admin() /
-- has_admin_permission(); both now require aal2, so the database itself refuses
-- admin actions from a session that only proved the password. Players and
-- partners are unaffected.
--
-- Secrets live in apex_auth, which anon/authenticated cannot read (008).

CREATE TABLE IF NOT EXISTS apex_auth.mfa_factors (
  user_id          UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  secret           TEXT NOT NULL,                 -- base32 TOTP secret
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active')),
  last_used_step   BIGINT,                        -- a code is accepted only once
  failed_attempts  INTEGER NOT NULL DEFAULT 0,
  locked_until     TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verified_at      TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS apex_auth.mfa_recovery_codes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  code_hash   TEXT NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mfa_recovery_unused ON apex_auth.mfa_recovery_codes (user_id) WHERE used_at IS NULL;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON apex_auth.mfa_factors, apex_auth.mfa_recovery_codes FROM PUBLIC, anon, authenticated';
  ELSE
    EXECUTE 'REVOKE ALL ON apex_auth.mfa_factors, apex_auth.mfa_recovery_codes FROM PUBLIC';
  END IF;
END $$;

ALTER TABLE apex_auth.sessions DROP CONSTRAINT IF EXISTS sessions_aal_check;
ALTER TABLE apex_auth.sessions ADD CONSTRAINT sessions_aal_check CHECK (aal IN ('aal1', 'aal2'));

-- True when this request's session passed two-step verification
CREATE OR REPLACE FUNCTION public.apex_session_is_aal2()
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce(auth.jwt() ->> 'aal', '') = 'aal2';
$$;
GRANT EXECUTE ON FUNCTION public.apex_session_is_aal2() TO PUBLIC;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.apex_session_is_aal2()
     AND EXISTS (SELECT 1 FROM public.admin_users WHERE user_id = auth.uid() AND is_active);
$$;

CREATE OR REPLACE FUNCTION public.has_admin_permission(p_perm TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.apex_session_is_aal2() AND EXISTS (
    SELECT 1 FROM public.admin_users a
    JOIN public.admin_roles r ON r.id = a.role_id
    WHERE a.user_id = auth.uid() AND a.is_active
      AND ('*' = ANY (r.permissions) OR p_perm = ANY (r.permissions))
  );
$$;

-- Still answers after the password alone, so the console can tell "not an admin"
-- apart from "admin, needs the second step". It grants nothing by itself.
CREATE OR REPLACE FUNCTION public.admin_whoami()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v JSONB;
BEGIN
  SELECT jsonb_build_object('user_id', a.user_id, 'email', a.email, 'full_name', a.full_name,
         'role_id', a.role_id, 'role_name', r.name, 'permissions', to_jsonb(r.permissions),
         'two_step_verified', public.apex_session_is_aal2())
    INTO v
    FROM public.admin_users a JOIN public.admin_roles r ON r.id = a.role_id
   WHERE a.user_id = auth.uid() AND a.is_active;
  IF v IS NULL THEN RAISE EXCEPTION 'Not an APEX admin' USING ERRCODE = '42501'; END IF;
  RETURN v;
END;
$$;
