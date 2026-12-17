/**
 * "Active now" presence. Run: node --test apex-pwa/test-presence.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalPresence, createCloudPresence, ACTIVE_WINDOW_MS } from './js/presence-core.js';

function fakeStorage() {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)) };
}

/** Just enough of a Supabase client: channels sharing one presence table. */
function fakeSupabase() {
  const topics = new Map(); // topic -> { state, listeners }
  const open = new Set();
  return {
    open,
    channel(name, { config }) {
      const topic = topics.get(name) || { state: {}, listeners: new Set() };
      topics.set(name, topic);
      const key = config.presence.key;
      const sync = () => topic.listeners.forEach((fn) => fn());
      let listener;
      const channel = {
        name,
        on(type, filter, fn) { listener = fn; return channel; },
        subscribe(fn) { open.add(channel); topic.listeners.add(listener); fn('SUBSCRIBED'); return channel; },
        track() { topic.state[key] = [{}]; sync(); },
        untrack() { delete topic.state[key]; sync(); },
        presenceState: () => topic.state
      };
      return channel;
    },
    removeChannel(channel) { channel.untrack(); open.delete(channel); }
  };
}

test('demo: a player is active from their heartbeat until it goes stale', () => {
  const storage = fakeStorage();
  let now = 1000;
  const presence = createLocalPresence(storage, () => now);
  assert.equal(presence.isActive('a'), false);
  presence.announce('a');
  now += ACTIVE_WINDOW_MS - 1;
  assert.equal(presence.isActive('a'), true);
  now += 2;
  assert.equal(presence.isActive('a'), false);
});

test('demo: leaving clears only that player', () => {
  const presence = createLocalPresence(fakeStorage(), () => 1000);
  presence.announce('a');
  presence.announce('b');
  presence.leave('a');
  assert.equal(presence.isActive('a'), false);
  assert.equal(presence.isActive('b'), true);
});

test('cloud: two players in one match see each other, until one hides the app', () => {
  const sb = fakeSupabase();
  const a = createCloudPresence(sb, 'a', () => {});
  const b = createCloudPresence(sb, 'b', () => {});
  a.watch(['m1']);
  assert.equal(a.isActive('b'), false);
  b.watch(['m1']);
  assert.equal(a.isActive('b'), true);
  b.setVisible(false);
  assert.equal(a.isActive('b'), false);
  b.setVisible(true);
  assert.equal(a.isActive('b'), true);
});

test('cloud: a match that is no longer active stops sharing presence', () => {
  const sb = fakeSupabase();
  const a = createCloudPresence(sb, 'a', () => {});
  const b = createCloudPresence(sb, 'b', () => {});
  a.watch(['m1', 'm2']);
  b.watch(['m1']);
  a.watch(['m2']);
  assert.equal(a.isActive('b'), false);
  a.stop();
  b.stop();
  assert.equal(sb.open.size, 0);
});

test('the demo heartbeat key is ignored by cross-tab sync, so it never redraws other tabs', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('./js/app.js', import.meta.url), 'utf8');
  assert.match(app, /e\.key === LOCAL_PRESENCE_KEY\) return;/);
});
