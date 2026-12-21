/** Weekly leaderboard and weekend tournament data. */
import { getSupabase } from '../db.js';
import { getCurrentUser, getLocalProfileById } from '../auth.js';
import { assertCanPlay } from './account.js';
import { featureCheck, isCloud, run, readList, writeValue } from './optional-feature.js';
import { standings, weekRange, weekendRange, dayKey } from '../competition-core.js';

const ENTRIES_KEY = 'apex_local_tournament_entries';

export const competeAvailable = featureCheck((sb) => sb.from('tournament_entries').select('user_id').limit(1));

function named(rows, matches) {
  return rows.map((r) => {
    const profile = getLocalProfileById(r.userId);
    const match = matches.find((m) => m.player1_id === r.userId || m.player2_id === r.userId);
    const fallback = match ? (match.player1_id === r.userId ? match.player1_name : match.player2_name) : null;
    return { ...r, name: profile?.full_name || fallback || 'Player' };
  });
}

const fromRow = (r) => ({ userId: r.user_id, name: r.full_name || 'Player', points: r.points, wins: r.wins, played: r.played });

export async function getWeeklyBoard(sport) {
  if (isCloud()) return (await run(getSupabase().rpc('rpc_weekly_leaderboard', { p_sport: sport }))).map(fromRow);
  const matches = readList('apex_local_matches');
  return named(standings(matches, { sport, ...weekRange() }), matches);
}

export async function getTournament(sport) {
  const range = weekendRange();
  const me = (await getCurrentUser())?.id;
  let rows;
  if (isCloud()) {
    rows = (await run(getSupabase().rpc('rpc_weekend_standings', { p_sport: sport }))).map(fromRow);
  } else {
    const matches = readList('apex_local_matches');
    const entrants = readList(ENTRIES_KEY)
      .filter((e) => e.sport === sport && e.weekend === dayKey(range.from))
      .map((e) => e.userId);
    rows = named(standings(matches, { sport, ...range, entrants }), matches);
  }
  return { ...range, rows, joined: rows.some((r) => r.userId === me) };
}

export async function setTournamentEntry(sport, joining) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Sign in first.');
  if (joining) await assertCanPlay('join a tournament');
  if (isCloud()) {
    await run(getSupabase().rpc('rpc_set_tournament_entry', { p_sport: sport, p_joining: joining }));
    return;
  }
  const weekend = dayKey(weekendRange().from);
  const others = readList(ENTRIES_KEY).filter((e) => !(e.userId === user.id && e.sport === sport && e.weekend === weekend));
  writeValue(ENTRIES_KEY, joining ? [...others, { userId: user.id, sport, weekend }] : others);
}
