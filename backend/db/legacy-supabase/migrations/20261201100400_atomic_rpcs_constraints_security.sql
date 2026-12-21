-- ============================================================================
-- APEX Phase 2 Migration: Atomic RPCs, Concurrency Locks & Constraints
-- ============================================================================

-- 1. TABLES & CONSTRAINTS

-- Ensure blocked_users table exists
CREATE TABLE IF NOT EXISTS public.blocked_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  blocked_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT uq_block_pair UNIQUE (user_id, blocked_user_id),
  CONSTRAINT chk_no_self_block CHECK (user_id != blocked_user_id)
);

-- Ensure reports table exists
CREATE TABLE IF NOT EXISTS public.reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reported_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('no_show', 'inappropriate_behavior', 'fake_profile', 'harassment', 'other')),
  details TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Ensure rating_history table exists for Elo audit trail
CREATE TABLE IF NOT EXISTS public.rating_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id UUID NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sport TEXT NOT NULL,
  rating_before INTEGER NOT NULL,
  rating_after INTEGER NOT NULL,
  delta INTEGER NOT NULL,
  recorded_at TIMESTAMPTZ DEFAULT NOW()
);

-- R28: Age constraint (minimum age 18)
ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS chk_profiles_min_age;
ALTER TABLE public.profiles
  ADD CONSTRAINT chk_profiles_min_age CHECK (age IS NULL OR age >= 18);

-- R1: Self-request constraint (cannot request own post)
ALTER TABLE public.requests
  DROP CONSTRAINT IF EXISTS chk_no_self_request;
ALTER TABLE public.requests
  ADD CONSTRAINT chk_no_self_request CHECK (requester_id != poster_id);

-- One pending request per user per post
ALTER TABLE public.requests
  DROP CONSTRAINT IF EXISTS uq_post_requester;
ALTER TABLE public.requests
  ADD CONSTRAINT uq_post_requester UNIQUE (post_id, requester_id);

-- One accepted match per post
CREATE UNIQUE INDEX IF NOT EXISTS uq_matches_single_accepted_per_post
  ON public.matches(post_id)
  WHERE status = 'active';

-- One result confirmation per match
ALTER TABLE public.matches
  DROP CONSTRAINT IF EXISTS chk_match_result_status;
ALTER TABLE public.matches
  ADD CONSTRAINT chk_match_result_status CHECK (result_status IN ('none', 'pending_confirmation', 'confirmed', 'disputed'));

-- 2. SECURITY: PROTECT RATINGS FROM CLIENT DIRECT WRITES (2.4 & R29)
-- Prevent direct client modifications of sports_ratings or completion_percentage
CREATE OR REPLACE FUNCTION public.trg_protect_profile_ratings()
RETURNS TRIGGER AS $$
BEGIN
  -- Check if caller is attempting to modify sports_ratings directly
  IF NEW.sports_ratings IS DISTINCT FROM OLD.sports_ratings THEN
    -- Allow change ONLY if executed by an internal security definer function or service role
    IF current_setting('apex.allow_rating_write', true) != 'true' AND current_user != 'postgres' THEN
      RAISE EXCEPTION 'Direct modification of sports_ratings is strictly forbidden. Ratings must be updated via match confirmation RPC.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_protect_ratings ON public.profiles;
CREATE TRIGGER trg_protect_ratings
BEFORE UPDATE ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.trg_protect_profile_ratings();


-- 3. ATOMIC RPC: ACCEPT MATCH REQUEST (2.1 & 2.3)
-- Uses row locking (FOR UPDATE) to prevent race conditions on concurrent accepts
CREATE OR REPLACE FUNCTION public.rpc_accept_match_request(p_request_id UUID)
RETURNS JSONB AS $$
DECLARE
  v_req RECORD;
  v_post RECORD;
  v_match_id UUID;
  v_other RECORD;
BEGIN
  -- 1. Lock the request row
  SELECT * INTO v_req
  FROM public.requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found';
  END IF;

  -- Verify post ownership
  IF v_req.poster_id != auth.uid() AND current_user != 'postgres' THEN
    RAISE EXCEPTION 'Unauthorized: Only the post author can accept this request';
  END IF;

  IF v_req.status != 'pending' THEN
    RAISE EXCEPTION 'Cannot accept request with status: %', v_req.status;
  END IF;

  -- 2. Lock the post row
  SELECT * INTO v_post
  FROM public.posts
  WHERE id = v_req.post_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Post not found';
  END IF;

  IF v_post.status != 'open' THEN
    RAISE EXCEPTION 'Post is already % and cannot accept new matches', v_post.status;
  END IF;

  IF v_post.scheduled_date < CURRENT_DATE THEN
    RAISE EXCEPTION 'Post has expired and cannot be accepted';
  END IF;

  -- 3. Check double booking
  IF EXISTS (
    SELECT 1 FROM public.matches
    WHERE status = 'active'
      AND scheduled_date = v_post.scheduled_date
      AND time_slot = v_post.time_slot
      AND (player1_id IN (v_req.poster_id, v_req.requester_id) OR player2_id IN (v_req.poster_id, v_req.requester_id))
  ) THEN
    RAISE EXCEPTION 'Double booking conflict: An active match already exists for this time slot';
  END IF;

  -- 4. Mark request accepted
  UPDATE public.requests
  SET status = 'accepted', updated_at = NOW()
  WHERE id = p_request_id;

  -- 5. Mark post matched
  UPDATE public.posts
  SET status = 'matched', updated_at = NOW()
  WHERE id = v_req.post_id;

  -- 6. Decline all other pending requests for this post (I6 & R14)
  FOR v_other IN
    SELECT id, requester_id FROM public.requests
    WHERE post_id = v_req.post_id AND id != p_request_id AND status = 'pending'
  LOOP
    UPDATE public.requests
    SET status = 'declined', updated_at = NOW()
    WHERE id = v_other.id;

    -- Notify declined requesters
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (
      v_other.requester_id,
      'request_declined',
      'Match Request Declined',
      format('The game for %s has been matched with another player.', v_req.sport),
      jsonb_build_object('post_id', v_req.post_id)
    );
  END LOOP;

  -- 7. Create match
  INSERT INTO public.matches (
    post_id,
    player1_id,
    player2_id,
    sport,
    venue,
    scheduled_date,
    time_slot,
    status,
    result_status
  ) VALUES (
    v_req.post_id,
    v_req.poster_id,
    v_req.requester_id,
    v_req.sport,
    v_post.place,
    v_post.scheduled_date,
    v_post.time_slot,
    'active',
    'none'
  ) RETURNING id INTO v_match_id;

  -- 8. Notify accepted requester
  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (
    v_req.requester_id,
    'request_accepted',
    'Match Accepted! 🏸',
    format('Your challenge for 1v1 %s was accepted! Chat unlocked.', v_req.sport),
    jsonb_build_object('match_id', v_match_id, 'post_id', v_req.post_id)
  );

  RETURN jsonb_build_object(
    'success', true,
    'match_id', v_match_id,
    'request_id', p_request_id,
    'post_id', v_req.post_id
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;


-- 4. ATOMIC RPC: CONFIRM MATCH RESULT & UPDATE ELO (2.1, 2.3 & 2.4)
-- Calculates Elo and updates ratings server-side in ONE transaction with row locking
CREATE OR REPLACE FUNCTION public.rpc_confirm_match_result(p_match_id UUID)
RETURNS JSONB AS $$
DECLARE
  v_match RECORD;
  v_p1_ratings JSONB;
  v_p2_ratings JSONB;
  v_r1 INTEGER;
  v_r2 INTEGER;
  v_exp_1 NUMERIC;
  v_exp_2 NUMERIC;
  v_score_1 NUMERIC;
  v_delta_1 INTEGER;
  v_delta_2 INTEGER;
  v_new_r1 INTEGER;
  v_new_r2 INTEGER;
  v_k INTEGER := 32;
  v_caller UUID := auth.uid();
BEGIN
  -- 1. Lock the match row
  SELECT * INTO v_match
  FROM public.matches
  WHERE id = p_match_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Match not found';
  END IF;

  -- Verify authorization
  IF current_user != 'postgres' THEN
    IF v_caller NOT IN (v_match.player1_id, v_match.player2_id) THEN
      RAISE EXCEPTION 'Unauthorized: You are not a participant in this match';
    END IF;
    IF v_match.reported_by_id = v_caller THEN
      RAISE EXCEPTION 'Opponent must confirm the match result';
    END IF;
  END IF;

  IF v_match.result_status != 'pending_confirmation' THEN
    RAISE EXCEPTION 'Match result cannot be confirmed: current result status is %', v_match.result_status;
  END IF;

  -- 2. Lock both player profile rows
  SELECT sports_ratings INTO v_p1_ratings FROM public.profiles WHERE id = v_match.player1_id FOR UPDATE;
  SELECT sports_ratings INTO v_p2_ratings FROM public.profiles WHERE id = v_match.player2_id FOR UPDATE;

  v_r1 := COALESCE((v_p1_ratings->>v_match.sport)::integer, 1000);
  v_r2 := COALESCE((v_p2_ratings->>v_match.sport)::integer, 1000);

  -- 3. Calculate Elo Change (Standard Logistic Formula)
  v_exp_1 := 1.0 / (1.0 + power(10.0, (v_r2 - v_r1)::numeric / 400.0));
  v_exp_2 := 1.0 - v_exp_1;

  IF v_match.reported_winner_id = v_match.player1_id THEN
    v_score_1 := 1.0;
  ELSIF v_match.reported_winner_id = v_match.player2_id THEN
    v_score_1 := 0.0;
  ELSE
    v_score_1 := 0.5; -- Draw
  END IF;

  v_delta_1 := round(v_k * (v_score_1 - v_exp_1));
  v_delta_2 := -v_delta_1;

  -- Enforce minimum rating floor (100) (R19)
  v_new_r1 := GREATEST(100, v_r1 + v_delta_1);
  v_new_r2 := GREATEST(100, v_r2 + v_delta_2);

  -- 4. Enable rating write permission for this transaction
  PERFORM set_config('apex.allow_rating_write', 'true', true);

  -- 5. Update profiles with new ratings
  UPDATE public.profiles
  SET sports_ratings = jsonb_set(COALESCE(sports_ratings, '{}'::jsonb), ARRAY[v_match.sport], to_jsonb(v_new_r1))
  WHERE id = v_match.player1_id;

  UPDATE public.profiles
  SET sports_ratings = jsonb_set(COALESCE(sports_ratings, '{}'::jsonb), ARRAY[v_match.sport], to_jsonb(v_new_r2))
  WHERE id = v_match.player2_id;

  -- 6. Update match record
  UPDATE public.matches
  SET
    status = 'completed',
    result_status = 'confirmed',
    confirmed_by_id = v_caller,
    player1_rating_before = v_r1,
    player1_rating_after = v_new_r1,
    player2_rating_before = v_r2,
    player2_rating_after = v_new_r2,
    rating_delta = abs(v_delta_1),
    completed_at = NOW(),
    updated_at = NOW()
  WHERE id = p_match_id;

  -- 7. Record rating history audit trail
  INSERT INTO public.rating_history (match_id, user_id, sport, rating_before, rating_after, delta)
  VALUES
    (p_match_id, v_match.player1_id, v_match.sport, v_r1, v_new_r1, v_delta_1),
    (p_match_id, v_match.player2_id, v_match.sport, v_r2, v_new_r2, v_delta_2);

  -- 8. Notifications
  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES
    (
      v_match.player1_id,
      'result_confirmed',
      'Match Confirmed & Ratings Updated! 🎉',
      format('New rating: %s (%s pts)', v_new_r1, CASE WHEN v_delta_1 >= 0 THEN '+' || v_delta_1 ELSE v_delta_1::text END),
      jsonb_build_object('match_id', p_match_id, 'new_rating', v_new_r1)
    ),
    (
      v_match.player2_id,
      'result_confirmed',
      'Match Confirmed & Ratings Updated! 🎉',
      format('New rating: %s (%s pts)', v_new_r2, CASE WHEN v_delta_2 >= 0 THEN '+' || v_delta_2 ELSE v_delta_2::text END),
      jsonb_build_object('match_id', p_match_id, 'new_rating', v_new_r2)
    );

  RETURN jsonb_build_object(
    'success', true,
    'match_id', p_match_id,
    'player1_rating', v_new_r1,
    'player2_rating', v_new_r2,
    'delta', abs(v_delta_1)
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;


-- 5. ATOMIC RPC: BLOCK USER (2.1 & X1)
CREATE OR REPLACE FUNCTION public.rpc_block_user(p_target_id UUID)
RETURNS JSONB AS $$
DECLARE
  v_caller UUID := auth.uid();
BEGIN
  IF v_caller = p_target_id THEN
    RAISE EXCEPTION 'Cannot block yourself';
  END IF;

  -- Insert block record
  INSERT INTO public.blocked_users (user_id, blocked_user_id)
  VALUES (v_caller, p_target_id)
  ON CONFLICT DO NOTHING;

  -- Cancel all active matches between them
  UPDATE public.matches
  SET status = 'cancelled', updated_at = NOW()
  WHERE status = 'active'
    AND ((player1_id = v_caller AND player2_id = p_target_id) OR
         (player1_id = p_target_id AND player2_id = v_caller));

  -- Cancel all pending requests between them
  UPDATE public.requests
  SET status = 'cancelled', updated_at = NOW()
  WHERE status = 'pending'
    AND ((requester_id = v_caller AND poster_id = p_target_id) OR
         (requester_id = p_target_id AND poster_id = v_caller));

  RETURN jsonb_build_object('success', true, 'blocked_id', p_target_id);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;


-- 6. ATOMIC RPC: CANCEL POST (2.1 & R8)
CREATE OR REPLACE FUNCTION public.rpc_cancel_post(p_post_id UUID)
RETURNS JSONB AS $$
DECLARE
  v_post RECORD;
BEGIN
  SELECT * INTO v_post
  FROM public.posts
  WHERE id = p_post_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Post not found';
  END IF;

  IF v_post.user_id != auth.uid() AND current_user != 'postgres' THEN
    RAISE EXCEPTION 'Unauthorized: Only post owner can cancel this post';
  END IF;

  IF v_post.status != 'open' THEN
    RAISE EXCEPTION 'Cannot cancel post with status: %', v_post.status;
  END IF;

  UPDATE public.posts
  SET status = 'cancelled', updated_at = NOW()
  WHERE id = p_post_id;

  -- Cancel pending requests
  UPDATE public.requests
  SET status = 'cancelled', updated_at = NOW()
  WHERE post_id = p_post_id AND status = 'pending';

  RETURN jsonb_build_object('success', true, 'post_id', p_post_id);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;


-- 7. INDEXES FOR PERFORMANCE & EXPLAIN (2.6)
CREATE INDEX IF NOT EXISTS idx_posts_sport_status_date_created
  ON public.posts(sport, status, scheduled_date, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_posts_owner_active
  ON public.posts(user_id, status);

CREATE INDEX IF NOT EXISTS idx_requests_inbox_composite
  ON public.requests(poster_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_requests_sent_composite
  ON public.requests(requester_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_matches_player1_status
  ON public.matches(player1_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_matches_player2_status
  ON public.matches(player2_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_messages_match_order
  ON public.messages(match_id, created_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_notifications_user_order
  ON public.notifications(user_id, is_read, created_at DESC, id DESC);
