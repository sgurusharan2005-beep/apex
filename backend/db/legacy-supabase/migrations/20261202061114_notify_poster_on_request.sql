-- Pulled from the live database (applied 2026-12-02) so the repo matches it.
CREATE OR REPLACE FUNCTION public.trg_requests_notify_poster()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT;
BEGIN
  IF NEW.status <> 'pending' OR NEW.poster_id = NEW.requester_id THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(NULLIF(full_name, ''), 'A player') INTO v_name
  FROM public.profiles WHERE id = NEW.requester_id;

  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (
    NEW.poster_id,
    'new_request',
    'New Match Request!',
    COALESCE(v_name, 'A player') || ' wants to play 1v1 ' || COALESCE(NEW.sport, '') || '!',
    jsonb_build_object('request_id', NEW.id, 'post_id', NEW.post_id, 'requester_id', NEW.requester_id)
  );
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_requests_notify_poster() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_requests_notify_poster ON public.requests;
CREATE TRIGGER trg_requests_notify_poster
AFTER INSERT ON public.requests
FOR EACH ROW EXECUTE FUNCTION public.trg_requests_notify_poster();
