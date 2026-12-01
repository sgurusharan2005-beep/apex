-- ============================================================================
-- 000 · Platform compatibility layer
-- ----------------------------------------------------------------------------
-- The APEX schema was written for Supabase. It relies on a few objects that
-- Supabase provides out of the box:
--   * roles `anon` and `authenticated` (RLS policies are written "TO authenticated")
--   * auth.users + auth.uid() / auth.role() / auth.jwt() / auth.email()
--   * storage.buckets / storage.objects / storage.foldername()
--
-- This migration creates ONLY what is missing, so the exact same migrations run
-- unchanged on:
--   * Supabase Postgres          → everything already exists, nothing is created
--   * AWS RDS / Aurora Postgres  → objects are created here
--   * GCP Cloud SQL / AlloyDB    → objects are created here
--   * local / self-hosted Postgres 14+
--
-- How identity reaches the database (same contract as Supabase/PostgREST):
-- the backend runs every API request inside a transaction that does
--   SET LOCAL ROLE authenticated | anon
--   set_config('request.jwt.claims', '<jwt claims json>', true)
-- and auth.uid() reads the `sub` claim from that setting.
-- ============================================================================

-- ---------------------------------------------------------------- 1. API roles
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN NOINHERIT;
  END IF;

  -- The backend's login role must be able to `SET ROLE anon/authenticated`.
  -- (On Supabase `postgres` already can.) PostgreSQL 16+ gives a role's
  -- creator an automatic membership WITH SET FALSE, so "is a member" is not
  -- enough there: check and grant the SET option explicitly.
  IF current_setting('server_version_num')::int >= 160000 THEN
    IF NOT pg_has_role(current_user, 'anon', 'SET') THEN
      EXECUTE format('GRANT anon TO %I WITH SET TRUE', current_user);
    END IF;
    IF NOT pg_has_role(current_user, 'authenticated', 'SET') THEN
      EXECUTE format('GRANT authenticated TO %I WITH SET TRUE', current_user);
    END IF;
  ELSE
    IF NOT pg_has_role(current_user, 'anon', 'MEMBER') THEN
      EXECUTE format('GRANT anon TO %I', current_user);
    END IF;
    IF NOT pg_has_role(current_user, 'authenticated', 'MEMBER') THEN
      EXECUTE format('GRANT authenticated TO %I', current_user);
    END IF;
  END IF;
END $$;

-- Same model as Supabase: API roles may reach tables in `public`, and Row
-- Level Security decides which rows. (TRUNCATE/REFERENCES/TRIGGER are not
-- granted, which is stricter than Supabase's default.)
GRANT USAGE ON SCHEMA public TO anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated;

-- ---------------------------------------------------------------- 2. auth schema
DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    RAISE NOTICE 'auth.users exists (Supabase or already migrated): skipping auth compat objects';
    RETURN;
  END IF;

  CREATE SCHEMA IF NOT EXISTS auth;

  -- Column names are a subset of Supabase's auth.users, so a pg_dump of a
  -- Supabase project's users can be restored into this table (and vice versa).
  -- Passwords are bcrypt hashes, the same format Supabase stores.
  CREATE TABLE auth.users (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    aud                 VARCHAR(255) DEFAULT 'authenticated',
    role                VARCHAR(255) DEFAULT 'authenticated',
    email               VARCHAR(255),
    encrypted_password  VARCHAR(255),
    email_confirmed_at  TIMESTAMPTZ,
    phone               TEXT UNIQUE,
    phone_confirmed_at  TIMESTAMPTZ,
    raw_app_meta_data   JSONB DEFAULT '{}'::jsonb,
    raw_user_meta_data  JSONB DEFAULT '{}'::jsonb,
    last_sign_in_at     TIMESTAMPTZ,
    banned_until        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ DEFAULT NOW(),
    updated_at          TIMESTAMPTZ DEFAULT NOW(),
    deleted_at          TIMESTAMPTZ
  );
  CREATE UNIQUE INDEX users_email_partial_key ON auth.users (lower(email)) WHERE email IS NOT NULL;

  -- Identical semantics to Supabase's helpers
  CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS $f$
    SELECT coalesce(
      nullif(current_setting('request.jwt.claim.sub', true), ''),
      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
    )::uuid
  $f$;
  CREATE FUNCTION auth.role() RETURNS TEXT LANGUAGE sql STABLE AS $f$
    SELECT coalesce(
      nullif(current_setting('request.jwt.claim.role', true), ''),
      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
    )::text
  $f$;
  CREATE FUNCTION auth.email() RETURNS TEXT LANGUAGE sql STABLE AS $f$
    SELECT coalesce(
      nullif(current_setting('request.jwt.claim.email', true), ''),
      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email')
    )::text
  $f$;
  CREATE FUNCTION auth.jwt() RETURNS JSONB LANGUAGE sql STABLE AS $f$
    SELECT coalesce(
      nullif(current_setting('request.jwt.claim', true), ''),
      nullif(current_setting('request.jwt.claims', true), '')
    )::jsonb
  $f$;

  -- Policies call auth.uid() as the API role, so the role needs to reach it,
  -- but must never read auth.users directly.
  GRANT USAGE ON SCHEMA auth TO anon, authenticated;
  GRANT EXECUTE ON FUNCTION auth.uid(), auth.role(), auth.email(), auth.jwt() TO anon, authenticated;
  REVOKE ALL ON auth.users FROM PUBLIC, anon, authenticated;
END $$;

-- ---------------------------------------------------------------- 3. storage schema
-- Only the metadata lives in Postgres. The bytes go to the configured storage
-- driver (local disk, S3, GCS, R2, MinIO, Supabase S3...). Upload permission is
-- decided by the RLS policies on storage.objects, exactly as on Supabase.
DO $$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    RAISE NOTICE 'storage.objects exists (Supabase or already migrated): skipping storage compat objects';
    RETURN;
  END IF;

  CREATE SCHEMA IF NOT EXISTS storage;

  CREATE TABLE storage.buckets (
    id                 TEXT PRIMARY KEY,
    name               TEXT NOT NULL UNIQUE,
    owner              UUID,
    public             BOOLEAN DEFAULT FALSE,
    file_size_limit    BIGINT,
    allowed_mime_types TEXT[],
    created_at         TIMESTAMPTZ DEFAULT NOW(),
    updated_at         TIMESTAMPTZ DEFAULT NOW()
  );

  CREATE TABLE storage.objects (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    bucket_id        TEXT REFERENCES storage.buckets(id),
    name             TEXT NOT NULL,
    owner            UUID,
    metadata         JSONB,
    created_at       TIMESTAMPTZ DEFAULT NOW(),
    updated_at       TIMESTAMPTZ DEFAULT NOW(),
    last_accessed_at TIMESTAMPTZ DEFAULT NOW(),
    CONSTRAINT objects_bucket_name_key UNIQUE (bucket_id, name)
  );
  ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

  CREATE FUNCTION storage.foldername(name TEXT) RETURNS TEXT[] LANGUAGE plpgsql IMMUTABLE AS $f$
  DECLARE _parts TEXT[];
  BEGIN
    _parts := string_to_array(name, '/');
    RETURN _parts[1:array_length(_parts, 1) - 1];
  END
  $f$;
  CREATE FUNCTION storage.filename(name TEXT) RETURNS TEXT LANGUAGE plpgsql IMMUTABLE AS $f$
  DECLARE _parts TEXT[];
  BEGIN
    _parts := string_to_array(name, '/');
    RETURN _parts[array_length(_parts, 1)];
  END
  $f$;

  GRANT USAGE ON SCHEMA storage TO anon, authenticated;
  GRANT SELECT ON storage.buckets TO anon, authenticated;
  GRANT SELECT ON storage.objects TO anon;
  GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated;
  GRANT EXECUTE ON FUNCTION storage.foldername(TEXT), storage.filename(TEXT) TO anon, authenticated;
END $$;
