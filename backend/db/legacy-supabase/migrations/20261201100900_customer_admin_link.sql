-- =============================================================================
-- APEX migration 03: connect the player app to the admin console
-- Run AFTER 02_admin_panel.sql. Safe to run more than once.
--
-- What this adds
--   1. Venues managed in the admin are the venues players book
--      (seeds `turfs` from js/turf-catalog.js, never overwrites admin edits)
--   2. rpc_turf_availability: real court counts for players (RLS hides others' rows)
--   3. Suspended / banned players can't book turfs (same rule as posts/requests)
--   4. Admin matchmaking rules are enforced: max open requests per player,
--      counted inside the request-expiry window
--   5. Players can read those rules (non-sensitive) to show the limit up front
--   6. Admin decisions notify the player: account status, verification,
--      approved rating correction, and "we reviewed your report" to the reporter
--
-- Player-facing wording matches apex-admin/public/js/api/local-adapter.js
-- (demo mode) so players see the same messages in both modes.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Seed venues (existing rows are left exactly as admins edited them)
-- -----------------------------------------------------------------------------
INSERT INTO public.turfs (id, name, area, sports, price_per_hour, courts, rating, surface, amenities) VALUES
  ('turf-adyar-smash', 'Smash Arena', 'Adyar', ARRAY['badminton', 'tabletennis']::text[], 350, 4, 4.7, 'Wooden indoor courts', ARRAY['AC', 'Parking', 'Racket rental', 'Showers']::text[]),
  ('turf-guindy-ace', 'Ace Tennis Centre', 'Guindy', ARRAY['tennis']::text[], 600, 3, 4.6, 'Synthetic hard court', ARRAY['Floodlights', 'Parking', 'Ball machine']::text[]),
  ('turf-velachery-paddle', 'Paddle Hub', 'Velachery', ARRAY['pickleball', 'tennis']::text[], 450, 3, 4.5, 'Cushioned acrylic', ARRAY['Floodlights', 'Paddle rental', 'Cafe']::text[]),
  ('turf-annanagar-wall', 'Strike & Spare Bowling Lounge', 'Anna Nagar', ARRAY['bowling']::text[], 400, 4, 4.8, 'Hardwood 10-pin bowling lanes', ARRAY['AC', 'Shoe rental', 'Cafe']::text[]),
  ('turf-tnagar-spin', 'Spin Point TT Academy', 'T. Nagar', ARRAY['tabletennis']::text[], 200, 6, 4.4, 'ITTF tables, sprung floor', ARRAY['AC', 'Bat rental', 'Coaching']::text[]),
  ('turf-adyar-cue', 'Cue Masters Lounge', 'Adyar', ARRAY['snooker']::text[], 300, 5, 4.6, 'Full-size snooker tables', ARRAY['AC', 'Cafe', 'Parking']::text[]),
  ('turf-omr-multisport', 'OMR Multi-Sport Dome', 'OMR', ARRAY['badminton', 'bowling', 'pickleball']::text[], 380, 6, 4.5, 'Indoor dome, mixed courts', ARRAY['AC', 'Parking', 'Showers', 'Cafe']::text[]),
  ('turf-guindy-shuttle', 'Shuttle Republic', 'Guindy', ARRAY['badminton']::text[], 300, 5, 4.3, 'Synthetic mat courts', ARRAY['Parking', 'Shuttle sales']::text[])
ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 2. Availability for players. turf_bookings RLS only shows a player their own
--    rows, so counting other players' bookings needs a definer function. It
--    returns counts only (no user ids). Max 31 days per call.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_turf_availability(p_turf_id TEXT, p_from DATE, p_to DATE)
RETURNS TABLE (booking_date DATE, slot_hour INTEGER, booked INTEGER, mine BOOLEAN)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_to < p_from OR p_to - p_from > 31 THEN
    RAISE EXCEPTION 'Pick a date range of at most 31 days';
  END IF;
  RETURN QUERY
    SELECT b.booking_date, b.slot_hour, COUNT(*)::int,
           COALESCE(bool_or(b.user_id = auth.uid()), FALSE)
      FROM public.turf_bookings b
      JOIN public.turfs t ON t.id = b.turf_id AND t.is_active
     WHERE b.turf_id = p_turf_id AND b.status = 'confirmed'
       AND b.booking_date BETWEEN p_from AND p_to
     GROUP BY b.booking_date, b.slot_hour;
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. Restricted accounts can't book either (extends the 02 trigger function)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_block_inactive_accounts()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID;
BEGIN
  -- Separate branches: NEW.requester_id does not exist on posts / bookings rows
  IF TG_TABLE_NAME IN ('posts', 'turf_bookings') THEN
    v_uid := NEW.user_id;
  ELSE
    v_uid := NEW.requester_id;
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = v_uid AND account_status <> 'active') THEN
    RAISE EXCEPTION 'Your account is restricted. Contact APEX support.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_turf_bookings_active_account ON public.turf_bookings;
CREATE TRIGGER trg_turf_bookings_active_account BEFORE INSERT ON public.turf_bookings
  FOR EACH ROW EXECUTE FUNCTION public.trg_block_inactive_accounts();

-- -----------------------------------------------------------------------------
-- 4. Admin rule: max open requests per player (Matchmaking → Engine settings).
--    Only requests younger than request_expiry_hours count as "open".
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_requests_pending_cap()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_max INTEGER;
  v_hours INTEGER;
  v_open INTEGER;
BEGIN
  SELECT max_pending_requests, request_expiry_hours INTO v_max, v_hours FROM public.matching_settings WHERE id = 1;
  IF v_max IS NULL THEN RETURN NEW; END IF;
  SELECT COUNT(*) INTO v_open FROM public.requests
   WHERE requester_id = NEW.requester_id AND status = 'pending'
     AND created_at > NOW() - make_interval(hours => v_hours);
  IF v_open >= v_max THEN
    RAISE EXCEPTION 'You already have % open requests (limit %). Wait for replies or cancel one first.', v_open, v_max;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_requests_pending_cap ON public.requests;
CREATE TRIGGER trg_requests_pending_cap BEFORE INSERT ON public.requests
  FOR EACH ROW EXECUTE FUNCTION public.trg_requests_pending_cap();

-- -----------------------------------------------------------------------------
-- 5. Players may read the matchmaking rules (weights and limits; nothing personal)
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Players read matching rules" ON public.matching_settings;
CREATE POLICY "Players read matching rules" ON public.matching_settings
  FOR SELECT TO authenticated USING (TRUE);

-- -----------------------------------------------------------------------------
-- 6. Admin decisions → player notifications (type 'account_notice', allowed by 02)
--    AFTER triggers, so every path (RPC today, anything later) notifies the same way.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_notify_account_change()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.account_status IS DISTINCT FROM OLD.account_status THEN
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (NEW.id, 'account_notice',
      CASE NEW.account_status
        WHEN 'suspended' THEN 'Your account is suspended'
        WHEN 'banned' THEN 'Your account has been banned'
        ELSE 'Your account is active again' END,
      CASE NEW.account_status
        WHEN 'suspended' THEN 'You can''t post games, send requests or book turfs right now. Reason: ' || COALESCE(NEW.status_reason, 'not given')
        WHEN 'banned' THEN 'Reason: ' || COALESCE(NEW.status_reason, 'not given') || '. Contact APEX support if you think this is a mistake.'
        ELSE 'You can post games, send requests and book turfs again.' END,
      jsonb_build_object('kind', 'account_status', 'status', NEW.account_status));
  END IF;
  IF COALESCE(NEW.is_verified, FALSE) IS DISTINCT FROM COALESCE(OLD.is_verified, FALSE) THEN
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (NEW.id, 'account_notice',
      CASE WHEN NEW.is_verified THEN 'You''re verified ✓' ELSE 'Verification removed' END,
      CASE WHEN NEW.is_verified THEN 'APEX verified your profile. Other players now see a verified badge.'
           ELSE 'Your verified badge was removed. Contact APEX support for details.' END,
      jsonb_build_object('kind', 'verification', 'verified', NEW.is_verified));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_notify_account_change ON public.profiles;
CREATE TRIGGER trg_profiles_notify_account_change AFTER UPDATE OF account_status, is_verified ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.trg_notify_account_change();

CREATE OR REPLACE FUNCTION public.trg_notify_rating_correction()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved' THEN
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (NEW.user_id, 'account_notice', 'Rating updated',
      'APEX adjusted your ' || NEW.sport || ' rating from ' || NEW.current_rating || ' to ' || NEW.requested_rating || '.',
      jsonb_build_object('kind', 'rating', 'sport', NEW.sport));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_rating_corrections_notify ON public.rating_corrections;
CREATE TRIGGER trg_rating_corrections_notify AFTER UPDATE OF status ON public.rating_corrections
  FOR EACH ROW EXECUTE FUNCTION public.trg_notify_rating_correction();

-- The reporter learns the case was reviewed, never the outcome for the other player
CREATE OR REPLACE FUNCTION public.trg_notify_report_closed()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status IN ('resolved', 'dismissed') AND OLD.status NOT IN ('resolved', 'dismissed') AND NEW.reporter_id IS NOT NULL THEN
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (NEW.reporter_id, 'account_notice', 'Thanks for your report',
      'Our safety team reviewed your report and took action where needed.',
      jsonb_build_object('kind', 'report', 'report_id', NEW.id));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_reports_notify_closed ON public.reports;
CREATE TRIGGER trg_reports_notify_closed AFTER UPDATE OF status ON public.reports
  FOR EACH ROW EXECUTE FUNCTION public.trg_notify_report_closed();

-- -----------------------------------------------------------------------------
-- Grants: trigger functions are not callable by clients; availability is
-- readable by guests too (venue pages are public, `mine` is false for them).
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.trg_requests_pending_cap() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.trg_notify_account_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.trg_notify_rating_correction() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.trg_notify_report_closed() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_turf_availability(TEXT, DATE, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_turf_availability(TEXT, DATE, DATE) TO anon, authenticated;

COMMIT;
