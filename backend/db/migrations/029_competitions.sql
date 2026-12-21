-- 029: Weekly leaderboard and weekend tournament. Weeks are Monday-Sunday, India time.
-- Matches js/competition-core.js: win 3, loss 1, a pair counts once a day.
CREATE TABLE IF NOT EXISTS public.tournament_entries (
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sport TEXT NOT NULL,
  weekend DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, sport, weekend)
);
ALTER TABLE public.tournament_entries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Read tournament entries" ON public.tournament_entries;
CREATE POLICY "Read tournament entries" ON public.tournament_entries FOR SELECT TO authenticated USING (true);
-- Writes go through rpc_set_tournament_entry only.

CREATE OR REPLACE FUNCTION public.apex_week_start() RETURNS DATE
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$ SELECT date_trunc('week', NOW() AT TIME ZONE 'Asia/Kolkata')::date $$;

CREATE OR REPLACE FUNCTION public.apex_standings(p_sport TEXT, p_from DATE, p_to DATE, p_entrants UUID[])
RETURNS TABLE (user_id UUID, full_name TEXT, points INT, wins INT, played INT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH counted AS (
    SELECT DISTINCT ON (LEAST(m.player1_id, m.player2_id), GREATEST(m.player1_id, m.player2_id),
                        (m.completed_at AT TIME ZONE 'Asia/Kolkata')::date)
           m.player1_id, m.player2_id, m.reported_winner_id
    FROM matches m
    WHERE m.sport = p_sport AND m.status = 'completed' AND m.result_status = 'confirmed'
      AND m.reported_winner_id IS NOT NULL
      AND (m.completed_at AT TIME ZONE 'Asia/Kolkata')::date >= p_from
      AND (m.completed_at AT TIME ZONE 'Asia/Kolkata')::date < p_to
      AND (p_entrants IS NULL OR (m.player1_id = ANY(p_entrants) AND m.player2_id = ANY(p_entrants)))
    ORDER BY LEAST(m.player1_id, m.player2_id), GREATEST(m.player1_id, m.player2_id),
             (m.completed_at AT TIME ZONE 'Asia/Kolkata')::date, m.completed_at
  ), sides AS (
    SELECT u.id, (c.reported_winner_id = u.id) AS won
    FROM counted c CROSS JOIN LATERAL (VALUES (c.player1_id), (c.player2_id)) u(id)
    UNION ALL
    SELECT e, NULL FROM unnest(COALESCE(p_entrants, '{}'::uuid[])) e
  )
  SELECT s.id, p.full_name,
         COALESCE(SUM(CASE WHEN s.won THEN 3 WHEN NOT s.won THEN 1 ELSE 0 END), 0)::int,
         (COUNT(*) FILTER (WHERE s.won))::int,
         COUNT(s.won)::int
  FROM sides s LEFT JOIN public_profiles p ON p.id = s.id
  GROUP BY s.id, p.full_name
  ORDER BY 3 DESC, 4 DESC, 1
  LIMIT 100
$$;
REVOKE ALL ON FUNCTION public.apex_standings(TEXT, DATE, DATE, UUID[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.rpc_weekly_leaderboard(p_sport TEXT)
RETURNS TABLE (user_id UUID, full_name TEXT, points INT, wins INT, played INT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT * FROM apex_standings(p_sport, apex_week_start(), apex_week_start() + 7, NULL)
$$;

CREATE OR REPLACE FUNCTION public.rpc_weekend_standings(p_sport TEXT)
RETURNS TABLE (user_id UUID, full_name TEXT, points INT, wins INT, played INT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT * FROM apex_standings(p_sport, apex_week_start() + 5, apex_week_start() + 7,
    ARRAY(SELECT e.user_id FROM tournament_entries e WHERE e.sport = p_sport AND e.weekend = apex_week_start() + 5))
$$;

CREATE OR REPLACE FUNCTION public.rpc_set_tournament_entry(p_sport TEXT, p_joining BOOLEAN)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in first.'; END IF;
  IF p_joining THEN
    IF EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND account_status <> 'active') THEN
      RAISE EXCEPTION 'Your account is restricted. Contact APEX support.';
    END IF;
    INSERT INTO tournament_entries (user_id, sport, weekend)
    VALUES (auth.uid(), p_sport, apex_week_start() + 5) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM tournament_entries WHERE user_id = auth.uid() AND sport = p_sport AND weekend = apex_week_start() + 5;
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.rpc_weekly_leaderboard(TEXT), public.rpc_weekend_standings(TEXT), public.rpc_set_tournament_entry(TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_weekly_leaderboard(TEXT), public.rpc_weekend_standings(TEXT), public.rpc_set_tournament_entry(TEXT, BOOLEAN) TO authenticated;
