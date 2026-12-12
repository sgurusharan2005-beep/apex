# Retired: the old Supabase-direct setup

This folder is history, kept for reference. **Do not apply anything from it.**

Before the backend existed, the apps talked to Supabase directly, and these
migrations were pushed straight to the database with the Supabase CLI. Their
content now lives in `backend/db/migrations/` (000–020). Migration 020 removed
what was left on the live database from this setup.

## The one rule for database changes

All database changes go in a new numbered file in `backend/db/migrations/`
and reach the live database only through:

```
cd backend
npm run migrate
```

Never use `supabase db push`, the Supabase SQL editor or any other tool to
change the live schema. Changes made that way are invisible to the backend's
migrations and to the tests. The `CI` workflow (`.github/workflows/ci.yml`)
fails if files are added here again.

`functions/onscreen-otp` was the old sign-in code function. The backend's
own `/v1/auth/otp` and `/v1/auth/verify` replaced it.
