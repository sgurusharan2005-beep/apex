-- ============================================================================
-- 008 · Backend-owned authentication state
-- ----------------------------------------------------------------------------
-- The APEX backend issues its own JWTs (phone OTP for players, email+password
-- for admins), so the app no longer depends on a hosted auth service.
-- Identities stay in auth.users (FK target of the whole schema); this schema
-- holds the short-lived state the backend needs.
--
-- Nothing here is reachable through the public API: the schema is private and
-- the API roles (anon / authenticated) have no privileges on it.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS apex_auth;
REVOKE ALL ON SCHEMA apex_auth FROM PUBLIC;
DO $$
BEGIN
  EXECUTE 'REVOKE ALL ON SCHEMA apex_auth FROM anon, authenticated';
END $$;

-- One row per OTP sent. Only an HMAC of the code is stored.
CREATE TABLE IF NOT EXISTS apex_auth.otp_challenges (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone        TEXT NOT NULL,
  code_hash    TEXT NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at   TIMESTAMPTZ NOT NULL,
  consumed_at  TIMESTAMPTZ,
  request_ip   TEXT
);
CREATE INDEX IF NOT EXISTS idx_otp_phone_created ON apex_auth.otp_challenges (phone, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_otp_expires ON apex_auth.otp_challenges (expires_at);

-- One row per signed-in device. Refresh tokens are opaque, stored as SHA-256,
-- rotated on every use; re-use of an old token outside the grace window
-- revokes the whole session (token theft detection).
CREATE TABLE IF NOT EXISTS apex_auth.sessions (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  refresh_token_hash    TEXT NOT NULL UNIQUE,
  previous_token_hash   TEXT,
  rotated_at            TIMESTAMPTZ,
  auth_method           TEXT NOT NULL CHECK (auth_method IN ('otp', 'password')),
  aal                   TEXT NOT NULL DEFAULT 'aal1',
  user_agent            TEXT,
  ip                    TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at            TIMESTAMPTZ NOT NULL,
  revoked_at            TIMESTAMPTZ,
  revoked_reason        TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON apex_auth.sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_sessions_prev_hash ON apex_auth.sessions (previous_token_hash) WHERE previous_token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON apex_auth.sessions (expires_at);
