/**
 * Venue price filter bands. Run: node --test apex-pwa/test-price-filter.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PRICE_BANDS, matchesPriceBand, priceFor } from './js/price-bands.js';

const bandsFor = (price) => PRICE_BANDS.filter((b) => matchesPriceBand(price, b.id)).map((b) => b.id);

test('each price falls in exactly one band, with 300 and 500 in the middle one', () => {
  assert.deepEqual(bandsFor(299), ['under-300']);
  assert.deepEqual(bandsFor(300), ['300-500']);
  assert.deepEqual(bandsFor(500), ['300-500']);
  assert.deepEqual(bandsFor(501), ['over-500']);
});

test('"all" or an unknown band does not hide any venue', () => {
  assert.equal(matchesPriceBand(900, 'all'), true);
  assert.equal(matchesPriceBand(900, 'nonsense'), true);
});

test('with a sport selected, the price for that sport is the one that counts', () => {
  const turf = { pricePerHour: 300, sportsDetails: { badminton: { pricePerHour: 300 }, tennis: { pricePerHour: 600 } } };
  assert.equal(priceFor(turf, 'tennis'), 600);
  assert.equal(priceFor(turf, 'badminton'), 300);
  assert.equal(priceFor(turf, 'all'), 300);
  assert.equal(priceFor({ pricePerHour: 450 }, 'tennis'), 450);
});
