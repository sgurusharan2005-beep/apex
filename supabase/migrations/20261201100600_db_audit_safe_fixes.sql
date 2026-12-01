-- ============================================================================
-- APEX Migration 02: Safe Database Fixes (Missing Indexes & Obvious Constraints)
-- Derived from DB_ANALYSIS.md (Task 1)
--
-- Scope: Strictly additive, non-breaking changes:
--   1. Missing performance & foreign-key indexes (IF NOT EXISTS)
--   2. Safe data-integrity CHECK / UNIQUE constraints (using NOT VALID where
--      existing rows could exist, or safe bounds matching app validation)
--   3. Automatic updated_at maintenance triggers on posts, requests, matches
--
-- Excluded (listed in DB_ANALYSIS.md for user approval):
--   - Dropping duplicate/redundant indexes
--   - Altering RLS policies or enabling RLS on unguarded tables
--   - Modifying RPC signatures, trigger guards, or table columns
--   - Expanding notifications.type CHECK constraint
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. MISSING INDEXES
-- ----------------------------------------------------------------------------

-- Home "Recent Open Posts" & Sport Open Counts (queries filter status='open' & scheduled_date >= today without sport)
CREATE INDEX IF NOT EXISTS idx_posts_open_recent
  ON public.posts (scheduled_date, created_at DESC, id DESC)
  WHERE status = 'open';

-- Pending request lookups & bulk decline on post accept/cancel
CREATE INDEX IF NOT EXISTS idx_requests_post_status
  ON public.requests (post_id, status);

-- Match double-booking check inside rpc_accept_match_request
CREATE INDEX IF NOT EXISTS idx_matches_active_slot
  ON public.matches (scheduled_date, time_slot)
  WHERE status = 'active';

-- Match post_id & participant secondary FK lookups
CREATE INDEX IF NOT EXISTS idx_matches_post_id
  ON public.matches (post_id)
  WHERE post_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_matches_reported_winner
  ON public.matches (reported_winner_id)
  WHERE reported_winner_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_matches_reported_by
  ON public.matches (reported_by_id)
  WHERE reported_by_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_matches_confirmed_by
  ON public.matches (confirmed_by_id)
  WHERE confirmed_by_id IS NOT NULL;

-- Messages: sender FK lookup & partial unread count index
CREATE INDEX IF NOT EXISTS idx_messages_sender_id
  ON public.messages (sender_id);

CREATE INDEX IF NOT EXISTS idx_messages_match_unread
  ON public.messages (match_id, sender_id)
  WHERE is_read = false;

-- Notifications: getUserNotifications filters by user_id ordered by (created_at DESC, id DESC) regardless of is_read
CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON public.notifications (user_id, created_at DESC, id DESC);

-- Blocked users: reverse lookup / cascade delete index
CREATE INDEX IF NOT EXISTS idx_blocked_users_blocked_id
  ON public.blocked_users (blocked_user_id);

-- Reports: moderation & reporter lookup indexes
CREATE INDEX IF NOT EXISTS idx_reports_reported_user
  ON public.reports (reported_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reports_reporter
  ON public.reports (reporter_id, created_at DESC);

-- Rating history: player progression & match audit lookups
CREATE INDEX IF NOT EXISTS idx_rating_history_user_sport
  ON public.rating_history (user_id, sport, recorded_at DESC);

CREATE INDEX IF NOT EXISTS idx_rating_history_match
  ON public.rating_history (match_id);

-- Turfs: sport array containment & active area filtering
CREATE INDEX IF NOT EXISTS idx_turfs_sports_gin
  ON public.turfs USING GIN (sports);

CREATE INDEX IF NOT EXISTS idx_turfs_active_area
  ON public.turfs (is_active, area);

-- Turf bookings: user booking history & partner venue schedule lookups (all statuses)
CREATE INDEX IF NOT EXISTS idx_turf_bookings_user_date
  ON public.turf_bookings (user_id, booking_date DESC, slot_hour DESC);

CREATE INDEX IF NOT EXISTS idx_turf_bookings_turf_date
  ON public.turf_bookings (turf_id, booking_date, slot_hour);

-- ----------------------------------------------------------------------------
-- 2. SAFE DATA INTEGRITY CONSTRAINTS (NOT VALID avoids locking/failing legacy rows)
-- ----------------------------------------------------------------------------

-- Profiles: upper age bound (matches auth.js MAX_AGE = 120) & valid completion %
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_max_age') THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT chk_profiles_max_age CHECK (age IS NULL OR age <= 120) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_completion_range') THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT chk_profiles_completion_range CHECK (completion_percentage BETWEEN 0 AND 100) NOT VALID;
  END IF;
END $$;

-- Posts: non-empty place & note length cap (140 chars matching post-game.js)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_posts_place_len') THEN
    ALTER TABLE public.posts
      ADD CONSTRAINT chk_posts_place_len CHECK (length(trim(place)) >= 2) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_posts_note_len') THEN
    ALTER TABLE public.posts
      ADD CONSTRAINT chk_posts_note_len CHECK (note IS NULL OR length(note) <= 140) NOT VALID;
  END IF;
END $$;

-- Matches: distinct players, valid participant references for winner/reporter/confirmer
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_matches_distinct_players') THEN
    ALTER TABLE public.matches
      ADD CONSTRAINT chk_matches_distinct_players CHECK (player1_id != player2_id) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_matches_winner_participant') THEN
    ALTER TABLE public.matches
      ADD CONSTRAINT chk_matches_winner_participant CHECK (
        reported_winner_id IS NULL OR reported_winner_id IN (player1_id, player2_id)
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_matches_reporter_participant') THEN
    ALTER TABLE public.matches
      ADD CONSTRAINT chk_matches_reporter_participant CHECK (
        reported_by_id IS NULL OR reported_by_id IN (player1_id, player2_id)
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_matches_confirmer_participant') THEN
    ALTER TABLE public.matches
      ADD CONSTRAINT chk_matches_confirmer_participant CHECK (
        confirmed_by_id IS NULL OR confirmed_by_id IN (player1_id, player2_id)
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_matches_distinct_confirmer') THEN
    ALTER TABLE public.matches
      ADD CONSTRAINT chk_matches_distinct_confirmer CHECK (
        reported_by_id IS NULL OR confirmed_by_id IS NULL OR reported_by_id != confirmed_by_id
      ) NOT VALID;
  END IF;
END $$;

-- Messages: non-empty trimmed content & 5000 char ceiling (matching chat.js)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_messages_content_valid') THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT chk_messages_content_valid CHECK (
        length(trim(content)) > 0 AND length(content) <= 5000
      ) NOT VALID;
  END IF;
END $$;

-- Reports: cannot report yourself
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_reports_no_self_report') THEN
    ALTER TABLE public.reports
      ADD CONSTRAINT chk_reports_no_self_report CHECK (reporter_id != reported_user_id) NOT VALID;
  END IF;
END $$;

-- Rating history: unique entry per (match, player) & minimum Elo floor 100
CREATE UNIQUE INDEX IF NOT EXISTS uq_rating_history_match_user
  ON public.rating_history (match_id, user_id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_rating_history_floor') THEN
    ALTER TABLE public.rating_history
      ADD CONSTRAINT chk_rating_history_floor CHECK (rating_before >= 100 AND rating_after >= 100) NOT VALID;
  END IF;
END $$;

-- Turfs & Turf Bookings: valid opening hours, rating bounds, positive price, pay_at_venue payment mode
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_turfs_hours_valid') THEN
    ALTER TABLE public.turfs
      ADD CONSTRAINT chk_turfs_hours_valid CHECK (open_hour >= 0 AND open_hour < close_hour AND close_hour <= 24) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_turfs_rating_range') THEN
    ALTER TABLE public.turfs
      ADD CONSTRAINT chk_turfs_rating_range CHECK (rating IS NULL OR (rating >= 0 AND rating <= 5)) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_turf_bookings_price_positive') THEN
    ALTER TABLE public.turf_bookings
      ADD CONSTRAINT chk_turf_bookings_price_positive CHECK (price > 0) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_turf_bookings_payment_mode') THEN
    ALTER TABLE public.turf_bookings
      ADD CONSTRAINT chk_turf_bookings_payment_mode CHECK (payment IN ('pay_at_venue')) NOT VALID;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. AUTOMATIC updated_at TRIGGERS FOR MUTABLE TABLES
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_posts_set_updated_at ON public.posts;
CREATE TRIGGER trg_posts_set_updated_at
  BEFORE UPDATE ON public.posts
  FOR EACH ROW EXECUTE FUNCTION public.trg_set_updated_at();

DROP TRIGGER IF EXISTS trg_requests_set_updated_at ON public.requests;
CREATE TRIGGER trg_requests_set_updated_at
  BEFORE UPDATE ON public.requests
  FOR EACH ROW EXECUTE FUNCTION public.trg_set_updated_at();

DROP TRIGGER IF EXISTS trg_matches_set_updated_at ON public.matches;
CREATE TRIGGER trg_matches_set_updated_at
  BEFORE UPDATE ON public.matches
  FOR EACH ROW EXECUTE FUNCTION public.trg_set_updated_at();
