-- Owner-run public views must be read-only for API roles; full grants let
-- anon/authenticated write through them and bypass RLS on the base tables.
REVOKE ALL ON public.public_open_posts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.public_open_posts TO anon, authenticated;
REVOKE ALL ON public.turf_slot_counts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.turf_slot_counts TO anon, authenticated;
