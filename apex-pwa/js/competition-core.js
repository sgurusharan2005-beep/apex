/** Weekly leaderboard and weekend tournament rules (pure logic, no imports). */
export const WIN_POINTS = 3;
export const PLAY_POINTS = 1;

const midnight = (d, addDays = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + addDays);

/** Monday 00:00 up to the next Monday. */
export function weekRange(now = new Date()) {
  const from = midnight(now, -((now.getDay() + 6) % 7));
  return { from, to: midnight(from, 7) };
}

/** The weekend of the current week: Saturday 00:00 up to Monday 00:00. */
export function weekendRange(now = new Date()) {
  const week = weekRange(now);
  return { from: midnight(week.from, 5), to: week.to };
}

/** YYYY-MM-DD in local time. */
export const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * Ranked rows from confirmed matches. The same two players count once a day,
 * so rematches can't be used to farm points. With `entrants`, only games
 * between two entrants count.
 */
export function standings(matches, { sport, from, to, entrants = null }) {
  const rows = new Map();
  const row = (userId) => {
    if (!rows.has(userId)) rows.set(userId, { userId, points: 0, wins: 0, played: 0 });
    return rows.get(userId);
  };
  entrants?.forEach(row);

  const counted = new Set();
  matches
    .filter((m) => m.sport === sport && m.status === 'completed' && m.result_status === 'confirmed' && m.reported_winner_id)
    .map((m) => ({ ...m, at: new Date(m.completed_at) }))
    .filter((m) => m.at >= from && m.at < to)
    .filter((m) => !entrants || (entrants.includes(m.player1_id) && entrants.includes(m.player2_id)))
    .sort((a, b) => a.at - b.at)
    .forEach((m) => {
      const key = `${[m.player1_id, m.player2_id].sort().join('|')}|${dayKey(m.at)}`;
      if (counted.has(key)) return;
      counted.add(key);
      for (const id of [m.player1_id, m.player2_id]) {
        const r = row(id);
        r.played += 1;
        if (m.reported_winner_id === id) {
          r.wins += 1;
          r.points += WIN_POINTS;
        } else {
          r.points += PLAY_POINTS;
        }
      }
    });

  return [...rows.values()].sort((a, b) => b.points - a.points || b.wins - a.wins || a.userId.localeCompare(b.userId));
}
