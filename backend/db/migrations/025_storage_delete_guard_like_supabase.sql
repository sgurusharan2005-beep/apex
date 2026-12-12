-- 025: Supabase's guard against direct deletes from storage tables, on a plain Postgres.
--
-- On Supabase, DELETE on storage.objects / storage.buckets raises "Direct deletion from storage
-- tables is not allowed" unless the transaction set storage.allow_delete_query = 'true'. Tests
-- here ran without it, so account deletion and "remove file" passed every test but failed on
-- live. The API now sets it in the transactions where it removes files itself; this makes
-- tests and CI enforce the same rule. Supabase has its own (role supabase_storage_admin).

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_storage_admin') THEN
    RETURN;
  END IF;

  CREATE OR REPLACE FUNCTION storage.protect_delete() RETURNS trigger LANGUAGE plpgsql AS $f$
  BEGIN
    IF COALESCE(current_setting('storage.allow_delete_query', true), 'false') != 'true' THEN
      RAISE EXCEPTION 'Direct deletion from storage tables is not allowed. Use the Storage API instead.'
        USING HINT = 'This prevents accidental data loss from orphaned objects.', ERRCODE = '42501';
    END IF;
    RETURN NULL;
  END;
  $f$;

  DROP TRIGGER IF EXISTS protect_objects_delete ON storage.objects;
  CREATE TRIGGER protect_objects_delete BEFORE DELETE ON storage.objects
    FOR EACH STATEMENT EXECUTE FUNCTION storage.protect_delete();
  DROP TRIGGER IF EXISTS protect_buckets_delete ON storage.buckets;
  CREATE TRIGGER protect_buckets_delete BEFORE DELETE ON storage.buckets
    FOR EACH STATEMENT EXECUTE FUNCTION storage.protect_delete();
END $$;
