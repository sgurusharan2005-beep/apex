-- 024: make storage.buckets behave like Supabase's on a plain Postgres.
--
-- On Supabase, storage.buckets has row security switched on and no rule for anon or
-- authenticated, so callers see no buckets. 000 created the table without row security,
-- so code that read buckets as the caller passed every test here but failed on live
-- (avatar upload answered "Bucket not found"). The API now reads bucket settings with
-- server privileges; this keeps tests and CI as strict as live so it can't come back.
--
-- Supabase owns its storage schema (role supabase_storage_admin): nothing to do there.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_storage_admin') THEN
    ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
  END IF;
END $$;
