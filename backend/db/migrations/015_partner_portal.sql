-- ============================================================================
-- 015 · Venue Partner Portal (apex-partner) on the APEX backend
-- ----------------------------------------------------------------------------
-- Ported from main's supabase/migrations/20261201101000_partner_portal.sql and
-- 20261202085505_storage_image_buckets.sql, then reconciled with this
-- backend's migrations:
--   * 013_payments: bookings can be `pending_payment` holds. Holds count toward
--     capacity everywhere, a paid hold becoming `confirmed` is what tells the
--     partner about a new booking, and expired holds never reach the partner.
--   * Verification is an ADMIN action (admin_review_partner, permission
--     partners.review, audited in admin_audit_logs) instead of a Supabase
--     service_role-only RPC: there is no service_role outside Supabase.
--   * Partner rows are written only by the rpc_* functions below (no direct
--     INSERT/UPDATE policies), so status, completion % and the "changing your
--     business name or GSTIN needs a re-review" rule cannot be bypassed.
--   * Realtime (010): booking events also reach the venue's partner, with the
--     player's identity stripped; court blocks reach the partner.
--   * Capacity is per sport (turf_sports.courts) minus court blocks.
--
-- Partner lifecycle:
--   draft -> (5 steps, 100%) -> pending_review -> approved | rejected
--   rejected -> edit + resubmit -> pending_review
--   approved -> suspended (admin) -> approved (admin)
--   approved + business name/GSTIN change -> pending_review (venue hidden)
--
-- Idempotent: safe to re-run.
-- ============================================================================

-- ---------------------------------------------------------------- 1. partners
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
CREATE INDEX IF NOT EXISTS idx_partners_status ON public.partners (status, submitted_at DESC);

ALTER TABLE public.partners ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Partners view own record" ON public.partners;
CREATE POLICY "Partners view own record"
  ON public.partners FOR SELECT TO authenticated
  USING (auth.uid() = id);

-- Writes go through rpc_save_partner_step / rpc_update_partner_business only
DROP POLICY IF EXISTS "Partners insert own record" ON public.partners;
DROP POLICY IF EXISTS "Partners update own record" ON public.partners;
REVOKE INSERT, UPDATE, DELETE ON public.partners FROM anon, authenticated;

-- Defence in depth: even a definer function must opt in to change verification fields
CREATE OR REPLACE FUNCTION public.trg_protect_partner_admin_fields()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF coalesce(current_setting('apex.allow_partner_status_write', true), '') <> 'true' THEN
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
  FOR EACH ROW EXECUTE FUNCTION public.trg_protect_partner_admin_fields();

-- ---------------------------------------------------------------- 2. turfs + turf_sports
ALTER TABLE public.turfs
  ADD COLUMN IF NOT EXISTS owner_partner_id UUID REFERENCES public.partners(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS address TEXT,
  ADD COLUMN IF NOT EXISTS city TEXT DEFAULT 'Chennai',
  ADD COLUMN IF NOT EXISTS pin_code TEXT,
  ADD COLUMN IF NOT EXISTS maps_url TEXT,
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS photos TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_turfs_owner_partner ON public.turfs (owner_partner_id) WHERE owner_partner_id IS NOT NULL;
-- One venue per partner (every partner RPC assumes it)
CREATE UNIQUE INDEX IF NOT EXISTS uq_turfs_one_per_partner ON public.turfs (owner_partner_id) WHERE owner_partner_id IS NOT NULL;

-- Policies run as the caller, who can't read other partners' rows, so the
-- "is this venue's partner approved?" check is a SECURITY DEFINER helper.
CREATE OR REPLACE FUNCTION public.apex_partner_is_approved(p_partner_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.partners p WHERE p.id = p_partner_id AND p.status = 'approved');
$$;
REVOKE ALL ON FUNCTION public.apex_partner_is_approved(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.apex_partner_is_approved(UUID) TO anon, authenticated;

-- Players see active venues; a partner venue only once it is approved. The owner always sees their own.
DROP POLICY IF EXISTS "Anyone can view active turfs" ON public.turfs;
DROP POLICY IF EXISTS "Anyone can view active approved turfs" ON public.turfs;
CREATE POLICY "Anyone can view active approved turfs"
  ON public.turfs FOR SELECT TO anon, authenticated
  USING (
    (is_active = TRUE AND (
      owner_partner_id IS NULL OR public.apex_partner_is_approved(owner_partner_id)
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
CREATE INDEX IF NOT EXISTS idx_turf_sports_turf_id ON public.turf_sports (turf_id);
CREATE INDEX IF NOT EXISTS idx_turf_sports_sport ON public.turf_sports (sport);

ALTER TABLE public.turf_sports ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON public.turf_sports FROM anon, authenticated;

DROP POLICY IF EXISTS "Public view active turf sports" ON public.turf_sports;
CREATE POLICY "Public view active turf sports"
  ON public.turf_sports FOR SELECT TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.turfs t
      WHERE t.id = turf_id AND (
        (t.is_active = TRUE AND (
          t.owner_partner_id IS NULL OR public.apex_partner_is_approved(t.owner_partner_id)
        ))
        OR t.owner_partner_id = auth.uid()
      )
    )
  );

-- ---------------------------------------------------------------- 3. catalog seed
-- Fill the address/description of the 8 built-in venues (seeded by 007) without
-- overwriting anything an admin already edited, and give every non-partner venue
-- one turf_sports row per sport from its current courts/price.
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
ON CONFLICT (id) DO UPDATE SET
  address = COALESCE(public.turfs.address, EXCLUDED.address),
  city = COALESCE(public.turfs.city, EXCLUDED.city),
  pin_code = COALESCE(public.turfs.pin_code, EXCLUDED.pin_code),
  description = COALESCE(public.turfs.description, EXCLUDED.description);

INSERT INTO public.turf_sports (turf_id, sport, courts, surface, price_per_hour)
SELECT t.id, s.sport, LEAST(GREATEST(t.courts, 1), 50), COALESCE(NULLIF(t.surface, ''), 'Standard court'), GREATEST(t.price_per_hour, 1)
FROM public.turfs t
CROSS JOIN LATERAL unnest(t.sports) AS s(sport)
WHERE t.owner_partner_id IS NULL
ON CONFLICT (turf_id, sport) DO NOTHING;

-- Admin venue editor (006): keep turf_sports in step with what the admin saves.
-- For a partner's venue only the sport list is trimmed: courts/prices are the partner's.
CREATE OR REPLACE FUNCTION public.admin_upsert_turf(p_turf JSONB, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_old JSONB;
  v_id TEXT := p_turf->>'id';
  v_owner UUID;
  v_sports TEXT[];
BEGIN
  PERFORM public.assert_admin_permission('turfs.write');
  PERFORM public.assert_reason(p_reason);
  IF v_id IS NULL OR v_id !~ '^[a-z0-9-]{3,60}$' THEN RAISE EXCEPTION 'Venue id must be 3-60 chars: a-z, 0-9, -'; END IF;
  SELECT to_jsonb(t), t.owner_partner_id INTO v_old, v_owner FROM public.turfs t WHERE id = v_id;
  v_sports := ARRAY(SELECT jsonb_array_elements_text(p_turf->'sports'));
  IF coalesce(array_length(v_sports, 1), 0) = 0 THEN RAISE EXCEPTION 'Pick at least one sport'; END IF;
  INSERT INTO public.turfs (id, name, area, sports, price_per_hour, courts, surface, amenities, open_hour, close_hour, is_active)
  VALUES (v_id, p_turf->>'name', p_turf->>'area', v_sports,
    (p_turf->>'price_per_hour')::int, (p_turf->>'courts')::int, p_turf->>'surface',
    ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_turf->'amenities', '[]'::jsonb))),
    COALESCE((p_turf->>'open_hour')::int, 6), COALESCE((p_turf->>'close_hour')::int, 22),
    COALESCE((p_turf->>'is_active')::boolean, TRUE))
  ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, area = EXCLUDED.area, sports = EXCLUDED.sports,
    price_per_hour = EXCLUDED.price_per_hour, courts = EXCLUDED.courts, surface = EXCLUDED.surface,
    amenities = EXCLUDED.amenities, open_hour = EXCLUDED.open_hour, close_hour = EXCLUDED.close_hour,
    is_active = EXCLUDED.is_active, updated_at = NOW();

  DELETE FROM public.turf_sports WHERE turf_id = v_id AND NOT (sport = ANY (v_sports));
  IF v_owner IS NULL THEN
    INSERT INTO public.turf_sports (turf_id, sport, courts, surface, price_per_hour)
    SELECT v_id, s, LEAST(GREATEST((p_turf->>'courts')::int, 1), 50),
           COALESCE(NULLIF(p_turf->>'surface', ''), 'Standard court'), GREATEST((p_turf->>'price_per_hour')::int, 1)
    FROM unnest(v_sports) AS s
    ON CONFLICT (turf_id, sport) DO UPDATE SET courts = EXCLUDED.courts, surface = EXCLUDED.surface,
      price_per_hour = EXCLUDED.price_per_hour, updated_at = NOW();
  END IF;

  PERFORM public.admin_log(CASE WHEN v_old IS NULL THEN 'turf.create' ELSE 'turf.update' END, 'turf', v_id, p_reason, v_old, p_turf);
  RETURN jsonb_build_object('success', true, 'id', v_id);
END;
$$;

-- ---------------------------------------------------------------- 4. notification types
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (
  'new_request', 'request_accepted', 'request_declined', 'new_message', 'result_reported',
  'result_confirmed', 'result_disputed', 'match_cancelled', 'match_updated',
  'booking_confirmed', 'booking_cancelled', 'booking_noshow', 'announcement', 'account_notice',
  'payment_received', 'payment_refunded',
  'partner_approved', 'partner_rejected', 'partner_suspended'
));

-- ---------------------------------------------------------------- 5. storage buckets
-- venue-photos: public read; a partner writes only under "<their uid>/".
-- partner-docs: PRIVATE; the owner and admins with partners.read may read
--               (through short-lived signed URLs from the API).
-- turf-photos:  public catalog photos managed in the admin console.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES
  ('venue-photos', 'venue-photos', TRUE,  5242880, ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
  ('partner-docs', 'partner-docs', FALSE, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  ('turf-photos',  'turf-photos',  TRUE,  5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET public = EXCLUDED.public, file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

UPDATE storage.buckets SET file_size_limit = 5242880,
       allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif']
 WHERE id = 'avatars' AND file_size_limit IS NULL;

DROP POLICY IF EXISTS "Public read venue photos" ON storage.objects;
CREATE POLICY "Public read venue photos" ON storage.objects FOR SELECT TO public
  USING (bucket_id = 'venue-photos');
DROP POLICY IF EXISTS "Partner upload venue photos" ON storage.objects;
CREATE POLICY "Partner upload venue photos" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'venue-photos' AND (storage.foldername(name))[1] = auth.uid()::text);
DROP POLICY IF EXISTS "Partner update venue photos" ON storage.objects;
CREATE POLICY "Partner update venue photos" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'venue-photos' AND (storage.foldername(name))[1] = auth.uid()::text);
DROP POLICY IF EXISTS "Partner delete venue photos" ON storage.objects;
CREATE POLICY "Partner delete venue photos" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'venue-photos' AND (storage.foldername(name))[1] = auth.uid()::text);

DROP POLICY IF EXISTS "Partner read own docs" ON storage.objects;
CREATE POLICY "Partner read own docs" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'partner-docs' AND (storage.foldername(name))[1] = auth.uid()::text);
DROP POLICY IF EXISTS "Partner upload own docs" ON storage.objects;
CREATE POLICY "Partner upload own docs" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'partner-docs' AND (storage.foldername(name))[1] = auth.uid()::text);
DROP POLICY IF EXISTS "Partner update own docs" ON storage.objects;
CREATE POLICY "Partner update own docs" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'partner-docs' AND (storage.foldername(name))[1] = auth.uid()::text);
DROP POLICY IF EXISTS "Partner delete own docs" ON storage.objects;
CREATE POLICY "Partner delete own docs" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'partner-docs' AND (storage.foldername(name))[1] = auth.uid()::text);
DROP POLICY IF EXISTS "Admins read partner docs" ON storage.objects;
CREATE POLICY "Admins read partner docs" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'partner-docs' AND public.has_admin_permission('partners.read'));

DROP POLICY IF EXISTS "Public read turf photos" ON storage.objects;
CREATE POLICY "Public read turf photos" ON storage.objects FOR SELECT TO public
  USING (bucket_id = 'turf-photos');
DROP POLICY IF EXISTS "Admins upload turf photos" ON storage.objects;
CREATE POLICY "Admins upload turf photos" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'turf-photos' AND public.has_admin_permission('turfs.write'));
DROP POLICY IF EXISTS "Admins update turf photos" ON storage.objects;
CREATE POLICY "Admins update turf photos" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'turf-photos' AND public.has_admin_permission('turfs.write'));
DROP POLICY IF EXISTS "Admins delete turf photos" ON storage.objects;
CREATE POLICY "Admins delete turf photos" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'turf-photos' AND public.has_admin_permission('turfs.write'));

-- ---------------------------------------------------------------- 6. registration RPCs
CREATE OR REPLACE FUNCTION public.calculate_partner_completion(p_partner_id UUID)
RETURNS INTEGER LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public AS $$
DECLARE
  v_partner public.partners;
  v_turf public.turfs;
  v_sports_count INTEGER := 0;
  v_priced_count INTEGER := 0;
  v_pct INTEGER := 0;
BEGIN
  SELECT * INTO v_partner FROM public.partners WHERE id = p_partner_id;
  IF NOT FOUND THEN RETURN 0; END IF;
  SELECT * INTO v_turf FROM public.turfs WHERE owner_partner_id = p_partner_id LIMIT 1;

  -- Step 1: BUSINESS
  IF length(trim(coalesce(v_partner.business_name, ''))) BETWEEN 2 AND 60
     AND length(trim(coalesce(v_partner.contact_name, ''))) >= 2
     AND length(trim(coalesce(v_partner.contact_phone, ''))) >= 10
     AND coalesce(v_partner.business_email, '') ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    v_pct := v_pct + 20;
  END IF;

  -- Step 2: LOCATION
  IF v_turf.id IS NOT NULL
     AND length(trim(coalesce(v_turf.name, ''))) >= 2
     AND length(trim(coalesce(v_turf.address, ''))) >= 5
     AND length(trim(coalesce(v_turf.area, ''))) >= 2
     AND length(trim(coalesce(v_turf.city, ''))) >= 2
     AND coalesce(v_turf.pin_code, '') ~ '^\d{6}$' THEN
    v_pct := v_pct + 20;
  END IF;

  -- Steps 3 + 4: SPORTS & COURTS, HOURS & PRICING
  IF v_turf.id IS NOT NULL THEN
    SELECT COUNT(*), COUNT(*) FILTER (WHERE price_per_hour > 0)
      INTO v_sports_count, v_priced_count
      FROM public.turf_sports WHERE turf_id = v_turf.id;
    IF v_sports_count > 0 THEN v_pct := v_pct + 20; END IF;
    IF v_sports_count > 0 AND v_priced_count = v_sports_count
       AND v_turf.open_hour BETWEEN 0 AND 23 AND v_turf.close_hour BETWEEN 1 AND 24
       AND v_turf.close_hour > v_turf.open_hour THEN
      v_pct := v_pct + 20;
    END IF;
  END IF;

  -- Step 5: PHOTOS (1..6) + PROOF DOCUMENT
  IF v_turf.id IS NOT NULL
     AND coalesce(array_length(v_turf.photos, 1), 0) BETWEEN 1 AND 6
     AND length(trim(coalesce(v_partner.proof_doc_path, ''))) > 0 THEN
    v_pct := v_pct + 20;
  END IF;

  RETURN v_pct;
END;
$$;

-- Photos must be this partner's own uploads in the venue-photos bucket (no hot-linking other sites)
CREATE OR REPLACE FUNCTION public.apex_assert_partner_photos(p_uid UUID, p_photos TEXT[])
RETURNS VOID LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE v_url TEXT;
BEGIN
  FOREACH v_url IN ARRAY coalesce(p_photos, '{}') LOOP
    IF v_url !~ ('/venue-photos/' || p_uid::text || '/[A-Za-z0-9_.\-]+$') OR v_url !~ '^https?://' THEN
      RAISE EXCEPTION 'Venue photos must be uploaded from the APEX Partner app';
    END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_save_partner_step(p_step INTEGER, p_payload JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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
  v_phone TEXT;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;
  IF p_step NOT BETWEEN 1 AND 5 THEN RAISE EXCEPTION 'Invalid registration step: %', p_step; END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN RAISE EXCEPTION 'Invalid step data'; END IF;

  PERFORM set_config('apex.allow_partner_status_write', 'true', true);

  -- The signed-in phone number is the default contact number
  SELECT phone INTO v_phone FROM auth.users WHERE id = v_uid;
  INSERT INTO public.partners (id, contact_phone)
  VALUES (v_uid, coalesce(NULLIF(trim(coalesce(p_payload->>'contact_phone', '')), ''), v_phone))
  ON CONFLICT (id) DO NOTHING;

  SELECT * INTO v_partner FROM public.partners WHERE id = v_uid FOR UPDATE;
  IF v_partner.status NOT IN ('draft', 'rejected') THEN
    RAISE EXCEPTION 'Cannot edit registration wizard while status is %', v_partner.status;
  END IF;

  v_turf_id := 'turf-p-' || replace(v_uid::text, '-', '');

  IF p_step = 1 THEN
    IF length(trim(coalesce(p_payload->>'business_name', ''))) NOT BETWEEN 2 AND 60 THEN
      RAISE EXCEPTION 'Business name must be 2 to 60 characters';
    END IF;
    IF length(trim(coalesce(p_payload->>'contact_name', ''))) NOT BETWEEN 2 AND 80 THEN
      RAISE EXCEPTION 'Contact person name is required';
    END IF;
    IF coalesce(p_payload->>'business_email', '') !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' OR length(p_payload->>'business_email') > 120 THEN
      RAISE EXCEPTION 'Valid business email is required';
    END IF;
    IF length(coalesce(p_payload->>'contact_phone', '')) > 20 THEN
      RAISE EXCEPTION 'Contact phone is too long';
    END IF;
    v_gstin := upper(trim(coalesce(p_payload->>'gstin', '')));
    IF v_gstin <> '' AND v_gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$' THEN
      RAISE EXCEPTION 'Invalid GSTIN format';
    END IF;

    UPDATE public.partners SET
      business_name = trim(p_payload->>'business_name'),
      contact_name = trim(p_payload->>'contact_name'),
      contact_phone = coalesce(NULLIF(trim(p_payload->>'contact_phone'), ''), contact_phone),
      business_email = lower(trim(p_payload->>'business_email')),
      gstin = NULLIF(v_gstin, '')
    WHERE id = v_uid;

  ELSIF p_step = 2 THEN
    IF length(trim(coalesce(p_payload->>'venue_name', ''))) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'Venue name is required'; END IF;
    IF length(trim(coalesce(p_payload->>'address', ''))) NOT BETWEEN 5 AND 300 THEN RAISE EXCEPTION 'Full address is required'; END IF;
    IF length(trim(coalesce(p_payload->>'area', ''))) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'Area/locality is required'; END IF;
    IF length(trim(coalesce(p_payload->>'city', ''))) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'City is required'; END IF;
    IF coalesce(p_payload->>'pin_code', '') !~ '^\d{6}$' THEN RAISE EXCEPTION 'PIN code must be 6 digits'; END IF;
    v_maps_url := trim(coalesce(p_payload->>'maps_url', ''));
    IF v_maps_url <> '' AND (length(v_maps_url) > 500 OR v_maps_url !~* '^https?://(www\.)?(google\.com/maps|maps\.google\.|maps\.app\.goo\.gl|goo\.gl/maps)') THEN
      RAISE EXCEPTION 'Please enter a valid Google Maps URL';
    END IF;

    INSERT INTO public.turfs (id, owner_partner_id, name, area, address, city, pin_code, maps_url, sports, price_per_hour, courts, is_active)
    VALUES (v_turf_id, v_uid, trim(p_payload->>'venue_name'), trim(p_payload->>'area'), trim(p_payload->>'address'),
            trim(p_payload->>'city'), trim(p_payload->>'pin_code'), NULLIF(v_maps_url, ''),
            ARRAY['badminton'], 1, 1, FALSE)
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name, area = EXCLUDED.area, address = EXCLUDED.address, city = EXCLUDED.city,
      pin_code = EXCLUDED.pin_code, maps_url = EXCLUDED.maps_url, updated_at = NOW();

  ELSIF p_step = 3 THEN
    SELECT * INTO v_turf FROM public.turfs WHERE id = v_turf_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Complete Location (Step 2) first'; END IF;
    IF jsonb_typeof(p_payload->'sports') IS DISTINCT FROM 'array' OR jsonb_array_length(p_payload->'sports') = 0 THEN
      RAISE EXCEPTION 'Select at least one sport';
    END IF;
    IF jsonb_array_length(p_payload->'sports') > 12 THEN RAISE EXCEPTION 'Too many sports'; END IF;

    DELETE FROM public.turf_sports WHERE turf_id = v_turf_id;
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_payload->'sports') LOOP
      IF coalesce(v_item->>'sport', '') !~ '^[a-z0-9_-]{2,30}$' THEN RAISE EXCEPTION 'Invalid sport'; END IF;
      IF coalesce((v_item->>'courts')::integer, 0) NOT BETWEEN 1 AND 50 THEN
        RAISE EXCEPTION 'Courts per sport must be between 1 and 50';
      END IF;
      IF length(trim(coalesce(v_item->>'surface', ''))) NOT BETWEEN 2 AND 60 THEN
        RAISE EXCEPTION 'Surface type is required for every selected sport';
      END IF;
      INSERT INTO public.turf_sports (turf_id, sport, courts, surface, price_per_hour)
      VALUES (v_turf_id, v_item->>'sport', (v_item->>'courts')::integer, trim(v_item->>'surface'),
              LEAST(GREATEST(1, coalesce((v_item->>'price_per_hour')::integer, 300)), 100000));
      v_sports := array_append(v_sports, v_item->>'sport');
      v_total_courts := GREATEST(v_total_courts, (v_item->>'courts')::integer);
      IF v_first_surface = 'Standard court' THEN v_first_surface := trim(v_item->>'surface'); END IF;
    END LOOP;

    UPDATE public.turfs
       SET sports = v_sports, courts = GREATEST(1, v_total_courts), surface = v_first_surface, updated_at = NOW()
     WHERE id = v_turf_id;

  ELSIF p_step = 4 THEN
    SELECT * INTO v_turf FROM public.turfs WHERE id = v_turf_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Complete Location and Sports first'; END IF;
    IF coalesce((p_payload->>'open_hour')::integer, -1) NOT BETWEEN 0 AND 23
       OR coalesce((p_payload->>'close_hour')::integer, -1) NOT BETWEEN 1 AND 24
       OR (p_payload->>'close_hour')::integer <= (p_payload->>'open_hour')::integer THEN
      RAISE EXCEPTION 'Closing hour must be after opening hour';
    END IF;

    IF jsonb_typeof(p_payload->'prices') = 'object' THEN
      FOR v_kv IN SELECT key, value FROM jsonb_each_text(p_payload->'prices') LOOP
        IF v_kv.value !~ '^\d{1,6}$' OR (v_kv.value)::integer <= 0 OR (v_kv.value)::integer > 100000 THEN
          RAISE EXCEPTION 'Price per hour must be a positive whole number';
        END IF;
        UPDATE public.turf_sports SET price_per_hour = (v_kv.value)::integer, updated_at = NOW()
         WHERE turf_id = v_turf_id AND sport = v_kv.key;
        IF v_min_price = 0 OR (v_kv.value)::integer < v_min_price THEN v_min_price := (v_kv.value)::integer; END IF;
      END LOOP;
    END IF;

    IF jsonb_typeof(p_payload->'amenities') = 'array' THEN
      SELECT coalesce(array_agg(left(val, 40)), '{}') INTO v_amenities
        FROM (SELECT jsonb_array_elements_text(p_payload->'amenities') AS val LIMIT 20) a;
    END IF;

    UPDATE public.turfs SET
      open_hour = (p_payload->>'open_hour')::integer,
      close_hour = (p_payload->>'close_hour')::integer,
      price_per_hour = coalesce(NULLIF(v_min_price, 0), price_per_hour),
      amenities = v_amenities,
      updated_at = NOW()
    WHERE id = v_turf_id;

  ELSIF p_step = 5 THEN
    SELECT * INTO v_turf FROM public.turfs WHERE id = v_turf_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Complete previous steps first'; END IF;
    IF jsonb_typeof(p_payload->'photos') IS DISTINCT FROM 'array'
       OR jsonb_array_length(p_payload->'photos') NOT BETWEEN 1 AND 6 THEN
      RAISE EXCEPTION 'Upload 1 to 6 venue photos';
    END IF;
    -- The proof document must be this partner's own private upload
    IF coalesce(p_payload->>'proof_doc_path', '') !~ ('^' || v_uid::text || '/[A-Za-z0-9_.\-]+$') THEN
      RAISE EXCEPTION 'Ownership or business proof document is required';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'partner-docs' AND o.name = p_payload->>'proof_doc_path') THEN
      RAISE EXCEPTION 'Proof document upload not found. Please upload it again.';
    END IF;

    SELECT coalesce(array_agg(val), '{}') INTO v_photos FROM jsonb_array_elements_text(p_payload->'photos') AS val;
    PERFORM public.apex_assert_partner_photos(v_uid, v_photos);

    UPDATE public.turfs SET photos = v_photos, updated_at = NOW() WHERE id = v_turf_id;
    UPDATE public.partners SET
      proof_doc_path = trim(p_payload->>'proof_doc_path'),
      proof_doc_name = left(trim(coalesce(p_payload->>'proof_doc_name', 'proof')), 120),
      proof_doc_type = left(trim(coalesce(p_payload->>'proof_doc_type', 'application/pdf')), 60),
      proof_doc_size = coalesce((p_payload->>'proof_doc_size')::integer, 0)
    WHERE id = v_uid;
  END IF;

  v_pct := public.calculate_partner_completion(v_uid);
  UPDATE public.partners SET completion_percentage = v_pct WHERE id = v_uid RETURNING * INTO v_partner;
  SELECT * INTO v_turf FROM public.turfs WHERE id = v_turf_id;

  RETURN jsonb_build_object(
    'partner', to_jsonb(v_partner),
    'turf', to_jsonb(v_turf),
    'sports', coalesce((SELECT jsonb_agg(to_jsonb(ts)) FROM public.turf_sports ts WHERE ts.turf_id = v_turf_id), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_submit_partner_for_review(p_agreement_accepted BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_partner public.partners;
  v_pct INTEGER;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;
  IF p_agreement_accepted IS NOT TRUE THEN
    RAISE EXCEPTION 'You must accept the APEX Partner terms before submitting';
  END IF;
  SELECT * INTO v_partner FROM public.partners WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Partner record not found'; END IF;
  IF v_partner.status NOT IN ('draft', 'rejected') THEN
    RAISE EXCEPTION 'Cannot submit partner with status %', v_partner.status;
  END IF;
  v_pct := public.calculate_partner_completion(v_uid);
  IF v_pct < 100 THEN
    RAISE EXCEPTION 'Registration must be 100%% complete before submission (currently %%%)', v_pct;
  END IF;

  PERFORM set_config('apex.allow_partner_status_write', 'true', true);
  UPDATE public.partners SET
    status = 'pending_review', agreement_accepted = TRUE, completion_percentage = 100,
    rejection_reason = NULL, submitted_at = NOW()
  WHERE id = v_uid
  RETURNING * INTO v_partner;
  RETURN to_jsonb(v_partner);
END;
$$;

-- Supabase-only service_role version from main: replaced by admin_review_partner (section 10)
DROP FUNCTION IF EXISTS public.rpc_review_partner(UUID, TEXT, TEXT);

-- ---------------------------------------------------------------- 7. bookings: blocks, capacity, statuses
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
CREATE INDEX IF NOT EXISTS idx_turf_slot_blocks_lookup ON public.turf_slot_blocks (turf_id, sport, block_date, slot_hour);

ALTER TABLE public.turf_slot_blocks ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON public.turf_slot_blocks FROM anon, authenticated;
DROP POLICY IF EXISTS "Anyone can view slot blocks for active turfs" ON public.turf_slot_blocks;
CREATE POLICY "Anyone can view slot blocks for active turfs" ON public.turf_slot_blocks FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.turfs t WHERE t.id = turf_id AND (t.is_active OR t.owner_partner_id = auth.uid())));

-- Desk workflow columns
ALTER TABLE public.turf_bookings
  ADD COLUMN IF NOT EXISTS checked_in_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payment_collected BOOLEAN NOT NULL DEFAULT FALSE;

-- Every status the player app, partner desk and payments use
DO $$
DECLARE v_con RECORD;
BEGIN
  FOR v_con IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'public.turf_bookings'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.turf_bookings DROP CONSTRAINT %I', v_con.conname);
  END LOOP;
END $$;
ALTER TABLE public.turf_bookings ADD CONSTRAINT turf_bookings_status_check
  CHECK (status IN ('pending_payment', 'confirmed', 'checked_in', 'completed', 'cancelled', 'no_show'));

-- Court capacity indexes: a live hold or a checked-in booking occupies the court like a confirmed one
DROP INDEX IF EXISTS public.idx_turf_bookings_slot;
CREATE INDEX idx_turf_bookings_slot ON public.turf_bookings (turf_id, sport, booking_date, slot_hour)
  WHERE status IN ('confirmed', 'checked_in', 'pending_payment');
DROP INDEX IF EXISTS public.uq_turf_bookings_user_slot;
CREATE UNIQUE INDEX uq_turf_bookings_user_slot ON public.turf_bookings (user_id, booking_date, slot_hour)
  WHERE status IN ('confirmed', 'checked_in', 'pending_payment');

-- All status changes go through RPCs (booking, cancel, desk actions, payments, admin)
DROP POLICY IF EXISTS "Users cancel own bookings" ON public.turf_bookings;
REVOKE INSERT, UPDATE, DELETE ON public.turf_bookings FROM anon, authenticated;

-- Courts in use for one sport and hour: confirmed + checked-in + unexpired holds, plus court blocks
CREATE OR REPLACE FUNCTION public.apex_slot_usage(p_turf_id TEXT, p_sport TEXT, p_date DATE, p_hour INTEGER)
RETURNS TABLE (capacity INTEGER, taken INTEGER, blocked INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT
    coalesce((SELECT ts.courts FROM public.turf_sports ts WHERE ts.turf_id = p_turf_id AND ts.sport = p_sport),
             (SELECT t.courts FROM public.turfs t WHERE t.id = p_turf_id), 0)::int,
    (SELECT COUNT(*) FROM public.turf_bookings b
      WHERE b.turf_id = p_turf_id AND b.sport = p_sport AND b.booking_date = p_date AND b.slot_hour = p_hour
        AND (b.status IN ('confirmed', 'checked_in') OR (b.status = 'pending_payment' AND b.hold_expires_at > NOW())))::int,
    (SELECT coalesce(SUM(k.courts_blocked), 0) FROM public.turf_slot_blocks k
      WHERE k.turf_id = p_turf_id AND k.sport = p_sport AND k.slot_hour = p_hour
        AND ((k.is_recurring = FALSE AND k.block_date = p_date)
             OR (k.is_recurring = TRUE AND k.recurrence_dow = EXTRACT(DOW FROM p_date)::int
                 AND (k.recurrence_end_date IS NULL OR p_date <= k.recurrence_end_date))))::int
$$;
REVOKE ALL ON FUNCTION public.apex_slot_usage(TEXT, TEXT, DATE, INTEGER) FROM PUBLIC, anon, authenticated;

-- 013's per-turf helper: count checked-in bookings too (kept for compatibility)
CREATE OR REPLACE FUNCTION public.apex_courts_taken(p_turf_id TEXT, p_date DATE, p_hour INTEGER)
RETURNS INTEGER LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COUNT(*)::int FROM public.turf_bookings
   WHERE turf_id = p_turf_id AND booking_date = p_date AND slot_hour = p_hour
     AND (status IN ('confirmed', 'checked_in') OR (status = 'pending_payment' AND hold_expires_at > NOW()))
$$;
REVOKE ALL ON FUNCTION public.apex_courts_taken(TEXT, DATE, INTEGER) FROM PUBLIC, anon, authenticated;

-- Per-slot booked counts for the player app: aggregates only, no player identity
DROP VIEW IF EXISTS public.turf_slot_counts;
CREATE VIEW public.turf_slot_counts AS
SELECT turf_id, sport, booking_date, slot_hour, COUNT(*)::integer AS booked_count
FROM public.turf_bookings
WHERE status IN ('confirmed', 'checked_in') OR (status = 'pending_payment' AND hold_expires_at > NOW())
GROUP BY turf_id, sport, booking_date, slot_hour;
GRANT SELECT ON public.turf_slot_counts TO anon, authenticated;

-- 013's availability RPC (whole venue): also count checked-in bookings
CREATE OR REPLACE FUNCTION public.rpc_turf_availability(p_turf_id TEXT, p_from DATE, p_to DATE)
RETURNS TABLE (booking_date DATE, slot_hour INTEGER, booked INTEGER, mine BOOLEAN)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_to < p_from OR p_to - p_from > 31 THEN
    RAISE EXCEPTION 'Pick a date range of at most 31 days';
  END IF;
  RETURN QUERY
    SELECT b.booking_date, b.slot_hour, COUNT(*)::int,
           coalesce(bool_or(b.user_id = auth.uid()), FALSE)
      FROM public.turf_bookings b
      JOIN public.turfs t ON t.id = b.turf_id AND t.is_active
     WHERE b.turf_id = p_turf_id
       AND (b.status IN ('confirmed', 'checked_in') OR (b.status = 'pending_payment' AND b.hold_expires_at > NOW()))
       AND b.booking_date BETWEEN p_from AND p_to
     GROUP BY b.booking_date, b.slot_hour;
END;
$$;

-- Player booking: approved venue, per-sport capacity and price, court blocks, IST
-- time, 10 upcoming bookings max, and (when online payments are on) a payment hold.
CREATE OR REPLACE FUNCTION public.rpc_book_turf(p_turf_id TEXT, p_sport TEXT, p_date DATE, p_hour INTEGER)
RETURNS public.turf_bookings LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_turf public.turfs;
  v_partner_status TEXT;
  v_price INTEGER;
  v_use RECORD;
  v_active_count INTEGER;
  v_now_ist TIMESTAMP := (NOW() AT TIME ZONE 'Asia/Kolkata');
  v_settings public.platform_settings;
  v_pay BOOLEAN;
  v_code TEXT;
  v_attempt INTEGER := 0;
  v_row public.turf_bookings;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;

  SELECT * INTO v_turf FROM public.turfs WHERE id = p_turf_id FOR UPDATE;
  IF NOT FOUND OR v_turf.is_active IS NOT TRUE THEN RAISE EXCEPTION 'This turf is not currently available'; END IF;
  IF v_turf.owner_partner_id IS NOT NULL THEN
    SELECT status INTO v_partner_status FROM public.partners WHERE id = v_turf.owner_partner_id;
    IF v_partner_status IS DISTINCT FROM 'approved' THEN
      RAISE EXCEPTION 'This venue is pending verification and cannot accept bookings yet';
    END IF;
    IF v_turf.owner_partner_id = v_uid THEN RAISE EXCEPTION 'You cannot book your own venue'; END IF;
  END IF;
  IF NOT (p_sport = ANY (v_turf.sports)) THEN RAISE EXCEPTION 'Sport not offered at this turf'; END IF;
  IF p_hour < v_turf.open_hour OR p_hour >= v_turf.close_hour THEN RAISE EXCEPTION 'Selected hour is outside opening hours'; END IF;
  IF (p_date + make_interval(hours => p_hour)) <= v_now_ist THEN RAISE EXCEPTION 'That time slot has already started'; END IF;
  IF p_date > (v_now_ist::date + 14) THEN RAISE EXCEPTION 'Bookings open up to 14 days in advance'; END IF;

  SELECT coalesce((SELECT ts.price_per_hour FROM public.turf_sports ts WHERE ts.turf_id = p_turf_id AND ts.sport = p_sport), v_turf.price_per_hour)
    INTO v_price;

  SELECT COUNT(*) INTO v_active_count FROM public.turf_bookings
   WHERE user_id = v_uid AND booking_date >= v_now_ist::date
     AND (status IN ('confirmed', 'checked_in') OR (status = 'pending_payment' AND hold_expires_at > NOW()));
  IF v_active_count >= 10 THEN RAISE EXCEPTION 'Limit reached: maximum 10 upcoming bookings'; END IF;

  SELECT * INTO v_use FROM public.apex_slot_usage(p_turf_id, p_sport, p_date, p_hour);
  IF v_use.taken + v_use.blocked >= v_use.capacity THEN RAISE EXCEPTION 'That slot is fully booked or blocked'; END IF;

  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  v_pay := coalesce(v_settings.payments_provider, 'none') <> 'none';

  LOOP
    v_attempt := v_attempt + 1;
    v_code := 'APX-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 5));
    BEGIN
      INSERT INTO public.turf_bookings (code, user_id, turf_id, sport, booking_date, slot_hour, price, payment, status, hold_expires_at)
      VALUES (v_code, v_uid, p_turf_id, p_sport, p_date, p_hour, v_price,
              CASE WHEN v_pay THEN 'online' ELSE 'pay_at_venue' END,
              CASE WHEN v_pay THEN 'pending_payment' ELSE 'confirmed' END,
              CASE WHEN v_pay THEN NOW() + make_interval(mins => v_settings.payment_hold_minutes) END)
      RETURNING * INTO v_row;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      IF SQLERRM LIKE '%uq_turf_bookings_user_slot%' THEN
        RAISE EXCEPTION 'You already have a booking for that time slot';
      END IF;
      IF v_attempt >= 5 THEN RAISE EXCEPTION 'Could not reserve a unique booking code, please retry'; END IF;
    END;
  END LOOP;
  RETURN v_row;
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_book_turf(TEXT, TEXT, DATE, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_book_turf(TEXT, TEXT, DATE, INTEGER) TO authenticated;

-- Player cancellation: a confirmed booking or an unpaid hold, before it starts.
-- A paid booking becomes refund_due through 013's trigger.
CREATE OR REPLACE FUNCTION public.rpc_cancel_turf_booking(p_booking_id UUID)
RETURNS public.turf_bookings LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row public.turf_bookings;
  v_now_ist TIMESTAMP := (NOW() AT TIME ZONE 'Asia/Kolkata');
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_row FROM public.turf_bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND OR v_row.user_id <> v_uid THEN RAISE EXCEPTION 'Booking not found'; END IF;
  IF v_row.status NOT IN ('confirmed', 'pending_payment') THEN
    RAISE EXCEPTION 'Only upcoming bookings can be cancelled';
  END IF;
  IF (v_row.booking_date + make_interval(hours => v_row.slot_hour)) <= v_now_ist THEN
    RAISE EXCEPTION 'This booking has already started and cannot be cancelled';
  END IF;
  UPDATE public.turf_bookings SET status = 'cancelled', cancelled_at = NOW()
   WHERE id = p_booking_id RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_cancel_turf_booking(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_cancel_turf_booking(UUID) TO authenticated;

-- Admin cancel (006): also checked-in bookings and unpaid holds
CREATE OR REPLACE FUNCTION public.admin_cancel_booking(p_booking_id UUID, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_b public.turf_bookings;
BEGIN
  PERFORM public.assert_admin_permission('bookings.write');
  PERFORM public.assert_reason(p_reason);
  SELECT * INTO v_b FROM public.turf_bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found'; END IF;
  IF v_b.status NOT IN ('confirmed', 'checked_in', 'pending_payment') THEN RAISE EXCEPTION 'Booking already %', v_b.status; END IF;
  UPDATE public.turf_bookings SET status = 'cancelled', cancelled_at = NOW() WHERE id = p_booking_id;
  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (v_b.user_id, 'booking_cancelled', 'Booking cancelled', 'Booking ' || v_b.code || ' was cancelled by APEX. Reason: ' || p_reason,
          jsonb_build_object('booking_id', p_booking_id));
  PERFORM public.admin_log('booking.cancel', 'booking', p_booking_id::text, p_reason,
    jsonb_build_object('status', v_b.status), jsonb_build_object('status', 'cancelled'));
  RETURN jsonb_build_object('success', true);
END;
$$;

-- 013's payment success, now with per-sport capacity and court blocks for late payments
CREATE OR REPLACE FUNCTION public.apex_payment_succeeded(p_payment_id UUID, p_provider_payment_id TEXT, p_amount_minor INTEGER)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_p public.payments;
  v_b public.turf_bookings;
  v_use RECORD;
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
    UPDATE public.turf_bookings SET status = 'confirmed', paid_at = NOW(), hold_expires_at = NULL, payment_id = v_p.id, payment_collected = TRUE WHERE id = v_b.id;
  ELSIF v_b.status = 'cancelled' THEN
    -- Paid after the hold was released: re-confirm if the court is still free
    PERFORM 1 FROM public.turfs WHERE id = v_b.turf_id FOR UPDATE;
    SELECT * INTO v_use FROM public.apex_slot_usage(v_b.turf_id, v_b.sport, v_b.booking_date, v_b.slot_hour);
    IF v_b.booking_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date AND v_b.cancelled_at IS NOT NULL AND v_b.hold_expires_at IS NOT NULL
       AND v_use.taken + v_use.blocked < v_use.capacity
       AND NOT EXISTS (SELECT 1 FROM public.turf_bookings x WHERE x.user_id = v_b.user_id AND x.booking_date = v_b.booking_date
                       AND x.slot_hour = v_b.slot_hour AND x.status IN ('confirmed', 'checked_in', 'pending_payment') AND x.id <> v_b.id) THEN
      UPDATE public.turf_bookings SET status = 'confirmed', cancelled_at = NULL, paid_at = NOW(), hold_expires_at = NULL,
             payment_id = v_p.id, payment_collected = TRUE WHERE id = v_b.id;
    ELSE
      UPDATE public.payments SET status = 'refund_due', failure_reason = 'Paid after the booking hold expired and the court was taken', updated_at = NOW() WHERE id = v_p.id;
      INSERT INTO public.notifications (user_id, type, title, body, data)
      VALUES (v_p.user_id, 'account_notice', 'Payment received, booking unavailable',
              'Your payment arrived after the court was released. You will get a full refund.',
              jsonb_build_object('kind', 'payment', 'payment_id', v_p.id));
      RETURN 'refund_due';
    END IF;
  ELSE
    UPDATE public.turf_bookings SET paid_at = NOW(), payment_id = v_p.id, payment_collected = TRUE WHERE id = v_b.id;
  END IF;

  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (v_p.user_id, 'payment_received', 'Payment received ✅',
          format('%s %s paid · booking %s confirmed', v_p.currency, to_char(v_p.amount_minor / 100.0, 'FM999999990.00'), v_b.code),
          jsonb_build_object('payment_id', v_p.id, 'booking_id', v_b.id));
  RETURN 'paid';
END;
$$;
REVOKE ALL ON FUNCTION public.apex_payment_succeeded(UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;

-- Booking notices for the player and the venue's partner, written by the database.
--   confirmed (pay at venue)          -> player "Turf booked" + partner "New court booking"
--   pending_payment -> confirmed      -> partner "New court booking" (the player gets 013's payment_received)
--   confirmed/checked_in -> cancelled -> partner "Booking cancelled" (expired holds never reached the partner)
--   confirmed -> no_show              -> player "Booking marked no-show"
CREATE OR REPLACE FUNCTION public.fn_notify_turf_booking()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_turf public.turfs;
  v_slot_text TEXT;
BEGIN
  SELECT * INTO v_turf FROM public.turfs WHERE id = NEW.turf_id;
  v_slot_text := to_char(make_time(NEW.slot_hour, 0, 0), 'FMHH12 AM');

  IF TG_OP = 'INSERT' AND NEW.status = 'confirmed' THEN
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (NEW.user_id, 'booking_confirmed', 'Turf booked ✅',
            format('%s, %s · %s · %s · code %s', v_turf.name, v_turf.area, NEW.booking_date, v_slot_text, NEW.code),
            jsonb_build_object('booking_id', NEW.id, 'turf_id', NEW.turf_id, 'code', NEW.code));
  END IF;

  IF v_turf.owner_partner_id IS NOT NULL AND (
       (TG_OP = 'INSERT' AND NEW.status = 'confirmed')
    OR (TG_OP = 'UPDATE' AND OLD.status IN ('pending_payment', 'cancelled') AND NEW.status = 'confirmed')) THEN
    INSERT INTO public.notifications (user_id, type, title, body, data)
    VALUES (v_turf.owner_partner_id, 'booking_confirmed', 'New court booking',
            format('%s · %s · %s at %s (%s)', NEW.code, NEW.sport, NEW.booking_date, v_slot_text, v_turf.name),
            jsonb_build_object('booking_id', NEW.id, 'turf_id', NEW.turf_id, 'code', NEW.code));
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status IS DISTINCT FROM NEW.status THEN
    IF NEW.status = 'cancelled' AND OLD.status IN ('confirmed', 'checked_in') AND v_turf.owner_partner_id IS NOT NULL THEN
      INSERT INTO public.notifications (user_id, type, title, body, data)
      VALUES (v_turf.owner_partner_id, 'booking_cancelled', 'Booking cancelled',
              format('%s cancelled for %s at %s', NEW.code, NEW.booking_date, v_slot_text),
              jsonb_build_object('booking_id', NEW.id, 'turf_id', NEW.turf_id, 'code', NEW.code));
    ELSIF NEW.status = 'no_show' THEN
      INSERT INTO public.notifications (user_id, type, title, body, data)
      VALUES (NEW.user_id, 'booking_noshow', 'Booking marked no-show',
              format('Your booking %s at %s on %s was marked as no-show.', NEW.code, v_turf.name, NEW.booking_date),
              jsonb_build_object('booking_id', NEW.id, 'turf_id', NEW.turf_id, 'code', NEW.code));
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_notify_turf_booking ON public.turf_bookings;
CREATE TRIGGER trg_notify_turf_booking
  AFTER INSERT OR UPDATE ON public.turf_bookings
  FOR EACH ROW EXECUTE FUNCTION public.fn_notify_turf_booking();
REVOKE ALL ON FUNCTION public.fn_notify_turf_booking() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------- 8. venue management RPCs
CREATE OR REPLACE FUNCTION public.rpc_update_partner_venue(p_payload JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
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
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_partner FROM public.partners WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Partner record not found'; END IF;
  IF v_partner.status NOT IN ('approved', 'pending_review', 'rejected') THEN
    RAISE EXCEPTION 'Complete registration before editing your venue';
  END IF;
  SELECT * INTO v_turf FROM public.turfs WHERE owner_partner_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Venue listing not found'; END IF;
  v_turf_id := v_turf.id;

  IF length(trim(coalesce(p_payload->>'name', ''))) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'Venue name must be 2 to 80 characters'; END IF;
  IF length(trim(coalesce(p_payload->>'address', ''))) NOT BETWEEN 5 AND 300 THEN RAISE EXCEPTION 'Street address is required'; END IF;
  IF length(trim(coalesce(p_payload->>'area', ''))) NOT BETWEEN 2 AND 80 OR length(trim(coalesce(p_payload->>'city', ''))) NOT BETWEEN 2 AND 80 THEN
    RAISE EXCEPTION 'Area and city are required';
  END IF;
  IF coalesce(p_payload->>'pin_code', '') !~ '^\d{6}$' THEN RAISE EXCEPTION 'PIN code must be 6 digits'; END IF;
  IF length(coalesce(p_payload->>'description', '')) > 1000 THEN RAISE EXCEPTION 'Description is too long (1000 characters max)'; END IF;
  v_maps_url := NULLIF(trim(coalesce(p_payload->>'maps_url', '')), '');
  IF v_maps_url IS NOT NULL AND (length(v_maps_url) > 500 OR v_maps_url !~* '^https?://') THEN
    RAISE EXCEPTION 'Maps URL must start with http:// or https://';
  END IF;

  v_open_hr := coalesce((p_payload->>'open_hour')::integer, v_turf.open_hour);
  v_close_hr := coalesce((p_payload->>'close_hour')::integer, v_turf.close_hour);
  IF v_open_hr NOT BETWEEN 0 AND 23 OR v_close_hr NOT BETWEEN 1 AND 24 OR v_close_hr <= v_open_hr THEN
    RAISE EXCEPTION 'Closing hour must be after opening hour';
  END IF;

  IF jsonb_typeof(p_payload->'sports') IS DISTINCT FROM 'array' OR jsonb_array_length(p_payload->'sports') = 0 THEN
    RAISE EXCEPTION 'Select at least 1 sport offered at your venue';
  END IF;
  IF jsonb_array_length(p_payload->'sports') > 12 THEN RAISE EXCEPTION 'Too many sports'; END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'sports') AS value LOOP
    IF coalesce(v_item->>'sport', '') !~ '^[a-z0-9_-]{2,30}$' THEN RAISE EXCEPTION 'Sport identifier missing'; END IF;
    IF coalesce((v_item->>'courts')::integer, 0) NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'Courts per sport must be between 1 and 50'; END IF;
    IF coalesce((v_item->>'price_per_hour')::integer, 0) NOT BETWEEN 1 AND 100000 THEN RAISE EXCEPTION 'Hourly price must be greater than 0'; END IF;
    v_sports := array_append(v_sports, v_item->>'sport');
    v_total_courts := v_total_courts + (v_item->>'courts')::integer;
    IF v_min_price = 0 OR (v_item->>'price_per_hour')::integer < v_min_price THEN v_min_price := (v_item->>'price_per_hour')::integer; END IF;
    IF v_first_surface = 'Standard court' AND length(trim(coalesce(v_item->>'surface', ''))) > 0 THEN
      v_first_surface := left(trim(v_item->>'surface'), 60);
    END IF;
  END LOOP;

  IF jsonb_typeof(p_payload->'amenities') = 'array' THEN
    SELECT coalesce(array_agg(left(val, 40)), '{}') INTO v_amenities
      FROM (SELECT jsonb_array_elements_text(p_payload->'amenities') AS val LIMIT 20) a;
  END IF;
  IF jsonb_typeof(p_payload->'photos') = 'array' THEN
    SELECT coalesce(array_agg(val), '{}') INTO v_photos FROM jsonb_array_elements_text(p_payload->'photos') AS val;
    IF coalesce(array_length(v_photos, 1), 0) > 6 THEN RAISE EXCEPTION 'Maximum 6 venue photos allowed'; END IF;
    PERFORM public.apex_assert_partner_photos(v_uid, v_photos);
  ELSE
    v_photos := coalesce(v_turf.photos, '{}');
  END IF;

  DELETE FROM public.turf_sports WHERE turf_id = v_turf_id;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'sports') AS value LOOP
    INSERT INTO public.turf_sports (turf_id, sport, courts, surface, price_per_hour)
    VALUES (v_turf_id, v_item->>'sport', (v_item->>'courts')::integer,
            coalesce(NULLIF(left(trim(v_item->>'surface'), 60), ''), 'Standard court'), (v_item->>'price_per_hour')::integer);
  END LOOP;

  UPDATE public.turfs SET
    name = trim(p_payload->>'name'),
    description = trim(coalesce(p_payload->>'description', v_turf.description, '')),
    address = trim(p_payload->>'address'),
    area = trim(p_payload->>'area'),
    city = trim(p_payload->>'city'),
    pin_code = trim(p_payload->>'pin_code'),
    maps_url = v_maps_url,
    open_hour = v_open_hr,
    close_hour = v_close_hr,
    sports = v_sports,
    courts = LEAST(GREATEST(1, v_total_courts), 600),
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
    'sports', coalesce((SELECT jsonb_agg(to_jsonb(ts)) FROM public.turf_sports ts WHERE ts.turf_id = v_turf_id), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_toggle_venue_active(p_is_active BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_partner public.partners;
  v_turf public.turfs;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_partner FROM public.partners WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Partner record not found'; END IF;
  IF v_partner.status <> 'approved' THEN RAISE EXCEPTION 'Only verified partners can toggle venue live visibility'; END IF;
  UPDATE public.turfs SET is_active = coalesce(p_is_active, FALSE), updated_at = NOW()
   WHERE owner_partner_id = v_uid RETURNING * INTO v_turf;
  IF NOT FOUND THEN RAISE EXCEPTION 'Partner venue listing not found'; END IF;
  RETURN jsonb_build_object(
    'partner', to_jsonb(v_partner),
    'turf', to_jsonb(v_turf),
    'sports', coalesce((SELECT jsonb_agg(to_jsonb(ts)) FROM public.turf_sports ts WHERE ts.turf_id = v_turf.id), '[]'::jsonb)
  );
END;
$$;

-- ---------------------------------------------------------------- 9. court blocks, desk, insights
CREATE OR REPLACE FUNCTION public.rpc_block_turf_slots(
  p_sport TEXT, p_dates DATE[], p_hours INTEGER[], p_courts_blocked INTEGER,
  p_reason TEXT DEFAULT 'Maintenance', p_is_recurring BOOLEAN DEFAULT FALSE,
  p_recurrence_dows INTEGER[] DEFAULT NULL, p_recurrence_end_date DATE DEFAULT NULL
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_partner public.partners;
  v_turf public.turfs;
  v_sport_row public.turf_sports;
  v_d DATE;
  v_h INTEGER;
  v_dow INTEGER;
  v_use RECORD;
  v_inserted JSONB := '[]'::jsonb;
  v_row public.turf_slot_blocks;
  v_reason TEXT := left(coalesce(NULLIF(trim(p_reason), ''), 'Maintenance'), 120);
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_partner FROM public.partners WHERE id = v_uid;
  IF NOT FOUND OR v_partner.status <> 'approved' THEN
    RAISE EXCEPTION 'Only approved partners can manage court availability blocks';
  END IF;
  SELECT * INTO v_turf FROM public.turfs WHERE owner_partner_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Partner venue listing not found'; END IF;
  SELECT * INTO v_sport_row FROM public.turf_sports WHERE turf_id = v_turf.id AND sport = p_sport;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sport % is not configured at your venue', p_sport; END IF;
  IF coalesce(p_courts_blocked, 0) < 1 OR p_courts_blocked > v_sport_row.courts THEN
    RAISE EXCEPTION 'Courts to block must be between 1 and %', v_sport_row.courts;
  END IF;
  IF p_hours IS NULL OR array_length(p_hours, 1) IS NULL THEN RAISE EXCEPTION 'Select at least one hour to block'; END IF;
  IF array_length(p_hours, 1) > 24 OR coalesce(array_length(p_dates, 1), 0) > 31 THEN RAISE EXCEPTION 'Too many slots in one request'; END IF;
  FOREACH v_h IN ARRAY p_hours LOOP
    IF v_h < v_turf.open_hour OR v_h >= v_turf.close_hour THEN
      RAISE EXCEPTION 'Hour % is outside your venue opening hours', v_h;
    END IF;
  END LOOP;

  IF coalesce(p_is_recurring, FALSE) THEN
    IF p_recurrence_dows IS NULL OR array_length(p_recurrence_dows, 1) IS NULL THEN
      RAISE EXCEPTION 'Select at least one weekday for recurring court blocks';
    END IF;
    FOREACH v_dow IN ARRAY p_recurrence_dows LOOP
      IF v_dow NOT BETWEEN 0 AND 6 THEN RAISE EXCEPTION 'Invalid day of week: %', v_dow; END IF;
      FOREACH v_h IN ARRAY p_hours LOOP
        INSERT INTO public.turf_slot_blocks (turf_id, sport, block_date, slot_hour, courts_blocked, reason, is_recurring, recurrence_dow, recurrence_end_date, created_by)
        VALUES (v_turf.id, p_sport, NULL, v_h, p_courts_blocked, v_reason, TRUE, v_dow, p_recurrence_end_date, v_uid)
        RETURNING * INTO v_row;
        v_inserted := v_inserted || to_jsonb(v_row);
      END LOOP;
    END LOOP;
  ELSE
    IF p_dates IS NULL OR array_length(p_dates, 1) IS NULL THEN RAISE EXCEPTION 'Select at least one date to block'; END IF;
    FOREACH v_d IN ARRAY p_dates LOOP
      FOREACH v_h IN ARRAY p_hours LOOP
        SELECT * INTO v_use FROM public.apex_slot_usage(v_turf.id, p_sport, v_d, v_h);
        IF (v_use.taken + v_use.blocked + p_courts_blocked) > v_use.capacity THEN
          RAISE EXCEPTION 'Only % courts remain unblocked/unbooked on % at %:00',
            GREATEST(0, v_use.capacity - v_use.taken - v_use.blocked), v_d, v_h;
        END IF;
        INSERT INTO public.turf_slot_blocks (turf_id, sport, block_date, slot_hour, courts_blocked, reason, is_recurring, created_by)
        VALUES (v_turf.id, p_sport, v_d, v_h, p_courts_blocked, v_reason, FALSE, v_uid)
        RETURNING * INTO v_row;
        v_inserted := v_inserted || to_jsonb(v_row);
      END LOOP;
    END LOOP;
  END IF;
  RETURN jsonb_build_object('blocks', v_inserted);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_unblock_turf_slots(p_block_ids UUID[])
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_deleted INTEGER := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;
  DELETE FROM public.turf_slot_blocks b USING public.turfs t
   WHERE b.turf_id = t.id AND t.owner_partner_id = v_uid AND b.id = ANY (p_block_ids);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN jsonb_build_object('deleted', v_deleted);
END;
$$;

-- Bookings at the partner's venue. Player identity is limited to the public
-- name and photo; unpaid holds and holds that expired are not the partner's business.
CREATE OR REPLACE FUNCTION public.rpc_partner_bookings(
  p_tab TEXT DEFAULT 'today', p_sport TEXT DEFAULT 'all', p_date DATE DEFAULT NULL,
  p_search TEXT DEFAULT '', p_limit INTEGER DEFAULT 20, p_offset INTEGER DEFAULT 0
) RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_turf public.turfs;
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
  v_limit INTEGER := LEAST(GREATEST(coalesce(p_limit, 20), 1), 50);
  v_offset INTEGER := GREATEST(coalesce(p_offset, 0), 0);
  v_q TEXT := lower(left(trim(coalesce(p_search, '')), 60));
  v_total INTEGER := 0;
  v_rows JSONB := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_turf FROM public.turfs WHERE owner_partner_id = v_uid LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('rows', '[]'::jsonb, 'total', 0, 'limit', v_limit, 'offset', v_offset);
  END IF;

  WITH visible AS (
    SELECT b.*, pp.full_name AS player_full_name, pp.photo_url AS player_photo_url
      FROM public.turf_bookings b
      LEFT JOIN public.public_profiles pp ON pp.id = b.user_id
     WHERE b.turf_id = v_turf.id
       AND b.status <> 'pending_payment'
       AND NOT (b.status = 'cancelled' AND b.hold_expires_at IS NOT NULL)
       AND (p_sport = 'all' OR b.sport = p_sport)
       AND (p_date IS NULL OR b.booking_date = p_date)
       AND (v_q = '' OR strpos(lower(b.code), v_q) > 0 OR strpos(lower(coalesce(pp.full_name, '')), v_q) > 0)
       AND (
         p_tab = 'all'
         OR (p_tab = 'today' AND b.booking_date = v_today AND b.status IN ('confirmed', 'checked_in', 'completed', 'no_show'))
         OR (p_tab = 'upcoming' AND b.booking_date >= v_today AND b.status IN ('confirmed', 'checked_in'))
         OR (p_tab = 'past' AND (b.booking_date < v_today OR b.status IN ('completed', 'cancelled', 'no_show')))
       )
  )
  SELECT (SELECT COUNT(*) FROM visible),
         coalesce((SELECT jsonb_agg(row_obj) FROM (
           SELECT jsonb_build_object(
             'id', v.id, 'code', v.code, 'turf_id', v.turf_id, 'sport', v.sport,
             'booking_date', v.booking_date, 'slot_hour', v.slot_hour, 'price', v.price,
             'payment', v.payment, 'payment_collected', v.payment_collected, 'status', v.status,
             'created_at', v.created_at, 'checked_in_at', v.checked_in_at, 'completed_at', v.completed_at,
             'cancelled_at', v.cancelled_at,
             'player_name', coalesce(NULLIF(trim(v.player_full_name), ''), 'APEX Player'),
             'player_photo', v.player_photo_url
           ) AS row_obj
           FROM visible v
           ORDER BY
             CASE WHEN p_tab IN ('today', 'upcoming') THEN v.booking_date END ASC,
             CASE WHEN p_tab IN ('today', 'upcoming') THEN v.slot_hour END ASC,
             v.booking_date DESC, v.slot_hour DESC
           LIMIT v_limit OFFSET v_offset
         ) q), '[]'::jsonb)
    INTO v_total, v_rows;

  RETURN jsonb_build_object('rows', v_rows, 'total', v_total, 'limit', v_limit, 'offset', v_offset);
END;
$$;

-- Desk actions: only for the venue's owner
CREATE OR REPLACE FUNCTION public.apex_partner_booking_for_update(p_booking_id UUID)
RETURNS public.turf_bookings LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_row public.turf_bookings;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;
  SELECT b.* INTO v_row FROM public.turf_bookings b
    JOIN public.turfs t ON t.id = b.turf_id AND t.owner_partner_id = auth.uid()
   WHERE b.id = p_booking_id
   FOR UPDATE OF b;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found at your venue'; END IF;
  RETURN v_row;
END;
$$;
REVOKE ALL ON FUNCTION public.apex_partner_booking_for_update(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.rpc_checkin_booking(p_booking_id UUID, p_payment_collected BOOLEAN DEFAULT TRUE)
RETURNS public.turf_bookings LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_row public.turf_bookings;
BEGIN
  v_row := public.apex_partner_booking_for_update(p_booking_id);
  IF v_row.status <> 'confirmed' THEN RAISE EXCEPTION 'Cannot check in booking with status %', v_row.status; END IF;
  UPDATE public.turf_bookings SET
    status = 'checked_in', checked_in_at = NOW(),
    -- Paid online = already collected; otherwise what the desk says
    payment_collected = (payment = 'online' AND paid_at IS NOT NULL) OR coalesce(p_payment_collected, TRUE)
  WHERE id = p_booking_id RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_complete_booking(p_booking_id UUID)
RETURNS public.turf_bookings LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_row public.turf_bookings;
BEGIN
  v_row := public.apex_partner_booking_for_update(p_booking_id);
  IF v_row.status NOT IN ('confirmed', 'checked_in') THEN RAISE EXCEPTION 'Cannot complete booking with status %', v_row.status; END IF;
  UPDATE public.turf_bookings SET
    status = 'completed', checked_in_at = coalesce(checked_in_at, NOW()), completed_at = NOW(), payment_collected = TRUE
  WHERE id = p_booking_id RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_mark_booking_noshow(p_booking_id UUID)
RETURNS public.turf_bookings LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_row public.turf_bookings;
BEGIN
  v_row := public.apex_partner_booking_for_update(p_booking_id);
  IF v_row.status <> 'confirmed' THEN RAISE EXCEPTION 'Only confirmed bookings can be marked no-show'; END IF;
  -- A no-show can only be recorded once the slot has started
  IF (v_row.booking_date + make_interval(hours => v_row.slot_hour)) > (NOW() AT TIME ZONE 'Asia/Kolkata') THEN
    RAISE EXCEPTION 'A booking can be marked no-show only after its slot starts';
  END IF;
  UPDATE public.turf_bookings SET status = 'no_show' WHERE id = p_booking_id RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_partner_today_summary()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_turf public.turfs;
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
  v_total INTEGER := 0;
  v_checked_in INTEGER := 0;
  v_upcoming INTEGER := 0;
  v_desk INTEGER := 0;
  v_online INTEGER := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_turf FROM public.turfs WHERE owner_partner_id = v_uid LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('today_bookings', 0, 'checked_in', 0, 'upcoming', 0, 'revenue_at_desk', 0, 'revenue_online', 0);
  END IF;
  SELECT
    COUNT(*) FILTER (WHERE status IN ('confirmed', 'checked_in', 'completed')),
    COUNT(*) FILTER (WHERE status IN ('checked_in', 'completed')),
    COUNT(*) FILTER (WHERE status = 'confirmed'),
    coalesce(SUM(price) FILTER (WHERE status IN ('confirmed', 'checked_in', 'completed') AND payment <> 'online'), 0),
    coalesce(SUM(price) FILTER (WHERE status IN ('confirmed', 'checked_in', 'completed') AND payment = 'online'), 0)
  INTO v_total, v_checked_in, v_upcoming, v_desk, v_online
  FROM public.turf_bookings WHERE turf_id = v_turf.id AND booking_date = v_today;
  RETURN jsonb_build_object('today_bookings', v_total, 'checked_in', v_checked_in, 'upcoming', v_upcoming,
                            'revenue_at_desk', v_desk, 'revenue_online', v_online);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_partner_insights()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_turf public.turfs;
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
  v_start_week DATE := (date_trunc('week', (NOW() AT TIME ZONE 'Asia/Kolkata')::date) - INTERVAL '7 weeks')::date;
  v_weekly JSONB := '[]'::jsonb;
  v_hours JSONB := '[]'::jsonb;
  v_sports JSONB := '[]'::jsonb;
  v_total INTEGER := 0;
  v_noshow INTEGER := 0;
  v_revenue INTEGER := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_turf FROM public.turfs WHERE owner_partner_id = v_uid LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('weekly', '[]'::jsonb, 'busiest_hours', '[]'::jsonb, 'sports_mix', '[]'::jsonb,
                              'total_bookings', 0, 'no_show_count', 0, 'total_revenue', 0);
  END IF;

  SELECT
    COUNT(*) FILTER (WHERE status IN ('confirmed', 'checked_in', 'completed')),
    COUNT(*) FILTER (WHERE status = 'no_show'),
    coalesce(SUM(price) FILTER (WHERE status IN ('confirmed', 'checked_in', 'completed')), 0)
  INTO v_total, v_noshow, v_revenue
  FROM public.turf_bookings
  WHERE turf_id = v_turf.id AND booking_date >= v_start_week AND booking_date <= v_today + 14;

  SELECT coalesce(jsonb_agg(row_to_json(w) ORDER BY w.week_start), '[]'::jsonb) INTO v_weekly
  FROM (
    SELECT gs::date AS week_start,
           COUNT(b.id) FILTER (WHERE b.status IN ('confirmed', 'checked_in', 'completed'))::integer AS bookings,
           coalesce(SUM(b.price) FILTER (WHERE b.status IN ('confirmed', 'checked_in', 'completed')), 0)::integer AS revenue
    FROM generate_series(v_start_week, date_trunc('week', v_today)::date, INTERVAL '1 week') AS gs
    LEFT JOIN public.turf_bookings b ON b.turf_id = v_turf.id AND date_trunc('week', b.booking_date)::date = gs::date
    GROUP BY gs::date
  ) w;

  SELECT coalesce(jsonb_agg(row_to_json(h)), '[]'::jsonb) INTO v_hours
  FROM (
    SELECT slot_hour, COUNT(*)::integer AS bookings
    FROM public.turf_bookings
    WHERE turf_id = v_turf.id AND booking_date >= v_start_week AND status IN ('confirmed', 'checked_in', 'completed')
    GROUP BY slot_hour ORDER BY bookings DESC, slot_hour ASC LIMIT 5
  ) h;

  SELECT coalesce(jsonb_agg(row_to_json(sp)), '[]'::jsonb) INTO v_sports
  FROM (
    SELECT sport, COUNT(*)::integer AS bookings, coalesce(SUM(price), 0)::integer AS revenue
    FROM public.turf_bookings
    WHERE turf_id = v_turf.id AND booking_date >= v_start_week AND status IN ('confirmed', 'checked_in', 'completed')
    GROUP BY sport ORDER BY bookings DESC
  ) sp;

  RETURN jsonb_build_object('weekly', v_weekly, 'busiest_hours', v_hours, 'sports_mix', v_sports,
                            'total_bookings', v_total, 'no_show_count', v_noshow, 'total_revenue', v_revenue);
END;
$$;

-- Business details. An approved partner changing the registered business name or
-- GSTIN goes back to pending_review (venue hidden) after confirming.
CREATE OR REPLACE FUNCTION public.rpc_update_partner_business(p_payload JSONB, p_confirm_re_review BOOLEAN DEFAULT FALSE)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_partner public.partners;
  v_bname TEXT;
  v_cname TEXT;
  v_bemail TEXT;
  v_gstin TEXT;
  v_identity_changed BOOLEAN;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_partner FROM public.partners WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Partner record not found'; END IF;
  IF v_partner.status = 'suspended' THEN RAISE EXCEPTION 'Your partner account is suspended. Contact APEX support.'; END IF;

  v_bname := trim(coalesce(p_payload->>'business_name', ''));
  v_cname := trim(coalesce(p_payload->>'contact_name', ''));
  v_bemail := lower(trim(coalesce(p_payload->>'business_email', '')));
  v_gstin := upper(trim(coalesce(p_payload->>'gstin', '')));
  IF length(v_bname) NOT BETWEEN 2 AND 60 THEN RAISE EXCEPTION 'Business name must be 2 to 60 characters'; END IF;
  IF length(v_cname) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'Contact person name is required'; END IF;
  IF v_bemail !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' OR length(v_bemail) > 120 THEN RAISE EXCEPTION 'Valid business email is required'; END IF;
  IF v_gstin <> '' AND v_gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$' THEN RAISE EXCEPTION 'Invalid GSTIN format'; END IF;

  v_identity_changed := (v_bname IS DISTINCT FROM v_partner.business_name OR NULLIF(v_gstin, '') IS DISTINCT FROM v_partner.gstin);
  IF v_partner.status = 'approved' AND v_identity_changed AND p_confirm_re_review IS NOT TRUE THEN
    RAISE EXCEPTION 'Changing registered business name or GSTIN requires verification re-review confirmation';
  END IF;

  PERFORM set_config('apex.allow_partner_status_write', 'true', true);
  IF v_partner.status = 'approved' AND v_identity_changed THEN
    UPDATE public.partners SET business_name = v_bname, contact_name = v_cname, business_email = v_bemail,
           gstin = NULLIF(v_gstin, ''), status = 'pending_review', submitted_at = NOW()
     WHERE id = v_uid RETURNING * INTO v_partner;
    UPDATE public.turfs SET is_active = FALSE, updated_at = NOW() WHERE owner_partner_id = v_uid;
  ELSE
    UPDATE public.partners SET business_name = v_bname, contact_name = v_cname, business_email = v_bemail,
           gstin = NULLIF(v_gstin, '')
     WHERE id = v_uid RETURNING * INTO v_partner;
  END IF;
  RETURN to_jsonb(v_partner);
END;
$$;

-- Delete the partner account only (the person's player profile, matches and
-- ratings stay). Upcoming bookings at the venue are cancelled (players are told,
-- paid ones become refund_due), the venue is hidden and detached.
CREATE OR REPLACE FUNCTION public.rpc_delete_partner_account()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_turf public.turfs;
  v_b RECORD;
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_turf FROM public.turfs WHERE owner_partner_id = v_uid FOR UPDATE;
  IF FOUND THEN
    FOR v_b IN
      UPDATE public.turf_bookings SET status = 'cancelled', cancelled_at = NOW()
       WHERE turf_id = v_turf.id AND status IN ('confirmed', 'pending_payment') AND booking_date >= v_today
      RETURNING id, user_id, code, booking_date
    LOOP
      INSERT INTO public.notifications (user_id, type, title, body, data)
      VALUES (v_b.user_id, 'booking_cancelled', 'Booking cancelled',
              format('%s closed on APEX, so booking %s on %s was cancelled.', v_turf.name, v_b.code, v_b.booking_date),
              jsonb_build_object('booking_id', v_b.id, 'turf_id', v_turf.id));
    END LOOP;
    DELETE FROM public.turf_slot_blocks WHERE turf_id = v_turf.id;
    UPDATE public.turfs SET is_active = FALSE, owner_partner_id = NULL, updated_at = NOW() WHERE id = v_turf.id;
  END IF;
  DELETE FROM public.partners WHERE id = v_uid;
  RETURN jsonb_build_object('deleted', TRUE);
END;
$$;

-- ---------------------------------------------------------------- 10. admin console: partner verification
UPDATE public.admin_roles SET permissions = (
  SELECT array_agg(DISTINCT p) FROM unnest(permissions || ARRAY['partners.read', 'partners.review']) AS p)
 WHERE id = 'turf_manager';
UPDATE public.admin_roles SET permissions = (
  SELECT array_agg(DISTINCT p) FROM unnest(permissions || ARRAY['partners.read']) AS p)
 WHERE id IN ('operations_admin', 'support_admin');

DROP POLICY IF EXISTS "Admins read partners" ON public.partners;
CREATE POLICY "Admins read partners" ON public.partners FOR SELECT TO authenticated
  USING (public.has_admin_permission('partners.read'));
DROP POLICY IF EXISTS "Admins read turf sports" ON public.turf_sports;
CREATE POLICY "Admins read turf sports" ON public.turf_sports FOR SELECT TO authenticated
  USING (public.has_admin_permission('turfs.read'));
DROP POLICY IF EXISTS "Admins read slot blocks" ON public.turf_slot_blocks;
CREATE POLICY "Admins read slot blocks" ON public.turf_slot_blocks FOR SELECT TO authenticated
  USING (public.has_admin_permission('turfs.read'));

-- Partner list for the review queue: newest submissions first
CREATE OR REPLACE FUNCTION public.admin_list_partners(p_status TEXT DEFAULT NULL, p_search TEXT DEFAULT '', p_limit INTEGER DEFAULT 50, p_offset INTEGER DEFAULT 0)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_q TEXT := lower(left(trim(coalesce(p_search, '')), 60));
  v_limit INTEGER := LEAST(GREATEST(coalesce(p_limit, 50), 1), 200);
  v_offset INTEGER := GREATEST(coalesce(p_offset, 0), 0);
  v_total INTEGER;
  v_rows JSONB;
  v_counts JSONB;
BEGIN
  PERFORM public.assert_admin_permission('partners.read');
  WITH base AS (
    SELECT p.*, t.id AS turf_id, t.name AS venue_name, t.area, t.city, t.is_active AS venue_active,
           coalesce(array_length(t.photos, 1), 0) AS photo_count, t.sports
      FROM public.partners p
      LEFT JOIN public.turfs t ON t.owner_partner_id = p.id
     WHERE (p_status IS NULL OR p_status = '' OR p_status = 'all' OR p.status = p_status)
       AND (v_q = '' OR strpos(lower(coalesce(p.business_name, '') || ' ' || coalesce(p.contact_name, '') || ' ' ||
                                     coalesce(p.contact_phone, '') || ' ' || coalesce(t.name, '') || ' ' || coalesce(t.area, '')), v_q) > 0)
  )
  SELECT (SELECT COUNT(*) FROM base),
         coalesce((SELECT jsonb_agg(r) FROM (
           SELECT jsonb_build_object(
             'id', b.id, 'business_name', b.business_name, 'contact_name', b.contact_name, 'contact_phone', b.contact_phone,
             'business_email', b.business_email, 'gstin', b.gstin, 'status', b.status, 'completion_percentage', b.completion_percentage,
             'rejection_reason', b.rejection_reason, 'submitted_at', b.submitted_at, 'reviewed_at', b.reviewed_at, 'created_at', b.created_at,
             'turf_id', b.turf_id, 'venue_name', b.venue_name, 'area', b.area, 'city', b.city, 'venue_active', b.venue_active,
             'photo_count', b.photo_count, 'sports', to_jsonb(coalesce(b.sports, '{}'))
           ) AS r
           FROM base b
           ORDER BY CASE WHEN b.status = 'pending_review' THEN 0 ELSE 1 END, b.submitted_at DESC NULLS LAST, b.created_at DESC
           LIMIT v_limit OFFSET v_offset) x), '[]'::jsonb)
    INTO v_total, v_rows;
  SELECT coalesce(jsonb_object_agg(status, n), '{}'::jsonb) INTO v_counts
    FROM (SELECT status, COUNT(*) AS n FROM public.partners GROUP BY status) c;
  RETURN jsonb_build_object('rows', v_rows, 'total', v_total, 'counts', v_counts);
END;
$$;

-- Everything a reviewer needs on one screen
CREATE OR REPLACE FUNCTION public.admin_get_partner(p_partner_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_partner public.partners;
  v_turf public.turfs;
  v_stats JSONB := '{}'::jsonb;
  v_history JSONB;
BEGIN
  PERFORM public.assert_admin_permission('partners.read');
  SELECT * INTO v_partner FROM public.partners WHERE id = p_partner_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Partner not found'; END IF;
  SELECT * INTO v_turf FROM public.turfs WHERE owner_partner_id = p_partner_id LIMIT 1;
  IF v_turf.id IS NOT NULL THEN
    SELECT jsonb_build_object(
      'total', COUNT(*) FILTER (WHERE status IN ('confirmed', 'checked_in', 'completed', 'no_show')),
      'upcoming', COUNT(*) FILTER (WHERE status = 'confirmed' AND booking_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date),
      'completed', COUNT(*) FILTER (WHERE status = 'completed'),
      'no_show', COUNT(*) FILTER (WHERE status = 'no_show'),
      'cancelled', COUNT(*) FILTER (WHERE status = 'cancelled' AND hold_expires_at IS NULL))
    INTO v_stats FROM public.turf_bookings WHERE turf_id = v_turf.id;
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('action', a.action, 'reason', a.reason, 'at', a.created_at, 'by', a.admin_email) ORDER BY a.created_at DESC), '[]'::jsonb)
    INTO v_history
    FROM (SELECT * FROM public.admin_audit_logs WHERE entity_type = 'partner' AND entity_id = p_partner_id::text ORDER BY created_at DESC LIMIT 20) a;
  RETURN jsonb_build_object(
    'partner', to_jsonb(v_partner),
    'turf', CASE WHEN v_turf.id IS NULL THEN NULL ELSE to_jsonb(v_turf) END,
    'sports', coalesce((SELECT jsonb_agg(to_jsonb(ts) ORDER BY ts.sport) FROM public.turf_sports ts WHERE ts.turf_id = v_turf.id), '[]'::jsonb),
    'stats', v_stats,
    'history', v_history
  );
END;
$$;

-- approve: pending_review | suspended -> approved (venue goes live)
-- reject:  pending_review -> rejected (partner edits and resubmits)
-- suspend: approved -> suspended (venue hidden, upcoming bookings stay; an admin can cancel them)
CREATE OR REPLACE FUNCTION public.admin_review_partner(p_partner_id UUID, p_decision TEXT, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_old public.partners;
  v_partner public.partners;
  v_type TEXT;
  v_title TEXT;
  v_body TEXT;
BEGIN
  PERFORM public.assert_admin_permission('partners.review');
  PERFORM public.assert_reason(p_reason);
  IF p_decision NOT IN ('approved', 'rejected', 'suspended') THEN
    RAISE EXCEPTION 'Invalid decision: %. Must be approved, rejected or suspended.', p_decision;
  END IF;
  SELECT * INTO v_old FROM public.partners WHERE id = p_partner_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Partner not found'; END IF;
  IF p_decision = 'approved' AND v_old.status NOT IN ('pending_review', 'suspended') THEN
    RAISE EXCEPTION 'Only a submitted or suspended partner can be approved (status is %)', v_old.status;
  END IF;
  IF p_decision = 'rejected' AND v_old.status <> 'pending_review' THEN
    RAISE EXCEPTION 'Only a submitted partner can be rejected (status is %)', v_old.status;
  END IF;
  IF p_decision = 'suspended' AND v_old.status <> 'approved' THEN
    RAISE EXCEPTION 'Only an approved partner can be suspended (status is %)', v_old.status;
  END IF;
  IF p_decision = 'approved' AND public.calculate_partner_completion(p_partner_id) < 100 THEN
    RAISE EXCEPTION 'This registration is incomplete and cannot be approved';
  END IF;

  PERFORM set_config('apex.allow_partner_status_write', 'true', true);
  UPDATE public.partners SET
    status = p_decision,
    rejection_reason = CASE WHEN p_decision = 'approved' THEN NULL ELSE trim(p_reason) END,
    reviewed_at = NOW()
  WHERE id = p_partner_id RETURNING * INTO v_partner;
  UPDATE public.turfs SET is_active = (p_decision = 'approved'), updated_at = NOW() WHERE owner_partner_id = p_partner_id;

  IF p_decision = 'approved' THEN
    v_type := 'partner_approved'; v_title := 'Venue approved!';
    v_body := 'Your venue is verified and now live for players on APEX.';
  ELSIF p_decision = 'rejected' THEN
    v_type := 'partner_rejected'; v_title := 'Verification needs changes';
    v_body := format('Review feedback: %s', trim(p_reason));
  ELSE
    v_type := 'partner_suspended'; v_title := 'Venue suspended';
    v_body := format('Your venue was suspended: %s', trim(p_reason));
  END IF;
  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (p_partner_id, v_type, v_title, v_body, jsonb_build_object('partner_id', p_partner_id, 'status', p_decision));

  PERFORM public.admin_log('partner.' || CASE p_decision WHEN 'approved' THEN 'approve' WHEN 'rejected' THEN 'reject' ELSE 'suspend' END,
    'partner', p_partner_id::text, p_reason, jsonb_build_object('status', v_old.status), jsonb_build_object('status', p_decision));
  RETURN to_jsonb(v_partner);
END;
$$;

-- ---------------------------------------------------------------- 11. grants
DO $$
DECLARE r RECORD;
BEGIN
  -- Partner and player write RPCs need a signed-in user
  FOR r IN
    SELECT p.oid::regprocedure AS sig FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace
       AND p.proname IN ('rpc_save_partner_step', 'rpc_submit_partner_for_review', 'rpc_update_partner_venue',
                         'rpc_toggle_venue_active', 'rpc_block_turf_slots', 'rpc_unblock_turf_slots',
                         'rpc_partner_bookings', 'rpc_checkin_booking', 'rpc_complete_booking', 'rpc_mark_booking_noshow',
                         'rpc_partner_today_summary', 'rpc_partner_insights', 'rpc_update_partner_business',
                         'rpc_delete_partner_account', 'admin_list_partners', 'admin_get_partner', 'admin_review_partner',
                         'admin_upsert_turf', 'admin_cancel_booking')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', r.sig);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.calculate_partner_completion(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calculate_partner_completion(UUID) TO authenticated;
REVOKE ALL ON FUNCTION public.apex_assert_partner_photos(UUID, TEXT[]) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------- 12. realtime (010)
-- turf_bookings: the player gets the full row; the venue's partner gets the
-- booking WITHOUT the player's identity. turf_slot_blocks: the venue's partner.
-- partners: the partner (their status changes after an admin review).
CREATE OR REPLACE FUNCTION apex_realtime.publish()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_new JSONB := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  v_old JSONB := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  v_row JSONB := coalesce(v_new, v_old);
  v_aud JSONB;
  v_public_new JSONB := v_new;
  v_payload TEXT;
  v_owner UUID;
  v_keep TEXT[] := ARRAY['id', 'code', 'turf_id', 'sport', 'booking_date', 'slot_hour', 'price', 'payment',
                         'payment_collected', 'status', 'created_at', 'checked_in_at', 'completed_at', 'cancelled_at'];
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'posts' THEN
      IF v_new ->> 'status' = 'open' THEN
        v_aud := '["*"]';
      ELSIF v_old ->> 'status' = 'open' THEN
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
    WHEN 'notifications' THEN
      v_aud := jsonb_build_array(v_row ->> 'user_id');
    WHEN 'turf_bookings' THEN
      v_aud := jsonb_build_array(v_row ->> 'user_id');
      SELECT t.owner_partner_id INTO v_owner FROM public.turfs t WHERE t.id = v_row ->> 'turf_id';
      -- The partner hears about real bookings only (not unpaid holds) and never sees who booked
      IF v_owner IS NOT NULL AND v_owner::text <> (v_row ->> 'user_id')
         AND coalesce(v_new ->> 'status', '') <> 'pending_payment'
         AND NOT (coalesce(v_new ->> 'status', '') = 'cancelled' AND coalesce(v_old ->> 'status', '') = 'pending_payment') THEN
        PERFORM pg_notify('apex_realtime', jsonb_build_object(
          'table', TG_TABLE_NAME, 'type', TG_OP,
          'new', CASE WHEN v_new IS NULL THEN NULL ELSE (SELECT jsonb_object_agg(k, v_new -> k) FROM unnest(v_keep) k) END,
          'old', CASE WHEN v_old IS NULL THEN NULL ELSE (SELECT jsonb_object_agg(k, v_old -> k) FROM unnest(v_keep) k) END,
          'aud', jsonb_build_array(v_owner),
          'ts', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text);
      END IF;
    WHEN 'turf_slot_blocks' THEN
      SELECT jsonb_build_array(t.owner_partner_id) INTO v_aud
      FROM public.turfs t WHERE t.id = v_row ->> 'turf_id' AND t.owner_partner_id IS NOT NULL;
    WHEN 'partners' THEN
      v_aud := jsonb_build_array(v_row ->> 'id');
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
  FOREACH t IN ARRAY ARRAY['turf_slot_blocks', 'partners'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_apex_realtime ON public.%I', t);
    EXECUTE format(
      'CREATE TRIGGER trg_apex_realtime AFTER INSERT OR UPDATE OR DELETE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION apex_realtime.publish()', t);
  END LOOP;
END $$;
