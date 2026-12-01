-- ============================================================================
-- APEX Migration 02: Admin Console — RBAC, Audit Log, Moderation & Admin RPCs
--
-- Run AFTER phase2/3/4 schemas, phase6_turf_bookings.sql and migration 01.
-- Safe to re-run (idempotent: IF NOT EXISTS / OR REPLACE / DROP ... IF EXISTS).
--
-- Security model
--   * Admins sign in with Supabase Auth (email + password) using the normal
--     anon key. NO service_role key is ever used by the admin frontend.
--   * A user is an admin only if they have an active row in admin_users.
--   * Reads: RLS SELECT policies gated by has_admin_permission('<perm>').
--   * Writes: ONLY through SECURITY DEFINER admin_* RPCs below. Each RPC checks
--     the caller's permission server-side and writes admin_audit_logs in the
--     SAME transaction, so an action without an audit row cannot happen.
--   * admin_audit_logs has no UPDATE/DELETE policy: it is append-only.
--
-- Bootstrap the first Super Admin (run once in the SQL editor, as postgres):
--   INSERT INTO public.admin_users (user_id, email, full_name, role_id)
--   SELECT id, email, 'Founder', 'super_admin' FROM auth.users
--   WHERE email = 'you@example.com';
-- ============================================================================


-- ----------------------------------------------------------------------------
-- 1. ROLES, ADMIN USERS, PERMISSION HELPERS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_roles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  permissions TEXT[] NOT NULL DEFAULT '{}'
);

-- Keep in sync with admin/js/core/rbac.js (ROLES)
INSERT INTO public.admin_roles (id, name, description, permissions) VALUES
  ('super_admin', 'Super Admin', 'Complete system access', ARRAY['*']),
  ('operations_admin', 'Operations Admin', 'Players, matchmaking, matches',
    ARRAY['dashboard.view','players.read','players.write','sports.read','matchmaking.read','matchmaking.write',
          'matches.read','matches.write','ratings.read','ratings.request','turfs.read','analytics.view','safety.read']),
  ('moderator', 'Moderator', 'Reports, safety and player enforcement',
    ARRAY['dashboard.view','players.read','players.write','players.ban','safety.read','safety.write',
          'matches.read','ratings.read']),
  ('turf_manager', 'Turf Manager', 'Venues and bookings',
    ARRAY['dashboard.view','turfs.read','turfs.write','bookings.write','players.read']),
  ('finance_admin', 'Finance Admin', 'Payments and revenue',
    ARRAY['dashboard.view','finance.read','analytics.view','turfs.read']),
  ('marketing_admin', 'Marketing Admin', 'Campaigns and notifications',
    ARRAY['dashboard.view','comms.send','analytics.view','sports.read']),
  ('support_admin', 'Support Admin', 'Tickets and player help',
    ARRAY['dashboard.view','players.read','matches.read','safety.read','turfs.read'])
ON CONFLICT (id) DO UPDATE
  SET name = EXCLUDED.name, description = EXCLUDED.description, permissions = EXCLUDED.permissions;

CREATE TABLE IF NOT EXISTS public.admin_users (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT,
  full_name TEXT,
  role_id TEXT NOT NULL REFERENCES public.admin_roles(id),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ
);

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

-- Raise unless the caller holds the permission (used by every admin_* RPC)
CREATE OR REPLACE FUNCTION public.assert_admin_permission(p_perm TEXT)
RETURNS VOID LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.has_admin_permission(p_perm) THEN
    RAISE EXCEPTION 'Forbidden: missing admin permission %', p_perm USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.assert_reason(p_reason TEXT)
RETURNS VOID LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF p_reason IS NULL OR length(trim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'A reason of at least 5 characters is required for this action';
  END IF;
END;
$$;


-- ----------------------------------------------------------------------------
-- 2. AUDIT LOG (append-only)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID REFERENCES auth.users(id),
  admin_email TEXT,
  admin_role TEXT,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  reason TEXT,
  before_data JSONB,
  after_data JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON public.admin_audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_entity ON public.admin_audit_logs (entity_type, entity_id);

CREATE OR REPLACE FUNCTION public.admin_log(
  p_action TEXT, p_entity_type TEXT, p_entity_id TEXT, p_reason TEXT,
  p_before JSONB DEFAULT NULL, p_after JSONB DEFAULT NULL
) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.admin_audit_logs (admin_id, admin_email, admin_role, action, entity_type, entity_id, reason, before_data, after_data)
  SELECT auth.uid(), a.email, a.role_id, p_action, p_entity_type, p_entity_id, p_reason, p_before, p_after
  FROM (SELECT 1) x LEFT JOIN public.admin_users a ON a.user_id = auth.uid();
END;
$$;
-- admin_log is an internal helper: callers must not forge audit rows directly
REVOKE ALL ON FUNCTION public.admin_log(TEXT, TEXT, TEXT, TEXT, JSONB, JSONB) FROM PUBLIC, anon, authenticated;


-- ----------------------------------------------------------------------------
-- 3. PLAYER ACCOUNT STATUS, VERIFICATION, NOTES
-- ----------------------------------------------------------------------------
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS account_status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS status_reason TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ;
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS chk_profiles_account_status;
ALTER TABLE public.profiles ADD CONSTRAINT chk_profiles_account_status
  CHECK (account_status IN ('active', 'suspended', 'banned'));

-- Players can update their own profile row (phase2 RLS). Stop them from
-- touching admin-owned columns: only admin RPCs set apex.admin_write.
CREATE OR REPLACE FUNCTION public.trg_protect_profile_admin_fields()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.account_status IS DISTINCT FROM OLD.account_status
      OR NEW.is_verified IS DISTINCT FROM OLD.is_verified
      OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
      OR NEW.status_reason IS DISTINCT FROM OLD.status_reason)
     AND coalesce(current_setting('apex.admin_write', true), '') <> 'true'
     AND current_user <> 'postgres' THEN
    RAISE EXCEPTION 'Account status and verification can only be changed by an admin';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_protect_admin_fields ON public.profiles;
CREATE TRIGGER trg_protect_admin_fields BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.trg_protect_profile_admin_fields();

-- Enforcement: suspended / banned players cannot post games or send requests
CREATE OR REPLACE FUNCTION public.trg_block_inactive_accounts()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID;
BEGIN
  -- Separate branches: NEW.requester_id does not exist on posts rows
  IF TG_TABLE_NAME = 'posts' THEN
    v_uid := NEW.user_id;
  ELSE
    v_uid := NEW.requester_id;
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = v_uid AND account_status <> 'active') THEN
    RAISE EXCEPTION 'Your account is restricted. Contact APEX support.';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_posts_active_account ON public.posts;
CREATE TRIGGER trg_posts_active_account BEFORE INSERT ON public.posts
  FOR EACH ROW EXECUTE FUNCTION public.trg_block_inactive_accounts();
DROP TRIGGER IF EXISTS trg_requests_active_account ON public.requests;
CREATE TRIGGER trg_requests_active_account BEFORE INSERT ON public.requests
  FOR EACH ROW EXECUTE FUNCTION public.trg_block_inactive_accounts();

CREATE TABLE IF NOT EXISTS public.admin_player_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  admin_id UUID REFERENCES auth.users(id),
  admin_email TEXT,
  note TEXT NOT NULL CHECK (length(trim(note)) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_admin_player_notes_user ON public.admin_player_notes (user_id, created_at DESC);


-- ----------------------------------------------------------------------------
-- 4. MODERATION CASES (extends the existing reports table)
-- ----------------------------------------------------------------------------
ALTER TABLE public.reports ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'open';
ALTER TABLE public.reports ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'medium';
ALTER TABLE public.reports ADD COLUMN IF NOT EXISTS assigned_to UUID REFERENCES auth.users(id);
ALTER TABLE public.reports ADD COLUMN IF NOT EXISTS resolution TEXT;
ALTER TABLE public.reports ADD COLUMN IF NOT EXISTS resolved_by UUID REFERENCES auth.users(id);
ALTER TABLE public.reports ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;
ALTER TABLE public.reports ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE public.reports DROP CONSTRAINT IF EXISTS chk_reports_status;
ALTER TABLE public.reports ADD CONSTRAINT chk_reports_status
  CHECK (status IN ('open', 'investigating', 'resolved', 'dismissed'));
ALTER TABLE public.reports DROP CONSTRAINT IF EXISTS chk_reports_priority;
ALTER TABLE public.reports ADD CONSTRAINT chk_reports_priority
  CHECK (priority IN ('low', 'medium', 'high', 'critical'));
CREATE INDEX IF NOT EXISTS idx_reports_status ON public.reports (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.report_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id UUID NOT NULL REFERENCES public.reports(id) ON DELETE CASCADE,
  admin_id UUID REFERENCES auth.users(id),
  admin_email TEXT,
  note TEXT NOT NULL CHECK (length(trim(note)) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- ----------------------------------------------------------------------------
-- 5. MATCH RESOLUTIONS, RATING CORRECTIONS, MATCHING SETTINGS
-- ----------------------------------------------------------------------------
-- Every admin decision on a match keeps the ORIGINAL submitted result
CREATE TABLE IF NOT EXISTS public.match_resolutions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id UUID NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('award', 'void', 'cancel')),
  original_status TEXT,
  original_result_status TEXT,
  original_reported_winner_id UUID,
  original_reported_by_id UUID,
  awarded_winner_id UUID,
  reason TEXT NOT NULL,
  admin_id UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Rating history may now also come from approved corrections (no match)
ALTER TABLE public.rating_history ALTER COLUMN match_id DROP NOT NULL;
ALTER TABLE public.rating_history ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'match';
ALTER TABLE public.rating_history ADD COLUMN IF NOT EXISTS correction_id UUID;

CREATE TABLE IF NOT EXISTS public.rating_corrections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sport TEXT NOT NULL,
  current_rating INTEGER NOT NULL,
  requested_rating INTEGER NOT NULL CHECK (requested_rating BETWEEN 100 AND 3500),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by UUID NOT NULL REFERENCES auth.users(id),
  decided_by UUID REFERENCES auth.users(id),
  decision_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ,
  CONSTRAINT chk_four_eyes CHECK (decided_by IS NULL OR decided_by <> requested_by)
);

CREATE TABLE IF NOT EXISTS public.matching_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  skill_weight INTEGER NOT NULL DEFAULT 50,
  distance_weight INTEGER NOT NULL DEFAULT 30,
  schedule_weight INTEGER NOT NULL DEFAULT 20,
  max_distance_km INTEGER NOT NULL DEFAULT 15 CHECK (max_distance_km BETWEEN 1 AND 100),
  rating_tolerance INTEGER NOT NULL DEFAULT 400 CHECK (rating_tolerance BETWEEN 50 AND 2000),
  request_expiry_hours INTEGER NOT NULL DEFAULT 48 CHECK (request_expiry_hours BETWEEN 1 AND 720),
  max_pending_requests INTEGER NOT NULL DEFAULT 30 CHECK (max_pending_requests BETWEEN 1 AND 500),
  min_match_score INTEGER NOT NULL DEFAULT 0 CHECK (min_match_score BETWEEN 0 AND 100),
  updated_by UUID REFERENCES auth.users(id),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT chk_weights_total CHECK (skill_weight + distance_weight + schedule_weight = 100
    AND skill_weight >= 0 AND distance_weight >= 0 AND schedule_weight >= 0)
);
INSERT INTO public.matching_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;


-- ----------------------------------------------------------------------------
-- 6. NOTIFICATION TYPES
-- The phase4 CHECK predates several types the player app already sends
-- (match_cancelled, match_updated, result_disputed, booking_confirmed), which
-- made those inserts fail. Widen it and add admin announcements.
-- ----------------------------------------------------------------------------
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (
  'new_request', 'request_accepted', 'request_declined', 'new_message', 'result_reported',
  'result_confirmed', 'result_disputed', 'match_cancelled', 'match_updated',
  'booking_confirmed', 'booking_cancelled', 'announcement', 'account_notice'
));


-- ----------------------------------------------------------------------------
-- 7. ROW LEVEL SECURITY
-- ----------------------------------------------------------------------------
-- 7a. Close a pre-existing gap: migration 01 created these tables without RLS,
--     so any anon-key holder could read every report and block list.
ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blocked_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rating_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Players file reports" ON public.reports;
CREATE POLICY "Players file reports" ON public.reports FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = reporter_id);
DROP POLICY IF EXISTS "Players view own filed reports" ON public.reports;
CREATE POLICY "Players view own filed reports" ON public.reports FOR SELECT TO authenticated
  USING (auth.uid() = reporter_id);

DROP POLICY IF EXISTS "Players manage own blocks" ON public.blocked_users;
CREATE POLICY "Players manage own blocks" ON public.blocked_users FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Players view own rating history" ON public.rating_history;
CREATE POLICY "Players view own rating history" ON public.rating_history FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- 7b. Admin read access (writes go through RPCs only)
ALTER TABLE public.admin_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_player_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.match_resolutions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rating_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.matching_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins read roles" ON public.admin_roles;
CREATE POLICY "Admins read roles" ON public.admin_roles FOR SELECT TO authenticated USING (public.is_admin());
DROP POLICY IF EXISTS "Admins read admin users" ON public.admin_users;
CREATE POLICY "Admins read admin users" ON public.admin_users FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.has_admin_permission('admins.manage'));
DROP POLICY IF EXISTS "Admins read audit" ON public.admin_audit_logs;
CREATE POLICY "Admins read audit" ON public.admin_audit_logs FOR SELECT TO authenticated
  USING (public.has_admin_permission('audit.read'));
DROP POLICY IF EXISTS "Admins read player notes" ON public.admin_player_notes;
CREATE POLICY "Admins read player notes" ON public.admin_player_notes FOR SELECT TO authenticated
  USING (public.has_admin_permission('players.read'));
DROP POLICY IF EXISTS "Admins read report notes" ON public.report_notes;
CREATE POLICY "Admins read report notes" ON public.report_notes FOR SELECT TO authenticated
  USING (public.has_admin_permission('safety.read'));
DROP POLICY IF EXISTS "Admins read resolutions" ON public.match_resolutions;
CREATE POLICY "Admins read resolutions" ON public.match_resolutions FOR SELECT TO authenticated
  USING (public.has_admin_permission('matches.read'));
DROP POLICY IF EXISTS "Admins read rating corrections" ON public.rating_corrections;
CREATE POLICY "Admins read rating corrections" ON public.rating_corrections FOR SELECT TO authenticated
  USING (public.has_admin_permission('ratings.read'));
DROP POLICY IF EXISTS "Admins read matching settings" ON public.matching_settings;
CREATE POLICY "Admins read matching settings" ON public.matching_settings FOR SELECT TO authenticated
  USING (public.has_admin_permission('matchmaking.read'));

DROP POLICY IF EXISTS "Admins read posts" ON public.posts;
CREATE POLICY "Admins read posts" ON public.posts FOR SELECT TO authenticated
  USING (public.has_admin_permission('matchmaking.read'));
DROP POLICY IF EXISTS "Admins read requests" ON public.requests;
CREATE POLICY "Admins read requests" ON public.requests FOR SELECT TO authenticated
  USING (public.has_admin_permission('matchmaking.read'));
DROP POLICY IF EXISTS "Admins read matches" ON public.matches;
CREATE POLICY "Admins read matches" ON public.matches FOR SELECT TO authenticated
  USING (public.has_admin_permission('matches.read'));
DROP POLICY IF EXISTS "Admins read reports" ON public.reports;
CREATE POLICY "Admins read reports" ON public.reports FOR SELECT TO authenticated
  USING (public.has_admin_permission('safety.read'));
DROP POLICY IF EXISTS "Admins read blocks" ON public.blocked_users;
CREATE POLICY "Admins read blocks" ON public.blocked_users FOR SELECT TO authenticated
  USING (public.has_admin_permission('safety.read'));
DROP POLICY IF EXISTS "Admins read rating history" ON public.rating_history;
CREATE POLICY "Admins read rating history" ON public.rating_history FOR SELECT TO authenticated
  USING (public.has_admin_permission('ratings.read'));
DROP POLICY IF EXISTS "Admins read all turfs" ON public.turfs;
CREATE POLICY "Admins read all turfs" ON public.turfs FOR SELECT TO authenticated
  USING (public.has_admin_permission('turfs.read'));
DROP POLICY IF EXISTS "Admins read bookings" ON public.turf_bookings;
CREATE POLICY "Admins read bookings" ON public.turf_bookings FOR SELECT TO authenticated
  USING (public.has_admin_permission('turfs.read'));
-- NOTE: no admin policy on public.messages. Chat content stays private;
-- admins only get message counts through admin_match_chat_meta().


-- ----------------------------------------------------------------------------
-- 8. ADMIN RPCs
-- ----------------------------------------------------------------------------

-- 8.1 Who am I (role + permissions). Also stamps last_login_at.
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

CREATE OR REPLACE FUNCTION public.admin_record_login()
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Not an APEX admin' USING ERRCODE = '42501'; END IF;
  UPDATE public.admin_users SET last_login_at = NOW() WHERE user_id = auth.uid();
  PERFORM public.admin_log('auth.login', 'admin', auth.uid()::text, NULL);
END;
$$;

-- 8.2 Player list. Phone numbers are masked server-side unless players.pii.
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
   ORDER BY p.created_at DESC
   LIMIT least(greatest(p_limit, 1), 20000);
END;
$$;

-- 8.3 Account status (suspend / ban / reactivate)
CREATE OR REPLACE FUNCTION public.admin_set_player_status(p_user_id UUID, p_status TEXT, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_old TEXT;
BEGIN
  PERFORM public.assert_admin_permission(CASE WHEN p_status = 'banned' THEN 'players.ban' ELSE 'players.write' END);
  PERFORM public.assert_reason(p_reason);
  IF p_status NOT IN ('active', 'suspended', 'banned') THEN RAISE EXCEPTION 'Invalid status %', p_status; END IF;

  SELECT account_status INTO v_old FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Player not found'; END IF;
  IF v_old = 'banned' AND p_status <> 'banned' THEN
    PERFORM public.assert_admin_permission('players.ban');
  END IF;

  PERFORM set_config('apex.admin_write', 'true', true);
  UPDATE public.profiles
     SET account_status = p_status, status_reason = p_reason, status_changed_at = NOW()
   WHERE id = p_user_id;

  -- Restricted players: close their open posts and pending requests
  IF p_status <> 'active' THEN
    UPDATE public.posts SET status = 'cancelled', updated_at = NOW() WHERE user_id = p_user_id AND status = 'open';
    UPDATE public.requests SET status = 'cancelled', updated_at = NOW()
     WHERE status = 'pending' AND (requester_id = p_user_id OR poster_id = p_user_id);
  END IF;

  PERFORM public.admin_log('player.status', 'profile', p_user_id::text, p_reason,
    jsonb_build_object('account_status', v_old), jsonb_build_object('account_status', p_status));
  RETURN jsonb_build_object('success', true, 'account_status', p_status);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_player_verified(p_user_id UUID, p_verified BOOLEAN, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_old BOOLEAN;
BEGIN
  PERFORM public.assert_admin_permission('players.write');
  PERFORM public.assert_reason(p_reason);
  SELECT is_verified INTO v_old FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Player not found'; END IF;
  PERFORM set_config('apex.admin_write', 'true', true);
  UPDATE public.profiles SET is_verified = p_verified, verified_at = CASE WHEN p_verified THEN NOW() END
   WHERE id = p_user_id;
  PERFORM public.admin_log('player.verify', 'profile', p_user_id::text, p_reason,
    jsonb_build_object('is_verified', v_old), jsonb_build_object('is_verified', p_verified));
  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_add_player_note(p_user_id UUID, p_note TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id UUID;
BEGIN
  PERFORM public.assert_admin_permission('players.write');
  INSERT INTO public.admin_player_notes (user_id, admin_id, admin_email, note)
  SELECT p_user_id, auth.uid(), a.email, trim(p_note) FROM public.admin_users a WHERE a.user_id = auth.uid()
  RETURNING id INTO v_id;
  PERFORM public.admin_log('player.note', 'profile', p_user_id::text, NULL, NULL, jsonb_build_object('note_id', v_id));
  RETURN jsonb_build_object('success', true, 'id', v_id);
END;
$$;

-- 8.4 Matchmaking
CREATE OR REPLACE FUNCTION public.admin_cancel_post(p_post_id UUID, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_post public.posts;
BEGIN
  PERFORM public.assert_admin_permission('matchmaking.write');
  PERFORM public.assert_reason(p_reason);
  SELECT * INTO v_post FROM public.posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Post not found'; END IF;
  IF v_post.status <> 'open' THEN RAISE EXCEPTION 'Only open posts can be cancelled (status: %)', v_post.status; END IF;
  UPDATE public.posts SET status = 'cancelled', updated_at = NOW() WHERE id = p_post_id;
  UPDATE public.requests SET status = 'cancelled', updated_at = NOW() WHERE post_id = p_post_id AND status = 'pending';
  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (v_post.user_id, 'account_notice', 'Game post removed',
          'An APEX moderator removed your game post. Reason: ' || p_reason, jsonb_build_object('post_id', p_post_id));
  PERFORM public.admin_log('post.cancel', 'post', p_post_id::text, p_reason,
    jsonb_build_object('status', v_post.status), jsonb_build_object('status', 'cancelled'));
  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_expire_posts()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_count INTEGER;
BEGIN
  PERFORM public.assert_admin_permission('matchmaking.write');
  v_count := public.expire_outdated_posts();
  PERFORM public.admin_log('post.expire_sweep', 'post', NULL, NULL, NULL, jsonb_build_object('expired', v_count));
  RETURN jsonb_build_object('success', true, 'expired', v_count);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_save_matching_settings(p_settings JSONB, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_old JSONB;
BEGIN
  PERFORM public.assert_admin_permission('matchmaking.write');
  PERFORM public.assert_reason(p_reason);
  SELECT to_jsonb(s) INTO v_old FROM public.matching_settings s WHERE id = 1 FOR UPDATE;
  UPDATE public.matching_settings SET
    skill_weight = (p_settings->>'skill_weight')::int,
    distance_weight = (p_settings->>'distance_weight')::int,
    schedule_weight = (p_settings->>'schedule_weight')::int,
    max_distance_km = (p_settings->>'max_distance_km')::int,
    rating_tolerance = (p_settings->>'rating_tolerance')::int,
    request_expiry_hours = (p_settings->>'request_expiry_hours')::int,
    max_pending_requests = (p_settings->>'max_pending_requests')::int,
    min_match_score = (p_settings->>'min_match_score')::int,
    updated_by = auth.uid(), updated_at = NOW()
  WHERE id = 1;
  PERFORM public.admin_log('matching.settings', 'matching_settings', '1', p_reason, v_old, p_settings);
  RETURN jsonb_build_object('success', true);
END;
$$;

-- 8.5 Matches: cancel, resolve. Confirmed results are never overwritten here.
CREATE OR REPLACE FUNCTION public.admin_cancel_match(p_match_id UUID, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_m public.matches;
BEGIN
  PERFORM public.assert_admin_permission('matches.write');
  PERFORM public.assert_reason(p_reason);
  SELECT * INTO v_m FROM public.matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Match not found'; END IF;
  IF v_m.status <> 'active' THEN RAISE EXCEPTION 'Only active matches can be cancelled (status: %)', v_m.status; END IF;

  INSERT INTO public.match_resolutions (match_id, action, original_status, original_result_status,
    original_reported_winner_id, original_reported_by_id, reason, admin_id)
  VALUES (p_match_id, 'cancel', v_m.status, v_m.result_status, v_m.reported_winner_id, v_m.reported_by_id, p_reason, auth.uid());

  UPDATE public.matches SET status = 'cancelled', updated_at = NOW() WHERE id = p_match_id;
  INSERT INTO public.notifications (user_id, type, title, body, data)
  SELECT u, 'match_cancelled', 'Match cancelled by APEX', 'Reason: ' || p_reason, jsonb_build_object('match_id', p_match_id)
    FROM unnest(ARRAY[v_m.player1_id, v_m.player2_id]) u;
  PERFORM public.admin_log('match.cancel', 'match', p_match_id::text, p_reason,
    jsonb_build_object('status', v_m.status, 'result_status', v_m.result_status), jsonb_build_object('status', 'cancelled'));
  RETURN jsonb_build_object('success', true);
END;
$$;

-- p_action = 'award' (p_winner_id required, Elo applied exactly like
-- rpc_confirm_match_result) or 'void' (no rating change, match cancelled).
CREATE OR REPLACE FUNCTION public.admin_resolve_match(p_match_id UUID, p_action TEXT, p_winner_id UUID, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_m public.matches; v_r1 INTEGER; v_r2 INTEGER; v_exp NUMERIC; v_s1 NUMERIC;
  v_d1 INTEGER; v_n1 INTEGER; v_n2 INTEGER; v_k CONSTANT INTEGER := 32;
BEGIN
  PERFORM public.assert_admin_permission('matches.write');
  PERFORM public.assert_reason(p_reason);
  SELECT * INTO v_m FROM public.matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Match not found'; END IF;
  IF v_m.status <> 'active' OR v_m.result_status = 'confirmed' THEN
    RAISE EXCEPTION 'Confirmed or closed matches cannot be re-resolved. Use a rating correction instead.';
  END IF;

  INSERT INTO public.match_resolutions (match_id, action, original_status, original_result_status,
    original_reported_winner_id, original_reported_by_id, awarded_winner_id, reason, admin_id)
  VALUES (p_match_id, p_action, v_m.status, v_m.result_status, v_m.reported_winner_id, v_m.reported_by_id,
    CASE WHEN p_action = 'award' THEN p_winner_id END, p_reason, auth.uid());

  IF p_action = 'void' THEN
    UPDATE public.matches SET status = 'cancelled', result_status = 'none', updated_at = NOW() WHERE id = p_match_id;
    PERFORM public.admin_log('match.void', 'match', p_match_id::text, p_reason,
      to_jsonb(v_m) - 'updated_at', jsonb_build_object('status', 'cancelled'));
    RETURN jsonb_build_object('success', true, 'action', 'void');
  END IF;

  IF p_action <> 'award' OR p_winner_id NOT IN (v_m.player1_id, v_m.player2_id) THEN
    RAISE EXCEPTION 'Award requires a winner who played in this match';
  END IF;

  SELECT COALESCE((sports_ratings->>v_m.sport)::int, 1000) INTO v_r1 FROM public.profiles WHERE id = v_m.player1_id FOR UPDATE;
  SELECT COALESCE((sports_ratings->>v_m.sport)::int, 1000) INTO v_r2 FROM public.profiles WHERE id = v_m.player2_id FOR UPDATE;
  v_exp := 1.0 / (1.0 + power(10.0, (v_r2 - v_r1)::numeric / 400.0));
  v_s1 := CASE WHEN p_winner_id = v_m.player1_id THEN 1.0 ELSE 0.0 END;
  v_d1 := round(v_k * (v_s1 - v_exp));
  IF v_d1 = 0 THEN v_d1 := CASE WHEN v_s1 = 1.0 THEN 1 ELSE -1 END; END IF;
  v_n1 := GREATEST(100, v_r1 + v_d1);
  v_n2 := GREATEST(100, v_r2 - v_d1);

  PERFORM set_config('apex.allow_rating_write', 'true', true);
  UPDATE public.profiles SET sports_ratings = jsonb_set(COALESCE(sports_ratings, '{}'::jsonb), ARRAY[v_m.sport], to_jsonb(v_n1)) WHERE id = v_m.player1_id;
  UPDATE public.profiles SET sports_ratings = jsonb_set(COALESCE(sports_ratings, '{}'::jsonb), ARRAY[v_m.sport], to_jsonb(v_n2)) WHERE id = v_m.player2_id;

  UPDATE public.matches SET status = 'completed', result_status = 'confirmed', reported_winner_id = p_winner_id,
    confirmed_by_id = NULL, player1_rating_before = v_r1, player1_rating_after = v_n1,
    player2_rating_before = v_r2, player2_rating_after = v_n2, rating_delta = abs(v_d1),
    completed_at = NOW(), updated_at = NOW()
  WHERE id = p_match_id;

  INSERT INTO public.rating_history (match_id, user_id, sport, rating_before, rating_after, delta, source)
  VALUES (p_match_id, v_m.player1_id, v_m.sport, v_r1, v_n1, v_n1 - v_r1, 'admin_resolution'),
         (p_match_id, v_m.player2_id, v_m.sport, v_r2, v_n2, v_n2 - v_r2, 'admin_resolution');

  INSERT INTO public.notifications (user_id, type, title, body, data)
  SELECT u, 'result_confirmed', 'Result decided by APEX', 'An APEX admin resolved this match. Reason: ' || p_reason,
         jsonb_build_object('match_id', p_match_id)
    FROM unnest(ARRAY[v_m.player1_id, v_m.player2_id]) u;

  PERFORM public.admin_log('match.award', 'match', p_match_id::text, p_reason,
    jsonb_build_object('result_status', v_m.result_status, 'reported_winner_id', v_m.reported_winner_id),
    jsonb_build_object('winner_id', p_winner_id, 'p1', jsonb_build_array(v_r1, v_n1), 'p2', jsonb_build_array(v_r2, v_n2)));
  RETURN jsonb_build_object('success', true, 'action', 'award', 'delta', abs(v_d1));
END;
$$;

-- Chat metadata only (count + last activity). Never message content.
CREATE OR REPLACE FUNCTION public.admin_match_chat_meta(p_match_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v JSONB;
BEGIN
  PERFORM public.assert_admin_permission('matches.read');
  SELECT jsonb_build_object('message_count', count(*), 'last_message_at', max(created_at)) INTO v
    FROM public.messages WHERE match_id = p_match_id;
  RETURN v;
END;
$$;

-- 8.6 Rating corrections: request -> approve by a DIFFERENT admin (four-eyes)
CREATE OR REPLACE FUNCTION public.admin_request_rating_correction(p_user_id UUID, p_sport TEXT, p_new_rating INTEGER, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_cur INTEGER; v_id UUID;
BEGIN
  PERFORM public.assert_admin_permission('ratings.request');
  PERFORM public.assert_reason(p_reason);
  SELECT COALESCE((sports_ratings->>p_sport)::int, 1000) INTO v_cur FROM public.profiles WHERE id = p_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Player not found'; END IF;
  IF v_cur = p_new_rating THEN RAISE EXCEPTION 'New rating equals the current rating'; END IF;
  INSERT INTO public.rating_corrections (user_id, sport, current_rating, requested_rating, reason, requested_by)
  VALUES (p_user_id, p_sport, v_cur, p_new_rating, p_reason, auth.uid()) RETURNING id INTO v_id;
  PERFORM public.admin_log('rating.correction_requested', 'profile', p_user_id::text, p_reason,
    jsonb_build_object('sport', p_sport, 'rating', v_cur), jsonb_build_object('sport', p_sport, 'rating', p_new_rating, 'correction_id', v_id));
  RETURN jsonb_build_object('success', true, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_decide_rating_correction(p_id UUID, p_approve BOOLEAN, p_note TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_c public.rating_corrections; v_cur INTEGER;
BEGIN
  PERFORM public.assert_admin_permission('ratings.approve');
  PERFORM public.assert_reason(p_note);
  SELECT * INTO v_c FROM public.rating_corrections WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Correction not found'; END IF;
  IF v_c.status <> 'pending' THEN RAISE EXCEPTION 'Correction already %', v_c.status; END IF;
  IF v_c.requested_by = auth.uid() THEN RAISE EXCEPTION 'A different admin must approve this correction'; END IF;

  IF p_approve THEN
    SELECT COALESCE((sports_ratings->>v_c.sport)::int, 1000) INTO v_cur FROM public.profiles WHERE id = v_c.user_id FOR UPDATE;
    IF v_cur <> v_c.current_rating THEN
      RAISE EXCEPTION 'Rating changed since the request (% -> %). Reject and file a new correction.', v_c.current_rating, v_cur;
    END IF;
    PERFORM set_config('apex.allow_rating_write', 'true', true);
    UPDATE public.profiles SET sports_ratings = jsonb_set(COALESCE(sports_ratings, '{}'::jsonb), ARRAY[v_c.sport], to_jsonb(v_c.requested_rating))
     WHERE id = v_c.user_id;
    INSERT INTO public.rating_history (match_id, user_id, sport, rating_before, rating_after, delta, source, correction_id)
    VALUES (NULL, v_c.user_id, v_c.sport, v_cur, v_c.requested_rating, v_c.requested_rating - v_cur, 'admin_correction', p_id);
  END IF;

  UPDATE public.rating_corrections SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
    decided_by = auth.uid(), decision_note = p_note, decided_at = NOW() WHERE id = p_id;
  PERFORM public.admin_log(CASE WHEN p_approve THEN 'rating.correction_approved' ELSE 'rating.correction_rejected' END,
    'profile', v_c.user_id::text, p_note,
    jsonb_build_object('sport', v_c.sport, 'rating', v_c.current_rating),
    jsonb_build_object('sport', v_c.sport, 'rating', CASE WHEN p_approve THEN v_c.requested_rating ELSE v_c.current_rating END));
  RETURN jsonb_build_object('success', true);
END;
$$;

-- 8.7 Safety cases
CREATE OR REPLACE FUNCTION public.admin_update_report(p_id UUID, p_patch JSONB, p_note TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_r public.reports; v_status TEXT; v_closing BOOLEAN;
BEGIN
  PERFORM public.assert_admin_permission('safety.write');
  SELECT * INTO v_r FROM public.reports WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Report not found'; END IF;
  v_status := COALESCE(p_patch->>'status', v_r.status);
  v_closing := v_status IN ('resolved', 'dismissed') AND v_r.status NOT IN ('resolved', 'dismissed');
  IF v_closing THEN PERFORM public.assert_reason(p_note); END IF;

  UPDATE public.reports SET
    status = v_status,
    priority = COALESCE(p_patch->>'priority', priority),
    assigned_to = CASE WHEN p_patch ? 'assigned_to' THEN NULLIF(p_patch->>'assigned_to', '')::uuid ELSE assigned_to END,
    resolution = CASE WHEN v_closing THEN p_note ELSE resolution END,
    resolved_by = CASE WHEN v_closing THEN auth.uid() ELSE resolved_by END,
    resolved_at = CASE WHEN v_closing THEN NOW() WHEN v_status IN ('open', 'investigating') THEN NULL ELSE resolved_at END,
    updated_at = NOW()
  WHERE id = p_id;

  IF p_note IS NOT NULL AND length(trim(p_note)) > 0 THEN
    INSERT INTO public.report_notes (report_id, admin_id, admin_email, note)
    SELECT p_id, auth.uid(), a.email, trim(p_note) FROM public.admin_users a WHERE a.user_id = auth.uid();
  END IF;
  PERFORM public.admin_log('report.update', 'report', p_id::text, p_note,
    jsonb_build_object('status', v_r.status, 'priority', v_r.priority, 'assigned_to', v_r.assigned_to), p_patch);
  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_warn_player(p_user_id UUID, p_message TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.assert_admin_permission('safety.write');
  PERFORM public.assert_reason(p_message);
  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (p_user_id, 'account_notice', 'Warning from APEX Safety', p_message, '{}'::jsonb);
  PERFORM public.admin_log('player.warn', 'profile', p_user_id::text, p_message);
  RETURN jsonb_build_object('success', true);
END;
$$;

-- 8.8 Turfs & bookings
CREATE OR REPLACE FUNCTION public.admin_upsert_turf(p_turf JSONB, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_old JSONB; v_id TEXT := p_turf->>'id';
BEGIN
  PERFORM public.assert_admin_permission('turfs.write');
  PERFORM public.assert_reason(p_reason);
  IF v_id IS NULL OR v_id !~ '^[a-z0-9-]{3,60}$' THEN RAISE EXCEPTION 'Venue id must be 3-60 chars: a-z, 0-9, -'; END IF;
  SELECT to_jsonb(t) INTO v_old FROM public.turfs t WHERE id = v_id;
  INSERT INTO public.turfs (id, name, area, sports, price_per_hour, courts, surface, amenities, open_hour, close_hour, is_active)
  VALUES (v_id, p_turf->>'name', p_turf->>'area',
    ARRAY(SELECT jsonb_array_elements_text(p_turf->'sports')),
    (p_turf->>'price_per_hour')::int, (p_turf->>'courts')::int, p_turf->>'surface',
    ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_turf->'amenities', '[]'::jsonb))),
    COALESCE((p_turf->>'open_hour')::int, 6), COALESCE((p_turf->>'close_hour')::int, 22),
    COALESCE((p_turf->>'is_active')::boolean, TRUE))
  ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, area = EXCLUDED.area, sports = EXCLUDED.sports,
    price_per_hour = EXCLUDED.price_per_hour, courts = EXCLUDED.courts, surface = EXCLUDED.surface,
    amenities = EXCLUDED.amenities, open_hour = EXCLUDED.open_hour, close_hour = EXCLUDED.close_hour,
    is_active = EXCLUDED.is_active;
  PERFORM public.admin_log(CASE WHEN v_old IS NULL THEN 'turf.create' ELSE 'turf.update' END, 'turf', v_id, p_reason, v_old, p_turf);
  RETURN jsonb_build_object('success', true, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_cancel_booking(p_booking_id UUID, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_b public.turf_bookings;
BEGIN
  PERFORM public.assert_admin_permission('bookings.write');
  PERFORM public.assert_reason(p_reason);
  SELECT * INTO v_b FROM public.turf_bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found'; END IF;
  IF v_b.status <> 'confirmed' THEN RAISE EXCEPTION 'Booking already %', v_b.status; END IF;
  UPDATE public.turf_bookings SET status = 'cancelled', cancelled_at = NOW() WHERE id = p_booking_id;
  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (v_b.user_id, 'booking_cancelled', 'Booking cancelled', 'Booking ' || v_b.code || ' was cancelled by APEX. Reason: ' || p_reason,
          jsonb_build_object('booking_id', p_booking_id));
  PERFORM public.admin_log('booking.cancel', 'booking', p_booking_id::text, p_reason,
    jsonb_build_object('status', v_b.status), jsonb_build_object('status', 'cancelled'));
  RETURN jsonb_build_object('success', true);
END;
$$;

-- 8.9 Announcements (in-app notifications). Targets: all, sport, explicit ids.
CREATE OR REPLACE FUNCTION public.admin_broadcast(p_title TEXT, p_body TEXT, p_sport TEXT, p_user_ids UUID[])
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_count INTEGER;
BEGIN
  PERFORM public.assert_admin_permission('comms.send');
  IF length(trim(coalesce(p_title, ''))) < 3 OR length(trim(coalesce(p_body, ''))) < 3 THEN
    RAISE EXCEPTION 'Title and message are required';
  END IF;
  INSERT INTO public.notifications (user_id, type, title, body, data)
  SELECT p.id, 'announcement', left(p_title, 120), left(p_body, 1000), jsonb_build_object('source', 'admin')
    FROM public.profiles p
   WHERE p.account_status = 'active'
     AND NOT EXISTS (SELECT 1 FROM public.admin_users au WHERE au.user_id = p.id)
     AND (p_user_ids IS NULL OR p.id = ANY (p_user_ids))
     AND (p_sport IS NULL OR EXISTS (SELECT 1 FROM jsonb_array_elements(p.sports_experience) e WHERE e->>'sport' = p_sport));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM public.admin_log('comms.broadcast', 'notification', NULL, NULL, NULL,
    jsonb_build_object('title', p_title, 'sport', p_sport, 'recipients', v_count));
  RETURN jsonb_build_object('success', true, 'recipients', v_count);
END;
$$;

-- 8.10 Admin team management (Super Admin only)
CREATE OR REPLACE FUNCTION public.admin_upsert_admin(p_email TEXT, p_role TEXT, p_active BOOLEAN, p_full_name TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth AS $$
DECLARE v_uid UUID; v_old JSONB;
BEGIN
  PERFORM public.assert_admin_permission('admins.manage');
  SELECT id INTO v_uid FROM auth.users WHERE lower(email) = lower(trim(p_email));
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No auth user with that email. Invite them in Supabase Auth first.'; END IF;
  IF v_uid = auth.uid() THEN RAISE EXCEPTION 'You cannot change your own admin role or status'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.admin_roles WHERE id = p_role) THEN RAISE EXCEPTION 'Unknown role %', p_role; END IF;
  SELECT to_jsonb(a) INTO v_old FROM public.admin_users a WHERE user_id = v_uid;
  INSERT INTO public.admin_users (user_id, email, full_name, role_id, is_active, created_by)
  VALUES (v_uid, lower(trim(p_email)), p_full_name, p_role, p_active, auth.uid())
  ON CONFLICT (user_id) DO UPDATE SET role_id = EXCLUDED.role_id, is_active = EXCLUDED.is_active,
    full_name = COALESCE(EXCLUDED.full_name, public.admin_users.full_name);
  PERFORM public.admin_log(CASE WHEN v_old IS NULL THEN 'admin.create' ELSE 'admin.update' END, 'admin', v_uid::text, NULL,
    v_old, jsonb_build_object('role_id', p_role, 'is_active', p_active));
  RETURN jsonb_build_object('success', true);
END;
$$;

-- Only signed-in users can even attempt admin RPCs (each still checks permission)
DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'admin_whoami()', 'admin_record_login()', 'admin_list_profiles(integer)',
    'admin_set_player_status(uuid,text,text)', 'admin_set_player_verified(uuid,boolean,text)',
    'admin_add_player_note(uuid,text)', 'admin_cancel_post(uuid,text)', 'admin_expire_posts()',
    'admin_save_matching_settings(jsonb,text)', 'admin_cancel_match(uuid,text)',
    'admin_resolve_match(uuid,text,uuid,text)', 'admin_match_chat_meta(uuid)',
    'admin_request_rating_correction(uuid,text,integer,text)', 'admin_decide_rating_correction(uuid,boolean,text)',
    'admin_update_report(uuid,jsonb,text)', 'admin_warn_player(uuid,text)', 'admin_upsert_turf(jsonb,text)',
    'admin_cancel_booking(uuid,text)', 'admin_broadcast(text,text,text,uuid[])', 'admin_upsert_admin(text,text,boolean,text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f);
  END LOOP;
END $$;
