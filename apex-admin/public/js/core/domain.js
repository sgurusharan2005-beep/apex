/**
 * Domain helpers shared by admin modules. Sports, skill levels and Elo
 * constants are imported from the player app so there is one source of truth.
 */

import { SPORTS, SKILL_LEVELS } from '../shared/sports.js';
import { DEFAULT_K_FACTOR, MIN_RATING_FLOOR } from '../shared/elo.js';

export { SPORTS, SKILL_LEVELS, DEFAULT_K_FACTOR, MIN_RATING_FLOOR };

export const sportName = (id) => SPORTS.find((s) => s.id === id)?.name || id || '—';
export const sportOptions = () => SPORTS.map((s) => ({ value: s.id, label: s.name }));

export const REPORT_REASONS = {
  no_show: 'No-show',
  inappropriate_behavior: 'Inappropriate behaviour',
  fake_profile: 'Fake profile',
  harassment: 'Harassment',
  other: 'Other'
};

export const STALE_CONFIRMATION_HOURS = 48;

/** Ratings for sports the player actually plays (falls back to all rated sports) */
export function playerSports(p) {
  const played = (p.sports_experience || []).map((e) => e.sport).filter(Boolean);
  return played.length ? played : [];
}

export function bestRating(p) {
  const sports = playerSports(p);
  const vals = sports.map((s) => Number(p.sports_ratings?.[s])).filter(Number.isFinite);
  return vals.length ? Math.max(...vals) : null;
}

export function matchesFor(snap, userId) {
  return snap.matches.filter((m) => m.player1_id === userId || m.player2_id === userId);
}

/** Pending result older than the threshold = needs an admin look */
export function isStaleConfirmation(m) {
  if (m.result_status !== 'pending_confirmation') return false;
  const t = new Date(m.updated_at || m.created_at).getTime();
  return Date.now() - t > STALE_CONFIRMATION_HOURS * 3600000;
}

export function needsReview(m) {
  return m.status === 'active' && (m.result_status === 'disputed' || isStaleConfirmation(m));
}

export function isPostExpiredButOpen(p, today) {
  return p.status === 'open' && String(p.scheduled_date || '').slice(0, 10) < today;
}

/**
 * Active-match conflicts: the same player in two active matches with the
 * same date + time slot (should be impossible; flags data integrity issues).
 */
export function findDoubleBookings(matches) {
  const seen = new Map();
  const conflicts = [];
  matches
    .filter((m) => m.status === 'active')
    .forEach((m) => {
      [m.player1_id, m.player2_id].forEach((pid) => {
        const key = `${pid}|${m.scheduled_date}|${m.time_slot}`;
        if (seen.has(key)) conflicts.push({ player_id: pid, a: seen.get(key), b: m });
        else seen.set(key, m);
      });
    });
  return conflicts;
}

/** Requests by the same requester for the same sport/date/slot across posts */
export function findDuplicateRequests(requests) {
  const groups = {};
  requests
    .filter((r) => r.status === 'pending')
    .forEach((r) => {
      const key = `${r.requester_id}|${r.sport}|${r.scheduled_date || ''}|${r.time_slot || ''}`;
      (groups[key] = groups[key] || []).push(r);
    });
  return Object.values(groups).filter((g) => g.length > 1);
}
