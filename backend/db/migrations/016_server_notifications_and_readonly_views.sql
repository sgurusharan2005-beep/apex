-- ============================================================================
-- 016: cross-device notifications created by the database, read-only views
-- Ports main's supabase/migrations:
--   20261202061114_notify_poster_on_request
--   20261202063116_cross_device_sync
--   20261202063658_read_only_public_views
--   20261202085505_storage_image_buckets (buckets themselves are in 015)
--
-- 1. Views are read-only for API roles. Migration 000 grants SELECT, INSERT,
--    UPDATE and DELETE on every new public relation to anon/authenticated (the
--    Supabase default). The public views run with their owner's rights, so a
--    write through public_profiles could rewrite any player's name or rating,
--    bypassing RLS on profiles.
-- 2. Notifications for the OTHER player are written by the database, on the
--    event itself, so they reach every device even if the acting app closes
--    mid-way, and nobody can forge them. The player app no longer sends these
--    types through rpc_notify (js/services/notifications.js, DB_GENERATED).
--    Already written inside RPCs, and so not repeated here:
--      request_accepted, request_declined (others on the post): rpc_accept_match_request
--      result_confirmed: rpc_confirm_match_result
--      match_cancelled by an admin: admin_cancel_match; by account deletion:
--        apex_delete_my_account (sets apex.skip_match_notify, below)
--      booking_*: fn_notify_turf_booking
-- 3. Players can delete their own avatar files.
-- ============================================================================

-- ---------------------------------------------------------------- 1. read-only views
DO $$
DECLARE
  v RECORD;
BEGIN
  FOR v IN
    SELECT c.relname FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('v', 'm')
  LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', v.relname);
    EXECUTE format('GRANT SELECT ON public.%I TO anon, authenticated', v.relname);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- 2a. new request -> poster
CREATE OR REPLACE FUNCTION public.trg_requests_notify_poster()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_name TEXT;
BEGIN
  IF NEW.status <> 'pending' OR NEW.poster_id = NEW.requester_id THEN
    RETURN NEW;
  END IF;
  SELECT COALESCE(NULLIF(full_name, ''), 'A player') INTO v_name
    FROM public.profiles WHERE id = NEW.requester_id;
  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (NEW.poster_id, 'new_request', 'New Match Request!',
          COALESCE(v_name, 'A player') || ' wants to play 1v1 ' || COALESCE(NEW.sport, '') || '!',
          jsonb_build_object('request_id', NEW.id, 'post_id', NEW.post_id, 'requester_id', NEW.requester_id));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.trg_requests_notify_poster() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_requests_notify_poster ON public.requests;
CREATE TRIGGER trg_requests_notify_poster
AFTER INSERT ON public.requests
FOR EACH ROW EXECUTE FUNCTION public.trg_requests_notify_poster();

-- ---------------------------------------------------------------- 2b. request declined -> requester
CREATE OR REPLACE FUNCTION public.trg_requests_notify_status()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.status = 'pending' AND NEW.status = 'declined'
     -- Accepting one request declines the others on that post; rpc_accept_match_request
     -- notifies those requesters itself ("the spot was taken").
     AND NOT EXISTS (SELECT 1 FROM public.requests r
                      WHERE r.post_id = NEW.post_id AND r.id <> NEW.id AND r.status = 'accepted') THEN
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (NEW.requester_id, 'request_declined', 'Match Request Declined',
            'Your request for ' || COALESCE(NEW.sport, 'the match') || ' could not be accepted this time.',
            jsonb_build_object('request_id', NEW.id, 'post_id', NEW.post_id));
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.trg_requests_notify_status() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_requests_notify_status ON public.requests;
CREATE TRIGGER trg_requests_notify_status
AFTER UPDATE OF status ON public.requests
FOR EACH ROW EXECUTE FUNCTION public.trg_requests_notify_status();

-- ---------------------------------------------------------------- 2c. match changed by one player -> the other
CREATE OR REPLACE FUNCTION public.trg_matches_notify_opponent()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_actor UUID := auth.uid();
  v_other UUID;
  v_sport TEXT := COALESCE(NEW.sport, 'match');
BEGIN
  -- Only player-driven changes; admins and RPCs that notify themselves are skipped
  IF v_actor IS NULL OR v_actor NOT IN (NEW.player1_id, NEW.player2_id)
     OR current_setting('apex.skip_match_notify', true) = 'on' THEN
    RETURN NEW;
  END IF;
  v_other := CASE WHEN v_actor = NEW.player1_id THEN NEW.player2_id ELSE NEW.player1_id END;

  IF OLD.status = 'active' AND NEW.status = 'cancelled' THEN
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (v_other, 'match_cancelled', 'Match cancelled',
            'Your ' || v_sport || ' match was cancelled by your opponent.',
            jsonb_build_object('match_id', NEW.id));
    RETURN NEW;
  END IF;

  IF OLD.result_status IS DISTINCT FROM 'pending_confirmation' AND NEW.result_status = 'pending_confirmation' THEN
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (v_other, 'result_reported', 'Confirm match result',
            'Your opponent reported the match result. Please confirm it in chat.',
            jsonb_build_object('match_id', NEW.id));
    RETURN NEW;
  END IF;

  IF OLD.result_status = 'pending_confirmation' AND NEW.result_status IN ('none', 'disputed')
     AND OLD.reported_by_id IS NOT NULL AND OLD.reported_by_id <> v_actor THEN
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (OLD.reported_by_id, 'result_disputed', 'Result disputed',
            'Your opponent disagreed with the reported result. Sort it out in chat and report again.',
            jsonb_build_object('match_id', NEW.id));
    RETURN NEW;
  END IF;

  IF NEW.status = 'active' AND (NEW.venue IS DISTINCT FROM OLD.venue
                                OR NEW.scheduled_date IS DISTINCT FROM OLD.scheduled_date
                                OR NEW.time_slot IS DISTINCT FROM OLD.time_slot) THEN
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (v_other, 'match_updated', 'Match details updated',
            'Your opponent updated the ' || v_sport || ' match: ' ||
            COALESCE(NEW.venue, 'venue TBD') || ', ' ||
            COALESCE(NEW.scheduled_date::text, 'date TBD') || ' ' || COALESCE(NEW.time_slot, ''),
            jsonb_build_object('match_id', NEW.id));
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.trg_matches_notify_opponent() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_matches_notify_opponent ON public.matches;
CREATE TRIGGER trg_matches_notify_opponent
AFTER UPDATE ON public.matches
FOR EACH ROW EXECUTE FUNCTION public.trg_matches_notify_opponent();

-- Account deletion tells the opponent why ("deleted their account"); the generic
-- "cancelled by your opponent" from the trigger above would be a second notice.
-- Same body as 012, plus the apex.skip_match_notify flag (transaction-local).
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

  PERFORM set_config('apex.skip_match_notify', 'on', true);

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

  PERFORM set_config('apex.skip_match_notify', 'off', true);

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

-- ---------------------------------------------------------------- 3. avatars: owner may delete
DROP POLICY IF EXISTS "Owner delete avatar" ON storage.objects;
CREATE POLICY "Owner delete avatar"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'avatars' AND (storage.foldername(name))[1] = auth.uid()::text);
