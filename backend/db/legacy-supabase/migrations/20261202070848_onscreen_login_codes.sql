-- One-time sign-in codes issued by the onscreen-otp edge function (the
-- code is shown in the app instead of sent by SMS). Server-only table:
-- RLS on with no policies, and no grants to API roles.
CREATE TABLE IF NOT EXISTS public.login_codes (
  phone       TEXT PRIMARY KEY,
  code        TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.login_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.login_codes FROM PUBLIC, anon, authenticated;
