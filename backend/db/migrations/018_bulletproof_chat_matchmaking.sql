-- Backend port of main's supabase/migrations/20261207064923_bulletproof_chat_matchmaking.sql (applied to the live database by Supabase on 2026-12-07).
-- Idempotent: every statement is CREATE OR REPLACE / IF [NOT] EXISTS, so it is safe where it already ran.

-- =============================================================================
-- APEX: bulletproof chat + matchmaking
--
-- Before this migration, players changed matches, requests and messages with
-- direct table UPDATEs that the app did not check for errors, so a rejected
-- write still looked successful on screen. This migration moves every player
-- action onto server functions that check the full state machine and either
-- succeed or return a clear error:
--
--   Requests : rpc_accept_match_request (hardened), rpc_decline_match_request,
--              rpc_cancel_match_request; INSERTs are validated by a trigger.
--   Matches  : rpc_update_match_plan, rpc_report_match_result,
--              rpc_dispute_match_result, rpc_cancel_match,
--              rpc_confirm_match_result (hardened).
--   Messages : INSERT only into ACTIVE matches, server-owned timestamps,
--              rate limit; read receipts via rpc_mark_messages_read.
--
-- Direct player UPDATEs on matches, requests and messages are removed. Every
-- function is SECURITY DEFINER with search_path pinned and auth.uid() checked.
-- Notifications keep coming from the existing triggers
-- (trg_matches_notify_opponent, trg_requests_notify_*), which see the caller
-- through auth.uid() inside these functions.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.apex_today()
RETURNS date
LANGUAGE sql
STABLE
SET search_path = public
AS $$ SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date $$;
DROP POLICY IF EXISTS "Match players can insert messages" ON public.messages;
CREATE POLICY "Match players can insert messages" ON public.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = sender_id
    AND EXISTS (
      SELECT 1 FROM public.matches m
       WHERE m.id = messages.match_id
         AND m.status = 'active'
         AND auth.uid() IN (m.player1_id, m.player2_id)
    )
  );
DROP POLICY IF EXISTS "Match players can update messages" ON public.messages;
CREATE OR REPLACE FUNCTION public.trg_messages_before_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_recent INTEGER;
BEGIN
  NEW.created_at := clock_timestamp();
  NEW.is_read := false;
  NEW.content := btrim(NEW.content);
  IF NOT public.apex_is_trusted_caller() THEN
    SELECT count(*) INTO v_recent
      FROM public.messages
     WHERE sender_id = NEW.sender_id
       AND created_at > clock_timestamp() - interval '10 seconds';
    IF v_recent >= 20 THEN
      RAISE EXCEPTION 'You are sending messages too fast. Wait a few seconds and try again.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_messages_before_insert ON public.messages;
CREATE TRIGGER trg_messages_before_insert
  BEFORE INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.trg_messages_before_insert();
ALTER TABLE public.messages VALIDATE CONSTRAINT chk_messages_content_valid;
CREATE INDEX IF NOT EXISTS idx_messages_match_created_desc
  ON public.messages (match_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_messages_sender_created
  ON public.messages (sender_id, created_at DESC);
CREATE OR REPLACE FUNCTION public.rpc_mark_messages_read(p_match_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_count INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.matches
                  WHERE id = p_match_id AND v_uid IN (player1_id, player2_id)) THEN
    RAISE EXCEPTION 'You are not a player in this match' USING ERRCODE = '42501';
  END IF;
  UPDATE public.messages
     SET is_read = true
   WHERE match_id = p_match_id AND sender_id <> v_uid AND is_read = false;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
ALTER TABLE public.requests DROP CONSTRAINT IF EXISTS requests_post_id_requester_id_key;
ALTER TABLE public.requests DROP CONSTRAINT IF EXISTS uq_post_requester;
DROP INDEX IF EXISTS public.uq_post_requester;
CREATE UNIQUE INDEX IF NOT EXISTS uq_requests_one_pending_per_player_post
  ON public.requests (post_id, requester_id) WHERE status = 'pending';
CREATE OR REPLACE FUNCTION public.trg_requests_before_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_post RECORD;
  v_pct INTEGER;
BEGIN
  IF public.apex_is_trusted_caller() THEN
    RETURN NEW;
  END IF;
  SELECT id, user_id, sport, status, scheduled_date INTO v_post
    FROM public.posts WHERE id = NEW.post_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This game is no longer available.' USING ERRCODE = 'P0001';
  END IF;
  IF v_post.status <> 'open' THEN
    RAISE EXCEPTION 'This game is % and can no longer be requested.', v_post.status USING ERRCODE = 'P0001';
  END IF;
  IF v_post.scheduled_date < public.apex_today() THEN
    RAISE EXCEPTION 'This game has expired and can no longer be requested.' USING ERRCODE = 'P0001';
  END IF;
  NEW.poster_id := v_post.user_id;
  NEW.sport := v_post.sport;
  NEW.status := 'pending';
  IF NEW.requester_id = NEW.poster_id THEN
    RAISE EXCEPTION 'You cannot request your own game.' USING ERRCODE = 'P0001';
  END IF;
  SELECT completion_percentage INTO v_pct FROM public.profiles WHERE id = NEW.requester_id;
  IF coalesce(v_pct, 0) < 100 THEN
    RAISE EXCEPTION 'Please complete 100%% of your profile before requesting a match.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.blocked_users b
              WHERE (b.user_id = NEW.requester_id AND b.blocked_user_id = NEW.poster_id)
                 OR (b.user_id = NEW.poster_id AND b.blocked_user_id = NEW.requester_id)) THEN
    RAISE EXCEPTION 'This game is no longer available.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.requests r
              WHERE r.post_id = NEW.post_id AND r.requester_id = NEW.requester_id
                AND r.status = 'pending') THEN
    RAISE EXCEPTION 'You already have a pending request for this game.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.requests r
              WHERE r.post_id = NEW.post_id AND r.requester_id = NEW.requester_id
                AND r.status = 'declined') THEN
    RAISE EXCEPTION 'The player declined your request for this game.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_requests_before_insert ON public.requests;
CREATE TRIGGER trg_requests_before_insert
  BEFORE INSERT ON public.requests
  FOR EACH ROW EXECUTE FUNCTION public.trg_requests_before_insert();
DROP POLICY IF EXISTS "Participants can update requests" ON public.requests;
CREATE OR REPLACE FUNCTION public.rpc_decline_match_request(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_req RECORD;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_req FROM public.requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found.' USING ERRCODE = 'P0001';
  END IF;
  IF v_req.poster_id <> v_uid THEN
    RAISE EXCEPTION 'Only the player who posted this game can decline requests.' USING ERRCODE = '42501';
  END IF;
  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'This request is already %.', v_req.status USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.requests SET status = 'declined', updated_at = now() WHERE id = p_request_id;
  RETURN jsonb_build_object('success', true, 'request_id', p_request_id, 'status', 'declined');
END;
$$;
CREATE OR REPLACE FUNCTION public.rpc_cancel_match_request(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_req RECORD;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_req FROM public.requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found.' USING ERRCODE = 'P0001';
  END IF;
  IF v_req.requester_id <> v_uid THEN
    RAISE EXCEPTION 'Only the player who sent this request can cancel it.' USING ERRCODE = '42501';
  END IF;
  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'This request is already % and cannot be cancelled.', v_req.status USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.requests SET status = 'cancelled', updated_at = now() WHERE id = p_request_id;
  RETURN jsonb_build_object('success', true, 'request_id', p_request_id, 'status', 'cancelled');
END;
$$;
CREATE OR REPLACE FUNCTION public.rpc_accept_match_request(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_req RECORD;
  v_post RECORD;
  v_match_id UUID;
  v_other RECORD;
BEGIN
  IF v_uid IS NULL AND NOT public.apex_is_trusted_caller() THEN
    RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_req FROM public.requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found.' USING ERRCODE = 'P0001';
  END IF;
  IF v_req.poster_id IS DISTINCT FROM v_uid AND NOT public.apex_is_trusted_caller() THEN
    RAISE EXCEPTION 'Only the player who posted this game can accept requests.' USING ERRCODE = '42501';
  END IF;
  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'This request is already % and cannot be accepted.', v_req.status USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_post FROM public.posts WHERE id = v_req.post_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This game no longer exists.' USING ERRCODE = 'P0001';
  END IF;
  IF v_post.status <> 'open' THEN
    RAISE EXCEPTION 'This game is already % and cannot take a new match.', v_post.status USING ERRCODE = 'P0001';
  END IF;
  IF v_post.scheduled_date < public.apex_today() THEN
    RAISE EXCEPTION 'This game''s date has passed, so it cannot be accepted.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles
              WHERE id = v_req.requester_id
                AND (account_status <> 'active' OR deleted_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'This player''s account is no longer active.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.blocked_users b
              WHERE (b.user_id = v_req.poster_id AND b.blocked_user_id = v_req.requester_id)
                 OR (b.user_id = v_req.requester_id AND b.blocked_user_id = v_req.poster_id)) THEN
    RAISE EXCEPTION 'You cannot match with this player.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.matches
     WHERE status = 'active'
       AND scheduled_date = v_post.scheduled_date
       AND time_slot = v_post.time_slot
       AND (player1_id IN (v_req.poster_id, v_req.requester_id)
            OR player2_id IN (v_req.poster_id, v_req.requester_id))
  ) THEN
    RAISE EXCEPTION 'Double booking: one of you already has a match at this date and time.' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.requests SET status = 'accepted', updated_at = now() WHERE id = p_request_id;
  UPDATE public.posts SET status = 'matched', updated_at = now() WHERE id = v_req.post_id;
  FOR v_other IN
    SELECT id, requester_id FROM public.requests
     WHERE post_id = v_req.post_id AND id <> p_request_id AND status = 'pending'
  LOOP
    UPDATE public.requests SET status = 'declined', updated_at = now() WHERE id = v_other.id;
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (v_other.requester_id, 'request_declined', 'Match Request Declined',
            format('The game for %s has been matched with another player.', v_req.sport),
            jsonb_build_object('post_id', v_req.post_id, 'request_id', v_other.id));
  END LOOP;
  INSERT INTO public.matches (post_id, player1_id, player2_id, sport, venue, scheduled_date, time_slot, status, result_status)
  VALUES (v_req.post_id, v_req.poster_id, v_req.requester_id, v_req.sport, v_post.place,
          v_post.scheduled_date, v_post.time_slot, 'active', 'none')
  RETURNING id INTO v_match_id;
  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (v_req.requester_id, 'request_accepted', 'Match Accepted! 🏸',
          format('Your challenge for 1v1 %s was accepted! Chat unlocked.', v_req.sport),
          jsonb_build_object('match_id', v_match_id, 'post_id', v_req.post_id));
  RETURN jsonb_build_object('success', true, 'match_id', v_match_id,
                            'request_id', p_request_id, 'post_id', v_req.post_id);
END;
$$;
DROP POLICY IF EXISTS "Participants can update matches" ON public.matches;
CREATE OR REPLACE FUNCTION public.apex_lock_my_match(p_match_id uuid)
RETURNS public.matches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_match public.matches;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_match FROM public.matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Match not found.' USING ERRCODE = 'P0001';
  END IF;
  IF v_uid NOT IN (v_match.player1_id, v_match.player2_id) THEN
    RAISE EXCEPTION 'You are not a player in this match.' USING ERRCODE = '42501';
  END IF;
  RETURN v_match;
END;
$$;
CREATE OR REPLACE FUNCTION public.rpc_update_match_plan(
  p_match_id uuid,
  p_venue text,
  p_scheduled_date date,
  p_time_slot text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_match public.matches := public.apex_lock_my_match(p_match_id);
  v_venue TEXT := btrim(coalesce(p_venue, ''));
  v_slot TEXT := btrim(coalesce(p_time_slot, ''));
BEGIN
  IF v_match.status <> 'active' THEN
    RAISE EXCEPTION 'This match is % and can no longer be changed.', v_match.status USING ERRCODE = 'P0001';
  END IF;
  IF v_match.result_status <> 'none' THEN
    RAISE EXCEPTION 'A result has already been reported, so the plan is locked.' USING ERRCODE = 'P0001';
  END IF;
  IF length(v_venue) < 2 OR length(v_venue) > 80 THEN
    RAISE EXCEPTION 'Please enter a venue name (2 to 80 characters).' USING ERRCODE = 'P0001';
  END IF;
  IF p_scheduled_date IS NULL OR p_scheduled_date < public.apex_today() THEN
    RAISE EXCEPTION 'The match date cannot be in the past.' USING ERRCODE = 'P0001';
  END IF;
  IF length(v_slot) = 0 OR length(v_slot) > 80 THEN
    RAISE EXCEPTION 'Please pick a time slot.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.matches m
     WHERE m.id <> v_match.id AND m.status = 'active'
       AND m.scheduled_date = p_scheduled_date AND m.time_slot = v_slot
       AND (m.player1_id IN (v_match.player1_id, v_match.player2_id)
            OR m.player2_id IN (v_match.player1_id, v_match.player2_id))
  ) THEN
    RAISE EXCEPTION 'Double booking: one of you already has a match at that date and time.' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.matches
     SET venue = v_venue, scheduled_date = p_scheduled_date, time_slot = v_slot, updated_at = now()
   WHERE id = v_match.id
  RETURNING * INTO v_match;
  RETURN to_jsonb(v_match);
END;
$$;
CREATE OR REPLACE FUNCTION public.rpc_report_match_result(p_match_id uuid, p_winner_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_match public.matches := public.apex_lock_my_match(p_match_id);
BEGIN
  IF v_match.status <> 'active' THEN
    RAISE EXCEPTION 'This match is % and its result cannot be reported.', v_match.status USING ERRCODE = 'P0001';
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
   WHERE id = v_match.id
  RETURNING * INTO v_match;
  RETURN to_jsonb(v_match);
END;
$$;
CREATE OR REPLACE FUNCTION public.rpc_dispute_match_result(p_match_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
  UPDATE public.matches
     SET result_status = 'none', reported_winner_id = NULL, reported_by_id = NULL, updated_at = now()
   WHERE id = v_match.id
  RETURNING * INTO v_match;
  RETURN to_jsonb(v_match);
END;
$$;
CREATE OR REPLACE FUNCTION public.rpc_cancel_match(p_match_id uuid, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_match public.matches := public.apex_lock_my_match(p_match_id);
BEGIN
  IF v_match.status <> 'active' THEN
    RAISE EXCEPTION 'Only active matches can be cancelled (this one is %).', v_match.status USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.matches
     SET status = 'cancelled', updated_at = now()
   WHERE id = v_match.id
  RETURNING * INTO v_match;
  RETURN to_jsonb(v_match);
END;
$$;
CREATE OR REPLACE FUNCTION public.rpc_confirm_match_result(p_match_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_match RECORD;
  v_p1_ratings JSONB;
  v_p2_ratings JSONB;
  v_r1 INTEGER;
  v_r2 INTEGER;
  v_exp_1 NUMERIC;
  v_score_1 NUMERIC;
  v_delta_1 INTEGER;
  v_delta_2 INTEGER;
  v_new_r1 INTEGER;
  v_new_r2 INTEGER;
  v_k INTEGER := 32;
  v_caller UUID := auth.uid();
BEGIN
  SELECT * INTO v_match FROM public.matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Match not found.' USING ERRCODE = 'P0001';
  END IF;
  IF NOT public.apex_is_trusted_caller() THEN
    IF v_caller IS NULL THEN
      RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501';
    END IF;
    IF v_caller NOT IN (v_match.player1_id, v_match.player2_id) THEN
      RAISE EXCEPTION 'You are not a player in this match.' USING ERRCODE = '42501';
    END IF;
    IF v_match.reported_by_id = v_caller THEN
      RAISE EXCEPTION 'Your opponent must confirm the result you reported.' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF v_match.status <> 'active' THEN
    RAISE EXCEPTION 'This match is % and cannot be confirmed.', v_match.status USING ERRCODE = 'P0001';
  END IF;
  IF v_match.result_status <> 'pending_confirmation' OR v_match.reported_winner_id IS NULL THEN
    RAISE EXCEPTION 'No result has been reported for this match yet.' USING ERRCODE = 'P0001';
  END IF;
  PERFORM 1 FROM public.profiles
   WHERE id IN (v_match.player1_id, v_match.player2_id)
   ORDER BY id FOR UPDATE;
  SELECT sports_ratings INTO v_p1_ratings FROM public.profiles WHERE id = v_match.player1_id;
  SELECT sports_ratings INTO v_p2_ratings FROM public.profiles WHERE id = v_match.player2_id;
  v_r1 := COALESCE((v_p1_ratings ->> v_match.sport)::integer, 1000);
  v_r2 := COALESCE((v_p2_ratings ->> v_match.sport)::integer, 1000);
  v_exp_1 := 1.0 / (1.0 + power(10.0, (v_r2 - v_r1)::numeric / 400.0));
  v_score_1 := CASE WHEN v_match.reported_winner_id = v_match.player1_id THEN 1.0 ELSE 0.0 END;
  v_delta_1 := round(v_k * (v_score_1 - v_exp_1));
  IF v_delta_1 = 0 THEN
    v_delta_1 := CASE WHEN v_score_1 = 1.0 THEN 1 ELSE -1 END;
  END IF;
  v_delta_2 := -v_delta_1;
  v_new_r1 := GREATEST(100, v_r1 + v_delta_1);
  v_new_r2 := GREATEST(100, v_r2 + v_delta_2);
  PERFORM set_config('apex.allow_rating_write', 'true', true);
  UPDATE public.profiles
     SET sports_ratings = jsonb_set(COALESCE(sports_ratings, '{}'::jsonb), ARRAY[v_match.sport], to_jsonb(v_new_r1))
   WHERE id = v_match.player1_id;
  UPDATE public.profiles
     SET sports_ratings = jsonb_set(COALESCE(sports_ratings, '{}'::jsonb), ARRAY[v_match.sport], to_jsonb(v_new_r2))
   WHERE id = v_match.player2_id;
  UPDATE public.matches
     SET status = 'completed', result_status = 'confirmed', confirmed_by_id = v_caller,
         player1_rating_before = v_r1, player1_rating_after = v_new_r1,
         player2_rating_before = v_r2, player2_rating_after = v_new_r2,
         rating_delta = abs(v_delta_1), completed_at = now(), updated_at = now()
   WHERE id = p_match_id;
  INSERT INTO public.rating_history (match_id, user_id, sport, rating_before, rating_after, delta)
  VALUES (p_match_id, v_match.player1_id, v_match.sport, v_r1, v_new_r1, v_new_r1 - v_r1),
         (p_match_id, v_match.player2_id, v_match.sport, v_r2, v_new_r2, v_new_r2 - v_r2);
  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES
    (v_match.player1_id, 'result_confirmed', 'Match Confirmed & Ratings Updated! 🎉',
     format('New rating: %s (%s pts)', v_new_r1, CASE WHEN v_new_r1 - v_r1 >= 0 THEN '+' || (v_new_r1 - v_r1) ELSE (v_new_r1 - v_r1)::text END),
     jsonb_build_object('match_id', p_match_id, 'new_rating', v_new_r1)),
    (v_match.player2_id, 'result_confirmed', 'Match Confirmed & Ratings Updated! 🎉',
     format('New rating: %s (%s pts)', v_new_r2, CASE WHEN v_new_r2 - v_r2 >= 0 THEN '+' || (v_new_r2 - v_r2) ELSE (v_new_r2 - v_r2)::text END),
     jsonb_build_object('match_id', p_match_id, 'new_rating', v_new_r2));
  RETURN jsonb_build_object('success', true, 'match_id', p_match_id,
                            'player1_rating', v_new_r1, 'player2_rating', v_new_r2,
                            'delta', abs(v_delta_1));
END;
$$;
DO $$
DECLARE
  f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.rpc_mark_messages_read(uuid)',
    'public.rpc_decline_match_request(uuid)',
    'public.rpc_cancel_match_request(uuid)',
    'public.rpc_accept_match_request(uuid)',
    'public.rpc_update_match_plan(uuid, text, date, text)',
    'public.rpc_report_match_result(uuid, uuid)',
    'public.rpc_dispute_match_result(uuid)',
    'public.rpc_cancel_match(uuid, text)',
    'public.rpc_confirm_match_result(uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'public.apex_lock_my_match(uuid)',
    'public.trg_messages_before_insert()',
    'public.trg_requests_before_insert()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
END $$;
