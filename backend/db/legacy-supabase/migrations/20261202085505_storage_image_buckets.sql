-- Image storage buckets: size + type limits on existing buckets, a new
-- admin-managed bucket for turf/venue catalog photos, and missing policies.

-- 1. Limits on existing buckets (apps already compress: avatars and venue
--    photos to < 1 MB JPEG, proof docs < 3 MB; limits leave headroom).
UPDATE storage.buckets
SET file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg','image/png','image/webp','image/gif']
WHERE id IN ('avatars', 'venue-photos');

UPDATE storage.buckets
SET file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg','image/png','image/webp','application/pdf']
WHERE id = 'partner-docs';

-- 2. New public bucket for turf/court catalog photos managed in the admin console
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('turf-photos', 'turf-photos', TRUE, 5242880,
        ARRAY['image/jpeg','image/png','image/webp'])
ON CONFLICT (id) DO UPDATE
SET public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Public read turf photos" ON storage.objects;
CREATE POLICY "Public read turf photos"
  ON storage.objects FOR SELECT TO public
  USING (bucket_id = 'turf-photos');

DROP POLICY IF EXISTS "Admins upload turf photos" ON storage.objects;
CREATE POLICY "Admins upload turf photos"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'turf-photos' AND public.has_admin_permission('turfs.write'));

DROP POLICY IF EXISTS "Admins update turf photos" ON storage.objects;
CREATE POLICY "Admins update turf photos"
  ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'turf-photos' AND public.has_admin_permission('turfs.write'));

DROP POLICY IF EXISTS "Admins delete turf photos" ON storage.objects;
CREATE POLICY "Admins delete turf photos"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'turf-photos' AND public.has_admin_permission('turfs.write'));

-- 3. Players can delete their own avatar files (upload/update already existed)
DROP POLICY IF EXISTS "Owner delete avatar" ON storage.objects;
CREATE POLICY "Owner delete avatar"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'avatars' AND (storage.foldername(name))[1] = auth.uid()::text);

-- 4. Admins can open partner proof documents when reviewing a partner
DROP POLICY IF EXISTS "Admins read partner docs" ON storage.objects;
CREATE POLICY "Admins read partner docs"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'partner-docs' AND public.is_admin());
