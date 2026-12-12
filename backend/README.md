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

### Admin two-step verification

Every admin signs in with password **and** a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, Authy). The first sign-in shows a QR code to set it up, then 10 one-time backup codes. The database enforces it: `is_admin()` and `has_admin_permission()` only grant anything to a session that passed the code step (`aal2` in the token, migration 021), so a stolen password alone can't do anything.

| Situation | What to do |
|---|---|
| Lost phone, has a backup code | "Lost your phone? Use a backup code" on the code screen. Each code works once. |
| Lost phone and backup codes | `npm run admin:create -- --email them@example.com --reset-two-step` (ends their sessions; they set it up again at the next sign-in) |
| Five wrong codes in a row | Sign-in pauses for 15 minutes |

API: `GET /v1/auth/mfa`, `POST /v1/auth/mfa/enroll`, `POST /v1/auth/mfa/verify { code }` (Bearer; see `src/modules/auth/routes.js`).

## How it works

| Concern | Implementation | Portable because |
|---|---|---|
| Authorization | Each request runs in a transaction as the Postgres role `anon` or `authenticated`, with the JWT claims in `request.jwt.claims` (the Supabase/PostgREST contract). The existing **RLS policies and `SECURITY DEFINER` RPCs decide everything.** | Plain Postgres roles and settings |
| Data API | `POST /v1/db/query`: structured queries compiled to parameterised SQL. Every table and column name is checked against the live catalog. Only tables with RLS enabled are exposed. | No PostgREST needed |
| RPCs | `POST /v1/rpc/:fn`: only `rpc_*` / `admin_*` functions, resolved from the catalog | A new RPC needs no backend code |
| Auth | Phone OTP (players), email + password (admins, bcrypt), 15-min JWTs, rotating refresh tokens with reuse detection | Identities in `auth.users`, the same columns as Supabase |
| Realtime | Triggers → `pg_notify` → each API instance `LISTEN`s → Server-Sent Events, routed by audience (participants only) | No replication slot, no Redis, scales horizontally |
| Closed-app notifications | Notification trigger → durable push outbox → API workers claim deliveries with `SKIP LOCKED` → VAPID Web Push | Browser push services; no Firebase account or vendor SDK |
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
| GET | `/v1/push/public-key` | public VAPID key and feature availability |
| POST/DELETE | `/v1/push/subscriptions` | authenticated, user-consented browser subscription |
| POST | `/v1/account/delete` `{confirm: "DELETE"}` | delete the signed-in player's account (see below) |
| GET | `/v1/payments/config` | public: is online payment on, gateway, public key |
| POST | `/v1/payments/checkout` `{booking_id}` | start/resume checkout for a held booking |
| GET / POST | `/v1/payments/:id` · `/v1/payments/:id/verify` | status · confirm server-side after the gateway |
| POST | `/v1/payments/webhook/:provider` | gateway → API (raw body, signature verified) |
| POST | `/v1/payments/:id/refund` `{amount_minor?, reason}` | admin with `finance.refund` |
| GET | `/health/live`, `/health/ready` | for load balancers |

Errors are always `{ "error": { message, code, details, hint } }`. For database errors `code` is the SQLSTATE (`P0001` business rule, `42501` permission). The browser SDK is `apex-pwa/js/api/apex-client.js`.

## Environments and env files

| File | What it is | Committed? |
|---|---|---|
| `backend/.env` | your local machine (local Postgres, console SMS, files on disk, mock payments) | no (gitignored) |
| `backend/env/supabase.env.example` | Supabase Postgres + Supabase Storage (S3 endpoint) | yes, template only |
| `backend/env/aws.env.example` | RDS/Aurora + S3 + SNS, on ECS/App Runner | yes, template only |
| `backend/env/gcp.env.example` | Cloud SQL + Cloud Storage (S3 interop) on Cloud Run | yes, template only |

Copy a template to `backend/env/<name>.env` (gitignored) to fill it in and check it locally. In the cloud, put the same keys in the service's environment, with secrets in AWS Secrets Manager / GCP Secret Manager. **The code and the frontends never change between them.**

**Bucket names live only in env.** The app uses fixed *app buckets* (today: `avatars`). The env decides where each one is stored:
```
S3_BUCKET_MAP=avatars:acme-apex-prod-avatars      # app bucket → its own physical bucket
S3_BUCKET=acme-apex-prod-media                    # everything not in the map: s3://acme-apex-prod-media/<app-bucket>/<path>
S3_PREFIX=prod/                                   # optional key prefix inside the bucket(s)
```

**Check any environment before using it:**
```bash
npm run doctor                               # backend/.env
npm run doctor -- --env-file env/aws.env     # another environment
```
It verifies:
- the config is valid, and the database is reachable (with TLS where required);
- every migration is applied and none was edited afterwards;
- the required tables, key functions, API roles and RLS are in place, and the `avatars` bucket row exists;
- storage works, with a real write → read → delete on the configured driver;
- there is a Super Admin;
- SMS and payments are ready. It also prints the webhook URL to register.

Exit code 1 means something must be fixed.

## Background push notifications

The Player and Partner apps can receive notification alerts after their page is closed. This is separate from SSE, which only reaches open clients.

1. Apply migrations with `npm run migrate` (migration `017_web_push.sql` creates the private subscription table and durable delivery outbox).
2. Generate one VAPID key pair from `backend/` with `node --input-type=module -e "import { generateVAPIDKeys } from 'web-push'; console.log(JSON.stringify(generateVAPIDKeys()))"`. Set `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY`, and `WEB_PUSH_SUBJECT` on the API/worker. Keep the private key in the deployment secret manager; use the **same pair on every instance**. `npm run doctor` reports whether VAPID is configured.
3. Serve the app over HTTPS (localhost is also a secure context for development). A signed-in user opens the notification inbox and explicitly chooses **Enable**; the browser permission prompt is never automatic.
4. Every inserted database notification is queued for subscriptions that existed at insert time. The API can deliver from its in-process worker, or run a dedicated process with `npm run push:worker`; `SKIP LOCKED` prevents multiple workers from claiming the same row. Use a continuously running worker on scale-to-zero deployments. Expired browser subscriptions are removed automatically.

The browser must support Web Push and grant notification permission. On iOS/iPadOS, Web Push requires iOS/iPadOS 16.4 or newer and the app added to the Home Screen. Notifications are delivered by the browser/OS push service; they may be delayed by device power or network settings. Foreground clients continue to use SSE, and the service worker suppresses a duplicate system alert while its app window is visible.

The backend exposes only the public VAPID key. It validates browser subscription endpoints, keeps subscription credentials private from API roles, and deletes the current device's subscriptions when the user signs out.

**Run the whole stack locally (connected):** `npm run dev:live` at the repo root. The API runs on :4000, the Player app on :8080, the Partner Portal on :8080/apex-partner/, and the Admin console on :8080/admin/. The dev server hands all three apps the same API URL; the committed `env.js` files stay empty.

## Deploying

The same Docker image runs everywhere (`docker build -t apex-api backend/`). Run `node scripts/migrate.js` as a one-off job before each rollout. It is safe to run several at once.

### Supabase (database only)
```
DATABASE_URL=postgres://postgres.<ref>:<pw>@aws-0-<region>.pooler.supabase.com:5432/postgres
DATABASE_SSL=require
STORAGE_DRIVER=s3  S3_ENDPOINT=https://<ref>.supabase.co/storage/v1/s3  S3_FORCE_PATH_STYLE=true  S3_BUCKET=avatars-bucket  S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY=<Supabase S3 keys>
```
If you already ran the core SQL by hand in the Supabase SQL editor, mark migrations 000–007 as applied with `npm run migrate -- --baseline 007`, then run `npm run migrate` to apply the remaining migrations.

### AWS
- **Compute:** ECS Fargate, App Runner or EKS, behind an ALB. Health check: `/health/ready`.
- **Push:** Keep the API worker enabled, or run `npm run push:worker` as a separate ECS service with the same database and VAPID secrets.
- **Database:** RDS / Aurora PostgreSQL. `DATABASE_SSL=verify-full`, `DATABASE_SSL_CA=<rds-global-bundle.pem>`.
- **Files:** `STORAGE_DRIVER=s3`, `S3_BUCKET`, `S3_REGION`. Leave the keys empty to use the task's IAM role. `STORAGE_PUBLIC_URL=<CloudFront URL>` is optional.
- **SMS:** `SMS_PROVIDER=sns` with `AWS_REGION`, or Twilio/MSG91.
- **Secrets:** inject `JWT_SECRET` and the DB password from Secrets Manager.

### GCP
- **Compute:** Cloud Run (enable "CPU always allocated" for realtime streams) or GKE.
- **Push:** For scale-to-zero Cloud Run APIs, deploy `npm run push:worker` as a long-lived GKE worker (or keep a Cloud Run instance active with CPU always allocated).
- **Database:** Cloud SQL Postgres. `DATABASE_URL=postgres://apex_app:<pw>@/apex?host=/cloudsql/<project>:<region>:<instance>`.
- **Files:** Cloud Storage through its S3-compatible API: `STORAGE_DRIVER=s3`, `S3_ENDPOINT=https://storage.googleapis.com`, `S3_REGION=auto`, plus HMAC keys.
- **Secrets:** Secret Manager → env vars.

### Runbook: Supabase → AWS (or any cloud → any cloud)

Accounts, passwords, ratings and files all move. The apps don't change.

1. **Prepare AWS:**
   - Create RDS PostgreSQL 14+ and the S3 bucket(s).
   - Give the API's task role `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` and `s3:ListBucket` on those buckets.
   - Fill `env/aws.env` from `env/aws.env.example`.
2. **Check the empty target:** `npm run migrate` with `DATABASE_URL` set to the RDS database, then `npm run doctor -- --env-file env/aws.env`.
3. **Freeze writes:** maintenance window, or scale the API to 0.
4. **Database:** `pg_dump` from Supabase, including the `public`, `auth`, `storage`, `apex_auth` and `apex_meta` schemas, then `pg_restore` into RDS:
   ```bash
   pg_dump "$SUPABASE_DB_URL" -n public -n auth -n storage -n apex_auth -n apex_meta -Fc -f apex.dump
   pg_restore -d "$RDS_DB_URL" --no-owner --clean --if-exists apex.dump
   ```
   Players keep their accounts: identities and bcrypt hashes are in `auth.users`.
5. **Files:** `npm run storage:copy -- --from env/supabase.env --to env/aws.env`
   - Run it with `--dry-run` first.
   - It is safe to re-run: files already copied are skipped.
   - It reports any file that is missing at the source.
6. **Check, then switch:**
   - `npm run doctor -- --env-file env/aws.env` must say **Ready**.
   - Deploy the API with the AWS env and point the `api.` DNS name at it.
   - The Player app, Partner Portal, and Admin console keep the same `apiUrl`, so no frontend code change is needed.
7. **Payments:** register the gateway webhook URL again if the API's host name changed.

## Account deletion

`POST /v1/account/delete` runs `apex_delete_my_account()` (migration 012) in one transaction:
- cancels the player's open posts, pending requests, active matches (opponents are notified) and upcoming bookings;
- erases name, phone, age, photo and sports; marks the profile deleted;
- frees the phone/email on `auth.users`, so the person can sign up again as a new player;
- revokes every session.

The API then deletes their files from the storage driver. Match history stays, shown as "Deleted player", so opponents' records stay consistent. The function has no `rpc_` prefix, so `/v1/rpc` can't call it without also deleting the files.

## Scheduled jobs

`apex_run_maintenance()` and `apex_expire_payment_holds()` run every `JOBS_INTERVAL_SECONDS` (default 300) inside the API. An advisory lock makes sure **one** instance runs them, however many you deploy. Each run:
- expires past-date posts;
- expires pending requests older than the admin's request-expiry setting;
- releases unpaid booking holds;
- purges old OTP codes and dead sessions.

On scale-to-zero hosts (Cloud Run without min instances, Lambda), set `JOBS_ENABLED=false` and call `npm run jobs` from Cloud Scheduler / EventBridge / cron instead. It uses the same code and the same lock.

## Payments

Set `PAYMENT_PROVIDER` (`razorpay` · `cashfree` · `stripe`) and its keys (see `.env.example`), and restart. On boot the API writes the gateway into `platform_settings`. From then on:
1. `rpc_book_turf` **holds** the court for 15 minutes (`pending_payment`). Holds count toward capacity.
2. The app calls `POST /v1/payments/checkout`, opens the gateway, then `POST /v1/payments/:id/verify`.
3. The booking is confirmed **only** by the API: a gateway webhook with a verified signature, or a server-to-server status check. The browser can't mark anything paid. Payment tables have no write policies for players.

Register this webhook URL in the gateway dashboard: **`https://<api>/v1/payments/webhook/<provider>`**
- **Razorpay:** events `payment.captured`, `payment.failed`, `refund.processed`; secret = `RAZORPAY_WEBHOOK_SECRET`.
- **Cashfree:** payment success/failed and refund webhooks (API version 2023-08-01); signed with `CASHFREE_SECRET_KEY`.
- **Stripe:** `checkout.session.completed`, `checkout.session.async_payment_succeeded`/`_failed`, `checkout.session.expired`, `charge.refunded`; secret = `STRIPE_WEBHOOK_SECRET` (`whsec_…`).

Safety rules built in:
- **Idempotent:** every webhook event is stored once (`payment_events`).
- **Refunds count once:** each refund is keyed by the gateway's refund id (`payment_refunds`), so an admin refund and its webhook echo don't double-count.
- **Amounts are checked:** a payment whose amount doesn't match the booking is marked failed.
- **Late money is never lost:** money that arrives after a hold expired re-confirms the booking if the court is free. Otherwise the payment is marked `refund_due`.
- **Cancelled paid bookings** also become `refund_due`.
- **Refunds are audited:** they need the `finance.refund` admin permission, and are written to the audit log.

For development, `PAYMENT_PROVIDER=mock` behaves like a gateway (orders, signed webhooks, refunds) with a test sheet in the app. It is refused in production.

## Operations notes

- **Pooling:** LISTEN needs a session connection. With a transaction pooler (Supabase :6543, PgBouncer, RDS Proxy), set `DATABASE_LISTEN_URL` to a direct/session endpoint.
- **Scaling:** stateless; run N instances. Every instance listens, so realtime fans out without Redis. Rate limits are per instance. Put a WAF/edge limit in front for global limits.
- **Token revocation:** sign-out and bans revoke the refresh token immediately. Access tokens live up to `ACCESS_TOKEN_TTL_SECONDS` (15 min).
- **Key rotation:** set the new `JWT_SECRET` and move the old one to `JWT_SECRET_PREVIOUS` for one token lifetime.
- **Logs:** one JSON line per request (CloudWatch and Cloud Logging parse them as-is). Phone numbers are masked.
- **Graceful shutdown:** on SIGTERM it drains requests, closes the SSE streams (clients reconnect elsewhere) and closes the pool.

## Tests

```bash
TEST_DATABASE_URL=postgres://...  npm test          # API: auth, RLS, RPCs, storage, realtime, payments, deletion, jobs, S3 driver (24 tests)
# repo root:
TEST_DATABASE_URL=postgres://...  npm run test:live              # real player app in Chromium ↔ API ↔ Postgres, then the admin console sees it all
TEST_PG_ADMIN_URL=postgres://.../postgres  npm run test:admin    # admin console on a throwaway database it creates and drops
npm test                                                         # player app demo mode (no backend)
```
The S3 driver is tested through the real AWS SDK against an in-process S3-compatible server, so the AWS / GCS / Supabase Storage code path is covered without cloud credentials.

## Not yet built
- TOTP MFA for admins (Supabase offered it; `auth.mfa` is absent in the SDK).
- Push notifications.
- Gateway-side reconciliation report (compare `payments` with the gateway's settlement export).
- Dashboards still aggregate in the browser (up to 5,000 rows); move to aggregate RPCs as data grows.
