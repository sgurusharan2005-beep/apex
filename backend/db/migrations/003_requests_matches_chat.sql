-- ============================================================================
-- APEX Phase 4: Match Flow, Realtime Chat, Elo Rating & Notifications Schema
-- Run this script in the Supabase SQL Editor
-- ============================================================================

-- 1. Create requests table
CREATE TABLE IF NOT EXISTS public.requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  requester_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  poster_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sport TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(post_id, requester_id)
);

CREATE INDEX IF NOT EXISTS idx_requests_poster ON public.requests(poster_id, status);
CREATE INDEX IF NOT EXISTS idx_requests_requester ON public.requests(requester_id, status);

-- 2. Create matches table
CREATE TABLE IF NOT EXISTS public.matches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID REFERENCES public.posts(id) ON DELETE SET NULL,
  player1_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  player2_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sport TEXT NOT NULL,
  venue TEXT NOT NULL DEFAULT 'TBD',
  scheduled_date DATE,
  time_slot TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  
  -- Result confirmation flow
  reported_winner_id UUID REFERENCES public.profiles(id),
  reported_by_id UUID REFERENCES public.profiles(id),
  result_status TEXT NOT NULL DEFAULT 'none' CHECK (result_status IN ('none', 'pending_confirmation', 'confirmed', 'disputed')),
  confirmed_by_id UUID REFERENCES public.profiles(id),
  
  -- Elo tracking
  player1_rating_before INTEGER,
  player1_rating_after INTEGER,
  player2_rating_before INTEGER,
  player2_rating_after INTEGER,
  rating_delta INTEGER DEFAULT 0,
  
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_matches_p1 ON public.matches(player1_id, status);
CREATE INDEX IF NOT EXISTS idx_matches_p2 ON public.matches(player2_id, status);

-- 3. Create messages table for 1v1 match chat
CREATE TABLE IF NOT EXISTS public.messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id UUID NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
  sender_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  is_read BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_messages_match_created ON public.messages(match_id, created_at ASC);

-- 4. Create notifications table
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('new_request', 'request_accepted', 'request_declined', 'new_message', 'result_reported', 'result_confirmed')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  data JSONB DEFAULT '{}'::jsonb,
  is_read BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON public.notifications(user_id, is_read, created_at DESC);

-- 5. Enable Row Level Security (RLS)
ALTER TABLE public.requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

-- RLS for requests
DROP POLICY IF EXISTS "Participants can view requests" ON public.requests;
CREATE POLICY "Participants can view requests"
ON public.requests FOR SELECT
TO authenticated
USING (auth.uid() = requester_id OR auth.uid() = poster_id);

DROP POLICY IF EXISTS "Users can create requests" ON public.requests;
CREATE POLICY "Users can create requests"
ON public.requests FOR INSERT
TO authenticated
WITH CHECK (auth.uid() = requester_id);

DROP POLICY IF EXISTS "Participants can update requests" ON public.requests;
CREATE POLICY "Participants can update requests"
ON public.requests FOR UPDATE
TO authenticated
USING (auth.uid() = requester_id OR auth.uid() = poster_id);

-- RLS for matches
DROP POLICY IF EXISTS "Participants can view matches" ON public.matches;
CREATE POLICY "Participants can view matches"
ON public.matches FOR SELECT
TO authenticated
USING (auth.uid() = player1_id OR auth.uid() = player2_id);

DROP POLICY IF EXISTS "Participants can update matches" ON public.matches;
CREATE POLICY "Participants can update matches"
ON public.matches FOR UPDATE
TO authenticated
USING (auth.uid() = player1_id OR auth.uid() = player2_id);

-- RLS for messages
DROP POLICY IF EXISTS "Match players can view messages" ON public.messages;
CREATE POLICY "Match players can view messages"
ON public.messages FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM public.matches m
    WHERE m.id = match_id AND (m.player1_id = auth.uid() OR m.player2_id = auth.uid())
  )
);

DROP POLICY IF EXISTS "Match players can insert messages" ON public.messages;
CREATE POLICY "Match players can insert messages"
ON public.messages FOR INSERT
TO authenticated
WITH CHECK (
  auth.uid() = sender_id AND
  EXISTS (
    SELECT 1 FROM public.matches m
    WHERE m.id = match_id AND (m.player1_id = auth.uid() OR m.player2_id = auth.uid())
  )
);

DROP POLICY IF EXISTS "Match players can update messages" ON public.messages;
CREATE POLICY "Match players can update messages"
ON public.messages FOR UPDATE
TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM public.matches m
    WHERE m.id = match_id AND (m.player1_id = auth.uid() OR m.player2_id = auth.uid())
  )
);

-- RLS for notifications
DROP POLICY IF EXISTS "Users can view own notifications" ON public.notifications;
CREATE POLICY "Users can view own notifications"
ON public.notifications FOR SELECT
TO authenticated
USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own notifications" ON public.notifications;
CREATE POLICY "Users can update own notifications"
ON public.notifications FOR UPDATE
TO authenticated
USING (auth.uid() = user_id);

-- 6. Add all to the Supabase Realtime publication (if present)
-- Guarded so it is re-runnable and works on any Postgres. The APEX backend
-- does not use this publication (it streams changes via 010_realtime_notify);
-- it only matters if Supabase Realtime is used directly.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'requests') THEN
      EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.requests';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'matches') THEN
      EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.matches';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'messages') THEN
      EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.messages';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'notifications') THEN
      EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications';
    END IF;
  END IF;
END $$;
