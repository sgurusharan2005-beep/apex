-- Lock down tables that had no RLS (DB_ANALYSIS critical issue 1)
ALTER TABLE public.blocked_users  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rating_history ENABLE ROW LEVEL SECURITY;

-- blocked_users: see blocks that involve you; add/remove only your own
DROP POLICY IF EXISTS "blocked_users_select_own" ON public.blocked_users;
CREATE POLICY "blocked_users_select_own" ON public.blocked_users
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR auth.uid() = blocked_user_id);
DROP POLICY IF EXISTS "blocked_users_insert_own" ON public.blocked_users;
CREATE POLICY "blocked_users_insert_own" ON public.blocked_users
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "blocked_users_delete_own" ON public.blocked_users;
CREATE POLICY "blocked_users_delete_own" ON public.blocked_users
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- reports: file reports as yourself, read only your own; no edits or deletes
DROP POLICY IF EXISTS "reports_insert_own" ON public.reports;
CREATE POLICY "reports_insert_own" ON public.reports
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = reporter_id);
DROP POLICY IF EXISTS "reports_select_own" ON public.reports;
CREATE POLICY "reports_select_own" ON public.reports
  FOR SELECT TO authenticated USING (auth.uid() = reporter_id);

-- rating_history: read your own; writes only via rpc_confirm_match_result (SECURITY DEFINER)
DROP POLICY IF EXISTS "rating_history_select_own" ON public.rating_history;
CREATE POLICY "rating_history_select_own" ON public.rating_history
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
