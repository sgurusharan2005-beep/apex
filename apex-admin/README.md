# APEX Admin Console

A separate app from the customer (player) app in `../apex-pwa`. It has its own folder, server, deploy config and URL, and nothing in `apex-pwa` references it. It uses the same stack (HTML, CSS and vanilla JS ES modules), so there's no new framework and no build step.

**It talks only to the APEX API (`../backend`). There is no demo mode.** Without `apiUrl` in `public/js/env.js` the console shows a setup screen and nothing else. It never reaches the database or a cloud provider directly, ships no database client and holds no keys.

```
admin site ──HTTPS──▶ APEX API (backend/) ──▶ Postgres   (Supabase · AWS RDS/Aurora · GCP Cloud SQL/AlloyDB · local)
                                         └──▶ files      (S3 · GCS · R2 · MinIO · Supabase Storage · local disk)
```

Changing cloud means changing the **API's** env (`DATABASE_URL`, `STORAGE_DRIVER`, `S3_*`). The admin's `apiUrl` and code stay the same.

```
npm run dev          →  player http://localhost:8080/  +  admin http://localhost:8080/admin/
npm run admin        →  admin alone on http://localhost:8081
npm run test:admin   →  Playwright e2e on the REAL stack: fresh Postgres DB → API → admin site (needs TEST_PG_ADMIN_URL)
npm run test:admin:insights → unit tests for matchmaking cohort metrics (no database required)
npm run admin:sync   →  re-copy shared files after changing them in apex-pwa
```

## How the two apps are connected

The folders and deployments are separate; the **data** is shared.

Both apps call the same APEX API, which uses one database. The admin writes through audited `admin_*` functions, the player app reads the same tables, and database triggers enforce the rules (migrations 006 + 007). The player app's own demo mode (no API) is untouched, but no admin can act on demo players.

| Admin does | Player sees |
|---|---|
| Suspend / ban (with reason) | Banner on every screen with the reason. Posting, requesting and booking are blocked (also enforced by DB triggers). A notification. |
| Reactivate | Banner disappears. "Your account is active again" notification. |
| Verify | "✓ Verified" badge on their profile. A notification. |
| Approve a rating correction | New rating. A notification with the old and new values. |
| Resolve / dismiss a report | The **reporter** gets "Thanks for your report". The outcome and internal notes stay private. |
| Remove a post, cancel a match or booking, decide a result | The change, plus a notification with the reason |
| Send an announcement | A bell notification. Tapping it doesn't navigate away. |
| Set *max open requests* / *request expiry* | Enforced when sending a request (and by a DB trigger) |
| Edit venues | The turf list, prices, courts and hours players book against |

| Player does | Admin sees |
|---|---|
| Signs up, posts, requests, plays, reports, blocks, books | Players, Matchmaking, Matches, Ratings, Safety and Bookings. The console refreshes when its tab regains focus, after 20 s, or with the reload button. |

Only `public/` is ever served or deployed. `server.js`, the test, this README and `sync-shared.js` sit outside it.

### Deploying (a second site, e.g. `admin.yourdomain.com`)
- **Vercel:** new project, Root Directory `apex-admin` (uses `vercel.json`, publishes `public/`).
- **Netlify:** new site, Base directory `apex-admin` (uses `netlify.toml`, publishes `public/`).
- Set `apiUrl` in `public/js/env.js` to the API's public address (the same one the player app uses).
- Add the admin site's origin (e.g. `https://admin.yourdomain.com`) to the API's `CORS_ORIGINS`, next to the player app's origin. Browsers can't call the API from any other origin.

A separate origin is a security win: admin sessions, storage and any XSS in the player app can't reach each other.

### Files shared with the player app
`js/services/elo.js`, `js/sports.js` (+ `js/icons.js`), the APEX API client (`js/api/apex-client.js`, maintained with the backend) and the brand fonts must behave exactly like the player app's. `sync-shared.js` copies them into `public/` (`js/shared/`, `js/vendor/`, `fonts/`). **Edit them in apex-pwa only**, then run `npm run admin:sync`. The test fails if a copy has drifted.

## Sign-in

Email + password against the API (`POST /v1/auth/token`). The API returns a short-lived access token and a refresh token that rotates on every use. The account must also be an active row in `admin_users` (checked by `admin_whoami()`); player OTP accounts are refused. If the API ends the session (refresh token revoked or reused), the console returns to the login screen. Every write goes through an `admin_*` function that checks the permission and writes the audit row on the server.

## Going live (one-time setup)

1. Deploy the API (`backend/`, see its README) with `DATABASE_URL` pointing at your Postgres (Supabase, AWS or GCP) and `CORS_ORIGINS` including the admin site.
2. Apply the migrations: `cd backend && npm run migrate`. They live in `backend/db/migrations/` and are safe to run again. 006 is the admin panel; 007 links the player app to it.
3. Create the first Super Admin: `cd backend && npm run admin:create -- --email you@example.com --name "Founder" --role super_admin`. The same command adds more admins; **Settings & Roles** then changes roles or deactivates people.
4. Set `apiUrl` in `public/js/env.js` and deploy this folder's `public/`.

The API has no second factor (MFA) yet. The System Health card says so. Use strong, unique admin passwords until it exists.

## Security model

- **The frontend holds no keys at all.** It only knows the API address and the admin's own short-lived token. Database credentials, the JWT secret and bucket keys live in the API's env. `npm run test:admin` scans everything in `public/` for database URLs with passwords, signing secrets, `service_role` JWTs or `sb_secret_` keys, and fails if it finds one.
- **Reads** go through RLS policies of the form `has_admin_permission('<perm>')`. Player phone numbers are masked on the server unless the role has `players.pii` (only Super Admin has it by default).
- **Writes** only go through `SECURITY DEFINER` functions, called as `POST /v1/rpc/admin_*` (`admin_set_player_status`, `admin_resolve_match`, …). Each RPC checks the permission again on the server, insists on a reason (at least 5 characters) for sensitive actions, and writes the audit row **in the same transaction**.
- The **audit log is append-only.** No UPDATE or DELETE policy exists, and only the internal `admin_log()` writes to it (normal clients can't execute it).
- **Four-eyes rating corrections.** One admin requests a correction and a *different* admin approves it. A database CHECK constraint enforces this too.
- **Confirmed match results are never overwritten.** An admin decision saves the original report in `match_resolutions`.
- **Players can't edit their own `account_status` / `is_verified`.** A trigger blocks it. Suspended or banned players can't post games or send requests.
- **Chat content stays private.** Admins see message counts only.
- **Sessions:** the admin session is stored separately from any player session. It signs out after 30 minutes idle. Every response carries `X-Frame-Options: DENY` and `noindex`.
- The menu hides what a role can't use, but that's only for convenience. **The server is the real gate.**

### Pre-existing issues this migration fixes
- `reports`, `blocked_users` and `rating_history` had been created **without RLS**, so anyone holding the public key could read every report. RLS is now on, with policies that only let players see their own rows.
- The `notifications.type` CHECK was missing types the app already sends (`match_cancelled`, `match_updated`, `result_disputed`, `booking_confirmed`), so those inserts failed. The constraint now includes them.

## Roles

| Role | Can do |
|---|---|
| Super Admin | Everything, including PII, bans, approving rating corrections, and managing the admin team |
| Operations Admin | Players, matchmaking, matches; can *request* rating corrections |
| Moderator | Safety cases, warnings, suspensions, bans |
| Turf Manager | Venues and bookings |
| Finance Admin | Payments: revenue, refunds (`finance.refund`), analytics |
| Marketing Admin | Announcements and analytics |
| Support Admin | Read-only view of players, matches and safety |

Roles are defined in **both** `public/js/core/rbac.js` (UI) and the `admin_roles` seed in the migration (enforcement). Keep the two in sync.

## Modules

**Live**, with real data and working actions: Dashboard · Analytics · Players (list + detail: verify, suspend, ban, warn, notes, rating correction) · Sports · Matchmaking (posts, requests, integrity queue, cohort insights, engine settings) · Matches (review queue, resolve or void, cancel) · Ratings (per-sport leaderboards, history, four-eyes corrections, suspicious-activity flags) · Turfs (venues CRUD, bookings, utilisation) · Reports & Safety (cases, notes, enforcement, blocks) · Announcements · Audit Log · Settings & Roles.

**Payments** (live when the API has `PAYMENT_PROVIDER` set): collected / refunded / net revenue, every payment linked to its booking, refunds-due queue (also on the dashboard), and partial or full refunds through the gateway. Every refund is audited. Nothing here can mark a payment as paid.

**Planned**: Subscriptions · Tournaments · Marketing · Support. Each of these pages says what exists today and what has to be built first. None of them show fake data or buttons that do nothing.

### Known gaps (by design, stated in the UI)
- Of the matchmaking settings, only *max open requests* and *request expiry* are enforced. The score weights, distance, rating tolerance and minimum score are stored for a future ranking engine. The player app is a post-and-request marketplace and doesn't rank opponents yet.
- Matchmaking Insights uses post cohorts created in the selected 7/30/90-day window. It shows current request/match outcomes, response-time median, and operational aging queues; it is limited to the admin snapshot's 5,000-row cap and does not alter matching.
- There is no realtime push to the admin console. It refreshes on focus, on navigation after 20 s, or with the reload button.
- When a player disputes a result, the player app resets it to `none`. So the review queue shows results left in `pending_confirmation` for more than 48 hours.
- Dashboards add up the numbers in the browser (up to 5,000 rows per table). Move to aggregate RPCs or materialised views as the data grows.

## Structure

```
apex/
  apex-pwa/                 customer app (reads admin decisions from the shared database)
  apex-admin/
    server.js               local static server, serves public/ only (:8081)
    sync-shared.js          copies shared files from apex-pwa (+ --check)
    test-admin-console.js   Playwright e2e on the real stack (throwaway Postgres DB + API + browser)
    vercel.json · netlify.toml
    public/                 ← the only deployed folder
      index.html            entry (js/env.js, then js/main.js)
      css/admin.css         design system (navy / orange / green, Space Grotesk)
      js/env.js             apiUrl only (no keys)
      js/main.js            boot, login, shell, hash router, lazy module loading
      js/core/              rbac · session (auth, idle timeout) · store (cache) · domain · format
      js/api/               api-adapter: every read and audited admin_* call, via the APEX API client
      js/ui/                components (table, modal, confirm, toast, states) · charts · icons
      js/modules/           one file per page
      js/shared/ js/vendor/ fonts/   synced copies — don't edit here
```
