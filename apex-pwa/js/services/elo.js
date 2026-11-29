/**
 * APEX Dynamic Elo Rating Service
 * 
 * - Separate Elo rating per sport (Badminton, Tennis, Pickleball, Cricket, Table Tennis, Snooker)
 * - Standard chess-inspired Elo rating formula (K-factor = 32)
 * - Minimum rating floor = 100
 * - Calculates expected scores, rating deltas, and updates player profile rows
 */

export const DEFAULT_K_FACTOR = 32;
export const MIN_RATING_FLOOR = 100;

/**
 * Calculate expected win probability for player A facing player B
 */
export function getExpectedScore(ratingA, ratingB) {
  return 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
}

/**
 * Calculate Elo rating change after a 1v1 match
 * 
 * @param {number} ratingA - Current rating of player A
 * @param {number} ratingB - Current rating of player B
 * @param {boolean} winnerIsA - True if Player A won, False if Player B won
 * @param {number} kFactor - K-factor (default 32)
 * @returns {object} { newRatingA, newRatingB, deltaA, deltaB, expectedA, expectedB }
 */
export function calculateEloChange(ratingA, ratingB, winnerIsA, kFactor = DEFAULT_K_FACTOR) {
  const rA = Number(ratingA) || 1000;
  const rB = Number(ratingB) || 1000;

  const expectedA = getExpectedScore(rA, rB);
  const expectedB = 1 - expectedA;

  const actualA = winnerIsA ? 1 : 0;
  const actualB = winnerIsA ? 0 : 1;

  // Delta calculation with rounding
  const rawDeltaA = Math.round(kFactor * (actualA - expectedA));
  // Guarantee non-zero delta for a decisive win unless ratings are extreme
  const deltaA = rawDeltaA === 0 ? (winnerIsA ? 1 : -1) : rawDeltaA;
  const deltaB = -deltaA;

  const newRatingA = Math.max(MIN_RATING_FLOOR, rA + deltaA);
  const newRatingB = Math.max(MIN_RATING_FLOOR, rB + deltaB);

  return {
    newRatingA,
    newRatingB,
    deltaA,
    deltaB,
    expectedA: Number(expectedA.toFixed(3)),
    expectedB: Number(expectedB.toFixed(3))
  };
}

/**
 * Format rating with sign (e.g. "+24" or "-24")
 */
export function formatDelta(delta) {
  if (delta > 0) return `+${delta}`;
  return String(delta);
}
