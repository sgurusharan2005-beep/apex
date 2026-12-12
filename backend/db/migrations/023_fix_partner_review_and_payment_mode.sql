-- 023: two live-database objects still held the old Supabase-era versions, because those
-- migrations were applied to live directly after the backend's 014/015 ran.
--
-- 1. admin_review_partner: the live copy handed the work to rpc_review_partner, which 020
--    removed, so approving / rejecting / suspending a partner failed (HTTP 400). This puts
--    back the 015 version: it updates the partner and its venue itself, notifies the
--    partner and writes the audit row. Dropped first because the old copy had a DEFAULT
--    on p_reason, which CREATE OR REPLACE cannot remove.
-- 2. chk_turf_bookings_payment_mode allowed only 'pay_at_venue'; 014 skipped it because a
--    rule with that name already existed. Online-paid bookings (013) need 'online' too.
--
-- On a database built from these migrations alone both are already like this: no change.

DROP FUNCTION IF EXISTS public.admin_review_partner(UUID, TEXT, TEXT);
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
REVOKE ALL ON FUNCTION public.admin_review_partner(UUID, TEXT, TEXT) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.admin_review_partner(UUID, TEXT, TEXT) FROM anon';
  END IF;
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.admin_review_partner(UUID, TEXT, TEXT) TO authenticated';
END $$;

ALTER TABLE public.turf_bookings DROP CONSTRAINT IF EXISTS chk_turf_bookings_payment_mode;
ALTER TABLE public.turf_bookings
  ADD CONSTRAINT chk_turf_bookings_payment_mode CHECK (payment IN ('pay_at_venue', 'online')) NOT VALID;
