# APEX Admin Console

A separate app from the customer (player) app in `../apex-pwa`. It has its own folder, server, deploy config and URL, and nothing in `apex-pwa` references it. It uses the same stack (HTML, CSS, vanilla JS ES modules and Supabase), so there's no new framework and no build step.

```
npm run dev          →  player http://localhost:8080/  +  admin http://localhost:8080/admin/  (connected)
npm run admin        →  admin alone on http://localhost:8081 (demo data starts empty)
npm run test:admin   →  Playwright end-to-end test of the console (demo mode)
npm run test:link    →  Playwright test: real player tab ↔ admin tab, both directions
npm run admin:sync   →  re-copy shared files after changing them in apex-pwa
```

## How the two apps are connected

The folders and deployments are separate; the **data** is shared.

- **Live:** both apps use the same Supabase project. The admin writes through audited `admin_*` RPCs, the player app reads the same tables, and database triggers enforce the rules (migrations 02 + 03).
- **Local demo:** both apps keep data in the browser's localStorage, which is per-origin. `npm run dev` serves them on one origin (`/` and `/admin/`), so they share it. Changes show up in the other tab without a reload.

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
| Edit venues (live mode) | The turf list, prices, courts and hours players book against |

| Player does | Admin sees |
|---|---|
| Signs up, posts, requests, plays, reports, blocks, books | Players, Matchmaking, Matches, Ratings, Safety and Bookings. Demo refreshes live; live mode refreshes on focus and with the reload button. |

Only `public/` is ever served or deployed. `server.js`, the test, this README and `sync-shared.js` sit outside it.

### Deploying (a second site, e.g. `admin.yourdomain.com`)
- **Vercel:** new project, Root Directory `apex-admin` (uses `vercel.json`, publishes `public/`).
- **Netlify:** new site, Base directory `apex-admin` (uses `netlify.toml`, publishes `public/`).
- Put the same Supabase URL + anon key as the player app in `public/js/env.js`.
- In Supabase Auth → URL Configuration, add the admin URL to the allowed redirect URLs.

A separate origin is a security win: admin sessions, storage and any XSS in the player app can't reach each other.

### Files shared with the player app
`js/services/elo.js`, `js/sports.js` (+ `js/icons.js`), `js/turf-catalog.js`, the Supabase client and the brand fonts must behave exactly like the player app's. `sync-shared.js` copies them into `public/` (`js/shared/`, `js/vendor/`, `fonts/`). **Edit them in apex-pwa only**, then run `npm run admin:sync`. The test fails if a copy has drifted.

## Two modes

| | Demo mode | Live mode |
|---|---|---|
| When | `public/js/env.js` has no Supabase keys | Supabase URL + anon key are set |
| Data | `apex_*` localStorage on **this origin**. Use `npm run dev` to share it with the player app; on `npm run admin` (:8081) it starts empty. | Your Supabase Postgres database |
| Sign-in | You pick a role. There is no password and the screen says so. | Email + password (Supabase Auth). The account must also be in `admin_users`. |
| Writes | Local, and still audit-logged | `admin_*` RPCs only, checked and audited on the server |

Demo mode never makes up numbers. An empty browser shows empty states.

## Going live (one-time setup)

1. Run the SQL in order in the Supabase SQL editor. Both apps share one database, so the migrations stay together in `apex-pwa/sql/`: `phase2` → `phase3` → `phase4` → `phase6_turf_bookings` → `migrations/01_…` → **`migrations/02_admin_panel.sql`** → **`migrations/03_customer_admin_link.sql`**. Both are safe to run again. 03 seeds the venues, adds real turf availability, enforces the request rules and restricted-account bookings, and sends players the admin-decision notifications.
2. In Supabase Auth → Users, invite each admin by email and have them set a password.
3. Make the first Super Admin. Run this once, as `postgres`:
   ```sql
   INSERT INTO public.admin_users (user_id, email, full_name, role_id)
   SELECT id, email, 'Founder', 'super_admin' FROM auth.users WHERE email = 'you@example.com';
   ```
   From then on, Super Admins add the rest of the team in **Settings & Roles**.
4. Recommended: turn on TOTP MFA in Supabase Auth. The System Health card warns you about any session that only used one factor.

## Security model

- **The frontend never sees a `service_role` key.** The console uses the public anon key plus the admin's own JWT. `npm run test:admin` scans everything in `public/` for a `service_role` JWT or `sb_secret_` key and fails if it finds one.
- **Reads** go through RLS policies of the form `has_admin_permission('<perm>')`. Player phone numbers are masked on the server unless the role has `players.pii` (only Super Admin has it by default).
- **Writes** only go through `SECURITY DEFINER` RPCs (`admin_set_player_status`, `admin_resolve_match`, …). Each RPC checks the permission again on the server, insists on a reason (at least 5 characters) for sensitive actions, and writes the audit row **in the same transaction**.
- The **audit log is append-only.** No UPDATE or DELETE policy exists, and only the internal `admin_log()` writes to it (normal clients can't execute it).
- **Four-eyes rating corrections.** One admin requests a correction and a *different* admin approves it. A database CHECK constraint enforces this too.
- **Confirmed match results are never overwritten.** An admin decision saves the original report in `match_resolutions`.
- **Players can't edit their own `account_status` / `is_verified`.** A trigger blocks it. Suspended or banned players can't post games or send requests.
- **Chat content stays private.** Admins see message counts only.
- **Sessions:** the admin session is stored separately from any player session. It signs out after 30 minutes idle. Every response carries `X-Frame-Options: DENY` and `noindex`.
- The menu hides what a role can't use, but that's only for convenience. **The server is the real gate.**

### Pre-existing issues this migration fixes
- `reports`, `blocked_users` and `rating_history` had been created **without RLS**, so anyone holding the anon key could read every report. RLS is now on, with policies that only let players see their own rows.
- The `notifications.type` CHECK was missing types the app already sends (`match_cancelled`, `match_updated`, `result_disputed`, `booking_confirmed`), so those inserts failed in Supabase. The constraint now includes them.

## Roles

| Role | Can do |
|---|---|
| Super Admin | Everything, including PII, bans, approving rating corrections, and managing the admin team |
| Operations Admin | Players, matchmaking, matches; can *request* rating corrections |
| Moderator | Safety cases, warnings, suspensions, bans |
| Turf Manager | Venues and bookings |
| Finance Admin | Finance modules (planned) and analytics |
| Marketing Admin | Announcements and analytics |
| Support Admin | Read-only view of players, matches and safety |

Roles are defined in **both** `public/js/core/rbac.js` (UI) and the `admin_roles` seed in the migration (enforcement). Keep the two in sync.

## Modules

**Live**, with real data and working actions: Dashboard · Analytics · Players (list + detail: verify, suspend, ban, warn, notes, rating correction) · Sports · Matchmaking (posts, requests, integrity queue, engine settings) · Matches (review queue, resolve or void, cancel) · Ratings (per-sport leaderboards, history, four-eyes corrections, suspicious-activity flags) · Turfs (venues CRUD in live mode, bookings, utilisation) · Reports & Safety (cases, notes, enforcement, blocks) · Announcements · Audit Log · Settings & Roles.

**Planned**: Payments · Subscriptions · Tournaments · Marketing · Support. Each of these pages says what exists today and what has to be built first. None of them show fake data or buttons that do nothing.

### Known gaps (by design, stated in the UI)
- Of the matchmaking settings, only *max open requests* and *request expiry* are enforced. The score weights, distance, rating tolerance and minimum score are stored for a future ranking engine. The player app is a post-and-request marketplace and doesn't rank opponents yet.
- In demo mode, venues come from `js/turf-catalog.js` and can't be edited. Venue editing needs Supabase.
- Live mode has no realtime push to the admin console. It refreshes on focus, on navigation after 20 s, or with the reload button.
- When a player disputes a result, the player app resets it to `none`. So the review queue shows results left in `pending_confirmation` for more than 48 hours.
- Dashboards add up the numbers in the browser (up to 5,000 rows per table). Move to aggregate RPCs or materialised views as the data grows.

## Structure

```
apex/
  apex-pwa/                 customer app (unchanged, knows nothing about admin)
  apex-admin/
    server.js               local static server, serves public/ only (:8081)
    sync-shared.js          copies shared files from apex-pwa (+ --check)
    test-admin-console.js   Playwright e2e
    vercel.json · netlify.toml
    public/                 ← the only deployed folder
      index.html            entry (js/env.js + Supabase UMD, then js/main.js)
      css/admin.css         design system (navy / orange / green, Space Grotesk)
      js/env.js             admin's own runtime config
      js/main.js            boot, login, shell, hash router, lazy module loading
      js/core/              rbac · session (auth, idle timeout) · store (cache) · domain · format
      js/api/               local-adapter (demo) · supabase-adapter (live). Same interface for both.
      js/ui/                components (table, modal, confirm, toast, states) · charts · icons
      js/modules/           one file per page
      js/shared/ js/vendor/ fonts/   synced copies — don't edit here
```
