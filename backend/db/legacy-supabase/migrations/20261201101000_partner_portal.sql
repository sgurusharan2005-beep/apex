-- ============================================================================
-- APEX Migration 03: Partner Portal Schema, Storage, Seed & RPCs (Phase 1)
-- Idempotent, RLS-enforced, SECURITY DEFINER hardened (SET search_path = public)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. PARTNERS TABLE & RLS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.partners (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  business_name TEXT,
  contact_name TEXT,
  contact_phone TEXT,
  business_email TEXT,
  gstin TEXT,
  proof_doc_path TEXT,
  proof_doc_name TEXT,
  proof_doc_type TEXT,
  proof_doc_size INTEGER,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending_review', 'approved', 'rejected', 'suspended')),
  rejection_reason TEXT,
  agreement_accepted BOOLEAN NOT NULL DEFAULT FALSE,
  completion_percentage INTEGER NOT NULL DEFAULT 0
    CHECK (completion_percentage IN (0, 20, 40, 60, 80, 100)),
  submitted_at TIMESTAMPTZ,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.partners ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Partners view own record" ON public.partners;
CREATE POLICY "Partners view own record"
  ON public.partners FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

DROP POLICY IF EXISTS "Partners insert own record" ON public.partners;
CREATE POLICY "Partners insert own record"
  ON public.partners FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "Partners update own record" ON public.partners;
CREATE POLICY "Partners update own record"
  ON public.partners FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- Prevent partners from tampering with verification status, timestamps, or completion %
CREATE OR REPLACE FUNCTION public.trg_protect_partner_admin_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_setting('apex.allow_partner_status_write', true) != 'true' AND current_user != 'postgres' THEN
    IF NEW.status IS DISTINCT FROM OLD.status
       OR NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason
       OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
       OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at
       OR NEW.completion_percentage IS DISTINCT FROM OLD.completion_percentage THEN
      RAISE EXCEPTION 'Direct modification of partner verification status or completion is forbidden. Use official RPCs.';
    END IF;
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_partners_protect_fields ON public.partners;
CREATE TRIGGER trg_partners_protect_fields
  BEFORE UPDATE ON public.partners
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_protect_partner_admin_fields();

-- ----------------------------------------------------------------------------
-- 2. EXTEND TURFS TABLE & ADD TURF_SPORTS CHILD TABLE (Approved A1)
-- ----------------------------------------------------------------------------
ALTER TABLE public.turfs
  ADD COLUMN IF NOT EXISTS owner_partner_id UUID REFERENCES public.partners(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS address TEXT,
  ADD COLUMN IF NOT EXISTS city TEXT DEFAULT 'Chennai',
  ADD COLUMN IF NOT EXISTS pin_code TEXT,
  ADD COLUMN IF NOT EXISTS maps_url TEXT,
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS photos TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_turfs_owner_partner
  ON public.turfs (owner_partner_id)
  WHERE owner_partner_id IS NOT NULL;

DROP POLICY IF EXISTS "Anyone can view active turfs" ON public.turfs;
CREATE POLICY "Anyone can view active approved turfs"
  ON public.turfs FOR SELECT
  TO anon, authenticated
  USING (
    (is_active = TRUE AND (
      owner_partner_id IS NULL OR EXISTS (
        SELECT 1 FROM public.partners p
        WHERE p.id = owner_partner_id AND p.status = 'approved'
      )
    ))
    OR owner_partner_id = auth.uid()
  );

CREATE TABLE IF NOT EXISTS public.turf_sports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  turf_id TEXT NOT NULL REFERENCES public.turfs(id) ON DELETE CASCADE,
  sport TEXT NOT NULL,
  courts INTEGER NOT NULL CHECK (courts BETWEEN 1 AND 50),
  surface TEXT NOT NULL DEFAULT 'Standard court',
  price_per_hour INTEGER NOT NULL CHECK (price_per_hour > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (turf_id, sport)
);

CREATE INDEX IF NOT EXISTS idx_turf_sports_turf_id
  ON public.turf_sports (turf_id);

CREATE INDEX IF NOT EXISTS idx_turf_sports_sport
  ON public.turf_sports (sport);

ALTER TABLE public.turf_sports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public view active turf sports" ON public.turf_sports;
CREATE POLICY "Public view active turf sports"
  ON public.turf_sports FOR SELECT
  TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.turfs t
      WHERE t.id = turf_id AND (
        (t.is_active = TRUE AND (
          t.owner_partner_id IS NULL OR EXISTS (
            SELECT 1 FROM public.partners p
            WHERE p.id = t.owner_partner_id AND p.status = 'approved'
          )
        ))
        OR t.owner_partner_id = auth.uid()
      )
    )
  );

-- ----------------------------------------------------------------------------
-- 3. SEED EXISTING 8 VENUES INTO TURFS & TURF_SPORTS (owner_partner_id = NULL)
-- ----------------------------------------------------------------------------
INSERT INTO public.turfs (id, name, area, address, city, pin_code, sports, price_per_hour, courts, rating, surface, amenities, open_hour, close_hour, description, is_active, owner_partner_id)
VALUES
  ('turf-adyar-smash', 'Smash Arena', 'Adyar', '42 Sardar Patel Rd, Gandhi Nagar, Adyar, Chennai', 'Chennai', '600020', ARRAY['badminton', 'tabletennis'], 350, 4, 4.7, 'Wooden indoor courts', ARRAY['AC', 'Parking', 'Racket rental', 'Showers', 'Drinking water'], 6, 22, 'Air-conditioned indoor hall with competition-grade teak courts and pro lighting.', TRUE, NULL),
  ('turf-guindy-ace', 'Ace Tennis Centre', 'Guindy', '18 Race Course Rd, Guindy Institutional Area, Chennai', 'Chennai', '600032', ARRAY['tennis'], 600, 3, 4.6, 'Synthetic hard court', ARRAY['Floodlights', 'Parking', 'Ball machine', 'Locker room'], 6, 22, 'ITF-spec acrylic hard courts with LED floodlights for early morning and night singles.', TRUE, NULL),
  ('turf-velachery-paddle', 'Paddle Hub', 'Velachery', '105 100 Feet Bypass Rd, Vijayanagar, Velachery, Chennai', 'Chennai', '600042', ARRAY['pickleball', 'tennis'], 450, 3, 4.5, 'Cushioned acrylic', ARRAY['Floodlights', 'Paddle rental', 'Cafe', 'Parking'], 6, 22, 'Dedicated pickleball and mini-tennis facility with cushioned tournament surfacing.', TRUE, NULL),
  ('turf-annanagar-wall', 'Strike & Spare Bowling Lounge', 'Anna Nagar', '2nd Avenue, Block AC, Anna Nagar, Chennai', 'Chennai', '600040', ARRAY['bowling'], 400, 4, 4.8, 'Hardwood 10-pin bowling lanes', ARRAY['AC', 'Shoe rental', 'Cafe', 'Seating lounge'], 6, 22, 'Automated 10-pin lanes set up for competitive 1v1 head-to-head frames and casual matches.', TRUE, NULL),
  ('turf-tnagar-spin', 'Spin Point TT Academy', 'T. Nagar', '14 North Usman Rd, T. Nagar, Chennai', 'Chennai', '600017', ARRAY['tabletennis'], 200, 6, 4.4, 'ITTF tables, sprung floor', ARRAY['AC', 'Bat rental', 'Coaching', 'Drinking water'], 6, 22, 'Six tournament ITTF tables spaced cleanly with anti-glare overhead lighting.', TRUE, NULL),
  ('turf-adyar-cue', 'Cue Masters Lounge', 'Adyar', '7 LB Road, Indira Nagar, Adyar, Chennai', 'Chennai', '600020', ARRAY['snooker'], 300, 5, 4.6, 'Full-size snooker tables', ARRAY['AC', 'Cafe', 'Parking', 'Cue rack'], 6, 22, 'Quiet, well-maintained 12ft tournament snooker tables ideal for 1v1 frame challenges.', TRUE, NULL),
  ('turf-omr-multisport', 'OMR Multi-Sport Dome', 'OMR', '88 Rajiv Gandhi Salai (OMR), Thoraipakkam, Chennai', 'Chennai', '600097', ARRAY['badminton', 'bowling', 'pickleball'], 380, 6, 4.5, 'Indoor dome, mixed courts', ARRAY['AC', 'Parking', 'Showers', 'Cafe', 'First aid'], 6, 22, 'All-weather multi-sport dome along OMR with badminton, pickleball courts and bowling lanes.', TRUE, NULL),
  ('turf-guindy-shuttle', 'Shuttle Republic', 'Guindy', '29 SIDCO Industrial Estate, Guindy, Chennai', 'Chennai', '600032', ARRAY['badminton'], 300, 5, 4.3, 'Synthetic mat courts', ARRAY['Parking', 'Shuttle sales', 'Drinking water'], 6, 22, 'Five high-ceiling Yonex-style synthetic mat courts tailored for fast 1v1 singles.', TRUE, NULL)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.turf_sports (turf_id, sport, courts, surface, price_per_hour)
VALUES
  ('turf-adyar-smash', 'badminton', 4, 'Wooden indoor courts', 350),
  ('turf-adyar-smash', 'tabletennis', 4, 'Wooden indoor courts', 350),
  ('turf-guindy-ace', 'tennis', 3, 'Synthetic hard court', 600),
  ('turf-velachery-paddle', 'pickleball', 3, 'Cushioned acrylic', 450),
  ('turf-velachery-paddle', 'tennis', 3, 'Cushioned acrylic', 450),
  ('turf-annanagar-wall', 'bowling', 4, 'Hardwood 10-pin bowling lanes', 400),
  ('turf-tnagar-spin', 'tabletennis', 6, 'ITTF tables, sprung floor', 200),
  ('turf-adyar-cue', 'snooker', 5, 'Full-size snooker tables', 300),
  ('turf-omr-multisport', 'badminton', 6, 'Indoor dome, mixed courts', 380),
  ('turf-omr-multisport', 'bowling', 6, 'Indoor dome, mixed courts', 380),
  ('turf-omr-multisport', 'pickleball', 6, 'Indoor dome, mixed courts', 380),
  ('turf-guindy-shuttle', 'badminton', 5, 'Synthetic mat courts', 300)
ON CONFLICT (turf_id, sport) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 4. EXPAND NOTIFICATIONS.TYPE CHECK CONSTRAINT (Approved A4)
-- ----------------------------------------------------------------------------
ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;

ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check CHECK (
    type IN (
      'new_request', 'request_accepted', 'request_declined', 'new_message',
      'result_reported', 'result_confirmed', 'match_updated', 'result_disputed',
      'match_cancelled', 'booking_confirmed', 'booking_cancelled', 'booking_noshow',
      'partner_approved', 'partner_rejected', 'partner_suspended'
    )
  );

-- ----------------------------------------------------------------------------
-- 5. STORAGE BUCKETS: venue-photos (PUBLIC READ) & partner-docs (PRIVATE)
-- ----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public)
VALUES
  ('venue-photos', 'venue-photos', TRUE),
  ('partner-docs', 'partner-docs', FALSE)
ON CONFLICT (id) DO NOTHING;

-- venue-photos: public read, owner folder write/delete
DROP POLICY IF EXISTS "Public read venue photos" ON storage.objects;
CREATE POLICY "Public read venue photos"
  ON storage.objects FOR SELECT
  TO public
  USING (bucket_id = 'venue-photos');

DROP POLICY IF EXISTS "Partner upload venue photos" ON storage.objects;
CREATE POLICY "Partner upload venue photos"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'venue-photos'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Partner update venue photos" ON storage.objects;
CREATE POLICY "Partner update venue photos"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'venue-photos'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Partner delete venue photos" ON storage.objects;
CREATE POLICY "Partner delete venue photos"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'venue-photos'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- partner-docs (PRIVATE): strictly owner read/write/delete only
DROP POLICY IF EXISTS "Partner read own docs" ON storage.objects;
CREATE POLICY "Partner read own docs"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'partner-docs'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Partner upload own docs" ON storage.objects;
CREATE POLICY "Partner upload own docs"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'partner-docs'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Partner update own docs" ON storage.objects;
CREATE POLICY "Partner update own docs"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'partner-docs'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Partner delete own docs" ON storage.objects;
CREATE POLICY "Partner delete own docs"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'partner-docs'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- ----------------------------------------------------------------------------
-- 6. PARTNER REGISTRATION & VERIFICATION RPCS (PHASE 1)
-- ----------------------------------------------------------------------------

-- Compute completion percentage strictly from saved partner, turf & turf_sports rows
CREATE OR REPLACE FUNCTION public.calculate_partner_completion(p_partner_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_partner public.partners;
  v_turf public.turfs;
  v_sports_count INTEGER := 0;
  v_priced_count INTEGER := 0;
  v_pct INTEGER := 0;
BEGIN
  SELECT * INTO v_partner FROM public.partners WHERE id = p_partner_id;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  SELECT * INTO v_turf FROM public.turfs WHERE owner_partner_id = p_partner_id LIMIT 1;

  -- Step 1: BUSINESS (+20%)
  IF v_partner.business_name IS NOT NULL
     AND length(trim(v_partner.business_name)) BETWEEN 2 AND 60
     AND v_partner.contact_name IS NOT NULL
     AND length(trim(v_partner.contact_name)) >= 2
     AND v_partner.contact_phone IS NOT NULL
     AND length(trim(v_partner.contact_phone)) >= 10
     AND v_partner.business_email IS NOT NULL
     AND v_partner.business_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    v_pct := v_pct + 20;
  END IF;

  -- Step 2: LOCATION (+20%)
  IF v_turf.id IS NOT NULL
     AND v_turf.name IS NOT NULL AND length(trim(v_turf.name)) >= 2
     AND v_turf.address IS NOT NULL AND length(trim(v_turf.address)) >= 5
     AND v_turf.area IS NOT NULL AND length(trim(v_turf.area)) >= 2
     AND v_turf.city IS NOT NULL AND length(trim(v_turf.city)) >= 2
     AND v_turf.pin_code IS NOT NULL AND v_turf.pin_code ~ '^\d{6}$' THEN
    v_pct := v_pct + 20;
  END IF;

  -- Step 3 & 4: SPORTS & COURTS (+20%) + HOURS & PRICING (+20%)
  IF v_turf.id IS NOT NULL THEN
    SELECT COUNT(*), COUNT(*) FILTER (WHERE price_per_hour > 0)
      INTO v_sports_count, v_priced_count
      FROM public.turf_sports
      WHERE turf_id = v_turf.id;

    IF v_sports_count > 0 THEN
      v_pct := v_pct + 20;
    END IF;

    IF v_sports_count > 0
       AND v_priced_count = v_sports_count
       AND v_turf.open_hour BETWEEN 0 AND 23
       AND v_turf.close_hour BETWEEN 1 AND 24
       AND v_turf.close_hour > v_turf.open_hour THEN
      v_pct := v_pct + 20;
    END IF;
  END IF;

  -- Step 5: PHOTOS (1..6) & PROOF DOC (+20%)
  IF v_turf.id IS NOT NULL
     AND COALESCE(array_length(v_turf.photos, 1), 0) BETWEEN 1 AND 6
     AND v_partner.proof_doc_path IS NOT NULL
     AND length(trim(v_partner.proof_doc_path)) > 0 THEN
    v_pct := v_pct + 20;
  END IF;

  RETURN v_pct;
END;
$$;

-- Save a single registration step (1..5) safely and recompute completion %
CREATE OR REPLACE FUNCTION public.rpc_save_partner_step(p_step INTEGER, p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_turf_id TEXT;
  v_partner public.partners;
  v_turf public.turfs;
  v_item JSONB;
  v_kv RECORD;
  v_sports TEXT[] := '{}';
  v_min_price INTEGER := 0;
  v_total_courts INTEGER := 0;
  v_first_surface TEXT := 'Standard court';
  v_photos TEXT[] := '{}';
  v_amenities TEXT[] := '{}';
  v_pct INTEGER;
  v_gstin TEXT;
  v_maps_url TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  v_uid := auth.uid();

  IF p_step NOT BETWEEN 1 AND 5 THEN
    RAISE EXCEPTION 'Invalid registration step: %', p_step;
  END IF;

  PERFORM set_config('apex.allow_partner_status_write', 'true', true);

  INSERT INTO public.partners (id, contact_phone)
  VALUES (v_uid, NULLIF(trim(COALESCE(p_payload->>'contact_phone', '')), ''))
  ON CONFLICT (id) DO NOTHING;

  SELECT * INTO v_partner FROM public.partners WHERE id = v_uid FOR UPDATE;
  IF v_partner.status NOT IN ('draft', 'rejected') THEN
    RAISE EXCEPTION 'Cannot edit registration wizard while status is %', v_partner.status;
  END IF;

  v_turf_id := 'turf-p-' || replace(v_uid::text, '-', '');

  IF p_step = 1 THEN
    IF length(trim(COALESCE(p_payload->>'business_name', ''))) NOT BETWEEN 2 AND 60 THEN
      RAISE EXCEPTION 'Business name must be 2 to 60 characters';
    END IF;
    IF length(trim(COALESCE(p_payload->>'contact_name', ''))) < 2 THEN
      RAISE EXCEPTION 'Contact person name is required';
    END IF;
    IF COALESCE(p_payload->>'business_email', '') !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
      RAISE EXCEPTION 'Valid business email is required';
    END IF;
    v_gstin := upper(trim(COALESCE(p_payload->>'gstin', '')));
    IF v_gstin != '' AND v_gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$' THEN
      RAISE EXCEPTION 'Invalid GSTIN format';
    END IF;

    UPDATE public.partners
    SET
      business_name = trim(p_payload->>'business_name'),
      contact_name = trim(p_payload->>'contact_name'),
      contact_phone = COALESCE(NULLIF(trim(p_payload->>'contact_phone'), ''), contact_phone),
      business_email = lower(trim(p_payload->>'business_email')),
      gstin = NULLIF(v_gstin, ''),
      updated_at = NOW()
    WHERE id = v_uid;

  ELSIF p_step = 2 THEN
    IF length(trim(COALESCE(p_payload->>'venue_name', ''))) < 2 THEN
      RAISE EXCEPTION 'Venue name is required';
    END IF;
    IF length(trim(COALESCE(p_payload->>'address', ''))) < 5 THEN
      RAISE EXCEPTION 'Full address is required';
    END IF;
    IF length(trim(COALESCE(p_payload->>'area', ''))) < 2 THEN
      RAISE EXCEPTION 'Area/locality is required';
    END IF;
    IF length(trim(COALESCE(p_payload->>'city', ''))) < 2 THEN
      RAISE EXCEPTION 'City is required';
    END IF;
    IF COALESCE(p_payload->>'pin_code', '') !~ '^\d{6}$' THEN
      RAISE EXCEPTION 'PIN code must be 6 digits';
    END IF;
    v_maps_url := trim(COALESCE(p_payload->>'maps_url', ''));
    IF v_maps_url != '' AND v_maps_url !~* '^https?://(www\.)?(google\.com/maps|maps\.google\.|maps\.app\.goo\.gl|goo\.gl/maps)' THEN
      RAISE EXCEPTION 'Please enter a valid Google Maps URL';
    END IF;

    INSERT INTO public.turfs (id, owner_partner_id, name, area, address, city, pin_code, maps_url, sports, price_per_hour, courts, is_active)
    VALUES (
      v_turf_id, v_uid,
      trim(p_payload->>'venue_name'),
      trim(p_payload->>'area'),
      trim(p_payload->>'address'),
      trim(p_payload->>'city'),
      trim(p_payload->>'pin_code'),
      NULLIF(v_maps_url, ''),
      ARRAY['badminton'], 1, 1, FALSE
    )
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      area = EXCLUDED.area,
      address = EXCLUDED.address,
      city = EXCLUDED.city,
      pin_code = EXCLUDED.pin_code,
      maps_url = EXCLUDED.maps_url,
      updated_at = NOW();

  ELSIF p_step = 3 THEN
    SELECT * INTO v_turf FROM public.turfs WHERE id = v_turf_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Complete Location (Step 2) first';
    END IF;
    IF jsonb_typeof(p_payload->'sports') != 'array' OR jsonb_array_length(p_payload->'sports') = 0 THEN
      RAISE EXCEPTION 'Select at least one sport';
    END IF;

    DELETE FROM public.turf_sports WHERE turf_id = v_turf_id;
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_payload->'sports') LOOP
      IF COALESCE((v_item->>'courts')::integer, 0) NOT BETWEEN 1 AND 50 THEN
        RAISE EXCEPTION 'Courts per sport must be between 1 and 50';
      END IF;
      IF length(trim(COALESCE(v_item->>'surface', ''))) < 2 THEN
        RAISE EXCEPTION 'Surface type is required for every selected sport';
      END IF;

      INSERT INTO public.turf_sports (turf_id, sport, courts, surface, price_per_hour)
      VALUES (
        v_turf_id,
        v_item->>'sport',
        (v_item->>'courts')::integer,
        trim(v_item->>'surface'),
        GREATEST(1, COALESCE((v_item->>'price_per_hour')::integer, 300))
      );

      v_sports := array_append(v_sports, v_item->>'sport');
      v_total_courts := GREATEST(v_total_courts, (v_item->>'courts')::integer);
      IF v_first_surface = 'Standard court' THEN
        v_first_surface := trim(v_item->>'surface');
      END IF;
    END LOOP;

    UPDATE public.turfs
    SET sports = v_sports, courts = GREATEST(1, v_total_courts), surface = v_first_surface, updated_at = NOW()
    WHERE id = v_turf_id;

  ELSIF p_step = 4 THEN
    SELECT * INTO v_turf FROM public.turfs WHERE id = v_turf_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Complete Location and Sports first';
    END IF;
    IF COALESCE((p_payload->>'open_hour')::integer, -1) NOT BETWEEN 0 AND 23
       OR COALESCE((p_payload->>'close_hour')::integer, -1) NOT BETWEEN 1 AND 24
       OR (p_payload->>'close_hour')::integer <= (p_payload->>'open_hour')::integer THEN
      RAISE EXCEPTION 'Closing hour must be after opening hour';
    END IF;

    IF jsonb_typeof(p_payload->'prices') = 'object' THEN
      FOR v_kv IN SELECT key, value FROM jsonb_each_text(p_payload->'prices') LOOP
        IF (v_kv.value)::integer <= 0 THEN
          RAISE EXCEPTION 'Price per hour must be a positive whole number';
        END IF;
        UPDATE public.turf_sports
        SET price_per_hour = (v_kv.value)::integer, updated_at = NOW()
        WHERE turf_id = v_turf_id AND sport = v_kv.key;
        IF v_min_price = 0 OR (v_kv.value)::integer < v_min_price THEN
          v_min_price := (v_kv.value)::integer;
        END IF;
      END LOOP;
    END IF;

    IF jsonb_typeof(p_payload->'amenities') = 'array' THEN
      SELECT COALESCE(array_agg(val), '{}') INTO v_amenities
      FROM jsonb_array_elements_text(p_payload->'amenities') AS val;
    END IF;

    UPDATE public.turfs
    SET
      open_hour = (p_payload->>'open_hour')::integer,
      close_hour = (p_payload->>'close_hour')::integer,
      price_per_hour = COALESCE(NULLIF(v_min_price, 0), price_per_hour),
      amenities = v_amenities,
      updated_at = NOW()
    WHERE id = v_turf_id;

  ELSIF p_step = 5 THEN
    SELECT * INTO v_turf FROM public.turfs WHERE id = v_turf_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Complete previous steps first';
    END IF;
    IF jsonb_typeof(p_payload->'photos') != 'array'
       OR jsonb_array_length(p_payload->'photos') NOT BETWEEN 1 AND 6 THEN
      RAISE EXCEPTION 'Upload 1 to 6 venue photos';
    END IF;
    IF length(trim(COALESCE(p_payload->>'proof_doc_path', ''))) = 0 THEN
      RAISE EXCEPTION 'Ownership or business proof document is required';
    END IF;

    SELECT COALESCE(array_agg(val), '{}') INTO v_photos
    FROM jsonb_array_elements_text(p_payload->'photos') AS val;

    UPDATE public.turfs
    SET photos = v_photos, updated_at = NOW()
    WHERE id = v_turf_id;

    UPDATE public.partners
    SET
      proof_doc_path = trim(p_payload->>'proof_doc_path'),
      proof_doc_name = trim(COALESCE(p_payload->>'proof_doc_name', 'proof')),
      proof_doc_type = trim(COALESCE(p_payload->>'proof_doc_type', 'application/pdf')),
      proof_doc_size = COALESCE((p_payload->>'proof_doc_size')::integer, 0),
      updated_at = NOW()
    WHERE id = v_uid;
  END IF;

  v_pct := public.calculate_partner_completion(v_uid);
  UPDATE public.partners SET completion_percentage = v_pct WHERE id = v_uid RETURNING * INTO v_partner;
  SELECT * INTO v_turf FROM public.turfs WHERE id = v_turf_id;

  RETURN jsonb_build_object(
    'partner', to_jsonb(v_partner),
    'turf', to_jsonb(v_turf),
    'sports', COALESCE((SELECT jsonb_agg(to_jsonb(ts)) FROM public.turf_sports ts WHERE ts.turf_id = v_turf_id), '[]'::jsonb)
  );
END;
$$;

-- Submit 100%-complete partner registration for verification
CREATE OR REPLACE FUNCTION public.rpc_submit_partner_for_review(p_agreement_accepted BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_partner public.partners;
  v_pct INTEGER;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  v_uid := auth.uid();
  IF p_agreement_accepted IS NOT TRUE THEN
    RAISE EXCEPTION 'You must accept the APEX Partner terms before submitting';
  END IF;

  SELECT * INTO v_partner FROM public.partners WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Partner record not found';
  END IF;
  IF v_partner.status NOT IN ('draft', 'rejected') THEN
    RAISE EXCEPTION 'Cannot submit partner with status %', v_partner.status;
  END IF;

  v_pct := public.calculate_partner_completion(v_uid);
  IF v_pct < 100 THEN
    RAISE EXCEPTION 'Registration must be 100%% complete before submission (currently %%%)', v_pct;
  END IF;

  PERFORM set_config('apex.allow_partner_status_write', 'true', true);

  UPDATE public.partners
  SET
    status = 'pending_review',
    agreement_accepted = TRUE,
    completion_percentage = 100,
    rejection_reason = NULL,
    submitted_at = NOW(),
    updated_at = NOW()
  WHERE id = v_uid
  RETURNING * INTO v_partner;

  RETURN to_jsonb(v_partner);
END;
$$;

-- Service-role-only partner verification RPC (revoked from anon & authenticated)
CREATE OR REPLACE FUNCTION public.rpc_review_partner(
  p_partner_id UUID,
  p_decision TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_partner public.partners;
  v_notif_type TEXT;
  v_title TEXT;
  v_body TEXT;
BEGIN
  IF p_decision NOT IN ('approved', 'rejected', 'suspended') THEN
    RAISE EXCEPTION 'Invalid decision: %. Must be approved, rejected, or suspended.', p_decision;
  END IF;

  IF p_decision IN ('rejected', 'suspended') AND length(trim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'A reason is required when rejecting or suspending a partner.';
  END IF;

  SELECT * INTO v_partner FROM public.partners WHERE id = p_partner_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Partner not found: %', p_partner_id;
  END IF;

  PERFORM set_config('apex.allow_partner_status_write', 'true', true);

  UPDATE public.partners
  SET
    status = p_decision,
    rejection_reason = CASE WHEN p_decision = 'approved' THEN NULL ELSE trim(p_reason) END,
    reviewed_at = NOW(),
    updated_at = NOW()
  WHERE id = p_partner_id
  RETURNING * INTO v_partner;

  UPDATE public.turfs
  SET is_active = (p_decision = 'approved'), updated_at = NOW()
  WHERE owner_partner_id = p_partner_id;

  IF p_decision = 'approved' THEN
    v_notif_type := 'partner_approved';
    v_title := 'Venue Approved!';
    v_body := 'Your partner venue is verified and now live for players on APEX.';
  ELSIF p_decision = 'rejected' THEN
    v_notif_type := 'partner_rejected';
    v_title := 'Verification Needs Changes';
    v_body := format('Review feedback: %s', trim(p_reason));
  ELSE
    v_notif_type := 'partner_suspended';
    v_title := 'Venue Suspended';
    v_body := format('Your venue was suspended: %s', trim(p_reason));
  END IF;

  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (p_partner_id, v_notif_type, v_title, v_body, jsonb_build_object('partner_id', p_partner_id, 'status', p_decision));

  RETURN to_jsonb(v_partner);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_review_partner(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_review_partner(UUID, TEXT, TEXT) TO service_role;

-- ----------------------------------------------------------------------------
-- 7. PHASE 2: COURT BLOCKS, PLAYER BOOKING RPCS (A2/A3) & VENUE MANAGEMENT
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.turf_slot_blocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  turf_id TEXT NOT NULL REFERENCES public.turfs(id) ON DELETE CASCADE,
  sport TEXT NOT NULL,
  block_date DATE,
  slot_hour INTEGER NOT NULL CHECK (slot_hour BETWEEN 0 AND 23),
  courts_blocked INTEGER NOT NULL CHECK (courts_blocked > 0),
  reason TEXT DEFAULT 'Maintenance',
  is_recurring BOOLEAN NOT NULL DEFAULT FALSE,
  recurrence_dow INTEGER CHECK (recurrence_dow BETWEEN 0 AND 6),
  recurrence_end_date DATE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (is_recurring = FALSE AND block_date IS NOT NULL)
    OR (is_recurring = TRUE AND recurrence_dow IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_turf_slot_blocks_lookup
  ON public.turf_slot_blocks (turf_id, sport, block_date, slot_hour);

ALTER TABLE public.turf_slot_blocks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone can view slot blocks for active turfs" ON public.turf_slot_blocks;
CREATE POLICY "Anyone can view slot blocks for active turfs"
  ON public.turf_slot_blocks FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.turfs t
      WHERE t.id = turf_id AND (t.is_active OR t.owner_partner_id = auth.uid())
    )
  );

-- Safe aggregate view exposing ONLY per-slot booking counts (zero player PII)
CREATE OR REPLACE VIEW public.turf_slot_counts AS
SELECT
  turf_id,
  sport,
  booking_date,
  slot_hour,
  COUNT(*)::integer AS booked_count
FROM public.turf_bookings
WHERE status IN ('confirmed', 'checked_in')
GROUP BY turf_id, sport, booking_date, slot_hour;

GRANT SELECT ON public.turf_slot_counts TO anon, authenticated;

-- Extend turf_bookings for desk check-in, completion & no-show (Approved A2)
ALTER TABLE public.turf_bookings
  ADD COLUMN IF NOT EXISTS checked_in_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payment_collected BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
DECLARE
  v_con RECORD;
BEGIN
  FOR v_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.turf_bookings'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.turf_bookings DROP CONSTRAINT %I', v_con.conname);
  END LOOP;
END $$;

ALTER TABLE public.turf_bookings
  ADD CONSTRAINT turf_bookings_status_check
  CHECK (status IN ('confirmed', 'checked_in', 'completed', 'cancelled', 'no_show'));

DROP INDEX IF EXISTS public.idx_turf_bookings_slot;
CREATE INDEX IF NOT EXISTS idx_turf_bookings_slot
  ON public.turf_bookings (turf_id, sport, booking_date, slot_hour)
  WHERE status IN ('confirmed', 'checked_in');

DROP INDEX IF EXISTS public.uq_turf_bookings_user_slot;
CREATE UNIQUE INDEX IF NOT EXISTS uq_turf_bookings_user_slot
  ON public.turf_bookings (user_id, booking_date, slot_hour)
  WHERE status IN ('confirmed', 'checked_in');

-- Remove direct client UPDATE policy; all status transitions go through hardened RPCs
DROP POLICY IF EXISTS "Users cancel own bookings" ON public.turf_bookings;

-- Partners can read aggregate booking columns via RPC (no direct SELECT on player PII)

-- Atomic player booking RPC with partner approval check, per-sport capacity, slot blocks & IST time (Approved A3)
CREATE OR REPLACE FUNCTION public.rpc_book_turf(
  p_turf_id TEXT,
  p_sport TEXT,
  p_date DATE,
  p_hour INTEGER
)
RETURNS public.turf_bookings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_turf public.turfs;
  v_partner_status TEXT;
  v_sport_row public.turf_sports;
  v_cap INTEGER;
  v_price INTEGER;
  v_taken INTEGER;
  v_blocked INTEGER;
  v_active_count INTEGER;
  v_now_ist TIMESTAMP := (NOW() AT TIME ZONE 'Asia/Kolkata');
  v_code TEXT;
  v_attempt INTEGER := 0;
  v_row public.turf_bookings;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  v_uid := auth.uid();

  SELECT * INTO v_turf FROM public.turfs WHERE id = p_turf_id FOR UPDATE;
  IF NOT FOUND OR v_turf.is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'This turf is not currently available';
  END IF;

  IF v_turf.owner_partner_id IS NOT NULL THEN
    SELECT status INTO v_partner_status FROM public.partners WHERE id = v_turf.owner_partner_id;
    IF v_partner_status IS DISTINCT FROM 'approved' THEN
      RAISE EXCEPTION 'This venue is pending verification and cannot accept bookings yet';
    END IF;
  END IF;

  IF NOT (p_sport = ANY (v_turf.sports)) THEN
    RAISE EXCEPTION 'Sport not offered at this turf';
  END IF;
  IF p_hour < v_turf.open_hour OR p_hour >= v_turf.close_hour THEN
    RAISE EXCEPTION 'Selected hour is outside opening hours';
  END IF;
  IF (p_date + make_interval(hours => p_hour)) <= v_now_ist THEN
    RAISE EXCEPTION 'That time slot has already started';
  END IF;
  IF p_date > (v_now_ist::date + 14) THEN
    RAISE EXCEPTION 'Bookings open up to 14 days in advance';
  END IF;

  SELECT * INTO v_sport_row FROM public.turf_sports WHERE turf_id = p_turf_id AND sport = p_sport;
  v_cap := COALESCE(v_sport_row.courts, v_turf.courts);
  v_price := COALESCE(v_sport_row.price_per_hour, v_turf.price_per_hour);

  SELECT COUNT(*) INTO v_active_count
  FROM public.turf_bookings
  WHERE user_id = v_uid
    AND status IN ('confirmed', 'checked_in')
    AND booking_date >= v_now_ist::date;
  IF v_active_count >= 10 THEN
    RAISE EXCEPTION 'Limit reached: maximum 10 upcoming bookings';
  END IF;

  SELECT COUNT(*) INTO v_taken
  FROM public.turf_bookings
  WHERE turf_id = p_turf_id
    AND sport = p_sport
    AND booking_date = p_date
    AND slot_hour = p_hour
    AND status IN ('confirmed', 'checked_in');

  SELECT COALESCE(SUM(courts_blocked), 0) INTO v_blocked
  FROM public.turf_slot_blocks
  WHERE turf_id = p_turf_id
    AND sport = p_sport
    AND slot_hour = p_hour
    AND (
      (is_recurring = FALSE AND block_date = p_date)
      OR (
        is_recurring = TRUE
        AND recurrence_dow = EXTRACT(DOW FROM p_date)::integer
        AND (recurrence_end_date IS NULL OR p_date <= recurrence_end_date)
      )
    );

  IF (v_taken + v_blocked) >= v_cap THEN
    RAISE EXCEPTION 'That slot is fully booked or blocked';
  END IF;

  LOOP
    v_attempt := v_attempt + 1;
    v_code := 'APX-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 5));
    BEGIN
      INSERT INTO public.turf_bookings (code, user_id, turf_id, sport, booking_date, slot_hour, price)
      VALUES (v_code, v_uid, p_turf_id, p_sport, p_date, p_hour, v_price)
      RETURNING * INTO v_row;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      IF SQLERRM LIKE '%uq_turf_bookings_user_slot%' THEN
        RAISE EXCEPTION 'You already have a booking for that time slot';
      END IF;
      IF v_attempt >= 5 THEN
        RAISE EXCEPTION 'Could not reserve unique booking code, please retry';
      END IF;
    END;
  END LOOP;

  RETURN v_row;
END;
$$;

-- Hardened player cancellation RPC
CREATE OR REPLACE FUNCTION public.rpc_cancel_turf_booking(p_booking_id UUID)
RETURNS public.turf_bookings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_row public.turf_bookings;
  v_now_ist TIMESTAMP := (NOW() AT TIME ZONE 'Asia/Kolkata');
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  v_uid := auth.uid();

  SELECT * INTO v_row FROM public.turf_bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Booking not found';
  END IF;
  IF v_row.user_id != v_uid THEN
    RAISE EXCEPTION 'You can only cancel your own bookings';
  END IF;
  IF v_row.status != 'confirmed' THEN
    RAISE EXCEPTION 'Only confirmed bookings can be cancelled';
  END IF;
  IF (v_row.booking_date + make_interval(hours => v_row.slot_hour)) <= v_now_ist THEN
    RAISE EXCEPTION 'This booking has already started and cannot be cancelled';
  END IF;

  UPDATE public.turf_bookings
  SET status = 'cancelled', cancelled_at = NOW()
  WHERE id = p_booking_id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

-- Trigger generating player & partner booking notifications server-side
CREATE OR REPLACE FUNCTION public.fn_notify_turf_booking()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_turf public.turfs;
  v_slot_text TEXT;
BEGIN
  SELECT * INTO v_turf FROM public.turfs WHERE id = NEW.turf_id;
  v_slot_text := to_char(make_time(NEW.slot_hour, 0, 0), 'FMHH12 AM');

  IF TG_OP = 'INSERT' AND NEW.status = 'confirmed' THEN
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (
      NEW.user_id,
      'booking_confirmed',
      'Turf booked',
      format('%s, %s · %s · %s · code %s', v_turf.name, v_turf.area, NEW.booking_date, v_slot_text, NEW.code),
      jsonb_build_object('booking_id', NEW.id, 'turf_id', NEW.turf_id, 'code', NEW.code)
    );

    IF v_turf.owner_partner_id IS NOT NULL THEN
      INSERT INTO public.notifications (user_id, type, title, body, data)
      VALUES (
        v_turf.owner_partner_id,
        'booking_confirmed',
        'New court booking',
        format('%s · %s · %s at %s (%s)', NEW.code, NEW.sport, NEW.booking_date, v_slot_text, v_turf.name),
        jsonb_build_object('booking_id', NEW.id, 'turf_id', NEW.turf_id, 'code', NEW.code)
      );
    END IF;
  ELSIF TG_OP = 'UPDATE' AND OLD.status != NEW.status THEN
    IF NEW.status = 'cancelled' AND v_turf.owner_partner_id IS NOT NULL THEN
      INSERT INTO public.notifications (user_id, type, title, body, data)
      VALUES (
        v_turf.owner_partner_id,
        'booking_cancelled',
        'Booking cancelled',
        format('%s cancelled for %s at %s', NEW.code, NEW.booking_date, v_slot_text),
        jsonb_build_object('booking_id', NEW.id, 'turf_id', NEW.turf_id, 'code', NEW.code)
      );
    ELSIF NEW.status = 'no_show' THEN
      INSERT INTO public.notifications (user_id, type, title, body, data)
      VALUES (
        NEW.user_id,
        'booking_noshow',
        'Booking marked no-show',
        format('Your booking %s at %s on %s was marked as no-show.', NEW.code, v_turf.name, NEW.booking_date),
        jsonb_build_object('booking_id', NEW.id, 'turf_id', NEW.turf_id, 'code', NEW.code)
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_turf_booking ON public.turf_bookings;
CREATE TRIGGER trg_notify_turf_booking
  AFTER INSERT OR UPDATE ON public.turf_bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_notify_turf_booking();

-- Partner Venue Management RPC (update venue metadata, sports, courts, prices, hours, amenities, photos)
CREATE OR REPLACE FUNCTION public.rpc_update_partner_venue(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_partner public.partners;
  v_turf public.turfs;
  v_turf_id TEXT;
  v_item JSONB;
  v_sports TEXT[] := '{}';
  v_amenities TEXT[] := '{}';
  v_photos TEXT[] := '{}';
  v_min_price INTEGER := 0;
  v_total_courts INTEGER := 0;
  v_first_surface TEXT := 'Standard court';
  v_maps_url TEXT;
  v_open_hr INTEGER;
  v_close_hr INTEGER;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  v_uid := auth.uid();

  SELECT * INTO v_partner FROM public.partners WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Partner record not found';
  END IF;
  IF v_partner.status NOT IN ('approved', 'pending_review', 'rejected') THEN
    RAISE EXCEPTION 'Complete registration before editing your venue';
  END IF;

  SELECT * INTO v_turf FROM public.turfs WHERE owner_partner_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Venue listing not found';
  END IF;
  v_turf_id := v_turf.id;

  IF length(trim(COALESCE(p_payload->>'name', ''))) NOT BETWEEN 2 AND 80 THEN
    RAISE EXCEPTION 'Venue name must be 2 to 80 characters';
  END IF;
  IF length(trim(COALESCE(p_payload->>'address', ''))) < 5 THEN
    RAISE EXCEPTION 'Street address is required';
  END IF;
  IF length(trim(COALESCE(p_payload->>'area', ''))) < 2 OR length(trim(COALESCE(p_payload->>'city', ''))) < 2 THEN
    RAISE EXCEPTION 'Area and city are required';
  END IF;
  IF COALESCE(p_payload->>'pin_code', '') !~ '^\d{6}$' THEN
    RAISE EXCEPTION 'PIN code must be 6 digits';
  END IF;

  v_maps_url := NULLIF(trim(COALESCE(p_payload->>'maps_url', '')), '');
  IF v_maps_url IS NOT NULL AND v_maps_url !~* '^https?://' THEN
    RAISE EXCEPTION 'Maps URL must start with http:// or https://';
  END IF;

  v_open_hr := COALESCE((p_payload->>'open_hour')::integer, v_turf.open_hour);
  v_close_hr := COALESCE((p_payload->>'close_hour')::integer, v_turf.close_hour);
  IF v_open_hr NOT BETWEEN 0 AND 23 OR v_close_hr NOT BETWEEN 1 AND 24 OR v_close_hr <= v_open_hr THEN
    RAISE EXCEPTION 'Closing hour must be after opening hour';
  END IF;

  IF jsonb_typeof(p_payload->'sports') != 'array' OR jsonb_array_length(p_payload->'sports') = 0 THEN
    RAISE EXCEPTION 'Select at least 1 sport offered at your venue';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'sports') AS value
  LOOP
    IF COALESCE(v_item->>'sport', '') = '' THEN
      RAISE EXCEPTION 'Sport identifier missing';
    END IF;
    IF COALESCE((v_item->>'courts')::integer, 0) NOT BETWEEN 1 AND 50 THEN
      RAISE EXCEPTION 'Courts per sport must be between 1 and 50';
    END IF;
    IF COALESCE((v_item->>'price_per_hour')::integer, 0) <= 0 THEN
      RAISE EXCEPTION 'Hourly price must be greater than 0';
    END IF;
    v_sports := array_append(v_sports, v_item->>'sport');
    v_total_courts := v_total_courts + (v_item->>'courts')::integer;
    IF v_min_price = 0 OR (v_item->>'price_per_hour')::integer < v_min_price THEN
      v_min_price := (v_item->>'price_per_hour')::integer;
    END IF;
    IF v_first_surface = 'Standard court' AND length(trim(COALESCE(v_item->>'surface', ''))) > 0 THEN
      v_first_surface := trim(v_item->>'surface');
    END IF;
  END LOOP;

  IF jsonb_typeof(p_payload->'amenities') = 'array' THEN
    SELECT COALESCE(array_agg(val), '{}') INTO v_amenities
    FROM jsonb_array_elements_text(p_payload->'amenities') AS val;
  END IF;

  IF jsonb_typeof(p_payload->'photos') = 'array' THEN
    SELECT COALESCE(array_agg(val), '{}') INTO v_photos
    FROM jsonb_array_elements_text(p_payload->'photos') AS val;
    IF array_length(v_photos, 1) > 6 THEN
      RAISE EXCEPTION 'Maximum 6 venue photos allowed';
    END IF;
  ELSE
    v_photos := COALESCE(v_turf.photos, '{}');
  END IF;

  DELETE FROM public.turf_sports WHERE turf_id = v_turf_id;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'sports') AS value
  LOOP
    INSERT INTO public.turf_sports (turf_id, sport, courts, surface, price_per_hour)
    VALUES (
      v_turf_id,
      v_item->>'sport',
      (v_item->>'courts')::integer,
      COALESCE(NULLIF(trim(v_item->>'surface'), ''), 'Standard court'),
      (v_item->>'price_per_hour')::integer
    );
  END LOOP;

  UPDATE public.turfs
  SET
    name = trim(p_payload->>'name'),
    description = trim(COALESCE(p_payload->>'description', v_turf.description, '')),
    address = trim(p_payload->>'address'),
    area = trim(p_payload->>'area'),
    city = trim(p_payload->>'city'),
    pin_code = trim(p_payload->>'pin_code'),
    maps_url = v_maps_url,
    open_hour = v_open_hr,
    close_hour = v_close_hr,
    sports = v_sports,
    courts = GREATEST(1, v_total_courts),
    price_per_hour = GREATEST(1, v_min_price),
    surface = v_first_surface,
    amenities = v_amenities,
    photos = v_photos,
    updated_at = NOW()
  WHERE id = v_turf_id
  RETURNING * INTO v_turf;

  RETURN jsonb_build_object(
    'partner', to_jsonb(v_partner),
    'turf', to_jsonb(v_turf),
    'sports', COALESCE((SELECT jsonb_agg(to_jsonb(ts)) FROM public.turf_sports ts WHERE ts.turf_id = v_turf_id), '[]'::jsonb)
  );
END;
$$;

-- Partner visibility toggle RPC (approved partners only)
CREATE OR REPLACE FUNCTION public.rpc_toggle_venue_active(p_is_active BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_partner public.partners;
  v_turf public.turfs;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  v_uid := auth.uid();

  SELECT * INTO v_partner FROM public.partners WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Partner record not found';
  END IF;
  IF v_partner.status != 'approved' THEN
    RAISE EXCEPTION 'Only verified partners can toggle venue live visibility';
  END IF;

  UPDATE public.turfs
  SET is_active = COALESCE(p_is_active, FALSE), updated_at = NOW()
  WHERE owner_partner_id = v_uid
  RETURNING * INTO v_turf;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Partner venue listing not found';
  END IF;

  RETURN jsonb_build_object(
    'partner', to_jsonb(v_partner),
    'turf', to_jsonb(v_turf),
    'sports', COALESCE((SELECT jsonb_agg(to_jsonb(ts)) FROM public.turf_sports ts WHERE ts.turf_id = v_turf.id), '[]'::jsonb)
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. PHASE 3: COURT BLOCKS, PARTNER BOOKINGS & DESK CHECK-IN RPCS
-- ----------------------------------------------------------------------------

-- Block single or recurring court hours (owner-only, capacity-checked)
CREATE OR REPLACE FUNCTION public.rpc_block_turf_slots(
  p_sport TEXT,
  p_dates DATE[],
  p_hours INTEGER[],
  p_courts_blocked INTEGER,
  p_reason TEXT DEFAULT 'Maintenance',
  p_is_recurring BOOLEAN DEFAULT FALSE,
  p_recurrence_dows INTEGER[] DEFAULT NULL,
  p_recurrence_end_date DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_partner public.partners;
  v_turf public.turfs;
  v_sport_row public.turf_sports;
  v_d DATE;
  v_h INTEGER;
  v_dow INTEGER;
  v_taken INTEGER;
  v_blocked INTEGER;
  v_inserted JSONB := '[]'::jsonb;
  v_row public.turf_slot_blocks;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  v_uid := auth.uid();

  SELECT * INTO v_partner FROM public.partners WHERE id = v_uid;
  IF NOT FOUND OR v_partner.status != 'approved' THEN
    RAISE EXCEPTION 'Only approved partners can manage court availability blocks';
  END IF;

  SELECT * INTO v_turf FROM public.turfs WHERE owner_partner_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Partner venue listing not found';
  END IF;

  SELECT * INTO v_sport_row FROM public.turf_sports WHERE turf_id = v_turf.id AND sport = p_sport;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sport % is not configured at your venue', p_sport;
  END IF;

  IF COALESCE(p_courts_blocked, 0) < 1 OR p_courts_blocked > v_sport_row.courts THEN
    RAISE EXCEPTION 'Courts to block must be between 1 and %', v_sport_row.courts;
  END IF;

  IF p_hours IS NULL OR array_length(p_hours, 1) IS NULL THEN
    RAISE EXCEPTION 'Select at least one hour to block';
  END IF;

  FOREACH v_h IN ARRAY p_hours LOOP
    IF v_h < v_turf.open_hour OR v_h >= v_turf.close_hour THEN
      RAISE EXCEPTION 'Hour % is outside your venue opening hours', v_h;
    END IF;
  END LOOP;

  IF COALESCE(p_is_recurring, FALSE) THEN
    IF p_recurrence_dows IS NULL OR array_length(p_recurrence_dows, 1) IS NULL THEN
      RAISE EXCEPTION 'Select at least one weekday for recurring court blocks';
    END IF;
    FOREACH v_dow IN ARRAY p_recurrence_dows LOOP
      IF v_dow NOT BETWEEN 0 AND 6 THEN
        RAISE EXCEPTION 'Invalid day of week: %', v_dow;
      END IF;
      FOREACH v_h IN ARRAY p_hours LOOP
        INSERT INTO public.turf_slot_blocks (
          turf_id, sport, block_date, slot_hour, courts_blocked,
          reason, is_recurring, recurrence_dow, recurrence_end_date, created_by
        )
        VALUES (
          v_turf.id, p_sport, NULL, v_h, p_courts_blocked,
          COALESCE(NULLIF(trim(p_reason), ''), 'Maintenance'),
          TRUE, v_dow, p_recurrence_end_date, v_uid
        )
        RETURNING * INTO v_row;
        v_inserted := v_inserted || to_jsonb(v_row);
      END LOOP;
    END LOOP;
  ELSE
    IF p_dates IS NULL OR array_length(p_dates, 1) IS NULL THEN
      RAISE EXCEPTION 'Select at least one date to block';
    END IF;
    FOREACH v_d IN ARRAY p_dates LOOP
      FOREACH v_h IN ARRAY p_hours LOOP
        SELECT COUNT(*) INTO v_taken
        FROM public.turf_bookings
        WHERE turf_id = v_turf.id AND sport = p_sport AND booking_date = v_d AND slot_hour = v_h
          AND status IN ('confirmed', 'checked_in');

        SELECT COALESCE(SUM(courts_blocked), 0) INTO v_blocked
        FROM public.turf_slot_blocks
        WHERE turf_id = v_turf.id AND sport = p_sport AND slot_hour = v_h
          AND (
            (is_recurring = FALSE AND block_date = v_d)
            OR (is_recurring = TRUE AND recurrence_dow = EXTRACT(DOW FROM v_d)::integer
                AND (recurrence_end_date IS NULL OR v_d <= recurrence_end_date))
          );

        IF (v_taken + v_blocked + p_courts_blocked) > v_sport_row.courts THEN
          RAISE EXCEPTION 'Only % courts remain unblocked/unbooked on % at %:00',
            GREATEST(0, v_sport_row.courts - v_taken - v_blocked), v_d, v_h;
        END IF;

        INSERT INTO public.turf_slot_blocks (
          turf_id, sport, block_date, slot_hour, courts_blocked,
          reason, is_recurring, created_by
        )
        VALUES (
          v_turf.id, p_sport, v_d, v_h, p_courts_blocked,
          COALESCE(NULLIF(trim(p_reason), ''), 'Maintenance'),
          FALSE, v_uid
        )
        RETURNING * INTO v_row;
        v_inserted := v_inserted || to_jsonb(v_row);
      END LOOP;
    END LOOP;
  END IF;

  RETURN jsonb_build_object('blocks', v_inserted);
END;
$$;

-- Unblock partner-owned court blocks
CREATE OR REPLACE FUNCTION public.rpc_unblock_turf_slots(p_block_ids UUID[])
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_deleted INTEGER := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  v_uid := auth.uid();

  DELETE FROM public.turf_slot_blocks b
  USING public.turfs t
  WHERE b.turf_id = t.id
    AND t.owner_partner_id = v_uid
    AND b.id = ANY(p_block_ids);

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN jsonb_build_object('deleted', v_deleted);
END;
$$;

-- Partner Bookings list (paginated 20/page, joins public_profiles ONLY — never exposes phone/age/email)
CREATE OR REPLACE FUNCTION public.rpc_partner_bookings(
  p_tab TEXT DEFAULT 'today',
  p_sport TEXT DEFAULT 'all',
  p_date DATE DEFAULT NULL,
  p_search TEXT DEFAULT '',
  p_limit INTEGER DEFAULT 20,
  p_offset INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_turf public.turfs;
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50);
  v_offset INTEGER := GREATEST(COALESCE(p_offset, 0), 0);
  v_q TEXT := lower(trim(COALESCE(p_search, '')));
  v_total INTEGER := 0;
  v_rows JSONB := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  v_uid := auth.uid();

  SELECT * INTO v_turf FROM public.turfs WHERE owner_partner_id = v_uid LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('rows', '[]'::jsonb, 'total', 0, 'limit', v_limit, 'offset', v_offset);
  END IF;

  SELECT COUNT(*) INTO v_total
  FROM public.turf_bookings b
  LEFT JOIN public.public_profiles pp ON pp.id = b.user_id
  WHERE b.turf_id = v_turf.id
    AND (p_sport = 'all' OR b.sport = p_sport)
    AND (p_date IS NULL OR b.booking_date = p_date)
    AND (
      v_q = ''
      OR lower(b.code) LIKE '%' || v_q || '%'
      OR lower(COALESCE(pp.full_name, '')) LIKE '%' || v_q || '%'
    )
    AND (
      p_tab = 'all'
      OR (p_tab = 'today' AND b.booking_date = v_today AND b.status IN ('confirmed', 'checked_in', 'completed', 'no_show'))
      OR (p_tab = 'upcoming' AND b.booking_date >= v_today AND b.status IN ('confirmed', 'checked_in'))
      OR (p_tab = 'past' AND (b.booking_date < v_today OR b.status IN ('completed', 'cancelled', 'no_show')))
    );

  SELECT COALESCE(jsonb_agg(row_obj), '[]'::jsonb) INTO v_rows
  FROM (
    SELECT jsonb_build_object(
      'id', b.id,
      'code', b.code,
      'turf_id', b.turf_id,
      'sport', b.sport,
      'booking_date', b.booking_date,
      'slot_hour', b.slot_hour,
      'price', b.price,
      'payment', b.payment,
      'payment_collected', b.payment_collected,
      'status', b.status,
      'created_at', b.created_at,
      'checked_in_at', b.checked_in_at,
      'completed_at', b.completed_at,
      'cancelled_at', b.cancelled_at,
      'player_name', COALESCE(NULLIF(trim(pp.full_name), ''), 'APEX Player'),
      'player_photo', pp.photo_url
    ) AS row_obj
    FROM public.turf_bookings b
    LEFT JOIN public.public_profiles pp ON pp.id = b.user_id
    WHERE b.turf_id = v_turf.id
      AND (p_sport = 'all' OR b.sport = p_sport)
      AND (p_date IS NULL OR b.booking_date = p_date)
      AND (
        v_q = ''
        OR lower(b.code) LIKE '%' || v_q || '%'
        OR lower(COALESCE(pp.full_name, '')) LIKE '%' || v_q || '%'
      )
      AND (
        p_tab = 'all'
        OR (p_tab = 'today' AND b.booking_date = v_today AND b.status IN ('confirmed', 'checked_in', 'completed', 'no_show'))
        OR (p_tab = 'upcoming' AND b.booking_date >= v_today AND b.status IN ('confirmed', 'checked_in'))
        OR (p_tab = 'past' AND (b.booking_date < v_today OR b.status IN ('completed', 'cancelled', 'no_show')))
      )
    ORDER BY
      CASE WHEN p_tab IN ('today', 'upcoming') THEN b.booking_date END ASC,
      CASE WHEN p_tab IN ('today', 'upcoming') THEN b.slot_hour END ASC,
      b.booking_date DESC,
      b.slot_hour DESC
    LIMIT v_limit OFFSET v_offset
  ) q;

  RETURN jsonb_build_object('rows', v_rows, 'total', v_total, 'limit', v_limit, 'offset', v_offset);
END;
$$;

-- Front-desk check-in & payment collection RPC
CREATE OR REPLACE FUNCTION public.rpc_checkin_booking(
  p_booking_id UUID,
  p_payment_collected BOOLEAN DEFAULT TRUE
)
RETURNS public.turf_bookings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_turf public.turfs;
  v_row public.turf_bookings;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  v_uid := auth.uid();

  SELECT * INTO v_row FROM public.turf_bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Booking not found';
  END IF;

  SELECT * INTO v_turf FROM public.turfs WHERE id = v_row.turf_id AND owner_partner_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unauthorized: this booking belongs to another venue';
  END IF;

  IF v_row.status != 'confirmed' THEN
    RAISE EXCEPTION 'Cannot check in booking with status %', v_row.status;
  END IF;

  UPDATE public.turf_bookings
  SET
    status = 'checked_in',
    checked_in_at = NOW(),
    payment_collected = COALESCE(p_payment_collected, TRUE)
  WHERE id = p_booking_id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

-- Complete booking RPC
CREATE OR REPLACE FUNCTION public.rpc_complete_booking(p_booking_id UUID)
RETURNS public.turf_bookings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_turf public.turfs;
  v_row public.turf_bookings;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  v_uid := auth.uid();

  SELECT * INTO v_row FROM public.turf_bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Booking not found';
  END IF;

  SELECT * INTO v_turf FROM public.turfs WHERE id = v_row.turf_id AND owner_partner_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unauthorized: this booking belongs to another venue';
  END IF;

  IF v_row.status NOT IN ('confirmed', 'checked_in') THEN
    RAISE EXCEPTION 'Cannot complete booking with status %', v_row.status;
  END IF;

  UPDATE public.turf_bookings
  SET
    status = 'completed',
    checked_in_at = COALESCE(checked_in_at, NOW()),
    completed_at = NOW(),
    payment_collected = TRUE
  WHERE id = p_booking_id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

-- Mark booking no-show RPC (triggers player notification via fn_notify_turf_booking)
CREATE OR REPLACE FUNCTION public.rpc_mark_booking_noshow(p_booking_id UUID)
RETURNS public.turf_bookings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_turf public.turfs;
  v_row public.turf_bookings;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  v_uid := auth.uid();

  SELECT * INTO v_row FROM public.turf_bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Booking not found';
  END IF;

  SELECT * INTO v_turf FROM public.turfs WHERE id = v_row.turf_id AND owner_partner_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unauthorized: this booking belongs to another venue';
  END IF;

  IF v_row.status != 'confirmed' THEN
    RAISE EXCEPTION 'Only confirmed bookings can be marked no-show';
  END IF;

  UPDATE public.turf_bookings
  SET status = 'no_show'
  WHERE id = p_booking_id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

-- Partner Today Summary RPC
CREATE OR REPLACE FUNCTION public.rpc_partner_today_summary()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_turf public.turfs;
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
  v_total_bookings INTEGER := 0;
  v_checked_in INTEGER := 0;
  v_upcoming INTEGER := 0;
  v_revenue INTEGER := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  v_uid := auth.uid();

  SELECT * INTO v_turf FROM public.turfs WHERE owner_partner_id = v_uid LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('today_bookings', 0, 'checked_in', 0, 'upcoming', 0, 'revenue_at_desk', 0);
  END IF;

  SELECT
    COUNT(*) FILTER (WHERE status IN ('confirmed', 'checked_in', 'completed')),
    COUNT(*) FILTER (WHERE status IN ('checked_in', 'completed')),
    COUNT(*) FILTER (WHERE status = 'confirmed'),
    COALESCE(SUM(price) FILTER (WHERE status IN ('confirmed', 'checked_in', 'completed')), 0)
  INTO v_total_bookings, v_checked_in, v_upcoming, v_revenue
  FROM public.turf_bookings
  WHERE turf_id = v_turf.id AND booking_date = v_today;

  RETURN jsonb_build_object(
    'today_bookings', v_total_bookings,
    'checked_in', v_checked_in,
    'upcoming', v_upcoming,
    'revenue_at_desk', v_revenue
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. PHASE 4: PARTNER INSIGHTS, BUSINESS EDITS & ACCOUNT DELETION
-- ----------------------------------------------------------------------------

-- Server-side GROUP BY insights over the last 8 weeks + busiest hours (zero PII)
CREATE OR REPLACE FUNCTION public.rpc_partner_insights()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_turf public.turfs;
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
  v_start_week DATE := date_trunc('week', (NOW() AT TIME ZONE 'Asia/Kolkata')::date)::date - INTERVAL '7 weeks';
  v_weekly JSONB := '[]'::jsonb;
  v_hours JSONB := '[]'::jsonb;
  v_sports JSONB := '[]'::jsonb;
  v_total INTEGER := 0;
  v_noshow INTEGER := 0;
  v_revenue INTEGER := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  v_uid := auth.uid();

  SELECT * INTO v_turf FROM public.turfs WHERE owner_partner_id = v_uid LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'weekly', '[]'::jsonb,
      'busiest_hours', '[]'::jsonb,
      'sports_mix', '[]'::jsonb,
      'total_bookings', 0,
      'no_show_count', 0,
      'total_revenue', 0
    );
  END IF;

  SELECT
    COUNT(*) FILTER (WHERE status IN ('confirmed', 'checked_in', 'completed')),
    COUNT(*) FILTER (WHERE status = 'no_show'),
    COALESCE(SUM(price) FILTER (WHERE status IN ('confirmed', 'checked_in', 'completed')), 0)
  INTO v_total, v_noshow, v_revenue
  FROM public.turf_bookings
  WHERE turf_id = v_turf.id
    AND booking_date >= v_start_week
    AND booking_date <= v_today + 14;

  SELECT COALESCE(jsonb_agg(row_to_json(w) ORDER BY w.week_start), '[]'::jsonb) INTO v_weekly
  FROM (
    SELECT
      gs::date AS week_start,
      COUNT(b.id) FILTER (WHERE b.status IN ('confirmed', 'checked_in', 'completed'))::integer AS bookings,
      COALESCE(SUM(b.price) FILTER (WHERE b.status IN ('confirmed', 'checked_in', 'completed')), 0)::integer AS revenue
    FROM generate_series(v_start_week, date_trunc('week', v_today)::date, INTERVAL '1 week') AS gs
    LEFT JOIN public.turf_bookings b
      ON b.turf_id = v_turf.id
      AND date_trunc('week', b.booking_date)::date = gs::date
    GROUP BY gs::date
  ) w;

  SELECT COALESCE(jsonb_agg(row_to_json(h)), '[]'::jsonb) INTO v_hours
  FROM (
    SELECT
      slot_hour,
      COUNT(*)::integer AS bookings
    FROM public.turf_bookings
    WHERE turf_id = v_turf.id
      AND booking_date >= v_start_week
      AND status IN ('confirmed', 'checked_in', 'completed')
    GROUP BY slot_hour
    ORDER BY bookings DESC, slot_hour ASC
    LIMIT 5
  ) h;

  SELECT COALESCE(jsonb_agg(row_to_json(sp)), '[]'::jsonb) INTO v_sports
  FROM (
    SELECT
      sport,
      COUNT(*)::integer AS bookings,
      COALESCE(SUM(price), 0)::integer AS revenue
    FROM public.turf_bookings
    WHERE turf_id = v_turf.id
      AND booking_date >= v_start_week
      AND status IN ('confirmed', 'checked_in', 'completed')
    GROUP BY sport
    ORDER BY bookings DESC
  ) sp;

  RETURN jsonb_build_object(
    'weekly', v_weekly,
    'busiest_hours', v_hours,
    'sports_mix', v_sports,
    'total_bookings', v_total,
    'no_show_count', v_noshow,
    'total_revenue', v_revenue
  );
END;
$$;

-- Update Business Details / GSTIN (approved partners changing business_name or GSTIN enter pending_review with explicit confirmation)
CREATE OR REPLACE FUNCTION public.rpc_update_partner_business(
  p_payload JSONB,
  p_confirm_re_review BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_partner public.partners;
  v_bname TEXT;
  v_cname TEXT;
  v_bemail TEXT;
  v_gstin TEXT;
  v_identity_changed BOOLEAN;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  v_uid := auth.uid();

  SELECT * INTO v_partner FROM public.partners WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Partner record not found';
  END IF;

  v_bname := trim(COALESCE(p_payload->>'business_name', ''));
  v_cname := trim(COALESCE(p_payload->>'contact_name', ''));
  v_bemail := trim(COALESCE(p_payload->>'business_email', ''));
  v_gstin := upper(trim(COALESCE(p_payload->>'gstin', '')));

  IF length(v_bname) NOT BETWEEN 2 AND 60 THEN
    RAISE EXCEPTION 'Business name must be 2 to 60 characters';
  END IF;
  IF length(v_cname) < 2 THEN
    RAISE EXCEPTION 'Contact person name is required';
  END IF;
  IF v_bemail !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'Valid business email is required';
  END IF;
  IF v_gstin != '' AND v_gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$' THEN
    RAISE EXCEPTION 'Invalid GSTIN format';
  END IF;

  v_identity_changed := (
    v_bname IS DISTINCT FROM v_partner.business_name
    OR NULLIF(v_gstin, '') IS DISTINCT FROM v_partner.gstin
  );

  IF v_partner.status = 'approved' AND v_identity_changed AND p_confirm_re_review IS NOT TRUE THEN
    RAISE EXCEPTION 'Changing registered business name or GSTIN requires verification re-review confirmation';
  END IF;

  PERFORM set_config('apex.allow_partner_status_write', 'true', true);

  IF v_partner.status = 'approved' AND v_identity_changed THEN
    UPDATE public.partners
    SET
      business_name = v_bname,
      contact_name = v_cname,
      business_email = v_bemail,
      gstin = NULLIF(v_gstin, ''),
      status = 'pending_review',
      submitted_at = NOW(),
      updated_at = NOW()
    WHERE id = v_uid
    RETURNING * INTO v_partner;

    UPDATE public.turfs
    SET is_active = FALSE, updated_at = NOW()
    WHERE owner_partner_id = v_uid;
  ELSE
    UPDATE public.partners
    SET
      business_name = v_bname,
      contact_name = v_cname,
      business_email = v_bemail,
      gstin = NULLIF(v_gstin, ''),
      updated_at = NOW()
    WHERE id = v_uid
    RETURNING * INTO v_partner;
  END IF;

  RETURN to_jsonb(v_partner);
END;
$$;

-- Delete Partner Account ONLY (preserves player profile, matches, ratings & historical booking codes cleanly)
CREATE OR REPLACE FUNCTION public.rpc_delete_partner_account()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_turf public.turfs;
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  v_uid := auth.uid();

  SELECT * INTO v_turf FROM public.turfs WHERE owner_partner_id = v_uid FOR UPDATE;
  IF FOUND THEN
    -- Cancel upcoming confirmed bookings at this venue (notifying players automatically via trigger)
    UPDATE public.turf_bookings
    SET status = 'cancelled', cancelled_at = NOW()
    WHERE turf_id = v_turf.id
      AND status = 'confirmed'
      AND booking_date >= v_today;

    DELETE FROM public.turf_slot_blocks WHERE turf_id = v_turf.id;

    -- Deactivate and detach turf safely even if historical completed/cancelled bookings reference turf_id
    UPDATE public.turfs
    SET is_active = FALSE, owner_partner_id = NULL, updated_at = NOW()
    WHERE id = v_turf.id;
  END IF;

  DELETE FROM public.partners WHERE id = v_uid;

  RETURN jsonb_build_object('deleted', TRUE);
END;
$$;
