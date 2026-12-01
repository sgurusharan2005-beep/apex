-- ============================================================================
-- APEX Phase 3: Posts, Discovery and Realtime Schema
-- Run this script in the Supabase SQL Editor
-- ============================================================================

-- 1. Create posts table
CREATE TABLE IF NOT EXISTS public.posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sport TEXT NOT NULL,
  skill_level TEXT NOT NULL CHECK (skill_level IN ('beginner', 'intermediate', 'advanced')),
  place TEXT NOT NULL,
  scheduled_date DATE NOT NULL,
  time_slot TEXT NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'matched', 'expired', 'cancelled')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Indexes for discovery & querying
CREATE INDEX IF NOT EXISTS idx_posts_sport_status_date
ON public.posts (sport, status, scheduled_date, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_posts_user_id
ON public.posts (user_id);

-- 3. Enable Row Level Security (RLS)
ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY;

-- RLS Policy: Anyone (including guests) can view open posts, plus users can see their own
DROP POLICY IF EXISTS "Anyone can view open posts" ON public.posts;
CREATE POLICY "Anyone can view open posts"
ON public.posts FOR SELECT
TO anon, authenticated
USING (status = 'open' OR auth.uid() = user_id);

-- RLS Policy: Authenticated users can insert their own posts
DROP POLICY IF EXISTS "Users can insert own posts" ON public.posts;
CREATE POLICY "Users can insert own posts"
ON public.posts FOR INSERT
TO authenticated
WITH CHECK (auth.uid() = user_id);

-- RLS Policy: Only owners can update their posts (e.g. edit or cancel)
DROP POLICY IF EXISTS "Users can update own posts" ON public.posts;
CREATE POLICY "Users can update own posts"
ON public.posts FOR UPDATE
TO authenticated
USING (auth.uid() = user_id);

-- RLS Policy: Only owners can delete their posts
DROP POLICY IF EXISTS "Users can delete own posts" ON public.posts;
CREATE POLICY "Users can delete own posts"
ON public.posts FOR DELETE
TO authenticated
USING (auth.uid() = user_id);

-- 4. Safe Public View for Discovery
-- Joins with public_profiles to include safe poster info (zero phone numbers or emails)
CREATE OR REPLACE VIEW public.public_open_posts AS
SELECT
  p.id,
  p.user_id,
  p.sport,
  p.skill_level,
  p.place,
  p.scheduled_date,
  p.time_slot,
  p.note,
  p.status,
  p.created_at,
  prof.full_name AS poster_name,
  prof.photo_url AS poster_photo,
  COALESCE((prof.sports_ratings->>p.sport)::integer, 1000) AS poster_sport_rating
FROM public.posts p
JOIN public.profiles prof ON p.user_id = prof.id
WHERE p.status = 'open' AND p.scheduled_date >= CURRENT_DATE;

GRANT SELECT ON public.public_open_posts TO anon, authenticated;

-- 5. Auto-expiration function for outdated posts
CREATE OR REPLACE FUNCTION public.expire_outdated_posts()
RETURNS INTEGER AS $$
DECLARE
  v_count INTEGER;
BEGIN
  UPDATE public.posts
  SET status = 'expired', updated_at = NOW()
  WHERE status = 'open' AND scheduled_date < CURRENT_DATE;
  
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$ LANGUAGE plpgsql;

-- 6. Add the posts table to the Supabase Realtime publication (if present)
-- Guarded so it is re-runnable and works on any Postgres. The APEX backend
-- does not use this publication (it streams changes via 010_realtime_notify);
-- it only matters if Supabase Realtime is used directly.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'posts') THEN
      EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.posts';
    END IF;
  END IF;
END $$;
