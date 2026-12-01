# APEX API (backend)

The single backend for the player app (`apex-pwa/`) and the admin console (`apex-admin/`). It's Node.js 20+ and runs against any PostgreSQL 14+.

**Moving between Supabase, AWS and GCP is a configuration change.** The database, SMS provider and file storage are all environment variables. The frontends only know `apiUrl`, so they never change.

```
 apex-pwa ─┐                    ┌─ Postgres  (Supabase · RDS/Aurora · Cloud SQL/AlloyDB · local)
           ├─ HTTPS ─ apex-api ─┼─ SMS       (Twilio · MSG91 · AWS SNS · console)
 apex-admin┘   (JWT)            └─ Storage   (S3 API: AWS S3 · GCS · R2 · MinIO · Supabase · local disk)
```

## Quick start (local)

```bash
cd backend
npm install
cp .env.example .env              # defaults: local Postgres, SMS printed to the console, files on disk
createdb apex                     # any Postgres 14+
npm run migrate                   # applies db/migrations/*.sql
npm run admin:create -- --email you@example.com --name "Founder" --role super_admin
npm run dev                       # http://localhost:4000/health/ready
```

Then set `window.APEX_CONFIG = { apiUrl: 'http://localhost:4000' }` in `apex-pwa/js/env.js` (and in the admin console's `env.js`). Leave `apiUrl` empty and the player app runs in demo mode as before.

For local OTP testing set `OTP_FIXED_CODE=123456`, or read the code from the console log. It is refused when `NODE_ENV=production`.

## How it works

| Concern | Implementation | Portable because |
|---|---|---|
| Authorization | Each request runs in a transaction as the Postgres role `anon` or `authenticated`, with the JWT claims in `request.jwt.claims` (the Supabase/PostgREST contract). The existing **RLS policies and `SECURITY DEFINER` RPCs decide everything.** | Plain Postgres roles and settings |
| Data API | `POST /v1/db/query`: structured queries compiled to parameterised SQL. Every table and column name is checked against the live catalog. Only tables with RLS enabled are exposed. | No PostgREST needed |
| RPCs | `POST /v1/rpc/:fn`: only `rpc_*` / `admin_*` functions, resolved from the catalog | A new RPC needs no backend code |
| Auth | Phone OTP (players), email + password (admins, bcrypt), 15-min JWTs, rotating refresh tokens with reuse detection | Identities in `auth.users`, the same columns as Supabase |
| Realtime | Triggers → `pg_notify` → each API instance `LISTEN`s → Server-Sent Events, routed by audience (participants only) | No replication slot, no Redis, scales horizontally |
| Storage | Upload permission = the RLS policies on `storage.objects`; bytes go to the driver | One S3-protocol driver covers AWS, GCP and Supabase |
| Schema | `db/migrations/` (`npm run migrate`): advisory-locked, checksummed, one transaction per file | `000_platform_compat.sql` recreates the Supabase-only bits on vanilla Postgres |

### API

| Method | Path | |
|---|---|---|
| POST | `/v1/auth/otp` `{phone}` | send an SMS code |
| POST | `/v1/auth/verify` `{phone, token}` | → session |
| POST | `/v1/auth/token` `{grant_type: password, email, password}` / `{grant_type: refresh_token, refresh_token}` | → session |
| GET | `/v1/auth/user` | current user |
| POST | `/v1/auth/logout` | revoke the session |
| POST | `/v1/db/query` | select / insert / update / upsert / delete under RLS |
| POST | `/v1/rpc/:fn` | call a database function |
| PUT/DELETE | `/v1/storage/object/:bucket/<path>` | upload / delete (images and PDFs only) |
| GET | `/v1/storage/public/:bucket/<path>` | public file |
| GET | `/v1/realtime` | SSE change stream |
| GET | `/health/live`, `/health/ready` | for load balancers |

Errors are always `{ "error": { message, code, details, hint } }`. For database errors `code` is the SQLSTATE (`P0001` business rule, `42501` permission). The browser SDK is `apex-pwa/js/api/apex-client.js`.

## Deploying

The same Docker image runs everywhere (`docker build -t apex-api backend/`). Run `node scripts/migrate.js` as a one-off job before each rollout. It is safe to run several at once.

### Supabase (database only)
```
DATABASE_URL=postgres://postgres.<ref>:<pw>@aws-0-<region>.pooler.supabase.com:5432/postgres
DATABASE_SSL=require
STORAGE_DRIVER=s3  S3_ENDPOINT=https://<ref>.supabase.co/storage/v1/s3  S3_FORCE_PATH_STYLE=true  S3_BUCKET=avatars-bucket  S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY=<Supabase S3 keys>
```
If you already ran the SQL by hand in the Supabase SQL editor, mark it as applied once with `npm run migrate -- --baseline 007`, then `npm run migrate` applies 008–010.

### AWS
- **Compute:** ECS Fargate, App Runner or EKS, behind an ALB. Health check: `/health/ready`.
- **Database:** RDS / Aurora PostgreSQL. `DATABASE_SSL=verify-full`, `DATABASE_SSL_CA=<rds-global-bundle.pem>`.
- **Files:** `STORAGE_DRIVER=s3`, `S3_BUCKET`, `S3_REGION`. Leave the keys empty to use the task's IAM role. `STORAGE_PUBLIC_URL=<CloudFront URL>` is optional.
- **SMS:** `SMS_PROVIDER=sns` with `AWS_REGION`, or Twilio/MSG91.
- **Secrets:** inject `JWT_SECRET` and the DB password from Secrets Manager.

### GCP
- **Compute:** Cloud Run (enable "CPU always allocated" for realtime streams) or GKE.
- **Database:** Cloud SQL Postgres. `DATABASE_URL=postgres://apex_app:<pw>@/apex?host=/cloudsql/<project>:<region>:<instance>`.
- **Files:** Cloud Storage through its S3-compatible API: `STORAGE_DRIVER=s3`, `S3_ENDPOINT=https://storage.googleapis.com`, `S3_REGION=auto`, plus HMAC keys.
- **Secrets:** Secret Manager → env vars.

### Moving data between clouds
`pg_dump` the source and restore it into the target, **including the `auth` schema** (users and bcrypt hashes) and `apex_auth`. Copy the bucket. Change the env vars. Users keep their accounts and passwords.

## Operations notes

- **Pooling:** LISTEN needs a session connection. With a transaction pooler (Supabase :6543, PgBouncer, RDS Proxy), set `DATABASE_LISTEN_URL` to a direct/session endpoint.
- **Scaling:** stateless; run N instances. Every instance listens, so realtime fans out without Redis. Rate limits are per instance. Put a WAF/edge limit in front for global limits.
- **Token revocation:** sign-out and bans revoke the refresh token immediately. Access tokens live up to `ACCESS_TOKEN_TTL_SECONDS` (15 min).
- **Key rotation:** set the new `JWT_SECRET` and move the old one to `JWT_SECRET_PREVIOUS` for one token lifetime.
- **Logs:** one JSON line per request (CloudWatch and Cloud Logging parse them as-is). Phone numbers are masked.
- **Graceful shutdown:** on SIGTERM it drains requests, closes the SSE streams (clients reconnect elsewhere) and closes the pool.

## Tests

```bash
TEST_DATABASE_URL=postgres://...  npm test                      # API against a real, migrated Postgres
TEST_DATABASE_URL=postgres://...  npm run test:live  (repo root)  # real player app in Chromium ↔ API ↔ Postgres
```

## Not yet built
- TOTP MFA for admins (Supabase offered it; `auth.mfa` is absent in the SDK).
- Push notifications and payments (not part of the app yet).
- Dashboards still aggregate in the browser (up to 5,000 rows); move to aggregate RPCs as data grows.
