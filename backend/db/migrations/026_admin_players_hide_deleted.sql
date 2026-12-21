-- 026: The admin player list leaves out deleted accounts.
--
-- Account deletion (016) keeps the profile row, renamed "Deleted player", with deleted_at set and
-- account_status still 'active'. admin_list_profiles returned those rows, so they showed up as
-- players, counted in dashboard totals and as message recipients. Same body as 006, plus
-- "p.deleted_at IS NULL". CREATE OR REPLACE keeps the existing grants.

CREATE OR REPLACE FUNCTION public.admin_list_profiles(p_limit INTEGER DEFAULT 5000)
RETURNS TABLE (
  id UUID, phone TEXT, full_name TEXT, age INTEGER, photo_url TEXT,
  sports_experience JSONB, sports_ratings JSONB, completion_percentage INTEGER,
  account_status TEXT, is_verified BOOLEAN, status_reason TEXT,
  created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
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
         p.account_status, p.is_verified, p.status_reason, p.created_at, p.updated_at
    FROM public.profiles p
   -- Admin logins also get a profile row from on_auth_user_created; they are not players
   WHERE NOT EXISTS (SELECT 1 FROM public.admin_users au WHERE au.user_id = p.id)
     -- Deleted accounts keep an anonymised row for match history; they are not players any more
     AND p.deleted_at IS NULL
   ORDER BY p.created_at DESC
   LIMIT least(greatest(p_limit, 1), 20000);
END;
$$;
