/** Venue areas and artwork. Run: node --test apex-pwa/test-turfs-extras.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import { TURFS, MORE_TURFS } from './js/turf-catalog.js';
import { turfArt } from './js/turf-art.js';

test('sample venues cover more areas, with unique ids and complete details', () => {
  const all = [...TURFS, ...MORE_TURFS];
  assert.equal(new Set(all.map((t) => t.id)).size, all.length);
  assert.ok(new Set(all.map((t) => t.area)).size >= 9);
  for (const t of MORE_TURFS) {
    assert.ok(t.name && t.address && t.pinCode && t.sports.length && t.pricePerHour > 0, t.id);
  }
});

test('every sport has artwork that says it is an illustration, not a photo', () => {
  for (const sport of ['badminton', 'tennis', 'pickleball', 'bowling', 'tabletennis', 'snooker', 'unknown']) {
    assert.match(turfArt(sport), /<svg[^>]+aria-label="Illustration/);
  }
});
