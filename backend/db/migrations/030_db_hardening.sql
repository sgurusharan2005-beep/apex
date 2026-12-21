-- 030: Database hardening from the 21 Dec audit.
--
--  1. Bans are complete: a ban blocks sign-in and ends every session; a ban or
--     suspension also closes the player's open games, blocks chat, and blocks
--     reporting, confirming or disputing results and editing match plans.
--     Reactivating lifts the sign-in block. (Cancelling or leaving still works.)
--  2. public_profiles: signed-out visitors only see players who have an open game
--     (what the guest feed shows). Signed-in players see everyone, as before.
--  3. Posting rules the app shows are now enforced here too: a complete profile,
--     one of the six sports, no past dates, at most 5 open games per sport.
--  4. admin_correct_player_profile: support can fix a locked name or age
--     (migration 028), with a reason and an audit entry.
--  5. India time for the open-games view and for expiring old posts.
--  6. rpc_notify is no longer callable by players: every notification the apps
--     need is written by the database itself (016), so players could only use it
--     to send their own wording.
--  7. Leaderboards skip deleted and restricted players; the tournament accepts
--     only real sports.

-- ---------------------------------------------------------------- shared helpers

CREATE OR REPLACE FUNCTION public.apex_is_sport(p_sport TEXT)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT p_sport IN ('badminton', 'tennis', 'pickleball', 'bowling', 'tabletennis', 'snooker')
$$;

-- TRUE when the signed-in caller is a player whose account is restricted or deleted
CREATE OR REPLACE FUNCTION public.apex_caller_restricted()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = auth.uid() AND (account_status <> 'active' OR deleted_at IS NOT NULL)
  )
$$;
REVOKE ALL ON FUNCTION public.apex_caller_restricted() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apex_caller_restricted() TO authenticated;

-- ---------------------------------------------------------------- 1. complete bans

-- A date far enough ahead to mean "until reactivated" (the API compares it with now)
CREATE OR REPLACE FUNCTION public.trg_apply_account_status()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.account_status = 'banned' THEN
    UPDATE auth.users SET banned_until = '2999-12-31 00:00:00+00', updated_at = NOW() WHERE id = NEW.id;
    UPDATE apex_auth.sessions SET revoked_at = NOW(), revoked_reason = 'banned'
     WHERE user_id = NEW.id AND revoked_at IS NULL;
  ELSIF OLD.account_status = 'banned' THEN
    UPDATE auth.users SET banned_until = NULL, updated_at = NOW()
     WHERE id = NEW.id AND banned_until >= '2999-01-01 00:00:00+00';
  END IF;

  IF NEW.account_status <> 'active' THEN
    UPDATE public.posts SET status = 'cancelled', updated_at = NOW()
     WHERE user_id = NEW.id AND status = 'open';
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_apply_account_status ON public.profiles;
CREATE TRIGGER trg_profiles_apply_account_status
  AFTER UPDATE OF account_status ON public.profiles
  FOR EACH ROW WHEN (OLD.account_status IS DISTINCT FROM NEW.account_status)
  EXECUTE FUNCTION public.trg_apply_account_status();

-- Restricted players can't chat
CREATE OR REPLACE FUNCTION public.trg_messages_active_sender()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF public.apex_caller_restricted() THEN
    RAISE EXCEPTION 'Your account is restricted. Contact APEX support.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_messages_active_sender ON public.messages;
CREATE TRIGGER trg_messages_active_sender BEFORE INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.trg_messages_active_sender();

-- Restricted players can't report, confirm or dispute results or change the plan.
-- Admins act on other players' matches, and jobs run with no caller: both pass.
CREATE OR REPLACE FUNCTION public.trg_matches_active_participant()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR auth.uid() NOT IN (OLD.player1_id, OLD.player2_id) THEN
    RETURN NEW;
  END IF;
  IF (NEW.reported_winner_id, NEW.reported_by_id, NEW.result_status, NEW.confirmed_by_id,
      NEW.venue, NEW.scheduled_date, NEW.time_slot)
     IS DISTINCT FROM
     (OLD.reported_winner_id, OLD.reported_by_id, OLD.result_status, OLD.confirmed_by_id,
      OLD.venue, OLD.scheduled_date, OLD.time_slot)
     AND public.apex_caller_restricted() THEN
    RAISE EXCEPTION 'Your account is restricted. Contact APEX support.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_matches_active_participant ON public.matches;
CREATE TRIGGER trg_matches_active_participant BEFORE UPDATE ON public.matches
  FOR EACH ROW EXECUTE FUNCTION public.trg_matches_active_participant();

-- Players who were already banned before this migration: block sign-in now too
UPDATE auth.users u SET banned_until = '2999-12-31 00:00:00+00', updated_at = NOW()
  FROM public.profiles p
 WHERE p.id = u.id AND p.account_status = 'banned'
   AND (u.banned_until IS NULL OR u.banned_until < NOW());
UPDATE apex_auth.sessions s SET revoked_at = NOW(), revoked_reason = 'banned'
  FROM public.profiles p
 WHERE p.id = s.user_id AND p.account_status = 'banned' AND s.revoked_at IS NULL;

-- ---------------------------------------------------------------- 2. who sees public_profiles

-- Same columns as before. Signed out: only players with an open game today or later.
CREATE OR REPLACE VIEW public.public_profiles AS
SELECT p.id,
       p.full_name,
       CASE WHEN p.photo_url IS NOT NULL AND p.photo_url <> '' THEN p.photo_url ELSE NULL END AS photo_url,
       p.sports_ratings,
       p.sports_experience,
       p.created_at
  FROM public.profiles p
 WHERE auth.uid() IS NOT NULL
    OR (p.deleted_at IS NULL AND p.account_status = 'active'
        AND EXISTS (SELECT 1 FROM public.posts po
                     WHERE po.user_id = p.id AND po.status = 'open'
                       AND po.scheduled_date >= public.apex_today()));

-- Open games: India time, and only from players who may still play
CREATE OR REPLACE VIEW public.public_open_posts AS
SELECT p.id,
       p.user_id,
       p.sport,
       p.skill_level,
       p.place,
       p.scheduled_date,
       p.time_slot,
       p.note,
       p.status,
       p.created_at,
       prof.full_name AS poster_name,
       prof.photo_url AS poster_photo,
       COALESCE((prof.sports_ratings ->> p.sport)::integer, 1000) AS poster_sport_rating
  FROM public.posts p
  JOIN public.profiles prof ON p.user_id = prof.id
 WHERE p.status = 'open' AND p.scheduled_date >= public.apex_today()
   AND prof.account_status = 'active' AND prof.deleted_at IS NULL;

-- ---------------------------------------------------------------- 3. posting rules

CREATE OR REPLACE FUNCTION public.trg_posts_player_rules()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_pct INTEGER;
  v_open INTEGER;
  v_opening BOOLEAN := NEW.status = 'open' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'open');
BEGIN
  -- Only a player acting on their own post is held to the app's rules
  IF auth.uid() IS NULL OR auth.uid() <> NEW.user_id THEN
    RETURN NEW;
  END IF;

  IF (TG_OP = 'INSERT' OR NEW.sport IS DISTINCT FROM OLD.sport) AND NOT public.apex_is_sport(NEW.sport) THEN
    RAISE EXCEPTION 'Choose one of the APEX sports.' USING ERRCODE = '22023';
  END IF;
  IF (TG_OP = 'INSERT' OR NEW.scheduled_date IS DISTINCT FROM OLD.scheduled_date OR v_opening)
     AND NEW.status = 'open' AND NEW.scheduled_date < public.apex_today() THEN
    RAISE EXCEPTION 'Pick today or a later date.' USING ERRCODE = '22023';
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT completion_percentage INTO v_pct FROM public.profiles WHERE id = NEW.user_id;
    IF coalesce(v_pct, 0) < 100 THEN
      RAISE EXCEPTION 'Complete your profile before posting a game.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF v_opening THEN
    PERFORM pg_advisory_xact_lock(hashtext('apex_open_posts:' || NEW.user_id::text || ':' || NEW.sport));
    SELECT count(*) INTO v_open FROM public.posts
     WHERE user_id = NEW.user_id AND sport = NEW.sport AND status = 'open'
       AND scheduled_date >= public.apex_today() AND id IS DISTINCT FROM NEW.id;
    IF v_open >= 5 THEN
      RAISE EXCEPTION 'You can have at most 5 open games per sport.' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_posts_player_rules ON public.posts;
CREATE TRIGGER trg_posts_player_rules BEFORE INSERT OR UPDATE OF sport, scheduled_date, status ON public.posts
  FOR EACH ROW EXECUTE FUNCTION public.trg_posts_player_rules();

-- ---------------------------------------------------------------- 4. admin correction of locked fields

CREATE OR REPLACE FUNCTION public.admin_correct_player_profile(p_user_id UUID, p_full_name TEXT, p_age INTEGER, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_old RECORD;
  v_name TEXT := nullif(trim(coalesce(p_full_name, '')), '');
BEGIN
  PERFORM public.assert_admin_permission('players.write');
  PERFORM public.assert_reason(p_reason);
  IF v_name IS NULL AND p_age IS NULL THEN
    RAISE EXCEPTION 'Give a new name, a new age, or both.';
  END IF;
  IF v_name IS NOT NULL AND length(v_name) NOT BETWEEN 2 AND 60 THEN
    RAISE EXCEPTION 'The name must be 2 to 60 characters.';
  END IF;
  IF p_age IS NOT NULL AND p_age NOT BETWEEN 18 AND 120 THEN
    RAISE EXCEPTION 'The age must be between 18 and 120.';
  END IF;

  SELECT full_name, age, deleted_at INTO v_old FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Player not found'; END IF;
  IF v_old.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'This account was deleted.'; END IF;

  PERFORM set_config('apex.admin_write', 'true', true);
  UPDATE public.profiles
     SET full_name = coalesce(v_name, full_name), age = coalesce(p_age, age), updated_at = NOW()
   WHERE id = p_user_id;
  PERFORM public.admin_log('player.correct_profile', 'profile', p_user_id::text, p_reason,
    jsonb_build_object('full_name', v_old.full_name, 'age', v_old.age),
    jsonb_build_object('full_name', coalesce(v_name, v_old.full_name), 'age', coalesce(p_age, v_old.age)));
  RETURN jsonb_build_object('success', true);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_correct_player_profile(UUID, TEXT, INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_correct_player_profile(UUID, TEXT, INTEGER, TEXT) TO authenticated;

-- ---------------------------------------------------------------- 5. India time for post expiry

CREATE OR REPLACE FUNCTION public.expire_outdated_posts()
RETURNS INTEGER LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_count INTEGER;
BEGIN
  UPDATE public.posts
     SET status = 'expired', updated_at = NOW()
   WHERE status = 'open' AND scheduled_date < public.apex_today();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- ---------------------------------------------------------------- 6. rpc_notify

REVOKE EXECUTE ON FUNCTION public.rpc_notify(UUID, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------- 7. leaderboards

CREATE OR REPLACE FUNCTION public.apex_standings(p_sport TEXT, p_from DATE, p_to DATE, p_entrants UUID[])
RETURNS TABLE (user_id UUID, full_name TEXT, points INT, wins INT, played INT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH counted AS (
    SELECT DISTINCT ON (LEAST(m.player1_id, m.player2_id), GREATEST(m.player1_id, m.player2_id),
                        (m.completed_at AT TIME ZONE 'Asia/Kolkata')::date)
           m.player1_id, m.player2_id, m.reported_winner_id
    FROM matches m
    WHERE m.sport = p_sport AND m.status = 'completed' AND m.result_status = 'confirmed'
      AND m.reported_winner_id IS NOT NULL
      AND (m.completed_at AT TIME ZONE 'Asia/Kolkata')::date >= p_from
      AND (m.completed_at AT TIME ZONE 'Asia/Kolkata')::date < p_to
      AND (p_entrants IS NULL OR (m.player1_id = ANY(p_entrants) AND m.player2_id = ANY(p_entrants)))
    ORDER BY LEAST(m.player1_id, m.player2_id), GREATEST(m.player1_id, m.player2_id),
             (m.completed_at AT TIME ZONE 'Asia/Kolkata')::date, m.completed_at
  ), sides AS (
    SELECT u.id, (c.reported_winner_id = u.id) AS won
    FROM counted c CROSS JOIN LATERAL (VALUES (c.player1_id), (c.player2_id)) u(id)
    UNION ALL
    SELECT e, NULL FROM unnest(COALESCE(p_entrants, '{}'::uuid[])) e
  )
  SELECT s.id, p.full_name,
         COALESCE(SUM(CASE WHEN s.won THEN 3 WHEN NOT s.won THEN 1 ELSE 0 END), 0)::int,
         (COUNT(*) FILTER (WHERE s.won))::int,
         COUNT(s.won)::int
  FROM sides s
  JOIN profiles p ON p.id = s.id AND p.deleted_at IS NULL AND p.account_status = 'active'
  GROUP BY s.id, p.full_name
  ORDER BY 3 DESC, 4 DESC, 1
  LIMIT 100
$$;
REVOKE ALL ON FUNCTION public.apex_standings(TEXT, DATE, DATE, UUID[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.rpc_set_tournament_entry(p_sport TEXT, p_joining BOOLEAN)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in first.'; END IF;
  IF NOT public.apex_is_sport(p_sport) THEN RAISE EXCEPTION 'Choose one of the APEX sports.'; END IF;
  IF p_joining THEN
    IF public.apex_caller_restricted() THEN
      RAISE EXCEPTION 'Your account is restricted. Contact APEX support.';
    END IF;
    INSERT INTO tournament_entries (user_id, sport, weekend)
    VALUES (auth.uid(), p_sport, apex_week_start() + 5) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM tournament_entries WHERE user_id = auth.uid() AND sport = p_sport AND weekend = apex_week_start() + 5;
  END IF;
END $$;
