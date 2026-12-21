-- 020: remove objects the old Supabase-direct setup (supabase/migrations, now retired to
-- backend/db/legacy-supabase/) created on the live database that no backend migration owns.
-- After this, the live public schema matches what 000-020 build from scratch.
-- Every statement is IF EXISTS, so this is a no-op on a database built only from these migrations.

-- Old zero-argument copy. The console calls admin_list_partners(p_status, p_search, p_limit, p_offset)
-- from 015; the extra overload made calls with no arguments ambiguous (42725).
DROP FUNCTION IF EXISTS public.admin_list_partners();

-- Old partner review path: it skipped admin_log. Partners are reviewed only through
-- admin_review_partner (permission partners.review, audited), see 015.
DROP FUNCTION IF EXISTS public.rpc_review_partner(uuid, text, text);

-- Duplicates of the policies 005/006 define under other names. blocked_users_select_own also let
-- the blocked player read who blocked them, which the backend's policies deliberately do not allow.
DROP POLICY IF EXISTS blocked_users_select_own ON public.blocked_users;
DROP POLICY IF EXISTS blocked_users_insert_own ON public.blocked_users;
DROP POLICY IF EXISTS blocked_users_delete_own ON public.blocked_users;
DROP POLICY IF EXISTS rating_history_select_own ON public.rating_history;
DROP POLICY IF EXISTS reports_select_own ON public.reports;
DROP POLICY IF EXISTS reports_insert_own ON public.reports;

-- One-time codes for the retired onscreen-otp edge function. Sign-in codes live in the
-- backend's own auth schema (008); nothing reads this table.
DROP TABLE IF EXISTS public.login_codes;
