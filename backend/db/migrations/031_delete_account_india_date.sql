-- 031: Deleting an account cancels today's court bookings by India time.
--
-- apex_delete_my_account (last defined in 016) picked "upcoming" bookings with CURRENT_DATE,
-- which is the server's date (UTC). From 00:00 to 05:30 IST that is still yesterday, so a
-- booking for yesterday stayed confirmed while one for today could be cancelled one day late.
-- Everything else in the schema uses apex_today() (Asia/Kolkata) since 018/030.
-- Same body as before, only that comparison changes. CREATE OR REPLACE keeps the grants.

CREATE OR REPLACE FUNCTION public.apex_delete_my_account(p_confirm text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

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

   WHERE user_id = v_uid AND status <> 'cancelled' AND booking_date >= public.apex_today();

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

$function$;
