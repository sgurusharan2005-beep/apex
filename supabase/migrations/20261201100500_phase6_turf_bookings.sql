-- APEX Phase 6: Turf & Court Booking
-- Run after phase2–phase4 schemas (and migrations/) when moving off demo mode.
-- Demo mode keeps bookings in the browser; this is the production shape.

-- 1. Partner venues
CREATE TABLE IF NOT EXISTS public.turfs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  area TEXT NOT NULL,
  sports TEXT[] NOT NULL,
  price_per_hour INTEGER NOT NULL CHECK (price_per_hour > 0),
  courts INTEGER NOT NULL CHECK (courts > 0),
  rating NUMERIC(2,1) DEFAULT 4.5,
  surface TEXT,
  amenities TEXT[] DEFAULT '{}',
  open_hour INTEGER NOT NULL DEFAULT 6,
  close_hour INTEGER NOT NULL DEFAULT 22,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Bookings (one row = one court for one hour)
CREATE TABLE IF NOT EXISTS public.turf_bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  turf_id TEXT NOT NULL REFERENCES public.turfs(id),
  sport TEXT NOT NULL,
  booking_date DATE NOT NULL,
  slot_hour INTEGER NOT NULL CHECK (slot_hour BETWEEN 0 AND 23),
  price INTEGER NOT NULL,
  payment TEXT NOT NULL DEFAULT 'pay_at_venue',
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'cancelled')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  cancelled_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_turf_bookings_slot
  ON public.turf_bookings (turf_id, booking_date, slot_hour) WHERE status = 'confirmed';

-- A player can't hold two confirmed bookings for the same hour
CREATE UNIQUE INDEX IF NOT EXISTS uq_turf_bookings_user_slot
  ON public.turf_bookings (user_id, booking_date, slot_hour) WHERE status = 'confirmed';

-- 3. Capacity guard: never book more courts than the venue has (row-locked)
CREATE OR REPLACE FUNCTION public.rpc_book_turf(
  p_turf_id TEXT, p_sport TEXT, p_date DATE, p_hour INTEGER
) RETURNS public.turf_bookings
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_turf public.turfs;
  v_taken INTEGER;
  v_row public.turf_bookings;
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

  SELECT COUNT(*) INTO v_taken FROM public.turf_bookings
   WHERE turf_id = p_turf_id AND booking_date = p_date AND slot_hour = p_hour AND status = 'confirmed';
  IF v_taken >= v_turf.courts THEN RAISE EXCEPTION 'Slot fully booked'; END IF;

  INSERT INTO public.turf_bookings (code, user_id, turf_id, sport, booking_date, slot_hour, price)
  VALUES ('APX-' || upper(substr(md5(random()::text), 1, 5)), auth.uid(), p_turf_id, p_sport, p_date, p_hour, v_turf.price_per_hour)
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;

-- 4. Row Level Security
ALTER TABLE public.turfs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.turf_bookings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone can view active turfs" ON public.turfs;
CREATE POLICY "Anyone can view active turfs" ON public.turfs
  FOR SELECT USING (is_active);

DROP POLICY IF EXISTS "Users view own bookings" ON public.turf_bookings;
CREATE POLICY "Users view own bookings" ON public.turf_bookings
  FOR SELECT USING (auth.uid() = user_id);

-- Inserts go through rpc_book_turf only (capacity check); users may cancel their own
DROP POLICY IF EXISTS "Users cancel own bookings" ON public.turf_bookings;
CREATE POLICY "Users cancel own bookings" ON public.turf_bookings
  FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (status = 'cancelled');
