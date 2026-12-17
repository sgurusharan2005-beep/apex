/** Message grouping. Run: node --test apex-pwa/test-chat-grouping.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import { groupPosition } from './js/chat-grouping.js';

const at = (minute, sender = 'a', extra = {}) => ({ sender_id: sender, created_at: new Date(2026, 0, 1, 10, minute).toISOString(), ...extra });

test('quick messages from one sender form a group with one time stamp at its end', () => {
  const msgs = [at(0), at(1), at(2)];
  assert.deepEqual(msgs.map((_, i) => groupPosition(msgs, i)), [
    { first: true, last: false }, { first: false, last: false }, { first: false, last: true }
  ]);
});

test('another sender, a long pause or an unsent message ends the group', () => {
  assert.equal(groupPosition([at(0), at(1, 'b')], 0).last, true);
  assert.equal(groupPosition([at(0), at(10)], 0).last, true);
  assert.equal(groupPosition([at(0), at(1, 'a', { _status: 'failed' })], 0).last, true);
});
