-- ============================================================================
-- 012 · Real account deletion + scheduled maintenance
-- ----------------------------------------------------------------------------
-- 1. ACCOUNT DELETION (privacy + app-store requirement)
--    Before this, "Delete account" in live mode wrote a non-existent column
--    (profiles.is_deleted); the error was swallowed, so nothing was deleted.
--    apex_delete_my_account() now does, in one transaction (it is called only
--    via POST /v1/account/delete, which also deletes the files; without an
--    rpc_ prefix the generic /v1/rpc route can't reach it):
--      * cancels the player's open posts, pending requests (both directions),
--        active matches (opponent is notified) and upcoming turf bookings
--      * anonymises the profile (name, phone, age, photo, sports) and marks it deleted
--      * frees the phone number / email on auth.users so the person can sign up
--        again as a NEW account, and marks the identity deleted
--      * revokes every session (apex_auth.sessions)
--      * removes their avatar metadata and returns the object names, so the API
--        deletes the bytes from the storage driver (S3 / GCS / disk)
--    Match history, ratings already exchanged and safety reports are kept but
--    point at an anonymous profile, so opponents' records stay consistent.
--
-- 2. MAINTENANCE: public.apex_run_maintenance(), run by the API's job runner
--    (advisory-locked: one instance at a time) or by `npm run jobs` from a cloud
--    scheduler. Not callable through the API (no rpc_/admin_ prefix, no grant).
--      * expire open posts whose date has passed
--      * expire pending requests older than matching_settings.request_expiry_hours
--      * purge used/expired OTP challenges and dead sessions
--    Every step is idempotent.
-- ============================================================================

-- ---------------------------------------------------------------- columns
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_profiles_deleted ON public.profiles (deleted_at) WHERE deleted_at IS NOT NULL;

-- Requests can now expire (the admin's request_expiry_hours rule)
ALTER TABLE public.requests DROP CONSTRAINT IF EXISTS requests_status_check;
ALTER TABLE public.requests ADD CONSTRAINT requests_status_check
  CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'expired'));

-- A deleted player can never be made active again by an admin by mistake
CREATE OR REPLACE FUNCTION public.trg_profiles_deleted_is_final()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN
    RAISE EXCEPTION 'A deleted account cannot be restored';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_profiles_deleted_is_final ON public.profiles;
CREATE TRIGGER trg_profiles_deleted_is_final BEFORE UPDATE OF deleted_at ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.trg_profiles_deleted_is_final();

-- Deleted players can't post, request or book (same gate as suspended/banned)
CREATE OR REPLACE FUNCTION public.trg_block_inactive_accounts()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID;
BEGIN
  IF TG_TABLE_NAME IN ('posts', 'turf_bookings') THEN
    v_uid := NEW.user_id;
  ELSE
    v_uid := NEW.requester_id;
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = v_uid AND (account_status <> 'active' OR deleted_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'Your account is restricted. Contact APEX support.';
  END IF;
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------- account deletion
CREATE OR REPLACE FUNCTION public.apex_delete_my_account(p_confirm TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_m RECORD;
  v_objects TEXT[];
  v_counts JSONB;
  v_posts INT;
  v_requests INT;
  v_matches INT := 0;
  v_bookings INT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501';
  END IF;
  IF p_confirm IS DISTINCT FROM 'DELETE' THEN
    RAISE EXCEPTION 'Type DELETE to confirm account deletion';
  END IF;
  IF EXISTS (SELECT 1 FROM public.admin_users WHERE user_id = v_uid) THEN
    RAISE EXCEPTION 'Admin accounts are deactivated by a Super Admin, not deleted from the app';
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = v_uid AND deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'This account is already deleted';
  END IF;

  -- Activity: close everything that involves other people, and tell them
  UPDATE public.posts SET status = 'cancelled', updated_at = NOW() WHERE user_id = v_uid AND status = 'open';
  GET DIAGNOSTICS v_posts = ROW_COUNT;
  UPDATE public.requests SET status = 'cancelled', updated_at = NOW()
   WHERE status = 'pending' AND (requester_id = v_uid OR poster_id = v_uid);
  GET DIAGNOSTICS v_requests = ROW_COUNT;
  FOR v_m IN
    SELECT id, CASE WHEN player1_id = v_uid THEN player2_id ELSE player1_id END AS other
      FROM public.matches WHERE status = 'active' AND v_uid IN (player1_id, player2_id)
  LOOP
    UPDATE public.matches SET status = 'cancelled', updated_at = NOW() WHERE id = v_m.id;
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (v_m.other, 'match_cancelled', 'Match cancelled',
            'Your opponent deleted their APEX account, so this match was cancelled.',
            jsonb_build_object('match_id', v_m.id));
    v_matches := v_matches + 1;
  END LOOP;
  UPDATE public.turf_bookings SET status = 'cancelled', cancelled_at = NOW()
   WHERE user_id = v_uid AND status <> 'cancelled' AND booking_date >= CURRENT_DATE;
  GET DIAGNOSTICS v_bookings = ROW_COUNT;

  -- Personal data
  DELETE FROM public.notifications WHERE user_id = v_uid;
  DELETE FROM public.blocked_users WHERE user_id = v_uid OR blocked_user_id = v_uid;
  PERFORM set_config('apex.admin_write', 'true', true);      -- allow the protected columns below
  PERFORM set_config('apex.allow_rating_write', 'true', true);
  UPDATE public.profiles
     SET full_name = 'Deleted player', phone = NULL, age = NULL, photo_url = NULL,
         sports_experience = '[]'::jsonb, completion_percentage = 0,
         deleted_at = NOW(), status_reason = 'Deleted by the player', updated_at = NOW()
   WHERE id = v_uid;

  -- Files: drop the metadata here, the API deletes the bytes from the storage driver
  SELECT coalesce(array_agg(bucket_id || '/' || name), '{}') INTO v_objects
    FROM storage.objects WHERE owner = v_uid OR (bucket_id = 'avatars' AND name LIKE v_uid::text || '/%');
  DELETE FROM storage.objects WHERE owner = v_uid OR (bucket_id = 'avatars' AND name LIKE v_uid::text || '/%');

  -- Identity: free the phone/email for a future NEW account; end every session
  UPDATE auth.users
     SET phone = NULL, email = NULL, encrypted_password = NULL,
         raw_user_meta_data = '{}'::jsonb, deleted_at = NOW(), updated_at = NOW()
   WHERE id = v_uid;
  IF to_regclass('apex_auth.sessions') IS NOT NULL THEN
    EXECUTE 'UPDATE apex_auth.sessions SET revoked_at = NOW(), revoked_reason = ''account_deleted'' WHERE user_id = $1 AND revoked_at IS NULL'
      USING v_uid;
  END IF;

  v_counts := jsonb_build_object('posts', v_posts, 'requests', v_requests, 'matches', v_matches, 'bookings', v_bookings);
  RETURN jsonb_build_object('deleted', true, 'cancelled', v_counts, 'storage_objects', to_jsonb(v_objects));
END;
$$;

REVOKE ALL ON FUNCTION public.apex_delete_my_account(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apex_delete_my_account(TEXT) TO authenticated;

-- Admins see deleted players as such (the list RPC already returns profiles columns)
COMMENT ON COLUMN public.profiles.deleted_at IS 'Set by apex_delete_my_account; the row is anonymised and kept for match history';

-- ---------------------------------------------------------------- maintenance
CREATE OR REPLACE FUNCTION public.apex_run_maintenance()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_posts INT;
  v_requests INT := 0;
  v_otps INT := 0;
  v_sessions INT := 0;
  v_hours INT;
BEGIN
  -- 1. Open posts whose date has passed
  v_posts := public.expire_outdated_posts();

  -- 2. Pending requests older than the admin's expiry window (and requests on posts that are no longer open)
  SELECT request_expiry_hours INTO v_hours FROM public.matching_settings WHERE id = 1;
  UPDATE public.requests r SET status = 'expired', updated_at = NOW()
   WHERE r.status = 'pending'
     AND (r.created_at < NOW() - make_interval(hours => coalesce(v_hours, 48))
          OR NOT EXISTS (SELECT 1 FROM public.posts p WHERE p.id = r.post_id AND p.status = 'open'));
  GET DIAGNOSTICS v_requests = ROW_COUNT;

  -- 3. Auth housekeeping (backend-owned tables)
  IF to_regclass('apex_auth.otp_challenges') IS NOT NULL THEN
    EXECUTE 'DELETE FROM apex_auth.otp_challenges WHERE expires_at < NOW() - interval ''1 day''';
    GET DIAGNOSTICS v_otps = ROW_COUNT;
    EXECUTE 'DELETE FROM apex_auth.sessions WHERE expires_at < NOW() - interval ''7 days'' OR revoked_at < NOW() - interval ''30 days''';
    GET DIAGNOSTICS v_sessions = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object('posts_expired', v_posts, 'requests_expired', v_requests,
                            'otps_purged', v_otps, 'sessions_purged', v_sessions, 'ran_at', NOW());
END;
$$;
REVOKE ALL ON FUNCTION public.apex_run_maintenance() FROM PUBLIC, anon, authenticated;
