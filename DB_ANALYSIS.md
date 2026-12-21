# APEX — Supabase Database Audit & Analysis (`DB_ANALYSIS.md`)

> **Historical document (1 December 2026).** It describes the original Supabase-direct setup, before the `backend/` API existed. The schema now lives in `backend/db/migrations/` and is changed only with `npm run migrate`; see [README.md](README.md) and [backend/README.md](backend/README.md) for the current design. Kept for the requirements and the reasoning, not as a description of the running system.


**Date:** 2026-12-01  
**Scope:** Full static audit of all SQL schema and migration files in [`apex-pwa/sql/`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/) cross-referenced against all Supabase client queries, RPC calls, and data models in [`apex-pwa/js/`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/).  
**Note on Environment:** [`apex-pwa/js/env.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/env.js) currently has empty `supabaseUrl` and `supabaseAnonKey` (demo mode), and no live Supabase CLI/DB credentials are present in the repository. Findings below reflect the exact SQL definitions in the repository and how the frontend interacts with them when connected to Supabase.

---

## 1. Entity-Relationship (ER) Diagram

```mermaid
erDiagram
    AUTH_USERS ||--|| PROFILES : "1:1 (id = auth.users.id)"
    PROFILES ||--o{ POSTS : "creates (user_id)"
    POSTS ||--o{ REQUESTS : "receives (post_id)"
    PROFILES ||--o{ REQUESTS : "sends (requester_id)"
    PROFILES ||--o{ REQUESTS : "receives (poster_id)"
    POSTS ||--o| MATCHES : "produces active (post_id)"
    PROFILES ||--o{ MATCHES : "player1 (player1_id)"
    PROFILES ||--o{ MATCHES : "player2 (player2_id)"
    PROFILES ||--o{ MATCHES : "reported_winner / reported_by / confirmed_by"
    MATCHES ||--o{ MESSAGES : "contains (match_id)"
    PROFILES ||--o{ MESSAGES : "sends (sender_id)"
    PROFILES ||--o{ NOTIFICATIONS : "receives (user_id)"
    PROFILES ||--o{ BLOCKED_USERS : "blocks (user_id)"
    PROFILES ||--o{ BLOCKED_USERS : "is blocked (blocked_user_id)"
    PROFILES ||--o{ REPORTS : "files (reporter_id)"
    PROFILES ||--o{ REPORTS : "is reported (reported_user_id)"
    MATCHES ||--o{ RATING_HISTORY : "audits (match_id)"
    PROFILES ||--o{ RATING_HISTORY : "tracks Elo (user_id)"
    TURFS ||--o{ TURF_BOOKINGS : "hosts (turf_id)"
    PROFILES ||--o{ TURF_BOOKINGS : "books (user_id)"

    PROFILES {
        uuid id PK
        text phone
        text full_name
        integer age
        text photo_url
        jsonb sports_experience
        jsonb sports_ratings
        integer completion_percentage
        timestamptz created_at
        timestamptz updated_at
    }
    POSTS {
        uuid id PK
        uuid user_id FK
        text sport
        text skill_level
        text place
        date scheduled_date
        text time_slot
        text note
        text status
        timestamptz created_at
        timestamptz updated_at
    }
    REQUESTS {
        uuid id PK
        uuid post_id FK
        uuid requester_id FK
        uuid poster_id FK
        text sport
        text status
        timestamptz created_at
        timestamptz updated_at
    }
    MATCHES {
        uuid id PK
        uuid post_id FK
        uuid player1_id FK
        uuid player2_id FK
        text sport
        text venue
        date scheduled_date
        text time_slot
        text status
        uuid reported_winner_id FK
        uuid reported_by_id FK
        text result_status
        uuid confirmed_by_id FK
        integer player1_rating_before
        integer player1_rating_after
        integer player2_rating_before
        integer player2_rating_after
        integer rating_delta
        timestamptz completed_at
        timestamptz created_at
        timestamptz updated_at
    }
    MESSAGES {
        uuid id PK
        uuid match_id FK
        uuid sender_id FK
        text content
        boolean is_read
        timestamptz created_at
    }
    NOTIFICATIONS {
        uuid id PK
        uuid user_id FK
        text type
        text title
        text body
        jsonb data
        boolean is_read
        timestamptz created_at
    }
    BLOCKED_USERS {
        uuid id PK
        uuid user_id FK
        uuid blocked_user_id FK
        timestamptz created_at
    }
    REPORTS {
        uuid id PK
        uuid reporter_id FK
        uuid reported_user_id FK
        text reason
        text details
        timestamptz created_at
    }
    RATING_HISTORY {
        uuid id PK
        uuid match_id FK
        uuid user_id FK
        text sport
        integer rating_before
        integer rating_after
        integer delta
        timestamptz recorded_at
    }
    TURFS {
        text id PK
        text name
        text area
        text[] sports
        integer price_per_hour
        integer courts
        numeric rating
        text surface
        text[] amenities
        integer open_hour
        integer close_hour
        boolean is_active
        timestamptz created_at
    }
    TURF_BOOKINGS {
        uuid id PK
        text code UK
        uuid user_id FK
        text turf_id FK
        text sport
        date booking_date
        integer slot_hour
        integer price
        text payment
        text status
        timestamptz created_at
        timestamptz cancelled_at
    }
```

---

## 2. Schema Inventory

### 2.1 Tables (11 in `public`, plus Supabase `auth.users` & `storage.objects`/`storage.buckets`)

| Table | Source File | RLS Enabled? | Realtime? | Primary Purpose |
|---|---|---|---|---|
| `public.profiles` | `phase2_schema.sql` | Yes (`SELECT/INSERT/UPDATE` own) | No | Player profile, experience, Elo map, completion % |
| `public.posts` | `phase3_schema.sql` | Yes (`SELECT` open/own, `INSERT/UPDATE/DELETE` own) | Yes | Open 1v1 game listings |
| `public.requests` | `phase4_schema.sql` | Yes (`SELECT/UPDATE` participants, `INSERT` requester) | Yes | Match challenge requests |
| `public.matches` | `phase4_schema.sql` | Yes (`SELECT/UPDATE` participants; no `INSERT`) | Yes | Active/completed/cancelled 1v1 matches & Elo |
| `public.messages` | `phase4_schema.sql` | Yes (`SELECT/INSERT/UPDATE` match players) | Yes | 1v1 match chat messages |
| `public.notifications` | `phase4_schema.sql` | Yes (`SELECT/UPDATE` own; **no `INSERT`**) | Yes | In-app notification feed |
| `public.blocked_users` | `migrations/01_*.sql` | **NO** | No | User block pairs |
| `public.reports` | `migrations/01_*.sql` | **NO** | No | Safety & no-show moderation reports |
| `public.rating_history` | `migrations/01_*.sql` | **NO** | No | Immutable Elo audit trail per match & player |
| `public.turfs` | `phase6_turf_bookings.sql` | Yes (`SELECT` where `is_active`) | No | Partner venues & court inventory |
| `public.turf_bookings` | `phase6_turf_bookings.sql` | Yes (`SELECT` own, `UPDATE` cancel own) | No | Court bookings (`pay_at_venue`) |

### 2.2 Views, Functions, Triggers, Storage

- **Views:**
  - `public.public_profiles` (`phase2_schema.sql`) — exposes `id, full_name, photo_url, sports_ratings, sports_experience, created_at` to `anon, authenticated`.
  - `public.public_open_posts` (`phase3_schema.sql`) — joins `posts` + `profiles` for `status = 'open' AND scheduled_date >= CURRENT_DATE`, granted to `anon, authenticated`.
- **Functions / RPCs:**
  - `calculate_profile_completion()`, `trg_profiles_update_completion()`, `handle_new_user()` (`phase2_schema.sql`)
  - `expire_outdated_posts()` (`phase3_schema.sql`)
  - `trg_protect_profile_ratings()`, `rpc_accept_match_request()`, `rpc_confirm_match_result()`, `rpc_block_user()`, `rpc_cancel_post()` (`migrations/01_*.sql`)
  - `rpc_book_turf()` (`phase6_turf_bookings.sql`)
- **Storage:** Bucket `avatars` (public read, owner-scoped `INSERT`/`UPDATE` via `(storage.foldername(name))[1] = auth.uid()::text`).

---

## 3. Issues Found (Ranked by Severity)

### CRITICAL

1. **Missing RLS on `blocked_users`, `reports`, and `rating_history`**
   - **Location:** [`01_phase2_atomic_rpcs_constraints_security.sql`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/migrations/01_phase2_atomic_rpcs_constraints_security.sql#L8-L37)
   - **Impact:** None of these 3 tables call `ALTER TABLE ... ENABLE ROW LEVEL SECURITY`. Depending on Supabase schema default privileges, `anon`/`authenticated` clients could read all moderation `reports` (exposing reporter identities and details), inspect `blocked_users` graphs, or directly write/delete `rating_history` records.
   - **Recommended Fix:** Enable RLS on all 3 tables with least-privilege policies (see Section 5).

2. **`profiles` RLS Blocks PostgREST Foreign-Key Joins in `posts.js` & `matches.js`**
   - **Location:** [`phase2_schema.sql`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/phase2_schema.sql#L87-L90) vs [`posts.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/services/posts.js#L132) & [`matches.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/services/matches.js#L208-L210)
   - **Impact:** `profiles` only allows `SELECT` when `auth.uid() = id` (and grants nothing to `anon`). However, `getRecentPosts()`, `getPostsBySport()`, `getRequestsInbox()`, and `getMatches()` all embed `profiles` via PostgREST FK joins (`poster:profiles!posts_user_id_fkey(...)`, `p1:profiles!...`, `requester:profiles!...`). In live Supabase, `poster` / `opponent` resolves to `null` for guests and opponents, showing `"Player"` / `"Opponent"` and default rating `1000` instead of real names, photos, and ratings. Meanwhile, the safe `public_profiles` and `public_open_posts` views exist in SQL but are never queried.
   - **Recommended Fix:** Update `posts.js` and `matches.js` to query `public_open_posts` (for discovery) and `public_profiles` (for opponent/requester lookup) or expose safe `SECURITY DEFINER` RPCs; do **not** relax `profiles` `SELECT` RLS (which would expose `phone` and `age`).

3. **`trg_protect_ratings` Blocks Initial Rating Seeding in `saveProfileStep()`**
   - **Location:** [`01_phase2_atomic_rpcs_constraints_security.sql`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/migrations/01_phase2_atomic_rpcs_constraints_security.sql#L70-L88) vs [`auth.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/auth.js#L343-L366)
   - **Impact:** During profile Step 3 (Experience), `saveProfileStep()` calls `seedRatingsFromExperience()` and sends `sports_ratings` inside `profiles.upsert(...)`. Because `handle_new_user()` already inserted the `profiles` row on sign-up, `upsert` executes `ON CONFLICT DO UPDATE`, firing `BEFORE UPDATE` trigger `trg_protect_ratings`. Since the client runs as `authenticated` without `apex.allow_rating_write = 'true'`, Postgres raises `'Direct modification of sports_ratings is strictly forbidden'`, silently falling back to `localStorage` in `auth.js:370`.
   - **Recommended Fix:** Create a `SECURITY DEFINER` RPC `rpc_save_profile_experience(p_experience jsonb)` that validates `sports_experience`, seeds initial ratings ONLY for sports with zero played matches in `rating_history`, sets `apex.allow_rating_write = 'true'` inside the transaction, and updates `profiles`.

4. **`matches` `UPDATE` RLS Allows Direct Client Tampering of Elo & Match Result Columns**
   - **Location:** [`phase4_schema.sql`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/phase4_schema.sql#L113-L117)
   - **Impact:** `"Participants can update matches"` permits any participant to `UPDATE` **any column** on `matches`, including `player1_rating_after`, `player2_rating_after`, `rating_delta`, `result_status = 'confirmed'`, `status = 'completed'`, or overwriting `reported_by_id` to confirm their own win.
   - **Recommended Fix:** Move `agreeVenueAndTime`, `reportMatchResult`, `disputeMatchResult`, and `unmatch` to `SECURITY DEFINER` RPCs with state-machine validation, and drop or restrict direct client `UPDATE` on `matches` (e.g., via a `BEFORE UPDATE` trigger guarding Elo/status transitions).

5. **Client `localStorage`-First Authorization Breaks Multi-Device Supabase Mode**
   - **Location:** [`chat.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/services/chat.js#L38-L42), [`matches.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/services/matches.js#L260-L262), [`safety.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/services/safety.js#L156-L158)
   - **Impact:** `getMatchMessages()`, `sendChatMessage()`, `respondToRequest()`, `reportMatchResult()`, `confirmMatchResult()`, `disputeMatchResult()`, `cancelMatchRequest()`, and `unmatch()` read `apex_local_matches` / `apex_local_requests` from `localStorage` **before** checking Supabase. When a user signs in on a second device or cleared browser where `localStorage` is empty, all of these functions immediately throw `'Unauthorized'` or `'Match/Request not found'` even though the records exist in Supabase.
   - **Recommended Fix:** When `isSupabaseConfigured()` and not in demo mode, read/verify against Supabase (or rely on Supabase RLS/RPCs) instead of requiring `localStorage` pre-population.

---

### HIGH

6. **Missing Columns Referenced by Frontend (`profiles.is_deleted`, `matches.cancelled_by_id`)**
   - **Location:** [`safety.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/services/safety.js#L182) (`cancelled_by_id`), [`safety.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/services/safety.js#L223) (`is_deleted`)
   - **Impact:** `unmatch()` updates `matches.cancelled_by_id` and `deleteAccount()` updates `profiles.is_deleted`, neither of which exists in any SQL schema file. Both fail in live Supabase with `column ... does not exist`.

7. **`notifications.type` CHECK Constraint Rejects 4 Active App Notification Types**
   - **Location:** [`phase4_schema.sql`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/phase4_schema.sql#L71) vs [`matches.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/services/matches.js#L628), [`safety.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/services/safety.js#L193), [`turfs.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/services/turfs.js#L268)
   - **Impact:** `notifications.type` only allows `('new_request', 'request_accepted', 'request_declined', 'new_message', 'result_reported', 'result_confirmed')`, rejecting `'match_updated'`, `'result_disputed'`, `'match_cancelled'`, and `'booking_confirmed'`.

8. **`notifications` Table Has No `INSERT` RLS Policy**
   - **Location:** [`phase4_schema.sql`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/phase4_schema.sql#L155-L166)
   - **Impact:** Client-side `createNotification()` calls in `notifications.js` (for `new_request`, `result_reported`, `match_updated`, `result_disputed`, `match_cancelled`, `booking_confirmed`) are all blocked by RLS. Only `rpc_accept_match_request` and `rpc_confirm_match_result` succeed because they are `SECURITY DEFINER`.
   - **Recommended Fix:** Emit notifications inside `SECURITY DEFINER` RPCs or database triggers (`AFTER INSERT/UPDATE` on `requests`, `matches`, `messages`, `turf_bookings`) rather than permitting open client `INSERT` on `notifications` (which would enable notification spoofing).

9. **`SECURITY DEFINER` Functions Missing `SET search_path = public` and NULL `auth.uid()` Checks**
   - **Location:** `handle_new_user`, `rpc_accept_match_request`, `rpc_confirm_match_result`, `rpc_block_user`, `rpc_cancel_post` in [`phase2_schema.sql`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/phase2_schema.sql#L124) & [`01_phase2_atomic_rpcs_constraints_security.sql`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/migrations/01_phase2_atomic_rpcs_constraints_security.sql#L93-L422)
   - **Impact:** Missing `SET search_path = public` exposes `SECURITY DEFINER` functions to search-path object shadowing. Missing `IF auth.uid() IS NULL` guards cause confusing `NOT NULL` errors on unauthenticated calls. Additionally, `rpc_confirm_match_result` checks `result_status = 'pending_confirmation'` but not `status = 'active'`.

10. **Turf Bookings (`turfs` & `turf_bookings`) Not Wired to Supabase in `turfs.js`, Plus Cancel Policy Gap**
    - **Location:** [`turfs.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/services/turfs.js#L1-L309) & [`phase6_turf_bookings.sql`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/phase6_turf_bookings.sql#L61-L92)
    - **Impact:**
      - `turfs.js` reads/writes only `TURFS` hardcoded array and `localStorage`, never calling Supabase `turfs` or `rpc_book_turf`.
      - `turf_bookings` `UPDATE` RLS (`WITH CHECK (status = 'cancelled')`) allows cancelling already-started bookings or mutating immutable fields (`turf_id`, `price`, `code`, `booking_date`, `slot_hour`) during cancellation.
      - `rpc_book_turf` uses `CURRENT_DATE + 14` (UTC date) alongside `NOW() AT TIME ZONE 'Asia/Kolkata'` (IST), which can diverge by 1 day between 00:00–05:30 IST; also lacks a collision retry loop on `APX-XXXXX` code generation and the 10-upcoming-bookings cap.

11. **Sport List Drift Between `phase2_schema.sql`, `sports.js`, and Legacy `data.js`**
    - **Location:** [`phase2_schema.sql`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/phase2_schema.sql#L14-L21) vs [`sports.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/sports.js#L9-L64)
    - **Impact:** `profiles.sports_ratings` default JSONB in `phase2_schema.sql` still includes `"squash": 1000` instead of `"bowling": 1000` (commit `fcac052` replaced Squash with Bowling; Cricket was removed earlier and asserted absent in `test-customer-e2e.js` / `test-e2e-real-ui.js`). Note: please confirm whether the 6th sport should stay `bowling` or revert to `cricket` before altering any schema defaults.

---

### MEDIUM

12. **8 Redundant / Duplicate Prefix Indexes Across Phase 3, Phase 4 & Migration 01**
    - `idx_posts_sport_status_date` is a strict prefix of `idx_posts_sport_status_date_created`.
    - `idx_posts_user_id` is a strict prefix of `idx_posts_owner_active`.
    - `idx_requests_poster` is a strict prefix of `idx_requests_inbox_composite`.
    - `idx_requests_requester` is a strict prefix of `idx_requests_sent_composite`.
    - `idx_matches_p1` is a strict prefix of `idx_matches_player1_status`.
    - `idx_matches_p2` is a strict prefix of `idx_matches_player2_status`.
    - `idx_messages_match_created` is a strict prefix of `idx_messages_match_order`.
    - `idx_notifications_user_unread` is a strict prefix of `idx_notifications_user_order`.
    - **Impact:** Doubles write amplification and index maintenance overhead on high-churn tables. (Not dropped automatically; listed for approval.)

13. **Missing Indexes on Hot Queries & Foreign Keys**
    - `posts`: `getRecentPosts()` and `getOpenPostsCountBySport()` filter `(status = 'open', scheduled_date >= today)` without `sport`, so `idx_posts_sport_status_date_created` (leading column `sport`) cannot be used cleanly. **(Fixed in Migration 02: `idx_posts_open_recent`)**
    - `notifications`: `getUserNotifications()` filters by `user_id` and sorts `(created_at DESC, id DESC)` across both read and unread rows; `idx_notifications_user_order` has `is_read` in the middle, forcing a sort. **(Fixed in Migration 02: `idx_notifications_user_created`)**
    - `requests(post_id, status)`, `matches(scheduled_date, time_slot) WHERE status = 'active'`, `matches(post_id)`, `matches` result FK columns, `messages(sender_id)`, partial `messages` unread index, `blocked_users(blocked_user_id)`, `reports`, `rating_history`, `turfs`, and `turf_bookings` history/venue indexes were all missing. **(Fixed in Migration 02)**

14. **Data-Loading & Scalability Issues in Frontend Queries**
    - **Unbounded message fetch in `chat.js:244` (`getConversations()`):** Fetches **every message across all user matches** with no `.limit()` or server-side aggregation, and `getUnreadMessageCount()` calls `getConversations()` again.
    - **Navigation badge waterfall in `notifications-panel.js:60` (`refreshBadges()`):** Fires 4+ queries (`getUserNotifications(50)`, `getRequestsInbox()`, `getMatches('all')`, `getConversations()`) on every single hash route change.
    - **Full row scan for home sport counts in `posts.js:77` (`getOpenPostsCountBySport()`):** Transfers every open post row to count 6 integers client-side instead of a `GROUP BY` RPC.
    - **`home.js:372` (`loadRecentPostsRow()`):** Fetches full `getRequestsInbox()` (3-table join across all historical requests) just to badge up to 10 recent post cards.

15. **Missing `ON DELETE` Actions on Match Result FK Columns**
    - **Location:** [`phase4_schema.sql`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/phase4_schema.sql#L35-L38)
    - **Impact:** `reported_winner_id`, `reported_by_id`, and `confirmed_by_id` reference `profiles(id)` without `ON DELETE SET NULL`. Deleting a user in `auth.users` cascades to `profiles`, which then fails with a FK violation if that user ever reported or confirmed a match result.

16. **Elo Formula Rounding Edge Case (`rpc_confirm_match_result` vs `elo.js`)**
    - **Location:** [`01_phase2_atomic_rpcs_constraints_security.sql`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/migrations/01_phase2_atomic_rpcs_constraints_security.sql#L285) vs [`elo.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/services/elo.js#L42)
    - **Impact:** `elo.js` guarantees a minimum `±1` Elo change on decisive matches when `Math.round(k * (actual - expected)) === 0`, whereas the SQL RPC allows `0`.

---

### LOW

17. **Missing Safe `CHECK` Constraints & `updated_at` Triggers** *(Fixed in Migration 02)*
    - Added `age <= 120`, `completion_percentage BETWEEN 0 AND 100`, `length(trim(place)) >= 2`, `length(note) <= 140`, `player1_id != player2_id`, winner/reporter/confirmer participant checks, `reported_by_id != confirmed_by_id`, non-empty message `<= 5000` chars, `reporter_id != reported_user_id`, `rating_history` unique `(match_id, user_id)` & floor `>= 100`, `turfs` hours/rating bounds, `turf_bookings` positive price & `pay_at_venue` check, plus `updated_at` triggers on `posts`, `requests`, `matches`.

18. **Unused / Legacy Modules & Unscheduled Maintenance**
    - [`js/data.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/data.js), [`js/storage.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/storage.js), [`js/matching.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/js/matching.js) are legacy v1 files never imported by `app.js` or any test.
    - [`sw.js`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sw.js#L24) still precaches unused `./assets/sports/squash.gif`.
    - `expire_outdated_posts()` (`phase3_schema.sql`) is never invoked by `pg_cron` or a scheduled edge function.
    - `turfs` table has no SQL seed script matching the 8 venues in `js/services/turfs.js`.

---

## 4. Safe Fixes Applied (in `02_db_audit_safe_fixes.sql`)

Created [`apex-pwa/sql/migrations/02_db_audit_safe_fixes.sql`](file:///c:/Users/Hariram/Downloads/apex-main/apex-main/apex-pwa/sql/migrations/02_db_audit_safe_fixes.sql) containing strictly non-destructive, idempotent fixes:
- **16 missing indexes** (`CREATE INDEX IF NOT EXISTS ...`) covering home open posts, pending requests, match active slots & FKs, unread messages, notification feed sorting, `blocked_users` reverse lookup, `reports`, `rating_history`, `turfs`, and `turf_bookings`.
- **14 safe `CHECK` / `UNIQUE` constraints** (`NOT VALID` for safe rollout on existing tables) enforcing domain bounds already validated in the app (`age <= 120`, distinct match players, valid winner/reporter/confirmer, message length, no self-report, Elo floor `>= 100`, valid turf hours/rating, positive booking price, `pay_at_venue`).
- **3 `updated_at` `BEFORE UPDATE` triggers** (`posts`, `requests`, `matches`).

---

## 5. Risky / Breaking Changes (Awaiting User Approval — NOT Applied)

| # | Proposed Change | Why Risky / Impact |
|---|---|---|
| R1 | Enable RLS & add policies on `blocked_users`, `reports`, `rating_history` | Any external service/admin tool querying these tables with the `anon` key instead of `service_role` will be blocked once RLS is enabled. |
| R2 | Drop 8 redundant prefix indexes (`idx_posts_sport_status_date`, `idx_posts_user_id`, `idx_requests_poster`, `idx_requests_requester`, `idx_matches_p1`, `idx_matches_p2`, `idx_messages_match_created`, `idx_notifications_user_unread`) | Irreversible index drop (must be rebuilt if anything expects those exact index names); wait to confirm no external scripts reference them. |
| R3 | Add `profiles.is_deleted BOOLEAN DEFAULT FALSE` & `matches.cancelled_by_id UUID REFERENCES profiles(id) ON DELETE SET NULL`, plus `ON DELETE SET NULL` on `reported_winner_id`, `reported_by_id`, `confirmed_by_id` | Alters live table columns & recreates foreign-key constraints on `matches`. |
| R4 | Expand `notifications.type` `CHECK` constraint to include `'match_updated'`, `'result_disputed'`, `'match_cancelled'`, `'booking_confirmed'` and move notification creation into DB triggers / RPCs | Replaces an existing table constraint and changes client vs server notification ownership. |
| R5 | Restrict `matches` `UPDATE` RLS + add `rpc_report_match_result`, `rpc_dispute_match_result`, `rpc_agree_match_plan`, `rpc_unmatch`, `rpc_cancel_turf_booking`, `rpc_save_profile_experience` | Changes client mutation paths; existing fallback direct `.update()` calls in `matches.js` / `safety.js` / `auth.js` must be updated in lockstep. |
| R6 | Fix `SECURITY DEFINER` `SET search_path = public` + `auth.uid()` checks + `rpc_book_turf` IST date check (`(NOW() AT TIME ZONE 'Asia/Kolkata')::date`) | Modifies production RPC definitions. |
| R7 | Update `profiles.sports_ratings` default JSONB key `"squash"` → `"bowling"` (or confirm `"cricket"` vs `"bowling"`) and backfill existing rows | Needs confirmation on final 6th sport (`bowling` vs `cricket`) and whether existing profiles should be migrated. |
| R8 | Update `posts.js`, `matches.js`, `chat.js`, `turfs.js` to query `public_open_posts` / `public_profiles` / `turfs` / `turf_bookings` directly from Supabase instead of `localStorage`-first guards | Alters production data-fetching paths; should be tested against live Supabase credentials. |
