-- ============================================================================
-- Cross-device sync: public player profiles + server-side player notifications
-- ============================================================================

-- 1. public_profiles (created in phase2) is the safe player card used to show
--    other players' names/photos (profiles RLS only exposes your own row).
--    It had ALL privileges granted to anon/authenticated; as an auto-updatable
--    view owned by postgres, that let anyone rewrite any player's name or
--    ratings. Read-only from now on.
REVOKE ALL ON public.public_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.public_profiles TO anon, authenticated;

-- 2. Notifications have no client INSERT policy (by design), so notifications
--    for the *other* player must be created server-side.

-- 2a. Request declined -> notify requester
CREATE OR REPLACE FUNCTION public.trg_requests_notify_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'pending' AND NEW.status = 'declined' THEN
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (
      NEW.requester_id, 'request_declined', 'Match Request Declined',
      'Your request for ' || COALESCE(NEW.sport, 'the match') || ' could not be accepted this time.',
      jsonb_build_object('request_id', NEW.id, 'post_id', NEW.post_id)
    );
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_requests_notify_status() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_requests_notify_status ON public.requests;
CREATE TRIGGER trg_requests_notify_status
AFTER UPDATE OF status ON public.requests
FOR EACH ROW EXECUTE FUNCTION public.trg_requests_notify_status();

-- 2b. Match changes made by one player -> notify the other player.
--     Accept / confirm are already notified inside their RPCs, and admin
--     cancellations inside admin_cancel_match, so only player-driven
--     changes (auth.uid() is a participant) are handled here.
CREATE OR REPLACE FUNCTION public.trg_matches_notify_opponent()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor UUID := auth.uid();
  v_other UUID;
  v_sport TEXT := COALESCE(NEW.sport, 'match');
BEGIN
  IF v_actor IS NULL OR v_actor NOT IN (NEW.player1_id, NEW.player2_id) THEN
    RETURN NEW;
  END IF;
  v_other := CASE WHEN v_actor = NEW.player1_id THEN NEW.player2_id ELSE NEW.player1_id END;

  -- Cancelled by a player
  IF OLD.status = 'active' AND NEW.status = 'cancelled' THEN
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (v_other, 'match_cancelled', 'Match cancelled',
            'Your ' || v_sport || ' match was cancelled by your opponent.',
            jsonb_build_object('match_id', NEW.id));
    RETURN NEW;
  END IF;

  -- Result reported -> opponent must confirm
  IF OLD.result_status IS DISTINCT FROM 'pending_confirmation'
     AND NEW.result_status = 'pending_confirmation' THEN
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (v_other, 'result_reported', 'Confirm match result',
            'Your opponent reported the match result. Please confirm it in chat.',
            jsonb_build_object('match_id', NEW.id));
    RETURN NEW;
  END IF;

  -- Reported result rejected -> tell the reporter
  IF OLD.result_status = 'pending_confirmation'
     AND NEW.result_status IN ('none', 'disputed')
     AND OLD.reported_by_id IS NOT NULL
     AND OLD.reported_by_id <> v_actor THEN
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (OLD.reported_by_id, 'result_disputed', 'Result disputed',
            'Your opponent disagreed with the reported result. Sort it out in chat and report again.',
            jsonb_build_object('match_id', NEW.id));
    RETURN NEW;
  END IF;

  -- Venue / date / time agreed
  IF NEW.status = 'active' AND (
       NEW.venue IS DISTINCT FROM OLD.venue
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
