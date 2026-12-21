# APEX – 1v1 Sports Partner Matching PWA

Find a 1v1 sports opponent by **Sport · Skill · Place · Time**, book a court, chat, play, and climb an Elo rating.

Sports: Badminton · Tennis · Pickleball · Bowling · Table Tennis · Snooker.

## Quick start

```bash
npm install            # once (installs Playwright for tests)
npm start              # → http://localhost:8080/apex-pwa/ & http://localhost:8080/apex-partner/
```

No build step. Plain HTML/CSS/ES modules in `apex-pwa/` (Player App) and `apex-partner/` (Partner Portal).

`npm start` runs the player and partner apps in demo mode by default. `npm run dev` serves Player, Partner, and Admin on one origin in demo mode. To connect all three to the same API and database, configure `backend/.env`, apply migrations, then run `npm run dev:live`:

- Player: `http://localhost:8080/`
- Partner: `http://localhost:8080/apex-partner/`
- Admin: `http://localhost:8080/admin/`

## APEX Partner Portal (`apex-partner/`)

Sports venue owners register, verify ownership, manage courts/pricing/photos, check players in by `APX-XXXXX` code (Pay at the venue), and block court availability in sync with the Player App:

- **URL (local):** `http://localhost:8080/apex-partner/`
- **Demo Mode:** Uses OTP `123456` with isolated `apex_partner_` session keys (the same phone number can act as both Player and Partner without overwriting either profile). Use **"Demo: Approve me"** to test post-approval venue management, bookings check-in, recurring court blocks, and 8-week insights.
- **Backend:** Like the player app and admin console, the portal talks only to the APEX API (`apiUrl` in `apex-pwa/js/env.js`): sign-in, registration RPCs, photo/proof uploads and live booking updates. The schema is `backend/db/migrations/015_partner_portal.sql` (run `npm run migrate` in `backend/`): `partners`, `turf_sports`, `turf_slot_blocks`, `turf_slot_counts`, the public `venue-photos` and private `partner-docs` buckets, and RLS-hardened RPCs.
- **Verification:** Admins review submissions in the admin console under **Venue Partners** (`#/partners`): they open the private proof document via a short-lived signed link and approve, reject or suspend with a reason. The partner is notified, the venue goes live or is hidden, and the decision is audited. Turf Managers can review; Operations and Support admins can view.
- **Production Build:** `npm run build` compiles standalone `apex-pwa/dist/` and `apex-partner/dist/` bundles, stripping all demo auth adapters, demo seeds, dev approval buttons, OTP `123456`, and test numbers.

## Demo mode (current)

When `apex-pwa/js/env.js` has an **empty** `apiUrl`, the app runs in demo mode:

- Sign in with **any 10-digit number**, OTP **123456** (no real SMS).
- All data (players, posts, matches, chats) is stored in **this browser** (localStorage).
- Each browser **tab has its own session**, so you can play both sides of a match on one laptop.

### 2-minute demo walkthrough

1. Tab 1 → **Post a game** → sign in as *Player 1* → complete the 4-step profile → post a Badminton game for today.
2. Open a **second tab** → Profile → **Switch player (this tab)** → *Player 2* → open Badminton → **Request to play**.
3. Tab 1 → bell / Matches badge lights up → **Accept** → Chat & Match Hub opens.
4. Chat both ways (updates live across tabs) → **Edit plan** to set the court.
5. Tab 2 → **Report result** → "I won". Tab 1 → **Confirm & update Elo** → both ratings update (equal and opposite).
6. Home → scroll to **Turf & Court Booking** (or menu → *Book a Turf*) → pick a venue, date and hour → **Confirm booking** → booking code. Manage it in Profile → *My turf bookings*.
7. Profile → **Load sample games** fills the feed instantly. **Reset demo data** wipes everything.

## Tests

```bash
npm test               # full regression suite: groups A–Z + real two-player UI end-to-end
npm run test:e2e       # only the real UI test (screenshots → apex-pwa/test-screenshots/)
npm run test:daily     # daily full-workflow E2E suite (reports → apex-pwa/test-reports/)
npm run test:partner   # Partner Portal Phases 1–4 E2E + security + tight sync suite
```

### Automated Daily E2E Tests (6:00 AM IST)

The daily Playwright workflow (`apex-pwa/test-daily-e2e.js`) exercises the full end-to-end journey using dedicated isolated test accounts (`9000000091` and `9000000092` by default) and cleans up all test posts, matches, messages, notifications, bookings, and test profiles after each run:

- Guest browsing & responsive layout checks
- Phone + OTP login sheet & 4-step profile completion
- Game posting, match discovery, match request & acceptance
- Two-account live chat & venue plan updates
- Two-player result reporting, confirmation & Elo rating verification
- Partner venue page (`#/turfs` and `#/turf/:id`): venue details, sports offered, live available slots, pay-at-venue booking & cancellation, and matches/games at the venue

**Run manually:**

```bash
npm run test:daily
# Or against a live/staging URL:
APEX_TEST_URL=https://apex-hariram.surge.sh npm run test:daily
```

After each run, a Markdown report (`apex-pwa/test-reports/latest-report.md`), JSON report (`apex-pwa/test-reports/latest-report.json`), and screenshots (`apex-pwa/test-reports/screenshots/`) are generated.

**Change the daily schedule:**

The schedule is controlled by a single `cron` setting in `.github/workflows/daily-e2e-tests.yml`:

```yaml
on:
  schedule:
    - cron: '30 0 * * *'   # 00:30 UTC = 6:00 AM IST (UTC+05:30)
```

Edit that single cron expression (converting IST time minus 5 hours 30 minutes to UTC) to change when the suite runs. On failure, the workflow uploads screenshots and the report as an artifact, creates a GitHub Issue alert automatically, and optionally sends an email if `SMTP_SERVER`, `SMTP_USERNAME`, `SMTP_PASSWORD`, and `ALERT_EMAIL_TO` repository secrets are set.

## Deploy (demo)

Any static host works. Configs included:

The live site is GitHub Pages (see [How changes reach live](#how-changes-reach-live)). The old Vercel sites are retired and are not in the backend's `CORS_ORIGINS`.

- **Netlify**: connect the repo; `netlify.toml` publishes `apex-pwa/`.
- **Anywhere else**: run `npm run build` and upload `dist/` (player at `/`, partner portal at `/apex-partner/`, admin console at `/admin/`). HTTPS is required for the service worker and install.

## Going live (real OTP + cloud data)

Everything server-side lives in [`backend/`](backend/README.md): a Node.js API in front of PostgreSQL, with pluggable SMS and file storage. The frontends only know the API URL. **Moving between Supabase, AWS and GCP means changing the backend's environment variables, never the app code.**

1. Start the backend: `cd backend && npm install && cp .env.example .env`, point `DATABASE_URL` at any Postgres 14+ (Supabase, RDS, Cloud SQL or local), then `npm run migrate` and `npm run dev`.
2. Pick an SMS provider (`SMS_PROVIDER=twilio | msg91 | sns`) and a storage driver (`STORAGE_DRIVER=s3` works for AWS S3, GCS, R2 and Supabase Storage).
3. Keep the committed `apex-pwa/js/env.js` and `apex-admin/public/js/env.js` at `apiUrl: ''`. The production build writes the live API URL in (`APEX_API_URL`, default the Render backend). No keys or secrets ever go in the frontend.
4. `npm run build` → deploy `apex-pwa/dist/` (demo login and test numbers are stripped and verified).

```bash
npm run backend            # API on :4000 (backend/.env)
npm run backend:migrate    # apply backend/db/migrations
npm run test:backend       # API tests against a real Postgres (TEST_DATABASE_URL)
npm run test:live          # real player app ↔ API ↔ Postgres in Chromium (TEST_DATABASE_URL)
```

## How changes reach live

| Part | Hosted on | Deploys from |
|---|---|---|
| Backend API (`backend/`) | Render (`https://apex-vmqc.onrender.com`) | `main` |
| Player app (`/apex/`), partner portal (`/apex/apex-partner/`), admin console (`/apex/admin/`) | GitHub Pages (`.github/workflows/deploy-pages.yml`) | `main` |
| Database schema | Supabase Postgres | `backend/db/migrations` via `npm run migrate` |

1. **Branch from `main`, open a pull request.** The `CI` workflow runs the backend tests and the admin, player, chat and partner browser tests against a real Postgres. Merge only when it is green. Keep feature branches short-lived.
2. **Merging to `main` deploys both** the backend (Render) and the apps (Pages), so they never drift apart.
3. **Database changes:** add the next numbered file in `backend/db/migrations/`, then after merging run `cd backend && npm run migrate` against the live database. Never change the live schema any other way (no Supabase SQL editor, no `supabase db push`); the old Supabase migrations are retired in `backend/db/legacy-supabase/`.
Every built page carries a Content-Security-Policy `<meta>` tag, written by `apex-pwa/build-production.js`: scripts only from the site itself (inline scripts only by the hash of their exact text), network calls only to the site and the API, no plugins. The build fails if an HTML file has an inline `onclick=`-style handler, so use `addEventListener` instead. The admin console shares the GitHub Pages origin with the player app; give it its own domain when one is available.

4. **`Keep backend awake`** pings the backend every 10 minutes so Render's free plan does not sleep it. Delete that workflow once the backend is on a paid plan.
