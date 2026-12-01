# APEX – 1v1 Sports Partner Matching PWA

Find a 1v1 sports opponent by **Sport · Skill · Place · Time**, book a court, chat, play, and climb an Elo rating.

Sports: Badminton · Tennis · Pickleball · Bowling · Table Tennis · Snooker.

## Quick start

```bash
npm install            # once (installs Playwright for tests)
npm start              # → http://localhost:8080
```

No build step. Plain HTML/CSS/ES modules in `apex-pwa/`.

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
npm test               # full suite: groups A–Z + real two-player UI end-to-end
npm run test:e2e       # only the real UI test (screenshots → apex-pwa/test-screenshots/)
```

## Deploy (demo)

Any static host works. Configs included:

- **Netlify**: connect the repo; `netlify.toml` publishes `apex-pwa/`.
- **Vercel**: import the repo; `vercel.json` serves `apex-pwa/`.
- **Anywhere else**: upload the contents of `apex-pwa/` (HTTPS required for the service worker / install).

## Going live (real OTP + cloud data)

Everything server-side lives in [`backend/`](backend/README.md): a Node.js API in front of PostgreSQL, with pluggable SMS and file storage. The frontends only know the API URL. **Moving between Supabase, AWS and GCP means changing the backend's environment variables, never the app code.**

1. Start the backend: `cd backend && npm install && cp .env.example .env`, point `DATABASE_URL` at any Postgres 14+ (Supabase, RDS, Cloud SQL or local), then `npm run migrate` and `npm run dev`.
2. Pick an SMS provider (`SMS_PROVIDER=twilio | msg91 | sns`) and a storage driver (`STORAGE_DRIVER=s3` works for AWS S3, GCS, R2 and Supabase Storage).
3. Set `window.APEX_CONFIG = { apiUrl: 'https://api.yourdomain.com' }` in `apex-pwa/js/env.js` (and in the admin console's). No keys or secrets ever go in the frontend.
4. `npm run build` → deploy `apex-pwa/dist/` (demo login and test numbers are stripped and verified).

```bash
npm run backend            # API on :4000 (backend/.env)
npm run backend:migrate    # apply backend/db/migrations
npm run test:backend       # API tests against a real Postgres (TEST_DATABASE_URL)
npm run test:live          # real player app ↔ API ↔ Postgres in Chromium (TEST_DATABASE_URL)
```
