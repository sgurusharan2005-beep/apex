import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeMatchmaking } from './public/js/core/matchmaking-insights.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const now = Date.parse('2026-12-05T12:00:00Z');
const created = (daysAgo) => new Date(now - daysAgo * DAY).toISOString();
const updated = (daysAgo, hoursLater = 0) => new Date(now - daysAgo * DAY + hoursLater * HOUR).toISOString();

test('summarizes post cohorts, conversions, response times and aging queues', () => {
  const posts = [
    { id: 'p1', sport: 'badminton', status: 'matched', created_at: created(5), scheduled_date: '2026-12-10', place: 'Adyar' },
    { id: 'p2', sport: 'tennis', status: 'open', created_at: created(4), scheduled_date: '2026-12-11', place: 'Guindy' },
    { id: 'p3', sport: 'tennis', status: 'open', created_at: created(3), scheduled_date: '2026-12-12', place: 'OMR' },
    { id: 'old', sport: 'badminton', status: 'matched', created_at: created(20), scheduled_date: '2026-11-20' }
  ];
  const requests = [
    { id: 'r1', post_id: 'p1', status: 'accepted', created_at: created(4), updated_at: updated(4, 2) },
    { id: 'r2', post_id: 'p1', status: 'declined', created_at: created(4), updated_at: updated(4, 4) },
    { id: 'r3', post_id: 'p2', status: 'pending', created_at: created(2), updated_at: created(2) },
    { id: 'r4', post_id: 'p2', status: 'cancelled', created_at: created(3), updated_at: created(3) },
    { id: 'outside', post_id: 'old', status: 'accepted', created_at: created(19), updated_at: created(19) }
  ];

  const result = summarizeMatchmaking(posts, requests, { days: 7, now, today: '2026-12-05' });
  assert.equal(result.postCount, 3);
  assert.equal(result.requestCount, 4);
  assert.equal(result.postsWithRequests, 2);
  assert.equal(result.matchedPosts, 1);
  assert.equal(result.requestRate, (2 / 3) * 100);
  assert.equal(result.matchRate, (1 / 3) * 100);
  assert.equal(result.acceptanceRate, 50);
  assert.equal(result.medianResponseMs, 3 * HOUR);
  assert.equal(result.pendingOver24h.length, 1);
  assert.equal(result.unrequestedOpenPosts.length, 1);
  assert.equal(result.unrequestedOpenPosts[0].id, 'p3');
  assert.equal(result.bySport.find((row) => row.sport === 'tennis').acceptanceRate, null);
});

test('handles empty cohorts and excludes posts created after the observation time', () => {
  const result = summarizeMatchmaking(
    [{ id: 'future', sport: 'tennis', status: 'open', created_at: new Date(now + DAY).toISOString() }],
    [],
    { days: 30, now }
  );
  assert.equal(result.postCount, 0);
  assert.equal(result.requestRate, null);
  assert.equal(result.matchRate, null);
  assert.equal(result.acceptanceRate, null);
  assert.equal(result.medianResponseMs, null);
  assert.deepEqual(result.bySport, []);
});
