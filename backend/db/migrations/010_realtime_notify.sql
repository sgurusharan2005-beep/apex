-- ============================================================================
-- 010 · Realtime change feed (portable: plain LISTEN / NOTIFY)
-- ----------------------------------------------------------------------------
-- Works on every Postgres (Supabase, RDS, Aurora, Cloud SQL, AlloyDB, local)
-- with no logical replication, no extension and no vendor service.
--
-- Each row change publishes one message on channel `apex_realtime`:
--   { "table", "type": INSERT|UPDATE|DELETE, "new", "old", "aud", "ts" }
-- `aud` is the list of user ids allowed to receive it, or ["*"] for public
-- rows. The backend only forwards an event to connections whose user is in
-- `aud`, so routing follows the same rules as the RLS policies:
--   posts          open → everyone; otherwise the owner (+ a minimal
--                   "no longer open" event to everyone so feeds can drop it)
--   requests       requester + poster
--   matches        both players
--   messages       both players of the match
--   notifications  the recipient
--   turf_bookings  the booker
--
-- NOTIFY payloads are limited to 8000 bytes; larger rows are sent as
-- { id } only with "truncated": true and the client re-fetches.
-- Notifications are delivered only when the transaction commits.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS apex_realtime;
REVOKE ALL ON SCHEMA apex_realtime FROM PUBLIC;

CREATE OR REPLACE FUNCTION apex_realtime.publish()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_new JSONB := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  v_old JSONB := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  v_row JSONB := coalesce(v_new, v_old);
  v_aud JSONB;
  v_public_new JSONB := v_new;
  v_payload TEXT;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'posts' THEN
      IF v_new ->> 'status' = 'open' THEN
        v_aud := '["*"]';
      ELSIF v_old ->> 'status' = 'open' THEN
        -- Was public, isn't any more: everyone learns only that it closed.
        v_aud := '["*"]';
        v_public_new := CASE WHEN v_new IS NULL THEN NULL
                        ELSE jsonb_build_object('id', v_new -> 'id', 'sport', v_new -> 'sport', 'status', v_new -> 'status') END;
        v_old := jsonb_build_object('id', v_old -> 'id', 'sport', v_old -> 'sport', 'status', v_old -> 'status');
      ELSE
        v_aud := jsonb_build_array(v_row ->> 'user_id');
      END IF;
    WHEN 'requests' THEN
      v_aud := jsonb_build_array(v_row ->> 'requester_id', v_row ->> 'poster_id');
    WHEN 'matches' THEN
      v_aud := jsonb_build_array(v_row ->> 'player1_id', v_row ->> 'player2_id');
    WHEN 'messages' THEN
      SELECT jsonb_build_array(m.player1_id, m.player2_id) INTO v_aud
      FROM public.matches m WHERE m.id = (v_row ->> 'match_id')::uuid;
    WHEN 'notifications', 'turf_bookings' THEN
      v_aud := jsonb_build_array(v_row ->> 'user_id');
    ELSE
      RETURN NULL;
  END CASE;

  IF v_aud IS NULL THEN
    RETURN NULL;
  END IF;

  v_payload := jsonb_build_object(
    'table', TG_TABLE_NAME, 'type', TG_OP, 'new', v_public_new, 'old', v_old,
    'aud', v_aud, 'ts', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  )::text;

  IF octet_length(v_payload) > 7900 THEN
    v_payload := jsonb_build_object(
      'table', TG_TABLE_NAME, 'type', TG_OP, 'truncated', true,
      'new', CASE WHEN v_new IS NULL THEN NULL ELSE jsonb_build_object('id', v_new -> 'id') END,
      'old', CASE WHEN v_old IS NULL THEN NULL ELSE jsonb_build_object('id', v_old -> 'id') END,
      'aud', v_aud
    )::text;
  END IF;

  PERFORM pg_notify('apex_realtime', v_payload);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION apex_realtime.publish() FROM PUBLIC;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['posts', 'requests', 'matches', 'messages', 'notifications', 'turf_bookings'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_apex_realtime ON public.%I', t);
    EXECUTE format(
      'CREATE TRIGGER trg_apex_realtime AFTER INSERT OR UPDATE OR DELETE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION apex_realtime.publish()', t);
  END LOOP;
END $$;
