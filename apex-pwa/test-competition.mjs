/** Weekly leaderboard and weekend tournament. Run: node --test apex-pwa/test-competition.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import { weekRange, weekendRange, standings } from './js/competition-core.js';

const local = (d, h = 12) => new Date(2026, 11, d, h).toISOString(); // Dec 2026: the 14th is a Monday

test('a week runs Monday to Sunday', () => {
  for (const day of [14, 17, 20]) {
    const { from, to } = weekRange(new Date(2026, 11, day, 23));
    assert.equal(from.getDate(), 14);
    assert.equal(to.getDate(), 21);
  }
});

test('the weekend is the coming one on weekdays and the current one on Sunday', () => {
  assert.equal(weekendRange(new Date(2026, 11, 14)).from.getDate(), 19);
  assert.equal(weekendRange(new Date(2026, 11, 19, 9)).from.getDate(), 19);
  assert.equal(weekendRange(new Date(2026, 11, 20, 23)).from.getDate(), 19);
  assert.equal(weekendRange(new Date(2026, 11, 20)).to.getDate(), 21);
});

const match = (p1, p2, winner, day, extra = {}) => ({
  player1_id: p1, player2_id: p2, reported_winner_id: winner, sport: 'badminton',
  result_status: 'confirmed', status: 'completed', completed_at: local(day), ...extra
});
const window = { sport: 'badminton', from: new Date(2026, 11, 14), to: new Date(2026, 11, 21) };

test('a win is 3 points and a loss 1, highest first', () => {
  const rows = standings([match('a', 'b', 'a', 14), match('c', 'b', 'b', 15)], window);
  assert.deepEqual(rows.map((r) => [r.userId, r.points, r.wins, r.played]), [['b', 4, 1, 2], ['a', 3, 1, 1], ['c', 1, 0, 1]]);
});

test('unconfirmed, other-sport, out-of-window and same-day rematches do not count', () => {
  const rows = standings([
    match('a', 'b', 'a', 14),
    match('b', 'a', 'a', 14),
    match('a', 'b', 'a', 15, { result_status: 'pending_confirmation', status: 'active' }),
    match('a', 'b', 'a', 15, { sport: 'tennis' }),
    match('a', 'b', 'a', 22)
  ], window);
  assert.deepEqual(rows.map((r) => [r.userId, r.played]), [['a', 1], ['b', 1]]);
});

test('tournament standings include only entrants who played each other, and list the rest at zero', () => {
  const rows = standings([match('a', 'b', 'a', 19), match('a', 'z', 'a', 19)], { ...window, entrants: ['a', 'b', 'c'] });
  assert.deepEqual(rows.map((r) => [r.userId, r.points]), [['a', 3], ['b', 1], ['c', 0]]);
});
