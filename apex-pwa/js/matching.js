import { MOCK_PLAYERS, PLACES } from './data.js';

const placeById = (id) => PLACES.find((p) => p.id === id);

export function distanceKm(a, b) {
  const pa = placeById(a), pb = placeById(b);
  return Math.hypot(pa.x - pb.x, pa.y - pb.y);
}

// Match score 0–100. Weights: skill 50, distance 30, schedule 20.
export function scoreMatch(me, other) {
  const skill = Math.max(0, 1 - Math.abs(me.rating - other.rating) / 400);
  const dist = Math.max(0, 1 - distanceKm(me.place, other.place) / 15);
  const time = other.times.includes(me.time) ? 1 : 0;
  return Math.round(skill * 50 + dist * 30 + time * 20);
}

export function findOpponents(me, pool = MOCK_PLAYERS) {
  return pool
    .filter((p) => p.sports.includes(me.sport))
    .map((p) => ({
      ...p,
      km: Math.round(distanceKm(me.place, p.place) * 10) / 10,
      timeOverlap: p.times.includes(me.time),
      score: scoreMatch(me, p)
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
}

// Standard Elo. K is higher for new players so ratings settle faster.
export function ratingChange(myRating, oppRating, won, games = 0) {
  const k = games < 10 ? 40 : 24;
  const expected = 1 / (1 + 10 ** ((oppRating - myRating) / 400));
  return Math.round(k * ((won ? 1 : 0) - expected));
}
