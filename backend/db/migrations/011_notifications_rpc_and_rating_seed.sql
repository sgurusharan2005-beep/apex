-- ============================================================================
-- 011 · Player-to-player notifications through a checked RPC + rating seeds
-- ----------------------------------------------------------------------------
-- 1. BUG: `notifications` has no INSERT policy (003), so every notification
--    the app creates for the OTHER player (new request, accepted, result
--    reported, disputed, match updated/cancelled) and booking receipts were
--    rejected by RLS. Only server-side ones (admin RPCs, 007 triggers,
--    rpc_confirm_match_result) ever arrived.
--    A plain INSERT policy would let anyone message anyone (spam/phishing),
--    so instead: rpc_notify() inserts on the caller's behalf only when the
--    recipient is the caller, or a player they share a request or match with;
--    only player-event types; bounded text; at most 30 per minute per sender.
--
-- 2. Before a player's first rated match, migration 009 allowed any value in
--    their own sports_ratings (to keep onboarding's self-declared seed).
--    Restrict that to the values onboarding can actually produce
--    (level base 900/1000/1200/1500 + 0/25/50 for experience), so nobody can
--    start at, say, 3000. After the first rated match only RPCs may write.
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_notifications_created ON public.notifications (created_at DESC);

CREATE OR REPLACE FUNCTION public.rpc_notify(
  p_user_id UUID, p_type TEXT, p_title TEXT, p_body TEXT, p_data JSONB DEFAULT '{}'::jsonb
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me UUID := auth.uid();
  v_id UUID;
  v_recent INTEGER;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501';
  END IF;
  IF p_type NOT IN ('new_request', 'request_accepted', 'request_declined', 'new_message', 'result_reported',
                    'result_confirmed', 'result_disputed', 'match_cancelled', 'match_updated', 'booking_confirmed') THEN
    RAISE EXCEPTION 'Notification type "%" cannot be sent by players', p_type;
  END IF;
  IF coalesce(length(trim(p_title)), 0) = 0 OR length(p_title) > 120 OR length(coalesce(p_body, '')) > 500
     OR octet_length(coalesce(p_data, '{}'::jsonb)::text) > 2000 THEN
    RAISE EXCEPTION 'Invalid notification content';
  END IF;
  -- Booking receipts are only ever for yourself
  IF p_type = 'booking_confirmed' AND p_user_id IS DISTINCT FROM v_me THEN
    RAISE EXCEPTION 'Booking notifications can only be sent to yourself' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS DISTINCT FROM v_me AND NOT EXISTS (
       SELECT 1 FROM public.requests r
        WHERE (r.requester_id = v_me AND r.poster_id = p_user_id) OR (r.poster_id = v_me AND r.requester_id = p_user_id)
       UNION ALL
       SELECT 1 FROM public.matches m
        WHERE (m.player1_id = v_me AND m.player2_id = p_user_id) OR (m.player2_id = v_me AND m.player1_id = p_user_id)
     ) THEN
    RAISE EXCEPTION 'You can only notify players you have a request or match with' USING ERRCODE = '42501';
  END IF;

  SELECT count(*) INTO v_recent FROM public.notifications
   WHERE created_at > NOW() - interval '1 minute' AND data ->> 'sender_id' = v_me::text;
  IF v_recent >= 30 THEN
    RAISE EXCEPTION 'Too many notifications. Please slow down.';
  END IF;

  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (p_user_id, p_type, trim(p_title), coalesce(p_body, ''), coalesce(p_data, '{}'::jsonb) || jsonb_build_object('sender_id', v_me))
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_notify(UUID, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_notify(UUID, TEXT, TEXT, TEXT, JSONB) TO authenticated;

-- ---------------------------------------------------------------- rating seeds
CREATE OR REPLACE FUNCTION public.trg_protect_profile_ratings()
RETURNS TRIGGER AS $$
DECLARE
  v_key TEXT;
  v_val JSONB;
BEGIN
  IF NEW.sports_ratings IS DISTINCT FROM OLD.sports_ratings
     AND current_user IN ('anon', 'authenticated')
     AND coalesce(current_setting('apex.allow_rating_write', true), '') <> 'true' THEN
    IF EXISTS (SELECT 1 FROM public.rating_history h WHERE h.user_id = OLD.id) THEN
      RAISE EXCEPTION 'Direct modification of sports_ratings is strictly forbidden. Ratings must be updated via match confirmation RPC.';
    END IF;
    -- Onboarding seed only: every changed value must be one the profile wizard can produce
    FOR v_key, v_val IN SELECT key, value FROM jsonb_each(coalesce(NEW.sports_ratings, '{}'::jsonb)) LOOP
      IF v_val IS DISTINCT FROM (OLD.sports_ratings -> v_key)
         AND NOT (jsonb_typeof(v_val) = 'number'
                  AND (v_val #>> '{}')::numeric IN (900, 925, 950, 1000, 1025, 1050, 1200, 1225, 1250, 1500, 1525, 1550)) THEN
        RAISE EXCEPTION 'Starting rating for % must come from your declared level', v_key;
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
