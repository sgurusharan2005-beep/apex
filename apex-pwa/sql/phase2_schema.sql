-- ============================================================================
-- APEX Phase 2: Profiles, Safe Views, and Storage Schema
-- Run this script in the Supabase SQL Editor
-- ============================================================================

-- 1. Create profiles table
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  phone TEXT,
  full_name TEXT,
  age INTEGER,
  photo_url TEXT,
  sports_experience JSONB DEFAULT '[]'::jsonb,
  sports_ratings JSONB DEFAULT '{
    "badminton": 1000,
    "tennis": 1000,
    "pickleball": 1000,
    "cricket": 1000,
    "tabletennis": 1000,
    "snooker": 1000
  }'::jsonb,
  completion_percentage INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Function to compute profile completion percentage (4 steps, 25% each)
CREATE OR REPLACE FUNCTION public.calculate_profile_completion(
  p_name TEXT,
  p_age INTEGER,
  p_exp JSONB,
  p_photo TEXT
) RETURNS INTEGER AS $$
DECLARE
  v_percent INTEGER := 0;
BEGIN
  -- Step 1: NAME (2 to 40 characters) -> +25%
  IF p_name IS NOT NULL AND length(trim(p_name)) >= 2 AND length(trim(p_name)) <= 40 THEN
    v_percent := v_percent + 25;
  END IF;

  -- Step 2: AGE (>= 18) -> +25%
  IF p_age IS NOT NULL AND p_age >= 18 THEN
    v_percent := v_percent + 25;
  END IF;

  -- Step 3: EXPERIENCE (at least 1 sport selected) -> +25%
  IF p_exp IS NOT NULL AND jsonb_array_length(p_exp) > 0 THEN
    v_percent := v_percent + 25;
  END IF;

  -- Step 4: PHOTO (uploaded photo URL) -> +25%
  IF p_photo IS NOT NULL AND length(trim(p_photo)) > 0 THEN
    v_percent := v_percent + 25;
  END IF;

  RETURN v_percent;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- 3. Trigger to auto-update completion_percentage and updated_at on save
CREATE OR REPLACE FUNCTION public.trg_profiles_update_completion()
RETURNS TRIGGER AS $$
BEGIN
  NEW.completion_percentage := public.calculate_profile_completion(
    NEW.full_name,
    NEW.age,
    NEW.sports_experience,
    NEW.photo_url
  );
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_profiles_before_write ON public.profiles;
CREATE TRIGGER trg_profiles_before_write
BEFORE INSERT OR UPDATE ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.trg_profiles_update_completion();

-- 4. Enable Row Level Security (RLS)
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- RLS Policy: Users can only view their own private profile record
DROP POLICY IF EXISTS "Users can view own profile" ON public.profiles;
CREATE POLICY "Users can view own profile"
ON public.profiles FOR SELECT
TO authenticated
USING (auth.uid() = id);

-- RLS Policy: Users can insert their own profile
DROP POLICY IF EXISTS "Users can insert own profile" ON public.profiles;
CREATE POLICY "Users can insert own profile"
ON public.profiles FOR INSERT
TO authenticated
WITH CHECK (auth.uid() = id);

-- RLS Policy: Users can update their own profile
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile"
ON public.profiles FOR UPDATE
TO authenticated
USING (auth.uid() = id);

-- 5. Safe Public View for Opponents & Guests (Zero private phones or emails exposed)
CREATE OR REPLACE VIEW public.public_profiles AS
SELECT
  id,
  full_name,
  CASE 
    WHEN photo_url IS NOT NULL AND photo_url != '' THEN photo_url
    ELSE NULL
  END AS photo_url,
  sports_ratings,
  sports_experience,
  created_at
FROM public.profiles;

-- Grant select on public view to anon and authenticated users
GRANT SELECT ON public.public_profiles TO anon, authenticated;

-- 6. Trigger to automatically create a profile row upon Supabase Auth sign-up
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.profiles (id, phone)
  VALUES (NEW.id, NEW.phone)
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
AFTER INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION public.handle_new_user();

-- 7. Supabase Storage Bucket for Profile Avatars
INSERT INTO storage.buckets (id, name, public)
VALUES ('avatars', 'avatars', true)
ON CONFLICT (id) DO NOTHING;

-- Storage RLS: Public reading allowed for all avatar images
DROP POLICY IF EXISTS "Public avatar access" ON storage.objects;
CREATE POLICY "Public avatar access"
ON storage.objects FOR SELECT
TO public
USING (bucket_id = 'avatars');

-- Storage RLS: Only authenticated owners can upload to their own user folder
DROP POLICY IF EXISTS "Owner upload avatar" ON storage.objects;
CREATE POLICY "Owner upload avatar"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'avatars' AND
  (storage.foldername(name))[1] = auth.uid()::text
);

-- Storage RLS: Only authenticated owners can update or delete their avatars
DROP POLICY IF EXISTS "Owner manage avatar" ON storage.objects;
CREATE POLICY "Owner manage avatar"
ON storage.objects FOR UPDATE
TO authenticated
USING (
  bucket_id = 'avatars' AND
  (storage.foldername(name))[1] = auth.uid()::text
);
