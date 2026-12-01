-- ============================================================================
-- 009 · Portable authorization fixes
-- ----------------------------------------------------------------------------
-- Several checks were written as `current_user != 'postgres'`, meaning "skip
-- the check when an operator runs this from the SQL editor". That has two
-- problems:
--
-- 1. SECURITY BUG (all platforms, including Supabase today).
--    Inside a SECURITY DEFINER function current_user is the function OWNER
--    (postgres), never the caller. So in rpc_accept_match_request,
--    rpc_confirm_match_result and rpc_cancel_post the ownership/participant
--    check was always skipped: any signed-in player could accept someone
--    else's request, confirm the result they reported themselves (and move
--    Elo), or cancel another player's post.
--
-- 2. PORTABILITY BUG. On AWS RDS / GCP Cloud SQL the migrating role is often
--    not literally named "postgres", so the same SQL behaved differently per
--    platform.
--
-- 3. The ratings guard used `current_setting(..) != 'true'`, which is NULL
--    (not TRUE) when the setting was never set, so it never fired: players
--    could write their own sports_ratings directly.
--
-- Fix: decide "trusted" from the request context instead of a role name.
-- API requests (backend or PostgREST) always carry JWT claims in
-- request.jwt.claims; operator sessions (SQL editor, migrations, jobs) do not.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.apex_is_trusted_caller()
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT coalesce(
           nullif(current_setting('request.jwt.claims', true), ''),
           nullif(current_setting('request.jwt.claim.sub', true), '')
         ) IS NULL
$$;
COMMENT ON FUNCTION public.apex_is_trusted_caller() IS
  'TRUE only for operator sessions without API JWT claims (SQL editor, migrations, jobs). Never TRUE for app/API requests.';

-- ---------------------------------------------------------------- RPC bodies
-- Patch the three RPCs in place. Each replacement must match exactly once, so
-- this migration fails loudly instead of silently if the source ever differs.
DO $$
DECLARE
  v_def TEXT;
  v_new TEXT;
  r RECORD;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.rpc_accept_match_request(uuid)',
       $s$IF v_req.poster_id != auth.uid() AND current_user != 'postgres' THEN$s$,
       $s$IF v_req.poster_id IS DISTINCT FROM auth.uid() AND NOT public.apex_is_trusted_caller() THEN$s$),
      ('public.rpc_confirm_match_result(uuid)',
       $s$IF current_user != 'postgres' THEN$s$,
       $s$IF NOT public.apex_is_trusted_caller() THEN
    IF v_caller IS NULL THEN
      RAISE EXCEPTION 'Not signed in';
    END IF;$s$),
      ('public.rpc_cancel_post(uuid)',
       $s$IF v_post.user_id != auth.uid() AND current_user != 'postgres' THEN$s$,
       $s$IF v_post.user_id IS DISTINCT FROM auth.uid() AND NOT public.apex_is_trusted_caller() THEN$s$)
    ) AS t(fn, old_text, new_text)
  LOOP
    v_def := pg_get_functiondef(r.fn::regprocedure);
    IF position(r.new_text IN v_def) > 0 THEN
      CONTINUE; -- already patched
    END IF;
    IF (length(v_def) - length(replace(v_def, r.old_text, ''))) / length(r.old_text) <> 1 THEN
      RAISE EXCEPTION '009: expected exactly one "%" in %', r.old_text, r.fn;
    END IF;
    v_new := replace(v_def, r.old_text, r.new_text);
    EXECUTE v_new;
  END LOOP;
END $$;

-- ---------------------------------------------------------------- triggers
-- Block only the API roles; any SECURITY DEFINER RPC (whatever its owner is
-- called) and operator sessions pass. Initial self-reported ratings set during
-- onboarding stay allowed until the player's first rated match.
CREATE OR REPLACE FUNCTION public.trg_protect_profile_ratings()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.sports_ratings IS DISTINCT FROM OLD.sports_ratings
     AND current_user IN ('anon', 'authenticated')
     AND coalesce(current_setting('apex.allow_rating_write', true), '') <> 'true'
     AND EXISTS (SELECT 1 FROM public.rating_history h WHERE h.user_id = OLD.id) THEN
    RAISE EXCEPTION 'Direct modification of sports_ratings is strictly forbidden. Ratings must be updated via match confirmation RPC.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION public.trg_protect_profile_admin_fields()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.account_status IS DISTINCT FROM OLD.account_status
      OR NEW.is_verified IS DISTINCT FROM OLD.is_verified
      OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
      OR NEW.status_reason IS DISTINCT FROM OLD.status_reason)
     AND coalesce(current_setting('apex.admin_write', true), '') <> 'true'
     AND current_user IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'Account status and verification can only be changed by an admin';
  END IF;
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------- grants
-- Player write RPCs need a signed-in user: anonymous callers can't execute them.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('rpc_accept_match_request', 'rpc_confirm_match_result', 'rpc_cancel_post', 'rpc_block_user', 'rpc_book_turf')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', r.sig);
  END LOOP;
END $$;
