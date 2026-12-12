-- ============================================================================
-- 019: Disputed results go to admin review; Super Admins can add/subtract Elo;
--      players and partners can delete their own notifications.
-- Ported from main: supabase/migrations/20261207085635_notifications_delete_own.sql
-- and 20261211000000_disputes_and_elo_adjust.sql, applied on top of the
-- backend's own definitions (018 match RPCs, 016 notify trigger, 006 admin).
--
--  - rpc_dispute_match_result keeps the claim and sets result_status='disputed'
--    (was: reset to 'none'); a disputed match can't be re-reported or cancelled,
--    and blocking the opponent no longer cancels it.
--  - admin_resolve_match: a disputed result moves ratings by at most 16 points.
--  - admin_adjust_rating (new, permission 'ratings.adjust'; Super Admin via '*').
-- ============================================================================

-- Players and partners can delete their own notifications from the inbox
DROP POLICY IF EXISTS "Users can delete own notifications" ON public.notifications;
CREATE POLICY "Users can delete own notifications"
  ON public.notifications FOR DELETE TO authenticated
  USING (auth.uid() = user_id);
GRANT DELETE ON public.notifications TO authenticated;


-- Opponent disputes: keep the claim and mark it for review (no rating change)
CREATE OR REPLACE FUNCTION public.rpc_dispute_match_result(p_match_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_match public.matches := public.apex_lock_my_match(p_match_id);
BEGIN
  IF v_match.status <> 'active' OR v_match.result_status <> 'pending_confirmation' THEN
    RAISE EXCEPTION 'There is no pending result to dispute.' USING ERRCODE = 'P0001';
  END IF;
  IF v_match.reported_by_id = v_uid THEN
    RAISE EXCEPTION 'You reported this result. Wait for your opponent to respond.' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.matches SET result_status = 'disputed', updated_at = now()
   WHERE id = v_match.id RETURNING * INTO v_match;
  RETURN to_jsonb(v_match);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_report_match_result(p_match_id uuid, p_winner_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_match public.matches := public.apex_lock_my_match(p_match_id);
BEGIN
  IF v_match.status <> 'active' THEN
    RAISE EXCEPTION 'This match is % and its result cannot be reported.', v_match.status USING ERRCODE = 'P0001';
  END IF;
  IF v_match.result_status = 'disputed' THEN
    RAISE EXCEPTION 'This result is under review by APEX.' USING ERRCODE = 'P0001';
  END IF;
  IF p_winner_id IS NULL OR p_winner_id NOT IN (v_match.player1_id, v_match.player2_id) THEN
    RAISE EXCEPTION 'The winner must be one of the two players.' USING ERRCODE = 'P0001';
  END IF;
  IF v_match.result_status = 'pending_confirmation' AND v_match.reported_by_id <> v_uid THEN
    RAISE EXCEPTION 'Your opponent already reported a result. Please confirm or dispute it.' USING ERRCODE = 'P0001';
  END IF;
  IF v_match.result_status = 'confirmed' THEN
    RAISE EXCEPTION 'This match result is already confirmed.' USING ERRCODE = 'P0001';
  END IF;
  IF v_match.scheduled_date IS NOT NULL AND v_match.scheduled_date > public.apex_today() THEN
    RAISE EXCEPTION 'You can report the result on or after the match date.' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.matches
     SET reported_winner_id = p_winner_id, reported_by_id = v_uid,
         result_status = 'pending_confirmation', updated_at = now()
   WHERE id = v_match.id RETURNING * INTO v_match;
  RETURN to_jsonb(v_match);
END;
$$;

-- A player cannot escape a dispute by cancelling or blocking
CREATE OR REPLACE FUNCTION public.rpc_cancel_match(p_match_id uuid, p_reason text DEFAULT NULL::text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_match public.matches := public.apex_lock_my_match(p_match_id);
BEGIN
  IF v_match.status <> 'active' THEN
    RAISE EXCEPTION 'Only active matches can be cancelled (this one is %).', v_match.status USING ERRCODE = 'P0001';
  END IF;
  IF v_match.result_status = 'disputed' THEN
    RAISE EXCEPTION 'This result is under review by APEX and cannot be cancelled.' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.matches SET status = 'cancelled', updated_at = now()
   WHERE id = v_match.id RETURNING * INTO v_match;
  RETURN to_jsonb(v_match);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_block_user(p_target_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_caller UUID := auth.uid();
BEGIN
  IF v_caller = p_target_id THEN
    RAISE EXCEPTION 'Cannot block yourself';
  END IF;

  INSERT INTO public.blocked_users (user_id, blocked_user_id)
  VALUES (v_caller, p_target_id)
  ON CONFLICT DO NOTHING;

  UPDATE public.matches
  SET status = 'cancelled', updated_at = NOW()
  WHERE status = 'active' AND result_status <> 'disputed'
    AND ((player1_id = v_caller AND player2_id = p_target_id) OR
         (player1_id = p_target_id AND player2_id = v_caller));

  UPDATE public.requests
  SET status = 'cancelled', updated_at = NOW()
  WHERE status = 'pending'
    AND ((requester_id = v_caller AND poster_id = p_target_id) OR
         (requester_id = p_target_id AND poster_id = v_caller));

  RETURN jsonb_build_object('success', true, 'blocked_id', p_target_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_matches_notify_opponent()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_actor UUID := auth.uid();
  v_other UUID;
  v_sport TEXT := COALESCE(NEW.sport, 'match');
BEGIN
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
            'Your opponent disagreed. APEX will review it; ratings stay unchanged until then.',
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

-- Admin decision. Disputed results move at most 16 points:
--   delta = min(16, max(1, round(32 * (1 - expected score of the winner))))
CREATE OR REPLACE FUNCTION public.admin_resolve_match(p_match_id uuid, p_action text, p_winner_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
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
  IF v_m.result_status = 'disputed' THEN
    v_d1 := LEAST(16, GREATEST(-16, v_d1));
  END IF;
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

-- New: immediate add/subtract by a Super Admin ('ratings.adjust' is covered by '*')
CREATE OR REPLACE FUNCTION public.admin_adjust_rating(p_user_id uuid, p_sport text, p_delta integer, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_cur INTEGER; v_new INTEGER;
BEGIN
  PERFORM public.assert_admin_permission('ratings.adjust');
  PERFORM public.assert_reason(p_reason);
  IF p_delta IS NULL OR p_delta = 0 OR abs(p_delta) > 1000 THEN
    RAISE EXCEPTION 'Enter a change between -1000 and +1000 (not 0)';
  END IF;
  IF p_sport NOT IN ('badminton', 'tennis', 'pickleball', 'bowling', 'tabletennis', 'snooker') THEN
    RAISE EXCEPTION 'Unknown sport';
  END IF;
  SELECT COALESCE((sports_ratings->>p_sport)::int, 1000) INTO v_cur FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Player not found'; END IF;
  v_new := LEAST(3500, GREATEST(100, v_cur + p_delta));
  IF v_new = v_cur THEN RAISE EXCEPTION 'The rating is already at its limit'; END IF;

  PERFORM set_config('apex.allow_rating_write', 'true', true);
  UPDATE public.profiles SET sports_ratings = jsonb_set(COALESCE(sports_ratings, '{}'::jsonb), ARRAY[p_sport], to_jsonb(v_new))
   WHERE id = p_user_id;
  INSERT INTO public.rating_history (match_id, user_id, sport, rating_before, rating_after, delta, source)
  VALUES (NULL, p_user_id, p_sport, v_cur, v_new, v_new - v_cur, 'admin_correction');
  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (p_user_id, 'account_notice', 'Rating updated',
          'APEX adjusted your ' || p_sport || ' rating from ' || v_cur || ' to ' || v_new || '.',
          jsonb_build_object('kind', 'rating', 'sport', p_sport));
  PERFORM public.admin_log('rating.adjust', 'profile', p_user_id::text, p_reason,
    jsonb_build_object('sport', p_sport, 'rating', v_cur), jsonb_build_object('sport', p_sport, 'rating', v_new));
  RETURN jsonb_build_object('success', true, 'rating', v_new);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_adjust_rating(uuid, text, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_adjust_rating(uuid, text, integer, text) TO authenticated;


-- rpc_block_user lost its explicit grants when re-created? (CREATE OR REPLACE keeps them;
-- restated here so a fresh database ends up the same)
REVOKE ALL ON FUNCTION public.rpc_block_user(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_block_user(uuid) TO authenticated;
