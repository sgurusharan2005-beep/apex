-- 032: Matches close by themselves.
--  * A reported result that the opponent neither confirms nor disputes within 48 hours is
--    confirmed automatically, through rpc_confirm_match_result (same Elo, history, notifications).
--    Not when the reporter is banned, suspended or deleted: those wait for an admin.
--  * An active match with no result 7 days after its date (30 days after creation when it
--    has no date) is closed as cancelled, and both players are told.
--  * Disputed results are never touched: an admin decides them.
-- Run by the backend's job runner (apex_close_stale_matches) next to apex_run_maintenance.

ALTER TABLE public.matches ADD COLUMN IF NOT EXISTS result_reported_at TIMESTAMPTZ;

-- Results already waiting: start their clock at the last change (best information we have)
UPDATE public.matches
   SET result_reported_at = COALESCE(updated_at, created_at, NOW())
 WHERE result_status = 'pending_confirmation' AND result_reported_at IS NULL;

-- Stamp the moment a result is reported, and restart it when the reporter changes the winner
CREATE OR REPLACE FUNCTION public.trg_matches_stamp_result_report()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.result_status = 'pending_confirmation'
     AND (OLD.result_status IS DISTINCT FROM 'pending_confirmation'
          OR NEW.reported_winner_id IS DISTINCT FROM OLD.reported_winner_id) THEN
    NEW.result_reported_at := NOW();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_matches_stamp_result_report ON public.matches;
CREATE TRIGGER trg_matches_stamp_result_report BEFORE UPDATE ON public.matches
  FOR EACH ROW EXECUTE FUNCTION public.trg_matches_stamp_result_report();

CREATE OR REPLACE FUNCTION public.apex_close_stale_matches(
  p_confirm_after INTERVAL DEFAULT INTERVAL '48 hours',
  p_stale_days INTEGER DEFAULT 7)
RETURNS JSONB LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  r RECORD;
  v_confirmed INTEGER := 0;
  v_failed INTEGER := 0;
  v_closed INTEGER := 0;
BEGIN
  IF NOT public.apex_is_trusted_caller() THEN
    RAISE EXCEPTION 'Only the server can close matches.' USING ERRCODE = '42501';
  END IF;

  -- 1. Unanswered results: confirm them (one at a time, so one failure doesn't stop the rest)
  FOR r IN
    SELECT m.id FROM public.matches m
     WHERE m.status = 'active' AND m.result_status = 'pending_confirmation'
       AND m.reported_winner_id IS NOT NULL
       AND m.result_reported_at < NOW() - p_confirm_after
       AND NOT EXISTS (SELECT 1 FROM public.profiles p
                        WHERE p.id = m.reported_by_id
                          AND (p.account_status <> 'active' OR p.deleted_at IS NOT NULL))
     ORDER BY m.result_reported_at
     LIMIT 500
  LOOP
    BEGIN
      PERFORM public.rpc_confirm_match_result(r.id);
      v_confirmed := v_confirmed + 1;
    EXCEPTION WHEN OTHERS THEN
      -- e.g. the opponent confirmed or disputed it a moment ago
      v_failed := v_failed + 1;
      RAISE WARNING 'apex_close_stale_matches: % not confirmed: %', r.id, SQLERRM;
    END;
  END LOOP;

  -- 2. Matches nobody finished: close them and tell both players
  WITH closed AS (
    UPDATE public.matches m
       SET status = 'cancelled', updated_at = NOW()
     WHERE m.status = 'active' AND m.result_status = 'none'
       AND ((m.scheduled_date IS NOT NULL AND m.scheduled_date < public.apex_today() - p_stale_days)
            OR (m.scheduled_date IS NULL AND m.created_at < NOW() - INTERVAL '30 days'))
    RETURNING m.id, m.player1_id, m.player2_id, m.sport, m.scheduled_date
  ), told AS (
    INSERT INTO public.notifications (user_id, type, title, body, data)
    SELECT u.id, 'match_cancelled', 'Match closed',
           'Your ' || COALESCE(c.sport, 'match') || ' match'
             || COALESCE(' on ' || to_char(c.scheduled_date, 'DD Mon'), '')
             || ' was closed because no result was reported.',
           jsonb_build_object('match_id', c.id, 'reason', 'no_result')
      FROM closed c CROSS JOIN LATERAL (VALUES (c.player1_id), (c.player2_id)) u(id)
     WHERE EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.id AND p.deleted_at IS NULL)
    RETURNING 1
  )
  SELECT count(*) INTO v_closed FROM closed;

  RETURN jsonb_build_object('results_auto_confirmed', v_confirmed, 'results_not_confirmed', v_failed,
                            'matches_closed', v_closed, 'ran_at', NOW());
END;
$$;

REVOKE ALL ON FUNCTION public.apex_close_stale_matches(INTERVAL, INTEGER) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.apex_close_stale_matches(INTERVAL, INTEGER) FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.apex_close_stale_matches(INTERVAL, INTEGER) FROM authenticated';
  END IF;
END $$;
