/** Locked profile preferences. Run: node --test apex-pwa/test-profile-locks.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import { isProfileLocked, lockViolation } from './js/profile-locks.js';

const done = { full_name: 'Asha Rao', age: 24, sports_experience: [{ sport: 'badminton', level: 'beginner', years: '1-3' }] };

test('nothing is locked until name, age and a sport are all saved', () => {
  assert.equal(isProfileLocked({ full_name: 'Asha' }), false);
  assert.equal(lockViolation({ full_name: 'Asha', age: 24 }, { full_name: 'Usha' }), null);
  assert.equal(isProfileLocked(done), true);
});

test('name and age cannot change once set up; re-saving the same value is fine', () => {
  assert.match(lockViolation(done, { full_name: 'Usha' }), /name/i);
  assert.match(lockViolation(done, { age: 30 }), /age/i);
  assert.equal(lockViolation(done, { full_name: 'Asha Rao', age: 24 }), null);
});

test('level can change and sports can be added, but not removed', () => {
  const badminton = { sport: 'badminton', level: 'advanced', years: '3-5' };
  const tennis = { sport: 'tennis', level: 'beginner', years: 'under_1' };
  assert.equal(lockViolation(done, { sports_experience: [badminton, tennis] }), null);
  assert.match(lockViolation(done, { sports_experience: [tennis] }), /remove/i);
});
