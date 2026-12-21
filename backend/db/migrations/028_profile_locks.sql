-- 028: Lock name, age and chosen sports once a player has finished setup.
-- Matches js/profile-locks.js. Admin and server-side functions are not affected:
-- they run as the function owner, not as the signed-in player.
CREATE OR REPLACE FUNCTION public.protect_locked_preferences()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
BEGIN
  IF current_user <> 'authenticated' THEN
    RETURN NEW;
  END IF;
  IF OLD.full_name IS NULL OR OLD.age IS NULL
     OR COALESCE(jsonb_array_length(OLD.sports_experience), 0) = 0 THEN
    RETURN NEW;
  END IF;
  IF NEW.full_name IS DISTINCT FROM OLD.full_name THEN
    RAISE EXCEPTION 'Your name is locked after setup.';
  END IF;
  IF NEW.age IS DISTINCT FROM OLD.age THEN
    RAISE EXCEPTION 'Your age is locked after setup.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(OLD.sports_experience) o
    WHERE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(NEW.sports_experience, '[]'::jsonb)) n
      WHERE n->>'sport' = o->>'sport'
    )
  ) THEN
    RAISE EXCEPTION 'You cannot remove a sport after setup.';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_protect_locked_preferences ON public.profiles;
CREATE TRIGGER trg_protect_locked_preferences BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_locked_preferences();
