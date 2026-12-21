# Software Requirements Specification (SRS)

> **Historical document (1 December 2026).** It describes the original Supabase-direct setup, before the `backend/` API existed. The schema now lives in `backend/db/migrations/` and is changed only with `npm run migrate`; see [README.md](README.md) and [backend/README.md](backend/README.md) for the current design. Kept for the requirements and the reasoning, not as a description of the running system.

## APEX — 1v1 Sports Partner-Matching Progressive Web App

**Standard:** IEEE Std 830-1998  
**Version:** 1.0  
**Date:** 2026-12-01  
**Target System:** APEX PWA (`apex-pwa/`, live deployment `apex-hariram.surge.sh`)

---

## 1. Introduction

### 1.1 Purpose
This Software Requirements Specification (SRS) defines the functional, non-functional, data, and interface requirements for **APEX**, a 1v1 sports partner-matching Progressive Web Application (PWA). It is derived directly from the implemented frontend codebase ([`apex-pwa/js/`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/)), SQL schemas ([`apex-pwa/sql/`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/)), and database audit ([`DB_ANALYSIS.md`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/DB_ANALYSIS.md)).

### 1.2 Scope
APEX enables solo recreational and competitive players to find balanced 1v1 opponents across six sports—**Badminton, Tennis, Pickleball, Bowling, Table Tennis, and Snooker**—by matching on **Sport · Skill · Place · Time**. The system provides:
- Guest browsing of open games and partner venues with zero private PII exposure.
- Phone-number OTP authentication and a mandatory 4-step (100%) profile onboarding wizard.
- Real-time open game posting, filtered discovery, match requests, and atomic match acceptance.
- 1v1 match hub with real-time chat, inline court/time negotiation, safety controls, two-player result confirmation, and per-sport Elo rating progression.
- Partner turf/court venue directory, dedicated venue detail pages, live hourly slot availability, and pay-at-venue court booking/cancellation.
- Offline-resilient PWA installation, caching, and a zero-backend browser demo mode (`apex-pwa/js/env.js` empty keys).

*Out of Scope:* Online payment processing (all court fees are paid at the venue) and the external/separate admin portal.

### 1.3 Definitions, Acronyms, and Abbreviations
| Term | Definition |
|---|---|
| **APEX** | 1v1 Sports Partner-Matching Progressive Web App |
| **Elo** | Per-sport skill rating system (`K = 32`, default `1000`, floor `100`) |
| **OTP** | 6-digit One-Time Password sent via SMS (Supabase Auth) or `123456` in Demo Mode |
| **PWA** | Progressive Web App (Web App Manifest + Service Worker + offline fallback) |
| **RLS** | PostgreSQL Row-Level Security enforced in Supabase |
| **RPC** | PostgreSQL Remote Procedure Call (`SECURITY DEFINER` stored function) |
| **Pay at Venue** | Reservation model where players book slots in-app and pay reception in person |

### 1.4 References
- [`README.md`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/README.md) — Setup, demo walkthrough, production build, and daily E2E test schedule
- [`DB_ANALYSIS.md`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/DB_ANALYSIS.md) — Full Supabase schema audit, ER diagram, and security/performance findings
- [`apex-pwa/docs/project-brief.md`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/docs/project-brief.md) — Project background and problem statement
- [`apex-pwa/sql/`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/) — Database schemas and migrations

### 1.5 Overview
Section 2 describes the system context, user classes (Guest, Player, Partner), operating environment, constraints, and use-case model. Section 3 specifies functional requirements, key sequence/activity flows, external interfaces, data requirements, and non-functional requirements.

---

## 2. Overall Description

### 2.1 Product Perspective
APEX is a zero-build-step static frontend built with vanilla HTML5, CSS3, and native ES Modules (`apex-pwa/`), backed by **Supabase** (Auth, PostgreSQL + PostgREST, Realtime WebSockets, Storage) in production and `localStorage` + `sessionStorage` + cross-tab `storage` events in Demo Mode.

### 2.2 Product Functions
1. **Discovery & Browsing:** Home 3×2 sport grid with live open counts, horizontal snap-scrolling recent posts carousel, filtered sport feeds (`#/sport/:id`), and partner venue listings (`#/turfs`, `#/turf/:id`).
2. **Authentication & Onboarding:** Bottom-sheet phone + 6-box OTP login and 4-step profile completion ring (Name, Age ≥ 18, Sports Experience, Square-cropped Avatar).
3. **Matchmaking Lifecycle:** Create/cancel open game posts; send/cancel/accept/decline match requests; automatic conflict & double-booking checks; Match Celebration modal.
4. **Match Hub & 1v1 Chat:** Real-time messaging, inline venue/date/slot agreement, safety actions (report, block, unmatch), and post-match read-only archiving.
5. **Result Confirmation & Elo:** One player reports winner; opponent confirms or disputes; server-side/atomic Elo update (`K = 32`) recorded in `rating_history`.
6. **Partner Venue & Court Booking:** Browse partner venues, inspect details/amenities/hours/sports/available slots/venue matches, reserve 1-hour slots (`APX-XXXXX` code, pay at venue), and cancel upcoming bookings.

### 2.3 User Classes and Characteristics
| User Class | Description | Permitted Actions | Restrictions |
|---|---|---|---|
| **Guest** | Unauthenticated visitor browsing the app | View Home grid, open posts, sport feeds, partner venue directory (`#/turfs`) and venue details (`#/turf/:id`), and live slot availability | Cannot post games, send match requests, access Matches/Chat/Profile data, or confirm court bookings; gated by Login Sheet with action resumption |
| **Player** | Authenticated user (`18+` yrs). Must reach `100%` profile completion to post/request matches | Complete 4-step profile, post open games (up to 5/sport), send/accept/decline requests, chat 1v1, agree plans, report/confirm/dispute results, earn per-sport Elo, report/block/unmatch, book/cancel partner turf slots | Cannot view other users' phone numbers/ages, request own posts, mutate Elo directly, or edit matched/cancelled posts |
| **Partner (Venue)** | Sports facility/turf operator listed in `turfs` (`TURFS` catalogue) | Exposes venue profile (name, area, address, hours, surface, courts, amenities, hourly price, pay-at-venue policy), sports offered, hourly court capacity, and live venue activity (open 1v1 games & user bookings/matches) | No in-app online payment collection; bookings are settled at the venue desk using the `APX-XXXXX` booking code |

### 2.4 Operating Environment
- **Client:** Modern evergreen mobile and desktop browsers (Chrome, Edge, Safari, Firefox) supporting ES Modules, CSS Grid/Flexbox, Canvas API, `localStorage`/`sessionStorage`, and Service Workers.
- **Viewports:** Responsive across mobile (`360px–767px`, bottom navigation bar) and tablet/desktop (`768px–1440px+`, top hamburger navigation dropdown, `1080px` max container width).
- **Hosting & Backend:** Any static HTTPS host (Surge, Netlify, Vercel) paired with Supabase Cloud (PostgreSQL 15+, PostgREST, GoTrue Phone Auth, Realtime, Storage).

### 2.5 Design and Implementation Constraints
- **UI Theme:** Strictly light theme using the green/ink line-art palette (`--bg: #F3F6F1`, `--accent: #5BC87A`, `--ink: #111512`), horizontal-oriented carousels/chips, and the official APEX logo (`assets/logo.png`).
- **No Fake Images:** Player avatars render uploaded photos only; otherwise an initials avatar is generated.
- **Pay at Venue:** No online payment gateway; all court bookings use `payment = 'pay_at_venue'`.
- **Production Key Hygiene:** Only the Supabase `anon` key may appear in `apex-pwa/js/env.js`. `build-production.js` strips `demo-adapter.js`, `demo-seed.js`, test phone numbers, and `123456` OTPs from `apex-pwa/dist/`.
- **Admin Portal Exclusion:** Admin portal functionality is excluded from this application scope.

### 2.6 Assumptions and Dependencies
- Local calendar dates are computed in the client's local timezone via `localDateStr()` to avoid UTC day-shift bugs in IST (`UTC+05:30`).
- Production Phone OTP depends on an external SMS provider (e.g., Twilio/MSG91) configured in Supabase Auth.

### 2.7 Use-Case Diagram

```mermaid
flowchart LR
    Guest([Guest])
    Player([Player])
    Partner([Partner / Venue])

    UC1((Browse Sports & Open Posts))
    UC2((View Partner Directory & Venue Page))
    UC3((Sign In via Phone + OTP))
    UC4((Complete 4-Step Profile 100%))
    UC5((Post 1v1 Game))
    UC6((Request / Accept / Decline Match))
    UC7((1v1 Chat & Agree Court/Time))
    UC8((Report & Confirm Result -> Elo))
    UC9((Book & Cancel Turf Slot - Pay at Venue))
    UC10((Report / Block / Unmatch))
    UC11((Expose Slots, Sports & Venue Matches))

    Guest --> UC1
    Guest --> UC2
    Guest --> UC3

    Player --> UC1
    Player --> UC2
    Player --> UC3
    Player --> UC4
    Player --> UC5
    Player --> UC6
    Player --> UC7
    Player --> UC8
    Player --> UC9
    Player --> UC10

    Partner --> UC11
    UC9 -.-> UC11
    UC5 -.-> UC11
```

---

## 3. Specific Requirements

### 3.1 Functional Requirements

#### 3.1.1 Authentication & Phone OTP (`FR-AUTH`)
- **FR-AUTH-1:** The system shall normalize Indian mobile inputs (`9876543210`, `09876543210`, `+91...`) to E.164 `+91XXXXXXXXXX` (`normalizePhoneNumber`) and reject invalid lengths.
- **FR-AUTH-2:** Clicking gated actions (`Post a game`, `Request to play`, `Profile`, `Book slot`) while unauthenticated shall open the bottom-sheet Login modal (`login-sheet.js`), preserving `pendingAction` to resume automatically after login/profile completion.
- **FR-AUTH-3:** Step 2 shall render 6 single-digit OTP boxes with auto-focus, auto-advance, paste support, auto-submit on 6th digit, and a 30-second resend countdown.
- **FR-AUTH-4:** In Demo Mode (`DemoOtpAuthAdapter`), any 10-digit number authenticates with single-use OTP `123456` (5-minute expiry) and isolates sessions per browser tab via `sessionStorage` + `apex_active_sessions` registry. In Production (`SupabaseAuthAdapter`), OTPs are dispatched and verified via `supabase.auth.signInWithOtp` / `verifyOtp`.

#### 3.1.2 Profile Setup & Player Profile (`FR-PROF`)
- **FR-PROF-1:** Authenticated players with `< 100%` completion shall be routed through the mandatory 4-step Profile Setup Wizard (`25%` each):
  1. **Full Name:** Trimmed length `2–40` characters.
  2. **Age:** Integer `18–120` (enforced client-side and via `chk_profiles_min_age` / `chk_profiles_max_age`).
  3. **Sports Experience:** At least one sport selected with skill level (`beginner` = `900`, `intermediate` = `1200`, `advanced` = `1500`) and years played (`+25` for `3-5`, `+50` for `5_plus`), seeding `sports_ratings`.
  4. **Profile Photo:** Client-side square canvas crop & JPEG compression (`< 1 MB`), uploaded to Supabase Storage `avatars/{uid}/...` (or Base64 data URL in Demo Mode).
- **FR-PROF-2:** The Profile view (`#/profile`) shall display masked phone (`••••` last 4 digits), completion banner if `< 100%`, 4-tile stats strip (`Games`, `Wins`, `Losses`, `Best Elo`), per-sport ratings with `W-L` records, match history, and turf bookings.
- **FR-PROF-3:** Direct client tampering of `sports_ratings`, `wins`, `losses`, or `matches_played` via `saveProfileStep()` shall be stripped client-side and blocked server-side by `trg_protect_ratings`.

#### 3.1.3 Game Posting & Matchmaking (`FR-MATCH`)
- **FR-MATCH-1:** Players with 100% profiles may create open 1v1 posts specifying `sport`, `skill_level`, `place` (`>= 2` chars), `scheduled_date` (`>= today`), `time_slot`, and optional `note` (`<= 140` chars).
- **FR-MATCH-2:** Posting shall enforce: sport must exist in player's `sports_experience`, maximum `5` open unexpired posts per sport per user, and no duplicate open post for `(user, sport, place, date, time_slot)`.
- **FR-MATCH-3:** Sport Discovery (`#/sport/:id`) shall display open unexpired posts newest-first with horizontal filter chips for Skill (`All`, `Beginner`, `Intermediate`, `Advanced`) and Date (`Any Date`, `Today`, `This Week`), excluding blocked users, with live Realtime updates.
- **FR-MATCH-4:** Players may send match requests on other players' open posts (`sendMatchRequest`), subject to: no self-requests, `100%` profile completion, sport in profile, max `30` requests/hour, and at most one pending request per `(post_id, requester_id)`.
- **FR-MATCH-5:** Post authors may accept or decline pending incoming requests (`respondToRequest`). Acceptance shall execute atomically (`rpc_accept_match_request` with `FOR UPDATE` row locks): check no active double-booking for either player on `(scheduled_date, time_slot)`, mark request `accepted`, mark post `matched`, auto-decline all other pending requests for that post, create an `active` match, and notify players. Requesters may cancel pending sent requests (`cancelMatchRequest`).

#### 3.1.4 1v1 Match Hub, Chat & Safety (`FR-CHAT`)
- **FR-CHAT-1:** The Chat Inbox (`#/chat`) shall list all user matches sorted by latest message/match timestamp using a single batch message query (`getConversations`, zero N+1 loops) with unread counts.
- **FR-CHAT-2:** The Match Hub (`#/chat/:matchId`) shall restrict access strictly to `player1_id` and `player2_id`, displaying the safety reminder banner, match plan (`venue`, `scheduled_date`, `time_slot`), result workflow, and message thread.
- **FR-CHAT-3:** Participants may edit the venue/date/time inline while `status = 'active'` and `result_status = 'none'` (`agreeVenueAndTime`), triggering an opponent notification.
- **FR-CHAT-4:** Participants may send non-empty text messages (`1–5000` chars; UI input `maxlength="500"`), throttled to max `20` messages per `10` seconds per user. Opening a thread marks opponent messages as read (`markMatchMessagesRead`).
- **FR-CHAT-5:** Safety controls shall allow reporting (`no_show`, `inappropriate_behavior`, `fake_profile`, `harassment`, `other`), blocking (`rpc_block_user` — cancels active matches and pending requests between the pair and hides posts), and cancelling an active match (`unmatch`). Completed or cancelled matches transition chat to read-only archive mode.

#### 3.1.5 Result Confirmation & Elo Rating (`FR-ELO`)
- **FR-ELO-1:** Either participant may report the winner on or after `scheduled_date` (`reportMatchResult`), setting `result_status = 'pending_confirmation'`.
- **FR-ELO-2:** Only the non-reporting opponent may confirm (`confirmMatchResult` / `rpc_confirm_match_result`) or dispute (`disputeMatchResult` — resets `result_status = 'none'`).
- **FR-ELO-3:** On confirmation, Elo ratings for that sport are computed via standard logistic Elo (`K = 32`, `expectedA = 1 / (1 + 10^((rB - rA)/400))`, minimum rating floor `100`), applied equally and oppositely to both players, persisted to `matches` and `rating_history`, and displayed in the Match Celebration modal (`match-celebration.js`) and Profile.

#### 3.1.6 Partner / Venue Page & Court Bookings (`FR-PARTNER`)
- **FR-PARTNER-1:** `#/turfs` (`#/partners`) shall list all active partner venues with sport and area filter chips, live open-game / booked badges, opening hours, sports offered, amenities, hourly price, `"Details"` link (`#/turf/:id`), and `"Book slot"` quick modal trigger.
- **FR-PARTNER-2:** `#/turf/:id` (`#/partner/:id`) shall display:
  - Full partner/venue details (address, opening hours `6:00 AM – 10:00 PM`, court count, surface, all amenities, and `"Pay at the venue"` policy notice).
  - Sports offered with `"Find players"` (`#/sport/:id`) and `"Book"` actions.
  - Interactive 7-day date strip and hourly slot availability grid showing remaining courts (`left`, `Yours`, `Full`, `—`), clicking an open slot opens the booking dialog pre-selected to that date and slot.
  - Venue activity: user's bookings at that venue (with booking code and cancel action) and open 1v1 games / user's active matches scheduled at that venue (with `"Request to play"` / `"Chat & Match Hub"` / `"Post 1v1 game here"`).
- **FR-PARTNER-3:** Booking a 1-hour slot (`createBooking` / `rpc_book_turf`) shall enforce: authenticated user, sport offered at venue, future slot within `14` days, available court capacity (`appBooked + externalLoad < courts` or DB row lock `FOR UPDATE`), no player double-booking at the same `(date, slot)`, max `10` upcoming bookings, `payment = 'pay_at_venue'`, and unique code `APX-XXXXX`.
- **FR-PARTNER-4:** Users may cancel upcoming confirmed bookings before the slot hour begins (`cancelBooking`).

#### 3.1.7 Notifications (`FR-NOTIF`)
- **FR-NOTIF-1:** Authenticated users shall see a top-bar notification bell with unread badge count, plus live counts on `Matches` (pending incoming requests) and `Messages` (unread messages).
- **FR-NOTIF-2:** Clicking the bell opens the Notifications panel (`notifications-panel.js`) with deep-links to `#/chat/:id`, `#/matches?tab=requests`, or `#/profile`, plus `"Mark all read"`.

---

### 3.2 Key Flow Diagrams

#### Flow 1: End-to-End 1v1 Matchmaking, Chat, Result Confirmation & Elo Update
```mermaid
sequenceDiagram
    actor P1 as Player 1 (Poster)
    actor P2 as Player 2 (Challenger)
    participant App as APEX PWA
    participant DB as Supabase / Local Store

    P1->>App: Post 1v1 Game (Sport, Skill, Place, Date, Slot)
    App->>DB: INSERT posts (status='open')
    P2->>App: Browse #/sport/:id & click "Request to play"
    App->>DB: INSERT requests (status='pending') + Notify P1
    P1->>App: Open Matches -> Requests & click "Accept Match"
    App->>DB: rpc_accept_match_request (locks post+req, creates match, declines others)
    DB-->>P1: Match created -> Open #/chat/:matchId
    DB-->>P2: Realtime notification + Match Celebration popup
    P1->>App: Send message & Edit Match Plan (Venue/Time)
    App->>DB: INSERT messages / UPDATE matches + Notify P2
    P2->>App: Reply in chat & Report Result ("I won")
    App->>DB: UPDATE matches (result_status='pending_confirmation') + Notify P1
    P1->>App: Click "Confirm & update Elo"
    App->>DB: rpc_confirm_match_result (K=32 Elo, floor 100, rating_history, status='completed')
    DB-->>P1: Chat archived (read-only), Elo updated
    DB-->>P2: Notification + Elo updated
```

#### Flow 2: Guest Onboarding & Action Resumption
```mermaid
flowchart TD
    A[Guest taps gated action e.g. Post a Game / Request / Book] --> B{Authenticated?}
    B -- No --> C[Open Login Sheet: Phone +91 -> Send OTP]
    C --> D[Enter 6-digit OTP & Verify]
    D --> E{Profile Completion == 100%?}
    B -- Yes --> E
    E -- No --> F[Mandatory 4-Step Wizard: Name -> Age >= 18 -> Experience -> Photo]
    F --> G[Completion Ring reaches 100%]
    G --> H[Auto-resume original pendingAction]
    E -- Yes --> H
```

#### Flow 3: Partner Venue Discovery & Pay-at-Venue Booking
```mermaid
sequenceDiagram
    actor Player
    participant UI as Partner Page (#/turfs & #/turf/:id)
    participant Svc as Turfs Service / rpc_book_turf

    Player->>UI: Filter by Sport / Area -> Open Venue Details (#/turf/:id)
    UI->>Svc: getVenueActivity(turfId) + getAvailability(turfId, date)
    Svc-->>UI: Venue info, sports offered, hourly slots left, venue games & bookings
    Player->>UI: Select Date & Open Slot -> Click "Confirm booking"
    Svc->>Svc: Validate slot not past, <=14d, courts left, no user clash, <=10 active
    Svc-->>UI: Booking confirmed (Code APX-XXXXX, payment='pay_at_venue')
    Player->>UI: Optionally click "Find an opponent" (prefills Post Game) or "Cancel"
```

---

### 3.3 External Interface Requirements

#### 3.3.1 User Interfaces
- **Topbar:** Sticky header with desktop hamburger dropdown (`>= 768px`), APEX logo pill (`assets/logo.png`), `+ Post a game` button, notification bell, profile avatar button, and PWA install trigger.
- **Mobile Bottom Navigation (`< 768px`):** Fixed 4-tab bar (`Home`, `Matches`, `Messages`, `Profile`) with unread/pending badges.
- **Cards, Sheets & Modals:** Outlined cards (`2px solid #111111`), horizontal snap-scrolling rows (`.h-scroll-row`), filter chip bars (`.filter-chips-row`), slide-up bottom sheets, and accessible dialogs (`role="dialog"`, `aria-modal="true"`, Escape & popstate dismissal).

#### 3.3.2 Software Interfaces
- **Supabase JS SDK (`js/vendor/supabase.js`):** Connects to `APEX_CONFIG.supabaseUrl` and `APEX_CONFIG.supabaseAnonKey` (`persistSession: true`, `autoRefreshToken: true`).
- **Browser APIs:** `localStorage`, `sessionStorage`, `window.addEventListener('storage')`, `navigator.serviceWorker`, `HTMLCanvasElement.toBlob()`, `FileReader`, `beforeinstallprompt`.

#### 3.3.3 Communications Interfaces
- HTTPS REST calls to Supabase PostgREST & Storage; WSS WebSocket channels (`postgres_changes` on `posts`, `requests`, `matches`, `messages`, `notifications`).

---

### 3.4 Data Requirements
Derived from [`DB_ANALYSIS.md`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/DB_ANALYSIS.md):
- **Core Entities (11 `public` tables + 2 public views):**
  - `profiles` (1:1 with `auth.users`), `public_profiles` (view hiding `phone` & `age`).
  - `posts` (`user_id` FK), `public_open_posts` (view joining poster display fields).
  - `requests` (`post_id`, `requester_id`, `poster_id` FKs; `UNIQUE(post_id, requester_id)`).
  - `matches` (`post_id`, `player1_id`, `player2_id`, `reported_winner_id`, `reported_by_id`, `confirmed_by_id` FKs; partial unique active match per post).
  - `messages` (`match_id`, `sender_id` FKs).
  - `notifications` (`user_id` FK).
  - `blocked_users` (`UNIQUE(user_id, blocked_user_id)`), `reports`, `rating_history` (`UNIQUE(match_id, user_id)`).
  - `turfs` (`text` PK, `sports text[]`, `courts`, `price_per_hour`, `open_hour`, `close_hour`) and `turf_bookings` (`code` unique, `user_id` FK, `turf_id` FK, partial unique `(user_id, booking_date, slot_hour)` where `confirmed`).
- **Integrity & Audit Rules:**
  - Safe additive indexes & constraints applied in [`02_db_audit_safe_fixes.sql`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/migrations/02_db_audit_safe_fixes.sql).
  - High-priority schema/RLS remediation items requiring approval before rollout are documented in `DB_ANALYSIS.md` Section 5 (RLS on `blocked_users`/`reports`/`rating_history`, `public_open_posts`/`public_profiles` query alignment, `matches` update guard, `profiles.is_deleted`, `matches.cancelled_by_id`, `notifications.type` expansion).

---

### 3.5 Non-Functional Requirements

#### 3.5.1 Performance
- **NFR-PERF-1:** All sport tiles on Home (`fitSportGrid`) shall render above the fold without vertical clipping or horizontal overflow across viewports `360px` to `1440px`.
- **NFR-PERF-2:** Paginated feeds (`getPostsBySport`) shall load `20` items per page with stable tiebreaker ordering `(created_at DESC, id DESC)`.
- **NFR-PERF-3:** Conversation list loading (`getConversations`) shall execute in `O(1)` batch queries (`WHERE match_id IN (...)`) rather than `O(N)` per-match queries.

#### 3.5.2 Reliability & Resilience
- **NFR-REL-1:** Database reads (`queryWithRetry`) shall enforce an `8,000 ms` timeout and up to `3` attempts with exponential backoff (`1s, 2s, 4s`), falling back to in-memory cache marked `"updated earlier"` on failure or offline state.
- **NFR-REL-2:** Database mutations (`mutateWithTimeout`) shall execute strictly **1 attempt** within `8,000 ms` (no blind retries to avoid duplicate records).
- **NFR-REL-3:** Rapid filter/tab changes shall abort/discard stale in-flight responses via `RequestTracker`.
- **NFR-REL-4:** Realtime channels (`subscribeToTable`) shall wait for `ensureSessionReady()` and automatically reconnect with exponential backoff (up to 5 attempts) on `CHANNEL_ERROR`, `TIMED_OUT`, `CLOSED`, or `online` events.

#### 3.5.3 Security & Privacy
- **NFR-SEC-1:** Guest views and public APIs shall never expose `phone`, `email`, or private `age` fields (`W4`/`B2`).
- **NFR-SEC-2:** All user-supplied strings rendered into DOM templates shall be HTML-escaped using `esc()`.
- **NFR-SEC-3:** Match chat, plan editing, and result confirmation shall be strictly scoped to the two match participants (`R4`, `R20`).
- **NFR-SEC-4:** Production builds (`npm run build`) shall contain zero service-role keys, zero test phone numbers, and zero demo OTP adapters.

#### 3.5.4 PWA & Offline Support
- **NFR-PWA-1:** `manifest.json` and `manifest.webmanifest` shall provide standalone installability (`theme_color: #5BC87A`, `192px`, `512px`, and maskable icons).
- **NFR-PWA-2:** `sw.js` (`apex-shell-v14`) shall precache the core app shell (`APP_SHELL`), serve network-first for same-origin assets with cache fallback, and serve `offline.html` for failed navigations when uncached.
