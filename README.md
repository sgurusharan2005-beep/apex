# APEX – 1v1 Sports Partner Matching PWA

Find a 1v1 sports opponent by **Sport · Skill · Place · Time**, book a court, chat, play, and climb an Elo rating.

Sports: Badminton · Tennis · Pickleball · Bowling · Table Tennis · Snooker.

## Quick start

```bash
npm install            # once (installs Playwright for tests)
npm start              # → http://localhost:8080/apex-pwa/ & http://localhost:8080/apex-partner/
```

No build step. Plain HTML/CSS/ES modules in `apex-pwa/` (Player App) and `apex-partner/` (Partner Portal).

## APEX Partner Portal (`apex-partner/`)

Sports venue owners register, verify ownership, manage courts/pricing/photos, check players in by `APX-XXXXX` code (Pay at the venue), and block court availability in sync with the Player App:

- **URL (local):** `http://localhost:8080/apex-partner/`
- **Demo Mode:** Uses OTP `123456` with isolated `apex_partner_` session keys (the same phone number can act as both Player and Partner without overwriting either profile). Use **"Demo: Approve me"** to test post-approval venue management, bookings check-in, recurring court blocks, and 8-week insights.
- **Database Migration:** Apply `apex-pwa/sql/migrations/03_partner_portal.sql` after existing migrations when running against live Supabase (adds `partners`, `turf_sports`, `turf_slot_blocks`, `turf_slot_counts`, `venue-photos` + private `partner-docs` buckets, and RLS-hardened RPCs).
- **Production Build:** `npm run build` compiles standalone `apex-pwa/dist/` and `apex-partner/dist/` bundles, stripping all demo auth adapters, demo seeds, dev approval buttons, OTP `123456`, and test numbers.

## Demo mode (current)

When `apex-pwa/js/env.js` has **empty** Supabase keys, the app runs in demo mode:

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

- **Netlify**: connect the repo; `netlify.toml` publishes `apex-pwa/`.
- **Vercel**: import the repo; `vercel.json` serves `apex-pwa/`.
- **Anywhere else**: upload the contents of `apex-pwa/` (HTTPS required for the service worker / install).

## Going live (real OTP + cloud data)

1. Create a Supabase project, run `apex-pwa/sql/phase2_schema.sql`, `phase3_schema.sql`, `phase4_schema.sql`, `migrations/`, then `phase6_turf_bookings.sql`.
2. Enable Phone auth with an SMS provider (Twilio / MSG91) in Supabase.
3. Put the project URL + **anon** key in `apex-pwa/js/env.js` (never the secret/service-role key).
4. `npm run build` → deploy `apex-pwa/dist/` (demo login and test numbers are stripped and verified).
