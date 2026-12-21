-- 027: two technical fixes found by the full test sweep.
--
-- 1. Deleted players lost their name in admin history.
--    026 removed deleted accounts from admin_list_profiles. The console builds its id -> name
--    lookup from that list, so every match, request, rating change and booking that involved a
--    deleted player showed "Player 1a2b" instead of "Deleted player".
--    Now admin_list_profiles also returns deleted_at and takes p_include_deleted (default false,
--    so a call with only p_limit behaves exactly like 026). The console asks for deleted rows,
--    uses them only to name people in history, and keeps them out of the Players list and totals.
--    The return type changes, so the function is dropped and created again (grants restored below).
--
-- 2. Two SECURITY DEFINER functions ran without a fixed search_path (old Supabase-era copies):
--    handle_new_user() and rpc_cancel_post(uuid). Pinning it stops a caller's search_path from
--    changing which objects they resolve. Bodies are untouched.

DROP FUNCTION IF EXISTS public.admin_list_profiles(integer);
DROP FUNCTION IF EXISTS public.admin_list_profiles(integer, boolean);

CREATE FUNCTION public.admin_list_profiles(p_limit INTEGER DEFAULT 5000, p_include_deleted BOOLEAN DEFAULT FALSE)
RETURNS TABLE (
  id UUID, phone TEXT, full_name TEXT, age INTEGER, photo_url TEXT,
  sports_experience JSONB, sports_ratings JSONB, completion_percentage INTEGER,
  account_status TEXT, is_verified BOOLEAN, status_reason TEXT,
  created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ, deleted_at TIMESTAMPTZ
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_pii BOOLEAN := public.has_admin_permission('players.pii');
BEGIN
  PERFORM public.assert_admin_permission('players.read');
  RETURN QUERY
  SELECT p.id,
         CASE WHEN v_pii THEN p.phone
              WHEN p.phone IS NULL THEN NULL
              ELSE left(p.phone, 3) || repeat('•', greatest(length(p.phone) - 5, 0)) || right(p.phone, 2) END,
         p.full_name, p.age, p.photo_url, p.sports_experience, p.sports_ratings, p.completion_percentage,
         p.account_status, p.is_verified, p.status_reason, p.created_at, p.updated_at, p.deleted_at
    FROM public.profiles p
   -- Admin logins also get a profile row from on_auth_user_created; they are not players
   WHERE NOT EXISTS (SELECT 1 FROM public.admin_users au WHERE au.user_id = p.id)
     -- Deleted accounts keep an anonymised row for match history; listed only when asked for
     AND (p_include_deleted OR p.deleted_at IS NULL)
   ORDER BY p.created_at DESC
   LIMIT least(greatest(p_limit, 1), 20000);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_profiles(integer, boolean) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.admin_list_profiles(integer, boolean) FROM anon';
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION public.admin_list_profiles(integer, boolean) TO authenticated;

DO $$
BEGIN
  IF to_regprocedure('public.handle_new_user()') IS NOT NULL THEN
    ALTER FUNCTION public.handle_new_user() SET search_path = public;
  END IF;
  IF to_regprocedure('public.rpc_cancel_post(uuid)') IS NOT NULL THEN
    ALTER FUNCTION public.rpc_cancel_post(uuid) SET search_path = public;
  END IF;
END $$;
