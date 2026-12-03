-- ============================================================================
-- 013 · Online payments for turf bookings (Razorpay · Cashfree · Stripe)
-- ----------------------------------------------------------------------------
-- Principles
--   * The browser never decides a payment succeeded. Only the API does, from a
--     gateway webhook with a verified signature or a server-to-server status check.
--   * Money tables are written ONLY by the API's service connection (no
--     INSERT/UPDATE policies for anon/authenticated). Players read their own
--     rows; admins with finance.read read all.
--   * Every webhook is stored once (provider + event id): retries are idempotent.
--   * A booking that needs payment HOLDS the court for 15 minutes
--     (status pending_payment). Holds count toward capacity. The scheduled job
--     releases unpaid holds.
--   * Money that arrives late (hold already released) re-confirms the booking
--     if the court is still free; otherwise the payment is marked refund_due
--     for an admin. A paid booking that gets cancelled also becomes refund_due.
--
-- Payments are OFF until the API starts with PAYMENT_PROVIDER set: on boot it
-- writes the provider into platform_settings, which rpc_book_turf reads.
-- With payments off, booking behaves exactly as before (pay at venue).
-- ============================================================================

-- ---------------------------------------------------------------- platform settings
CREATE TABLE IF NOT EXISTS public.platform_settings (
  id                 INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  payments_provider  TEXT NOT NULL DEFAULT 'none' CHECK (payments_provider IN ('none', 'razorpay', 'cashfree', 'stripe', 'mock')),
  payments_mode      TEXT NOT NULL DEFAULT 'test' CHECK (payments_mode IN ('test', 'live')),
  payments_currency  TEXT NOT NULL DEFAULT 'INR' CHECK (payments_currency ~ '^[A-Z]{3}$'),
  payment_hold_minutes INTEGER NOT NULL DEFAULT 15 CHECK (payment_hold_minutes BETWEEN 5 AND 60),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO public.platform_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Anyone reads platform settings" ON public.platform_settings;
CREATE POLICY "Anyone reads platform settings" ON public.platform_settings FOR SELECT TO anon, authenticated USING (TRUE);
REVOKE INSERT, UPDATE, DELETE ON public.platform_settings FROM anon, authenticated;

-- ---------------------------------------------------------------- bookings: payment holds
ALTER TABLE public.turf_bookings ADD COLUMN IF NOT EXISTS hold_expires_at TIMESTAMPTZ;
ALTER TABLE public.turf_bookings ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;
ALTER TABLE public.turf_bookings DROP CONSTRAINT IF EXISTS turf_bookings_status_check;
ALTER TABLE public.turf_bookings ADD CONSTRAINT turf_bookings_status_check
  CHECK (status IN ('pending_payment', 'confirmed', 'cancelled'));

-- A live hold occupies the court exactly like a confirmed booking
DROP INDEX IF EXISTS public.uq_turf_bookings_user_slot;
CREATE UNIQUE INDEX uq_turf_bookings_user_slot
  ON public.turf_bookings (user_id, booking_date, slot_hour) WHERE status IN ('confirmed', 'pending_payment');
DROP INDEX IF EXISTS public.idx_turf_bookings_slot;
CREATE INDEX idx_turf_bookings_slot
  ON public.turf_bookings (turf_id, booking_date, slot_hour) WHERE status IN ('confirmed', 'pending_payment');
CREATE INDEX IF NOT EXISTS idx_turf_bookings_holds ON public.turf_bookings (hold_expires_at) WHERE status = 'pending_payment';

-- Courts in use for a slot (confirmed + unexpired holds)
CREATE OR REPLACE FUNCTION public.apex_courts_taken(p_turf_id TEXT, p_date DATE, p_hour INTEGER)
RETURNS INTEGER LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COUNT(*)::int FROM public.turf_bookings
   WHERE turf_id = p_turf_id AND booking_date = p_date AND slot_hour = p_hour
     AND (status = 'confirmed' OR (status = 'pending_payment' AND hold_expires_at > NOW()))
$$;
REVOKE ALL ON FUNCTION public.apex_courts_taken(TEXT, DATE, INTEGER) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.rpc_book_turf(
  p_turf_id TEXT, p_sport TEXT, p_date DATE, p_hour INTEGER
) RETURNS public.turf_bookings
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_turf public.turfs;
  v_settings public.platform_settings;
  v_row public.turf_bookings;
  v_pay BOOLEAN;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;

  SELECT * INTO v_turf FROM public.turfs WHERE id = p_turf_id AND is_active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Turf not available'; END IF;
  IF NOT (p_sport = ANY (v_turf.sports)) THEN RAISE EXCEPTION 'Sport not offered at this turf'; END IF;
  IF p_hour < v_turf.open_hour OR p_hour >= v_turf.close_hour THEN RAISE EXCEPTION 'Outside opening hours'; END IF;
  IF (p_date + make_interval(hours => p_hour)) <= (NOW() AT TIME ZONE 'Asia/Kolkata') THEN
    RAISE EXCEPTION 'Slot already started';
  END IF;
  IF p_date > CURRENT_DATE + 14 THEN RAISE EXCEPTION 'Bookings open 14 days ahead'; END IF;
  IF public.apex_courts_taken(p_turf_id, p_date, p_hour) >= v_turf.courts THEN RAISE EXCEPTION 'Slot fully booked'; END IF;

  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  v_pay := coalesce(v_settings.payments_provider, 'none') <> 'none';

  INSERT INTO public.turf_bookings (code, user_id, turf_id, sport, booking_date, slot_hour, price, payment, status, hold_expires_at)
  VALUES ('APX-' || upper(substr(md5(random()::text), 1, 5)), auth.uid(), p_turf_id, p_sport, p_date, p_hour, v_turf.price_per_hour,
          CASE WHEN v_pay THEN 'online' ELSE 'pay_at_venue' END,
          CASE WHEN v_pay THEN 'pending_payment' ELSE 'confirmed' END,
          CASE WHEN v_pay THEN NOW() + make_interval(mins => v_settings.payment_hold_minutes) END)
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;

-- Availability counts holds too (same signature as 007)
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
     WHERE b.turf_id = p_turf_id
       AND (b.status = 'confirmed' OR (b.status = 'pending_payment' AND b.hold_expires_at > NOW()))
       AND b.booking_date BETWEEN p_from AND p_to
     GROUP BY b.booking_date, b.slot_hour;
END;
$$;

-- Players may only cancel their own CONFIRMED or held booking, and only flip it to cancelled
DROP POLICY IF EXISTS "Users cancel own bookings" ON public.turf_bookings;
CREATE POLICY "Users cancel own bookings" ON public.turf_bookings
  FOR UPDATE USING (auth.uid() = user_id AND status IN ('confirmed', 'pending_payment')) WITH CHECK (status = 'cancelled');

-- ---------------------------------------------------------------- payments
CREATE TABLE IF NOT EXISTS public.payments (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               UUID NOT NULL REFERENCES public.profiles(id),
  booking_id            UUID REFERENCES public.turf_bookings(id),
  purpose               TEXT NOT NULL DEFAULT 'turf_booking' CHECK (purpose IN ('turf_booking')),
  provider              TEXT NOT NULL CHECK (provider IN ('razorpay', 'cashfree', 'stripe', 'mock')),
  mode                  TEXT NOT NULL CHECK (mode IN ('test', 'live')),
  provider_order_id     TEXT,
  provider_payment_id   TEXT,
  -- What the browser needs to open the gateway (order id / session id / hosted URL). Never secrets.
  checkout              JSONB,
  amount_minor          INTEGER NOT NULL CHECK (amount_minor > 0),
  currency              TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status                TEXT NOT NULL DEFAULT 'created'
                        CHECK (status IN ('created', 'paid', 'failed', 'expired', 'refund_due', 'refunded', 'partially_refunded')),
  refunded_minor        INTEGER NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
  failure_reason        TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at               TIMESTAMPTZ,
  refunded_at           TIMESTAMPTZ,
  CONSTRAINT chk_refund_le_amount CHECK (refunded_minor <= amount_minor)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_provider_order ON public.payments (provider, provider_order_id) WHERE provider_order_id IS NOT NULL;
-- Refund webhooks find the payment by the gateway's payment id: it must identify exactly one row
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_provider_payment ON public.payments (provider, provider_payment_id) WHERE provider_payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payments_user ON public.payments (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_booking ON public.payments (booking_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON public.payments (status, created_at DESC);
-- At most one live (unpaid) checkout per booking
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_open_per_booking ON public.payments (booking_id) WHERE status = 'created';

ALTER TABLE public.turf_bookings ADD COLUMN IF NOT EXISTS payment_id UUID REFERENCES public.payments(id);

-- Raw gateway events, stored once each (idempotency + audit trail)
CREATE TABLE IF NOT EXISTS public.payment_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider      TEXT NOT NULL,
  event_id      TEXT NOT NULL,
  type          TEXT NOT NULL,
  payment_id    UUID REFERENCES public.payments(id),
  payload       JSONB NOT NULL,
  received_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at  TIMESTAMPTZ,
  result        TEXT,
  CONSTRAINT uq_payment_event UNIQUE (provider, event_id)
);
CREATE INDEX IF NOT EXISTS idx_payment_events_payment ON public.payment_events (payment_id);

-- One row per refund the gateway accepted. Keyed by the gateway's refund id, so
-- an admin refund and the gateway's later "refund processed" webhook count once.
CREATE TABLE IF NOT EXISTS public.payment_refunds (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id          UUID NOT NULL REFERENCES public.payments(id),
  provider_refund_id  TEXT NOT NULL,
  amount_minor        INTEGER NOT NULL CHECK (amount_minor > 0),
  created_by          UUID,
  note                TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_payment_refund UNIQUE (payment_id, provider_refund_id)
);

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_refunds ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON public.payments, public.payment_events, public.payment_refunds FROM anon, authenticated;
DROP POLICY IF EXISTS "Finance reads refunds" ON public.payment_refunds;
CREATE POLICY "Finance reads refunds" ON public.payment_refunds FOR SELECT TO authenticated USING (public.has_admin_permission('finance.read'));
DROP POLICY IF EXISTS "Players read own refunds" ON public.payment_refunds;
CREATE POLICY "Players read own refunds" ON public.payment_refunds FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.payments p WHERE p.id = payment_id AND p.user_id = auth.uid()));
DROP POLICY IF EXISTS "Players read own payments" ON public.payments;
CREATE POLICY "Players read own payments" ON public.payments FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "Finance reads payments" ON public.payments;
CREATE POLICY "Finance reads payments" ON public.payments FOR SELECT TO authenticated USING (public.has_admin_permission('finance.read'));
DROP POLICY IF EXISTS "Finance reads payment events" ON public.payment_events;
CREATE POLICY "Finance reads payment events" ON public.payment_events FOR SELECT TO authenticated USING (public.has_admin_permission('finance.read'));

-- Refund permission: Super Admin has '*'; Finance Admin gets it explicitly
UPDATE public.admin_roles SET permissions = array_append(permissions, 'finance.refund')
 WHERE id = 'finance_admin' AND NOT ('finance.refund' = ANY (permissions));

-- Notification types for payments
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (
  'new_request', 'request_accepted', 'request_declined', 'new_message', 'result_reported',
  'result_confirmed', 'result_disputed', 'match_cancelled', 'match_updated',
  'booking_confirmed', 'booking_cancelled', 'announcement', 'account_notice',
  'payment_received', 'payment_refunded'
));

-- ---------------------------------------------------------------- state transitions (service only)
-- Called by the API after a VERIFIED gateway signal. Idempotent.
-- Returns: paid | already_paid | refund_due | unknown_payment
CREATE OR REPLACE FUNCTION public.apex_payment_succeeded(p_payment_id UUID, p_provider_payment_id TEXT, p_amount_minor INTEGER)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_p public.payments;
  v_b public.turf_bookings;
  v_courts INTEGER;
BEGIN
  SELECT * INTO v_p FROM public.payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unknown_payment'; END IF;
  IF v_p.status IN ('paid', 'refund_due', 'refunded', 'partially_refunded') THEN RETURN 'already_paid'; END IF;
  IF p_amount_minor IS NOT NULL AND p_amount_minor <> v_p.amount_minor THEN
    UPDATE public.payments SET status = 'failed', failure_reason = format('Amount mismatch: expected %s, got %s', v_p.amount_minor, p_amount_minor), updated_at = NOW() WHERE id = v_p.id;
    RETURN 'amount_mismatch';
  END IF;

  UPDATE public.payments SET status = 'paid', provider_payment_id = coalesce(p_provider_payment_id, provider_payment_id),
         paid_at = NOW(), updated_at = NOW(), failure_reason = NULL
   WHERE id = v_p.id;

  SELECT * INTO v_b FROM public.turf_bookings WHERE id = v_p.booking_id FOR UPDATE;
  IF v_b.status = 'pending_payment' THEN
    UPDATE public.turf_bookings SET status = 'confirmed', paid_at = NOW(), hold_expires_at = NULL, payment_id = v_p.id WHERE id = v_b.id;
  ELSIF v_b.status = 'cancelled' THEN
    -- Paid after the hold was released: re-confirm if the court is still free
    SELECT courts INTO v_courts FROM public.turfs WHERE id = v_b.turf_id FOR UPDATE;
    IF v_b.booking_date >= CURRENT_DATE AND v_b.cancelled_at IS NOT NULL AND v_b.hold_expires_at IS NOT NULL
       AND public.apex_courts_taken(v_b.turf_id, v_b.booking_date, v_b.slot_hour) < v_courts
       AND NOT EXISTS (SELECT 1 FROM public.turf_bookings x WHERE x.user_id = v_b.user_id AND x.booking_date = v_b.booking_date
                       AND x.slot_hour = v_b.slot_hour AND x.status IN ('confirmed', 'pending_payment') AND x.id <> v_b.id) THEN
      UPDATE public.turf_bookings SET status = 'confirmed', cancelled_at = NULL, paid_at = NOW(), hold_expires_at = NULL, payment_id = v_p.id WHERE id = v_b.id;
    ELSE
      UPDATE public.payments SET status = 'refund_due', failure_reason = 'Paid after the booking hold expired and the court was taken', updated_at = NOW() WHERE id = v_p.id;
      INSERT INTO public.notifications (user_id, type, title, body, data)
      VALUES (v_p.user_id, 'account_notice', 'Payment received, booking unavailable',
              'Your payment arrived after the court was released. You will get a full refund.',
              jsonb_build_object('kind', 'payment', 'payment_id', v_p.id));
      RETURN 'refund_due';
    END IF;
  ELSE
    UPDATE public.turf_bookings SET paid_at = NOW(), payment_id = v_p.id WHERE id = v_b.id;
  END IF;

  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (v_p.user_id, 'payment_received', 'Payment received ✅',
          format('%s %s paid · booking %s confirmed', v_p.currency, to_char(v_p.amount_minor / 100.0, 'FM999999990.00'), v_b.code),
          jsonb_build_object('payment_id', v_p.id, 'booking_id', v_b.id));
  RETURN 'paid';
END;
$$;

CREATE OR REPLACE FUNCTION public.apex_payment_failed(p_payment_id UUID, p_reason TEXT)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.payments SET status = 'failed', failure_reason = left(coalesce(p_reason, 'Payment failed'), 300), updated_at = NOW()
   WHERE id = p_payment_id AND status = 'created';
  RETURN CASE WHEN FOUND THEN 'failed' ELSE 'ignored' END;
END;
$$;

-- Refunds are recorded after the gateway accepted them. Each gateway refund id
-- counts once, whether it arrives from the admin action or a webhook.
CREATE OR REPLACE FUNCTION public.apex_payment_refunded(p_payment_id UUID, p_amount_minor INTEGER, p_note TEXT, p_provider_refund_id TEXT, p_created_by UUID DEFAULT NULL)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_p public.payments;
  v_total INTEGER;
BEGIN
  SELECT * INTO v_p FROM public.payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unknown_payment'; END IF;
  IF v_p.status NOT IN ('paid', 'refund_due', 'partially_refunded', 'refunded') THEN
    RAISE EXCEPTION 'Only paid payments can be refunded (status %)', v_p.status;
  END IF;
  INSERT INTO public.payment_refunds (payment_id, provider_refund_id, amount_minor, created_by, note)
  VALUES (v_p.id, p_provider_refund_id, p_amount_minor, p_created_by, p_note)
  ON CONFLICT (payment_id, provider_refund_id) DO NOTHING;
  IF NOT FOUND THEN RETURN 'duplicate'; END IF;
  v_total := least(v_p.amount_minor, v_p.refunded_minor + p_amount_minor);
  UPDATE public.payments
     SET refunded_minor = v_total, refunded_at = NOW(), updated_at = NOW(),
         status = CASE WHEN v_total >= v_p.amount_minor THEN 'refunded' ELSE 'partially_refunded' END
   WHERE id = v_p.id;
  -- A fully refunded booking is no longer valid
  IF v_total >= v_p.amount_minor THEN
    UPDATE public.turf_bookings SET status = 'cancelled', cancelled_at = coalesce(cancelled_at, NOW())
     WHERE id = v_p.booking_id AND status <> 'cancelled';
  END IF;
  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (v_p.user_id, 'payment_refunded', 'Refund issued',
          format('%s %s refunded to your original payment method.', v_p.currency, to_char(p_amount_minor / 100.0, 'FM999999990.00')),
          jsonb_build_object('payment_id', v_p.id, 'note', p_note));
  RETURN CASE WHEN v_total >= v_p.amount_minor THEN 'refunded' ELSE 'partially_refunded' END;
END;
$$;

-- A paid booking that gets cancelled (by the player or an admin) owes a refund
CREATE OR REPLACE FUNCTION public.trg_booking_cancel_refund_due()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status = 'cancelled' AND OLD.status = 'confirmed' AND NEW.payment_id IS NOT NULL THEN
    UPDATE public.payments SET status = 'refund_due', updated_at = NOW(),
           failure_reason = 'Booking cancelled after payment'
     WHERE id = NEW.payment_id AND status = 'paid';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_booking_cancel_refund_due ON public.turf_bookings;
CREATE TRIGGER trg_booking_cancel_refund_due AFTER UPDATE OF status ON public.turf_bookings
  FOR EACH ROW EXECUTE FUNCTION public.trg_booking_cancel_refund_due();

-- Scheduled job: release unpaid holds and expire their checkouts
CREATE OR REPLACE FUNCTION public.apex_expire_payment_holds()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_holds INT;
  v_checkouts INT;
BEGIN
  UPDATE public.turf_bookings SET status = 'cancelled', cancelled_at = NOW()
   WHERE status = 'pending_payment' AND hold_expires_at <= NOW();
  GET DIAGNOSTICS v_holds = ROW_COUNT;
  UPDATE public.payments p SET status = 'expired', updated_at = NOW()
   WHERE p.status = 'created'
     AND (p.created_at < NOW() - interval '1 day'
          OR EXISTS (SELECT 1 FROM public.turf_bookings b WHERE b.id = p.booking_id AND b.status = 'cancelled'));
  GET DIAGNOSTICS v_checkouts = ROW_COUNT;
  RETURN jsonb_build_object('holds_released', v_holds, 'checkouts_expired', v_checkouts);
END;
$$;

-- Admin audit for refunds (called by the API AS the admin, after the gateway accepted the refund)
CREATE OR REPLACE FUNCTION public.apex_admin_log_refund(p_payment_id UUID, p_amount_minor INTEGER, p_reason TEXT, p_provider_refund_id TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.assert_admin_permission('finance.refund');
  PERFORM public.assert_reason(p_reason);
  PERFORM public.admin_log('payment.refund', 'payment', p_payment_id::text, p_reason, NULL,
    jsonb_build_object('amount_minor', p_amount_minor, 'provider_refund_id', p_provider_refund_id));
END;
$$;

REVOKE ALL ON FUNCTION public.apex_payment_succeeded(UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apex_payment_failed(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apex_payment_refunded(UUID, INTEGER, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apex_expire_payment_holds() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apex_admin_log_refund(UUID, INTEGER, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apex_admin_log_refund(UUID, INTEGER, TEXT, TEXT) TO authenticated;
