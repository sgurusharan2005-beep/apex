/**
 * End-to-end tests of the HTTP API against a REAL Postgres.
 *
 *   TEST_DATABASE_URL=postgres://user:pw@127.0.0.1:5432/apex_test npm test
 *
 * The database must already be migrated (npm run migrate). Each run uses
 * fresh random phone numbers, so it can run repeatedly. Skipped when
 * TEST_DATABASE_URL is not set.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import * as webPush from 'web-push';
import { loadConfig } from '../src/config/index.js';
import { createContainer } from '../src/app.js';
import { createLogger } from '../src/lib/logger.js';

const DB = process.env.TEST_DATABASE_URL;
const skip = !DB && 'TEST_DATABASE_URL not set';

let c;
let server;
let base;
const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-storage-'));
const vapidKeys = webPush.generateVAPIDKeys();

const rnd = () => String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
const phone = () => `+9196${rnd()}`;

async function api(p, { method = 'GET', token, body, headers = {}, raw } = {}) {
  const res = await fetch(base + p, {
    method,
    headers: { ...(body && !raw ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
    redirect: 'manual'
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (e) {}
  return { status: res.status, json, text, headers: res.headers };
}

const q = (token, query) => api('/v1/db/query', { method: 'POST', token, body: query });
const rpc = (token, fn, args) => api(`/v1/rpc/${fn}`, { method: 'POST', token, body: args });

async function signIn(num = phone()) {
  assert.equal((await api('/v1/auth/otp', { method: 'POST', body: { phone: num } })).status, 200);
  const code = c.sms.outbox.at(-1).code;
  const r = await api('/v1/auth/verify', { method: 'POST', body: { phone: num, token: code } });
  assert.equal(r.status, 200, r.text);
  return r.json;
}

/** Main's rule (migration 018): only players with a 100% profile can request a match */
async function completeProfile(s, name = 'Test Player') {
  const r = await q(s.access_token, {
    table: 'profiles', action: 'upsert', select: 'completion_percentage',
    values: { id: s.user.id, full_name: name, age: 25, sports_experience: [{ sport: 'badminton', level: 'intermediate', years: '3-5' }], photo_url: `https://cdn.example.test/avatars/${s.user.id}/p.jpg` }
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data[0].completion_percentage, 100);
}

/** Calendar date in India: the database judges "today" with apex_today() (Asia/Kolkata) */
const istDate = (days = 0) => new Date(Date.now() + 5.5 * 3600e3 + days * 86400e3).toISOString().slice(0, 10);

/** Read SSE events from /v1/realtime until `predicate` matches or timeout */
function listen(token) {
  const controller = new AbortController();
  const events = [];
  const ready = (async () => {
    const res = await fetch(base + '/v1/realtime', { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: controller.signal });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let resolveReady;
    const isReady = new Promise((r) => (resolveReady = r));
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const ev = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            if (ev === 'ready') resolveReady();
            if (ev === 'change') events.push(JSON.parse(data));
          }
        }
      } catch (e) {}
    })();
    await isReady;
  })();
  return {
    ready,
    events,
    close: () => controller.abort(),
    async waitFor(pred, ms = 3000) {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const hit = events.find(pred);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    }
  };
}

before(async () => {
  if (skip) return;
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: DB,
    JWT_SECRET: 'test-secret-test-secret-test-secret-1234',
    SMS_PROVIDER: 'memory',
    STORAGE_DRIVER: 'local',
    STORAGE_LOCAL_DIR: storageDir,
    OTP_RESEND_SECONDS: '0',
    OTP_MAX_PER_HOUR: '1000',
    REFRESH_REUSE_GRACE_SECONDS: '0',
    RATE_LIMIT_MAX: '100000',
    AUTH_RATE_LIMIT_MAX: '100000',
    WEB_PUSH_PUBLIC_KEY: vapidKeys.publicKey,
    WEB_PUSH_PRIVATE_KEY: vapidKeys.privateKey,
    WEB_PUSH_SUBJECT: 'mailto:tests@example.com',
    LOG_LEVEL: 'error'
  });
  c = createContainer(config, { logger: createLogger('error') });
  await c.schemaCache.load();
  await c.hub.start();
  server = c.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  c.config.publicApiUrl; // (frozen) public URLs point at PUBLIC_API_URL default
});

after(async () => {
  if (skip) return;
  server.closeAllConnections?.();
  server.close();
  await c.hub.stop();
  await c.db.end();
  fs.rmSync(storageDir, { recursive: true, force: true });
});

test('SMS_PROVIDER=onscreen: /v1/auth/otp returns the code (no SMS); other providers never do', { skip }, async () => {
  // The shared app uses the memory provider: the code must NOT be in the response
  const hidden = await api('/v1/auth/otp', { method: 'POST', body: { phone: phone() } });
  assert.equal(hidden.status, 200);
  assert.deepEqual(hidden.json, { ok: true });

  const config = loadConfig({
    NODE_ENV: 'production', DATABASE_URL: DB, DATABASE_SSL: 'require', JWT_SECRET: 'test-secret-test-secret-test-secret-1234',
    SMS_PROVIDER: 'onscreen', PUBLIC_API_URL: 'https://api.example.test', CORS_ORIGINS: 'https://app.example.test',
    STORAGE_DRIVER: 'local', STORAGE_LOCAL_DIR: storageDir, LOG_LEVEL: 'error'
  });
  assert.equal(config.sms.provider, 'onscreen', 'allowed in production (until an SMS provider is set up)');
  const own = createContainer({ ...config, db: { ...config.db, ssl: 'disable' } }, { logger: createLogger('error') });
  await own.schemaCache.load();
  const srv = own.app.listen(0);
  await new Promise((r) => srv.once('listening', r));
  try {
    const url = `http://127.0.0.1:${srv.address().port}`;
    const num = phone();
    const sent = await (await fetch(`${url}/v1/auth/otp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: num }) })).json();
    assert.match(sent.code, /^\d{6}$/);
    const verified = await fetch(`${url}/v1/auth/verify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: num, token: sent.code }) });
    assert.equal(verified.status, 200, 'the on-screen code signs in');
    assert.ok((await verified.json()).access_token);
  } finally {
    srv.closeAllConnections?.();
    srv.close();
    await own.db.end();
  }
});

test('health endpoints', { skip }, async () => {
  assert.equal((await api('/health/live')).status, 200);
  const ready = await api('/health/ready');
  assert.equal(ready.status, 200);
  assert.equal(ready.json.checks.database, 'ok');
});

test('Web Push subscriptions are authenticated, scoped, and queued by notification inserts', { skip }, async () => {
  const A = await signIn();
  const B = await signIn();
  const endpoint = `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;
  const subscription = {
    app: 'player',
    endpoint,
    p256dh: randomBytes(65).toString('base64url'),
    auth: randomBytes(16).toString('base64url')
  };

  const publicConfig = await api('/v1/push/public-key');
  assert.equal(publicConfig.status, 200);
  assert.equal(publicConfig.json.enabled, true);
  assert.equal(publicConfig.json.publicKey, vapidKeys.publicKey);
  assert.equal((await api('/v1/push/subscriptions', { method: 'POST', body: subscription })).status, 401);
  assert.equal((await api('/v1/push/subscriptions', { method: 'POST', token: A.access_token, body: { ...subscription, endpoint: 'https://example.com/push' } })).status, 400);
  assert.equal((await api('/v1/push/subscriptions', { method: 'POST', token: A.access_token, body: subscription })).status, 200);
  const stolen = await api('/v1/push/subscriptions', {
    method: 'POST',
    token: B.access_token,
    body: { ...subscription, p256dh: randomBytes(65).toString('base64url') }
  });
  assert.equal(stolen.status, 409);
  assert.equal(stolen.json.error.code, 'PUSH_SUBSCRIPTION_IN_USE');

  const notification = (await c.db.query(
    `INSERT INTO public.notifications (user_id, type, title, body, data)
     VALUES ($1, 'new_request', 'A new request', 'Someone wants to play.', '{}'::jsonb)
     RETURNING id`,
    [A.user.id]
  )).rows[0];
  const queued = await c.db.query(
    'SELECT count(*)::int AS count FROM public.push_outbox WHERE notification_id = $1',
    [notification.id]
  );
  assert.equal(queued.rows[0].count, 1);

  assert.equal((await api('/v1/push/subscriptions', { method: 'DELETE', token: B.access_token, body: { endpoint } })).status, 204);
  const stillOwned = await c.db.query('SELECT count(*)::int AS count FROM public.push_subscriptions WHERE endpoint = $1', [endpoint]);
  assert.equal(stillOwned.rows[0].count, 1);

  assert.equal((await api('/v1/push/subscriptions', { method: 'DELETE', token: A.access_token, body: { endpoint } })).status, 204);
  const removed = await c.db.query(
    `SELECT
       (SELECT count(*)::int FROM public.push_subscriptions WHERE endpoint = $1) AS subscriptions,
       (SELECT count(*)::int FROM public.push_outbox WHERE notification_id = $2) AS deliveries`,
    [endpoint, notification.id]
  );
  assert.deepEqual(removed.rows[0], { subscriptions: 0, deliveries: 0 });
});

test('OTP sign-in creates the identity and its profile row', { skip }, async () => {
  const s = await signIn();
  assert.ok(s.access_token && s.refresh_token && s.user.id);
  assert.match(s.user.phone, /^9196\d{8}$/, 'stored as E.164 digits without +, like Supabase');
  const me = await api('/v1/auth/user', { token: s.access_token });
  assert.equal(me.json.id, s.user.id);
  const prof = await q(s.access_token, { table: 'profiles', select: 'id, phone', filters: [{ column: 'id', op: 'eq', value: s.user.id }] });
  assert.equal(prof.status, 200, prof.text);
  assert.equal(prof.json.data.length, 1, 'on_auth_user_created trigger made the profile');
});

test('OTP rejects wrong codes and locks after max attempts', { skip }, async () => {
  const num = phone();
  await api('/v1/auth/otp', { method: 'POST', body: { phone: num } });
  const code = c.sms.outbox.at(-1).code;
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) {
    const r = await api('/v1/auth/verify', { method: 'POST', body: { phone: num, token: wrong } });
    assert.equal(r.json.error.code, 'OTP_INVALID');
  }
  const locked = await api('/v1/auth/verify', { method: 'POST', body: { phone: num, token: code } });
  assert.equal(locked.status, 429, 'even the right code is refused once attempts are exhausted');
  assert.equal((await api('/v1/auth/otp', { method: 'POST', body: { phone: 'abc' } })).status, 400);
});

test('bad / missing tokens', { skip }, async () => {
  assert.equal((await api('/v1/auth/user')).status, 401);
  assert.equal((await api('/v1/auth/user', { token: 'not.a.jwt' })).status, 401);
});

test('full player flow under RLS, with the authorization fixes', { skip }, async () => {
  const A = await signIn();
  const B = await signIn();
  const C = await signIn();
  await completeProfile(B, 'Bala');
  await completeProfile(C, 'Chitra');
  const ta = A.access_token;
  const tb = B.access_token;
  const tc = C.access_token;

  // Profile upsert (jsonb array + object columns), returning the row
  const up = await q(ta, {
    table: 'profiles', action: 'upsert', select: 'id, full_name, completion_percentage, sports_experience',
    values: { id: A.user.id, full_name: 'Arjun', age: 25, sports_experience: [{ sport: 'badminton', level: 'intermediate', years: '3-5' }], sports_ratings: { badminton: 1225 } }
  });
  assert.equal(up.status, 200, up.text);
  assert.equal(up.json.data[0].completion_percentage, 75, 'DB trigger computed completion');
  assert.deepEqual(up.json.data[0].sports_experience[0].sport, 'badminton');

  // Admin-only columns are protected (migration 009 trigger)
  const sneaky = await q(ta, { table: 'profiles', action: 'update', values: { is_verified: true }, filters: [{ column: 'id', op: 'eq', value: A.user.id }] });
  assert.equal(sneaky.status, 400);
  assert.match(sneaky.json.error.message, /only be changed by an admin/);
  assert.equal(sneaky.json.error.code, 'P0001');

  // A posts a game (migration 030: only a 100% profile can post)
  await completeProfile(A, 'Arjun');
  const today = istDate();
  const post = await q(ta, { table: 'posts', action: 'insert', select: '*', values: { user_id: A.user.id, sport: 'badminton', skill_level: 'intermediate', place: 'Adyar', scheduled_date: today, time_slot: 'evening' } });
  assert.equal(post.status, 200, post.text);
  const postId = post.json.data[0].id;
  assert.equal(post.json.data[0].scheduled_date, today, 'DATE stays YYYY-MM-DD');

  // Can't post as someone else (RLS WITH CHECK)
  const forged = await q(tc, { table: 'posts', action: 'insert', values: { user_id: A.user.id, sport: 'tennis', skill_level: 'beginner', place: 'x', scheduled_date: today, time_slot: 'morning' } });
  assert.equal(forged.status, 403);
  assert.equal(forged.json.error.code, '42501');

  // Anonymous visitors see open posts; ilike + order + limit + count
  const feed = await q(null, { table: 'posts', select: 'id, sport, place', filters: [{ column: 'sport', op: 'eq', value: 'badminton' }, { column: 'place', op: 'ilike', value: '%ady%' }], order: [{ column: 'created_at', ascending: false }], limit: 5, count: 'exact' });
  assert.equal(feed.status, 200, feed.text);
  assert.ok(feed.json.data.some((p) => p.id === postId));
  assert.ok(feed.json.count >= 1);

  // Realtime: B and C listen; only participants receive private events
  const sb = listen(tb);
  const sc = listen(tc);
  await Promise.all([sb.ready, sc.ready]);

  // B requests to play
  const reqIns = await q(tb, { table: 'requests', action: 'insert', select: 'id, status', values: { post_id: postId, requester_id: B.user.id, poster_id: A.user.id, sport: 'badminton' } });
  assert.equal(reqIns.status, 200, reqIns.text);
  const requestId = reqIns.json.data[0].id;

  // SECURITY FIX: the requester (not the poster) may NOT accept it
  const hijack = await rpc(tb, 'rpc_accept_match_request', { p_request_id: requestId });
  assert.equal(hijack.status, 403, hijack.text);
  assert.match(hijack.json.error.message, /Only the player who posted this game/);
  // Anonymous callers can't even execute it
  assert.equal((await rpc(null, 'rpc_accept_match_request', { p_request_id: requestId })).status, 403);

  // The poster accepts
  const acc = await rpc(ta, 'rpc_accept_match_request', { p_request_id: requestId });
  assert.equal(acc.status, 200, acc.text);
  const { data: matches } = (await q(ta, { table: 'matches', select: 'id, status, player1_id, player2_id', filters: [{ or: `player1_id.eq.${A.user.id},player2_id.eq.${A.user.id}` }] })).json;
  assert.equal(matches.length, 1);
  const matchId = matches[0].id;

  // Chat
  const msg = await q(ta, { table: 'messages', action: 'insert', select: 'id', values: { match_id: matchId, sender_id: A.user.id, content: 'See you at 6!' } });
  assert.equal(msg.status, 200, msg.text);
  const got = await sb.waitFor((e) => e.table === 'messages' && e.eventType === 'INSERT');
  assert.ok(got, 'B received the chat message in realtime');
  assert.equal(got.new.content, 'See you at 6!');
  const leaked = await sc.waitFor((e) => e.table === 'messages', 500);
  assert.equal(leaked, null, 'C (not in the match) received nothing');
  assert.ok(await sc.waitFor((e) => e.table === 'posts' && e.new.id === postId, 1000), 'public post change reaches everyone');
  sb.close();
  sc.close();

  // RLS on reads: C cannot see the match or its messages
  const cMsgs = await q(tc, { table: 'messages', select: '*', filters: [{ column: 'match_id', op: 'eq', value: matchId }] });
  assert.deepEqual(cMsgs.json.data, []);

  // Result: B reports A won; B cannot confirm their own report (SECURITY FIX)
  const reported = await rpc(tb, 'rpc_report_match_result', { p_match_id: matchId, p_winner_id: A.user.id });
  assert.equal(reported.status, 200, reported.text);
  // Direct writes to matches are gone (migration 018): only the RPCs change a match
  const direct = await q(tb, { table: 'matches', action: 'update', values: { result_status: 'confirmed' }, filters: [{ column: 'id', op: 'eq', value: matchId }] });
  assert.ok(direct.status >= 400 || (direct.json.data || []).length === 0, 'direct match update refused');
  const selfConfirm = await rpc(tb, 'rpc_confirm_match_result', { p_match_id: matchId });
  assert.equal(selfConfirm.status, 400, selfConfirm.text);
  assert.match(selfConfirm.json.error.message, /opponent must confirm/i);
  const outsider = await rpc(tc, 'rpc_confirm_match_result', { p_match_id: matchId });
  assert.match(outsider.json.error.message, /not a (participant|player in this match)/);
  const confirm = await rpc(ta, 'rpc_confirm_match_result', { p_match_id: matchId });
  assert.equal(confirm.status, 200, confirm.text);

  // After a rated match, players can't edit their own rating any more (SECURITY FIX)
  const cheat = await q(ta, { table: 'profiles', action: 'update', values: { sports_ratings: { badminton: 3000 } }, filters: [{ column: 'id', op: 'eq', value: A.user.id }] });
  assert.equal(cheat.status, 400);
  assert.match(cheat.json.error.message, /sports_ratings/);

  // SECURITY FIX: C can't cancel A's post
  const post2 = await q(ta, { table: 'posts', action: 'insert', select: 'id', values: { user_id: A.user.id, sport: 'tennis', skill_level: 'beginner', place: 'Guindy', scheduled_date: today, time_slot: 'morning' } });
  const cancel = await rpc(tc, 'rpc_cancel_post', { p_post_id: post2.json.data[0].id });
  assert.equal(cancel.status, 400);
  assert.match(cancel.json.error.message, /Only post owner/);
  assert.equal((await rpc(ta, 'rpc_cancel_post', { p_post_id: post2.json.data[0].id })).status, 200);
});

test('turf booking RPC, embedded select, head count, single-row composite return', { skip }, async () => {
  const P = await signIn();
  const date = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const avail = await rpc(null, 'rpc_turf_availability', { p_turf_id: 'turf-adyar-smash', p_from: date, p_to: date });
  assert.equal(avail.status, 200, avail.text);
  const book = await rpc(P.access_token, 'rpc_book_turf', { p_turf_id: 'turf-adyar-smash', p_sport: 'badminton', p_date: date, p_hour: 18 });
  assert.equal(book.status, 200, book.text);
  assert.match(book.json.data.code, /^APX-/);
  const mine = await q(P.access_token, { table: 'turf_bookings', select: 'id, code, booking_date, turfs(name, area)', filters: [{ column: 'user_id', op: 'eq', value: P.user.id }] });
  assert.equal(mine.status, 200, mine.text);
  assert.equal(mine.json.data[0].booking_date, date);
  assert.ok(mine.json.data[0].turfs.name, 'many-to-one embed returned the venue');
  const head = await q(null, { table: 'turfs', select: 'id', head: true, count: 'exact' });
  assert.equal(head.json.data, null);
  assert.ok(head.json.count >= 1);
  // Free the court so the suite can run again on the same database
  await c.db.query('DELETE FROM public.turf_bookings WHERE user_id = $1', [P.user.id]);
});

test('query API refuses unsafe or unknown input', { skip }, async () => {
  const S = await signIn();
  const t = S.access_token;
  assert.equal((await q(t, { table: 'notifications', action: 'update', values: { is_read: true } })).json.error.code, 'UNSAFE_WRITE');
  assert.equal((await q(t, { table: 'notifications', action: 'delete' })).json.error.code, 'UNSAFE_WRITE');
  assert.equal((await q(t, { table: 'pg_shadow' })).status, 404);
  assert.equal((await q(t, { table: 'apex_auth.sessions' })).status, 404);
  assert.equal((await q(t, { table: 'posts', select: 'id; drop table posts' })).status, 400);
  assert.equal((await q(t, { table: 'posts', filters: [{ column: 'id" OR 1=1 --', op: 'eq', value: 1 }] })).json.error.code, '42703');
  assert.equal((await q(t, { table: 'posts', filters: [{ column: 'id', op: 'regex', value: 'x' }] })).status, 400);
  assert.equal((await q(t, { table: 'posts', filters: [{ or: 'id.eq.1) OR (1=1' }] })).status, 400);
  // values are bound, never interpolated
  const inj = await q(null, { table: 'posts', select: 'id', filters: [{ column: 'place', op: 'eq', value: "x' OR '1'='1" }] });
  assert.deepEqual(inj.json.data, []);
  assert.equal((await rpc(t, 'calculate_profile_completion', {})).status, 404, 'non-prefixed functions are not exposed');
  assert.equal((await rpc(t, 'admin_whoami', {})).status, 403, 'non-admins are rejected by the DB');
  assert.equal((await api('/v1/db/query', { method: 'POST', token: t, raw: '{bad', headers: { 'Content-Type': 'application/json' } })).status, 400);
});

test('avatar storage obeys the storage.objects RLS policies', { skip }, async () => {
  const A = await signIn();
  const B = await signIn();
  const img = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const put = (token, p, type = 'image/jpeg', extra = {}) => api(`/v1/storage/object/avatars/${p}`, { method: 'PUT', token, raw: img, headers: { 'Content-Type': type, ...extra } });

  const ok = await put(A.access_token, `${A.user.id}/avatar.jpg`);
  assert.equal(ok.status, 200, ok.text);
  assert.match(ok.json.publicUrl, /\/v1\/storage\/public\/avatars\//);
  assert.equal((await put(A.access_token, `${A.user.id}/avatar.jpg`)).status, 409, 'no overwrite without x-upsert');
  assert.equal((await put(A.access_token, `${A.user.id}/avatar.jpg`, 'image/jpeg', { 'x-upsert': 'true' })).status, 200);
  assert.equal((await put(B.access_token, `${A.user.id}/evil.jpg`)).status, 403, "can't write into someone else's folder");
  assert.equal((await put(A.access_token, `${A.user.id}/x.html`, 'text/html')).status, 415);
  assert.equal((await put(null, `${A.user.id}/a.jpg`)).status, 401);
  assert.ok((await put(A.access_token, `../../etc/passwd`)).status >= 400, 'path traversal refused');

  const pub = await fetch(`${base}/v1/storage/public/avatars/${A.user.id}/avatar.jpg`);
  assert.equal(pub.status, 200);
  assert.equal(pub.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await pub.arrayBuffer()), img);
  assert.equal((await api(`/v1/storage/public/avatars/${A.user.id}/missing.jpg`)).status, 404);

  const remove = (token) => api(`/v1/storage/object/avatars/${A.user.id}/avatar.jpg`, { method: 'DELETE', token });
  assert.equal((await remove(B.access_token)).status, 404, "can't remove someone else's file");
  assert.equal((await remove(A.access_token)).status, 204);
  assert.equal((await fetch(`${base}/v1/storage/public/avatars/${A.user.id}/avatar.jpg`)).status, 404, 'gone after removal');
});

test('refresh tokens rotate; replaying an old one ends the session', { skip }, async () => {
  const s = await signIn();
  const r1 = await api('/v1/auth/token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: s.refresh_token } });
  assert.equal(r1.status, 200, r1.text);
  assert.notEqual(r1.json.refresh_token, s.refresh_token);
  await new Promise((r) => setTimeout(r, 1100)); // grace is 0 s in tests
  const replay = await api('/v1/auth/token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: s.refresh_token } });
  assert.equal(replay.json.error.code, 'REFRESH_REUSED');
  const after = await api('/v1/auth/token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: r1.json.refresh_token } });
  assert.equal(after.status, 401, 'the whole session was revoked');

  const s2 = await signIn();
  assert.equal((await api('/v1/auth/logout', { method: 'POST', token: s2.access_token })).status, 204);
  assert.equal((await api('/v1/auth/token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: s2.refresh_token } })).status, 401);
});

test('admin password login + admin RPCs + admin RLS reads', { skip }, async () => {
  const email = `admin-${rnd()}@test.apex`;
  const { id } = await c.auth.upsertPasswordUser(email, 'correct horse battery');
  await c.db.query(`INSERT INTO public.admin_users (user_id, email, full_name, role_id) VALUES ($1, $2, 'Test Admin', 'super_admin')`, [id, email]);

  const bad = await api('/v1/auth/token', { method: 'POST', body: { grant_type: 'password', email, password: 'wrong password!!' } });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error.message, 'Invalid login credentials');
  const ghost = await api('/v1/auth/token', { method: 'POST', body: { grant_type: 'password', email: 'nobody@x.io', password: 'whatever123456' } });
  assert.equal(ghost.json.error.message, 'Invalid login credentials', 'same answer for unknown emails');

  const s = await api('/v1/auth/token', { method: 'POST', body: { grant_type: 'password', email: email.toUpperCase(), password: 'correct horse battery' } });
  assert.equal(s.status, 200, s.text);
  const who = await rpc(s.json.access_token, 'admin_whoami', {});
  assert.equal(who.status, 200, who.text);
  assert.equal(who.json.data.role_id, 'super_admin');
  assert.equal((await rpc(s.json.access_token, 'admin_record_login', {})).status, 200);
  const audit = await q(s.json.access_token, { table: 'admin_audit_logs', select: 'action', order: [{ column: 'created_at', ascending: false }], limit: 1 });
  assert.equal(audit.json.data[0].action, 'auth.login', 'audit row written in the same transaction');
  const players = await rpc(s.json.access_token, 'admin_list_profiles', { p_limit: 10 });
  assert.equal(players.status, 200, players.text);
  assert.ok(Array.isArray(players.json.data));

  // Deleted accounts are not listed as players
  const gone = await signIn();
  await c.db.query('UPDATE public.profiles SET deleted_at = now() WHERE id = $1', [gone.user.id]);
  const all = await rpc(s.json.access_token, 'admin_list_profiles', { p_limit: 20000 });
  assert.equal(all.json.data.some((p) => p.id === gone.user.id), false, 'deleted account hidden from admin list');
  // ...but the console can still ask for it, to name the player in match history
  const withDeleted = await rpc(s.json.access_token, 'admin_list_profiles', { p_limit: 20000, p_include_deleted: true });
  assert.equal(withDeleted.status, 200, withDeleted.text);
  assert.ok(withDeleted.json.data.find((p) => p.id === gone.user.id)?.deleted_at, 'deleted account returned with deleted_at when asked');
});

test('registered player can be verified by an admin and sees the decision', { skip }, async () => {
  const player = await signIn();
  const profileBefore = await q(player.access_token, {
    table: 'profiles',
    select: 'id, is_verified',
    filters: [{ column: 'id', op: 'eq', value: player.user.id }]
  });
  assert.equal(profileBefore.status, 200, profileBefore.text);
  assert.equal(profileBefore.json.data[0].is_verified, false);

  const email = `verifier-${rnd()}@test.apex`;
  const { id } = await c.auth.upsertPasswordUser(email, 'correct horse battery');
  await c.db.query(
    `INSERT INTO public.admin_users (user_id, email, full_name, role_id)
     VALUES ($1, $2, 'Verification Admin', 'super_admin')`,
    [id, email]
  );
  const admin = await api('/v1/auth/token', {
    method: 'POST',
    body: { grant_type: 'password', email, password: 'correct horse battery' }
  });
  assert.equal(admin.status, 200, admin.text);

  const playerDenied = await rpc(player.access_token, 'admin_set_player_verified', {
    p_user_id: player.user.id,
    p_verified: true,
    p_reason: 'player cannot verify self'
  });
  assert.notEqual(playerDenied.status, 200, 'a player cannot call the admin verification RPC');

  const shortReason = await rpc(admin.json.access_token, 'admin_set_player_verified', {
    p_user_id: player.user.id,
    p_verified: true,
    p_reason: 'no'
  });
  assert.notEqual(shortReason.status, 200, 'verification requires an audit reason');

  const verified = await rpc(admin.json.access_token, 'admin_set_player_verified', {
    p_user_id: player.user.id,
    p_verified: true,
    p_reason: 'Profile reviewed by the APEX team'
  });
  assert.equal(verified.status, 200, verified.text);

  const profileAfter = await q(player.access_token, {
    table: 'profiles',
    select: 'id, is_verified, verified_at',
    filters: [{ column: 'id', op: 'eq', value: player.user.id }]
  });
  assert.equal(profileAfter.status, 200, profileAfter.text);
  assert.equal(profileAfter.json.data[0].is_verified, true);
  assert.ok(profileAfter.json.data[0].verified_at, 'verification timestamp is visible to the player');

  const notice = await q(player.access_token, {
    table: 'notifications',
    select: 'type, title, data',
    filters: [
      { column: 'user_id', op: 'eq', value: player.user.id },
      { column: 'type', op: 'eq', value: 'account_notice' }
    ]
  });
  assert.equal(notice.status, 200, notice.text);
  assert.ok(notice.json.data.some((row) => row.data?.kind === 'verification' && row.data?.verified === true));
});

test('PostgREST-style aliased + hinted embeds used by the app', { skip }, async () => {
  const A = await signIn();
  const B = await signIn();
  await completeProfile(A, 'Poster A');
  await completeProfile(B, 'Requester B');
  const date = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const post = await q(A.access_token, { table: 'posts', action: 'insert', select: 'id', values: { user_id: A.user.id, sport: 'tennis', skill_level: 'beginner', place: 'Embed Ct', scheduled_date: date, time_slot: 'morning' } });
  await q(B.access_token, { table: 'requests', action: 'insert', values: { post_id: post.json.data[0].id, requester_id: B.user.id, poster_id: A.user.id, sport: 'tennis' } });

  // Exact select string from apex-pwa/js/services/matches.js getRequestsInbox()
  const select = `
            id, post_id, requester_id, poster_id, sport, status, created_at,
            requester:profiles!requests_requester_id_fkey(full_name, photo_url, sports_ratings),
            poster:profiles!requests_poster_id_fkey(full_name, photo_url, sports_ratings),
            post:posts!requests_post_id_fkey(place, scheduled_date, time_slot)
          `;
  const r = await q(B.access_token, { table: 'requests', select, filters: [{ or: `poster_id.eq.${B.user.id},requester_id.eq.${B.user.id}` }], order: [{ column: 'created_at', ascending: false }] });
  assert.equal(r.status, 200, r.text);
  const row = r.json.data[0];
  assert.equal(row.requester.full_name, 'Requester B', 'alias + constraint hint resolved');
  assert.equal(row.poster, null, "other player's private profile stays hidden by RLS (same as Supabase)");
  assert.equal(row.post.place, 'Embed Ct');
  assert.equal(row.post.scheduled_date, date);

  const ambiguous = await q(B.access_token, { table: 'requests', select: 'id, profiles(full_name)' });
  assert.equal(ambiguous.json.error.code, 'AMBIGUOUS_RELATION');
  const aliasedCol = await q(null, { table: 'turfs', select: 'venue:name', limit: 1 });
  assert.ok(aliasedCol.json.data[0].venue, 'aliased plain column');
});

test('rpc_notify is closed to players (migration 030); rating seeds bounded', { skip }, async () => {
  const A = await signIn();
  const B = await signIn();
  const S = await signIn(); // stranger

  // Direct inserts are refused (no INSERT policy)
  const direct = await q(B.access_token, { table: 'notifications', action: 'insert', values: { user_id: A.user.id, type: 'new_request', title: 'x', body: 'y' } });
  assert.equal(direct.status, 403);

  // Every player notification is written by the database itself, so no player can call rpc_notify
  for (const [who, to, type] of [[B, A, 'new_request'], [S, A, 'account_notice'], [B, B, 'booking_confirmed']]) {
    const r = await rpc(who.access_token, 'rpc_notify', { p_user_id: to.user.id, p_type: type, p_title: 'Win a prize', p_body: 'click' });
    assert.ok(r.status >= 400 && r.status < 500, `rpc_notify must be refused, got ${r.status} ${r.text}`);
  }
  const inbox = await q(A.access_token, { table: 'notifications', select: 'id', filters: [{ column: 'user_id', op: 'eq', value: A.user.id }] });
  assert.equal(inbox.json.data.length, 0, 'nothing reached A');

  // Onboarding seeds only
  const seedOk = await q(S.access_token, { table: 'profiles', action: 'update', values: { sports_ratings: { tennis: 1225, badminton: 1000 } }, filters: [{ column: 'id', op: 'eq', value: S.user.id }] });
  assert.equal(seedOk.status, 200, seedOk.text);
  const seedCheat = await q(S.access_token, { table: 'profiles', action: 'update', values: { sports_ratings: { tennis: 3000 } }, filters: [{ column: 'id', op: 'eq', value: S.user.id }] });
  assert.equal(seedCheat.status, 400);
  assert.match(seedCheat.json.error.message, /declared level/);
});

test('cross-device notifications come from the database, once each; public views are read-only', { skip }, async () => {
  const A = await signIn(); // poster
  const B = await signIn(); // gets the match
  const C = await signIn(); // loses out when A accepts B
  const D = await signIn(); // declined explicitly
  const inbox = async (who) =>
    (await q(who.access_token, { table: 'notifications', select: 'type, data', filters: [{ column: 'user_id', op: 'eq', value: who.user.id }] })).json.data;
  const count = (list, type) => list.filter((n) => n.type === type).length;
  await completeProfile(A, 'Arun');
  await completeProfile(B, 'Bala');
  await completeProfile(C, 'Chitra');
  await completeProfile(D, 'Deepa');

  const date = istDate(); // results can be reported from the match day on (migration 018)
  const mkPost = async () => (await q(A.access_token, { table: 'posts', action: 'insert', select: 'id', values: { user_id: A.user.id, sport: 'badminton', skill_level: 'intermediate', place: 'Sync Ct', scheduled_date: date, time_slot: 'evening' } })).json.data[0].id;
  const ask = async (who, postId) => (await q(who.access_token, { table: 'requests', action: 'insert', select: 'id', values: { post_id: postId, requester_id: who.user.id, poster_id: A.user.id, sport: 'badminton' } })).json.data[0].id;

  // Requests reach the poster without the requester's app sending anything
  const post1 = await mkPost();
  const reqB = await ask(B, post1);
  await ask(C, post1);
  const post2 = await mkPost();
  const reqD = await ask(D, post2);
  let a = await inbox(A);
  assert.equal(count(a, 'new_request'), 3);
  assert.ok(a.some((n) => n.type === 'new_request' && n.data.request_id === reqB));

  // Explicit decline -> one notice; auto-decline on accept -> still exactly one (from the RPC)
  assert.equal((await rpc(A.access_token, 'rpc_decline_match_request', { p_request_id: reqD })).status, 200);
  assert.equal(count(await inbox(D), 'request_declined'), 1);
  assert.equal((await rpc(A.access_token, 'rpc_accept_match_request', { p_request_id: reqB })).status, 200);
  assert.equal(count(await inbox(C), 'request_declined'), 1, 'auto-declined requester is told once');
  assert.equal(count(await inbox(B), 'request_accepted'), 1);

  const matchId = (await q(B.access_token, { table: 'matches', select: 'id', filters: [{ column: 'post_id', op: 'eq', value: post1 }] })).json.data[0].id;
  const call = async (who, fn, args) => { const r = await rpc(who.access_token, fn, { p_match_id: matchId, ...args }); assert.equal(r.status, 200, r.text); };

  // Agreeing the venue notifies the opponent
  await call(B, 'rpc_update_match_plan', { p_venue: 'Court 3', p_scheduled_date: date, p_time_slot: '18:00' });
  assert.equal(count(await inbox(A), 'match_updated'), 1);
  // Result reported -> opponent asked to confirm; opponent disputes -> reporter told
  await call(A, 'rpc_report_match_result', { p_winner_id: A.user.id });
  assert.equal(count(await inbox(B), 'result_reported'), 1);
  await call(B, 'rpc_dispute_match_result', {});
  assert.equal(count(await inbox(A), 'result_disputed'), 1);
  // A disputed result waits for APEX: the claim is kept and nobody can cancel or re-report it
  const disputed = (await q(A.access_token, { table: 'matches', select: 'status, result_status, reported_winner_id', filters: [{ column: 'id', op: 'eq', value: matchId }] })).json.data[0];
  assert.deepEqual([disputed.status, disputed.result_status, disputed.reported_winner_id], ['active', 'disputed', A.user.id]);
  assert.match((await rpc(B.access_token, 'rpc_cancel_match', { p_match_id: matchId, p_reason: 'Rain' })).text, /under review/);
  assert.match((await rpc(A.access_token, 'rpc_report_match_result', { p_match_id: matchId, p_winner_id: A.user.id })).text, /under review/);
  // Cancelled by a player -> the other is told (a fresh match)
  const postX = await mkPost();
  const reqX = await ask(B, postX);
  assert.equal((await rpc(A.access_token, 'rpc_accept_match_request', { p_request_id: reqX })).status, 200);
  const matchX = (await q(B.access_token, { table: 'matches', select: 'id', filters: [{ column: 'post_id', op: 'eq', value: postX }] })).json.data[0].id;
  assert.equal((await rpc(B.access_token, 'rpc_cancel_match', { p_match_id: matchX, p_reason: 'Rain' })).status, 200);
  assert.equal(count(await inbox(A), 'match_cancelled'), 1);

  // Account deletion: the opponent gets the "deleted their account" notice only, not a second one
  const post3 = await mkPost();
  const reqC = await ask(C, post3);
  assert.equal((await rpc(A.access_token, 'rpc_accept_match_request', { p_request_id: reqC })).status, 200);
  assert.equal((await api('/v1/account/delete', { method: 'POST', token: C.access_token, body: { confirm: 'DELETE' } })).status, 200);
  const cancelled = (await inbox(A)).filter((n) => n.type === 'match_cancelled');
  assert.equal(cancelled.length, 2, 'one from B cancelling, one from C deleting');

  // Views are SELECT-only: no rewriting other players through public_profiles
  for (const [table, values] of [['public_profiles', { full_name: 'Hacked' }], ['public_open_posts', { place: 'Hacked' }], ['turf_slot_counts', { booked_count: 0 }]]) {
    const col = table === 'turf_slot_counts' ? 'turf_id' : 'id';
    const w = await q(B.access_token, { table, action: 'update', values, filters: [{ column: col, op: 'eq', value: A.user.id }] });
    assert.ok(w.status >= 400, `${table} write refused (${w.status})`);
  }
  const card = await q(B.access_token, { table: 'public_profiles', select: 'id, full_name', filters: [{ column: 'id', op: 'eq', value: B.user.id }] });
  assert.equal(card.json.data[0].full_name, 'Bala', 'views are still readable');
});

test('account deletion: activity cancelled, data erased, sessions and files gone, phone reusable', { skip }, async () => {
  const num = phone();
  const A = await signIn(num);
  const B = await signIn();
  const ta = A.access_token;
  const prof = { full_name: 'Delete Me', age: 30, sports_experience: [{ sport: 'badminton', level: 'intermediate', years: '1-3' }], photo_url: `https://cdn.example.test/avatars/${A.user.id}/p.jpg` };
  assert.equal((await q(ta, { table: 'profiles', action: 'update', values: prof, filters: [{ column: 'id', op: 'eq', value: A.user.id }] })).status, 200);
  await completeProfile(B, 'Opponent');

  // Avatar file, an open post, an active match with B, an upcoming booking
  const img = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9]);
  const up = await api(`/v1/storage/object/avatars/${A.user.id}/avatar.jpg`, { method: 'PUT', token: ta, raw: img, headers: { 'Content-Type': 'image/jpeg' } });
  assert.equal(up.status, 200, up.text);
  const today = istDate();
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const mk = async (d) => (await q(ta, { table: 'posts', action: 'insert', select: 'id', values: { user_id: A.user.id, sport: 'badminton', skill_level: 'intermediate', place: 'Adyar', scheduled_date: d, time_slot: 'evening' } })).json.data[0].id;
  const openPost = await mk(tomorrow);
  const matchPost = await mk(today);
  const reqId = (await q(B.access_token, { table: 'requests', action: 'insert', select: 'id', values: { post_id: matchPost, requester_id: B.user.id, poster_id: A.user.id, sport: 'badminton' } })).json.data[0].id;
  assert.equal((await rpc(ta, 'rpc_accept_match_request', { p_request_id: reqId })).status, 200);
  const booked = await rpc(ta, 'rpc_book_turf', { p_turf_id: 'turf-adyar-smash', p_sport: 'badminton', p_date: tomorrow, p_hour: 20 });
  assert.equal(booked.status, 200, booked.text);

  // The deletion function is NOT reachable through the generic RPC route
  assert.ok((await rpc(ta, 'apex_delete_my_account', { p_confirm: 'DELETE' })).status >= 400, 'not exposed at /v1/rpc');
  // Explicit confirmation required; must be signed in
  assert.equal((await api('/v1/account/delete', { method: 'POST', token: ta, body: {} })).status, 400);
  assert.equal((await api('/v1/account/delete', { method: 'POST', body: { confirm: 'DELETE' } })).status, 401);

  const del = await api('/v1/account/delete', { method: 'POST', token: ta, body: { confirm: 'DELETE' } });
  assert.equal(del.status, 200, del.text);
  assert.deepEqual(del.json.cancelled, { posts: 1, requests: 0, matches: 1, bookings: 1 });
  assert.equal(del.json.files_removed, 1);

  const p = (await c.db.query('SELECT full_name, phone, age, photo_url, sports_experience, deleted_at FROM public.profiles WHERE id = $1', [A.user.id])).rows[0];
  assert.equal(p.full_name, 'Deleted player');
  assert.equal(p.phone, null);
  assert.equal(p.age, null);
  assert.deepEqual(p.sports_experience, []);
  assert.ok(p.deleted_at);
  const u = (await c.db.query('SELECT phone, deleted_at FROM auth.users WHERE id = $1', [A.user.id])).rows[0];
  assert.equal(u.phone, null, 'phone freed on the identity');
  assert.ok(u.deleted_at);
  assert.equal((await c.db.query('SELECT status FROM public.posts WHERE id = $1', [openPost])).rows[0].status, 'cancelled');
  assert.equal((await c.db.query("SELECT count(*)::int AS n FROM public.matches WHERE (player1_id = $1 OR player2_id = $1) AND status = 'active'", [A.user.id])).rows[0].n, 0);
  assert.equal((await c.db.query("SELECT count(*)::int AS n FROM public.turf_bookings WHERE user_id = $1 AND status = 'confirmed'", [A.user.id])).rows[0].n, 0);
  const told = (await c.db.query("SELECT count(*)::int AS n FROM public.notifications WHERE user_id = $1 AND type = 'match_cancelled'", [B.user.id])).rows[0].n;
  assert.equal(told, 1, 'opponent notified');
  assert.equal((await c.db.query('SELECT count(*)::int AS n FROM storage.objects WHERE owner = $1', [A.user.id])).rows[0].n, 0);
  assert.equal(fs.existsSync(path.join(storageDir, 'avatars', A.user.id, 'avatar.jpg')), false, 'file bytes deleted from the storage driver');

  // Every session is dead; the old access token can't act either
  const refresh = await api('/v1/auth/token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: A.refresh_token } });
  assert.ok(refresh.status >= 400, 'refresh token revoked');
  const late = await q(ta, { table: 'posts', action: 'insert', values: { user_id: A.user.id, sport: 'badminton', skill_level: 'intermediate', place: 'x', scheduled_date: tomorrow, time_slot: 'evening' } });
  assert.ok(late.status >= 400, 'a deleted account cannot post');
  assert.ok((await api('/v1/account/delete', { method: 'POST', token: ta, body: { confirm: 'DELETE' } })).status >= 400, 'cannot delete twice');

  // The same phone number can sign up again, as a brand-new player
  const again = await signIn(num);
  assert.notEqual(again.user.id, A.user.id);
});

test('scheduled jobs: expire stale posts and requests, purge dead auth rows; one runner at a time', { skip }, async () => {
  const { runJobsOnce } = await import('../src/modules/jobs/runner.js');
  const A = await signIn();
  const B = await signIn();
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  // Operator inserts (the app can't create past-dated posts)
  const stale = (await c.db.query(`INSERT INTO public.posts (user_id, sport, skill_level, place, scheduled_date, time_slot) VALUES ($1, 'badminton', 'beginner', 'Adyar court', $2, 'evening') RETURNING id`, [A.user.id, yesterday])).rows[0].id;
  const fresh = (await c.db.query(`INSERT INTO public.posts (user_id, sport, skill_level, place, scheduled_date, time_slot) VALUES ($1, 'badminton', 'beginner', 'Adyar court', $2, 'evening') RETURNING id`, [A.user.id, tomorrow])).rows[0].id;
  const oldReq = (await c.db.query(`INSERT INTO public.requests (post_id, requester_id, poster_id, sport, created_at) VALUES ($1, $2, $3, 'badminton', NOW() - interval '5 days') RETURNING id`, [fresh, B.user.id, A.user.id])).rows[0].id;
  await c.db.query(`INSERT INTO apex_auth.otp_challenges (phone, code_hash, expires_at, created_at) VALUES ('919000000000', 'x', NOW() - interval '3 days', NOW() - interval '3 days')`);

  // Another instance holds the lock → this one skips
  const holder = await c.db.pool.connect();
  await holder.query('SELECT pg_advisory_lock(74657202)');
  assert.equal(await runJobsOnce(c.db, c.logger), null, 'skipped while another instance runs');
  await holder.query('SELECT pg_advisory_unlock(74657202)');
  holder.release();

  const out = await runJobsOnce(c.db, c.logger);
  assert.ok(out.maintenance.posts_expired >= 1);
  assert.ok(out.maintenance.requests_expired >= 1);
  assert.ok(out.maintenance.otps_purged >= 1);
  assert.equal((await c.db.query('SELECT status FROM public.posts WHERE id = $1', [stale])).rows[0].status, 'expired');
  assert.equal((await c.db.query('SELECT status FROM public.posts WHERE id = $1', [fresh])).rows[0].status, 'open');
  assert.equal((await c.db.query('SELECT status FROM public.requests WHERE id = $1', [oldReq])).rows[0].status, 'expired');

  // Not callable through the public API
  assert.ok((await rpc(A.access_token, 'apex_run_maintenance', {})).status >= 400);
  // Idempotent
  const again = await runJobsOnce(c.db, c.logger);
  assert.equal(again.maintenance.posts_expired, 0);
});

test('payments: hold → checkout → signed webhook → confirmed; refunds; holds; abuse refused', { skip }, async () => {
  const { signMock } = await import('../src/providers/payments.js');
  const config2 = loadConfig({
    NODE_ENV: 'test', DATABASE_URL: DB, JWT_SECRET: 'test-secret-test-secret-test-secret-1234',
    SMS_PROVIDER: 'memory', STORAGE_DRIVER: 'local', STORAGE_LOCAL_DIR: storageDir,
    OTP_RESEND_SECONDS: '0', OTP_MAX_PER_HOUR: '1000', RATE_LIMIT_MAX: '100000', AUTH_RATE_LIMIT_MAX: '100000', LOG_LEVEL: 'error',
    PAYMENT_PROVIDER: 'mock', PAYMENT_RETURN_URL: 'http://localhost:8080/#/profile', JOBS_ENABLED: 'false'
  });
  const c2 = createContainer(config2, { logger: createLogger('error'), sms: c.sms });
  await c2.schemaCache.load();
  const srv = c2.app.listen(0);
  await new Promise((r) => srv.once('listening', r));
  const base2 = `http://127.0.0.1:${srv.address().port}`;
  const call = async (p, { method = 'GET', token, body, raw, headers = {} } = {}) => {
    const res = await fetch(base2 + p, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) {}
    return { status: res.status, json, text };
  };
  const hook = (payload) => {
    const raw = Buffer.from(JSON.stringify(payload));
    return call('/v1/payments/webhook/mock', { method: 'POST', raw, headers: { 'Content-Type': 'application/json', 'x-mock-signature': signMock(c2.gateway, raw) } });
  };
  // A random day in the 14-day window per run, so repeated runs on one database don't collide
  const slotDate = new Date(Date.now() + (2 + Math.floor(Math.random() * 11)) * 86400000).toISOString().slice(0, 10);
  const book = (token, hour, turf = 'turf-guindy-ace', sport = 'tennis') =>
    call('/v1/rpc/rpc_book_turf', { method: 'POST', token, body: { p_turf_id: turf, p_sport: sport, p_date: slotDate, p_hour: hour } });

  const testUsers = [];
  const track = (s) => (testUsers.push(s.user.id), s);
  try {
    await c2.payments.syncPlatformSettings();
    const cfg = await call('/v1/payments/config');
    assert.deepEqual([cfg.json.enabled, cfg.json.provider, cfg.json.currency], [true, 'mock', 'INR']);

    const A = track(await signIn());
    const B = track(await signIn());
    const ta = A.access_token;

    // 1. Booking now HOLDS the court until paid
    const takenAt = async (hour) => (await c.db.query("SELECT public.apex_courts_taken('turf-guindy-ace', $1, $2) AS n", [slotDate, hour])).rows[0].n;
    const before9 = await takenAt(9);
    const held = await book(ta, 9);
    assert.equal(held.status, 200, held.text);
    const booking = held.json.data;
    assert.equal(booking.status, 'pending_payment');
    assert.equal(booking.payment, 'online');
    assert.ok(new Date(booking.hold_expires_at) > new Date());
    const avail = await call('/v1/rpc/rpc_turf_availability', { method: 'POST', token: B.access_token, body: { p_turf_id: 'turf-guindy-ace', p_from: booking.booking_date, p_to: booking.booking_date } });
    assert.equal(avail.json.data.find((x) => x.slot_hour === 9)?.booked, before9 + 1, 'a hold occupies the court for other players');

    // 2. Checkout (resumable), only for your own booking
    const co = await call('/v1/payments/checkout', { method: 'POST', token: ta, body: { booking_id: booking.id } });
    assert.equal(co.status, 200, co.text);
    const pay = co.json.payment;
    assert.deepEqual([pay.status, pay.amount_minor, pay.currency, pay.provider], ['created', 60000, 'INR', 'mock']);
    assert.equal((await call('/v1/payments/checkout', { method: 'POST', token: ta, body: { booking_id: booking.id } })).json.payment.id, pay.id, 'resumes the same checkout');
    assert.equal((await call('/v1/payments/checkout', { method: 'POST', token: B.access_token, body: { booking_id: booking.id } })).status, 404, "can't pay for someone else's booking");

    // 3. Players can't touch money tables or call the state functions
    const forge = await call('/v1/db/query', { method: 'POST', token: ta, body: { table: 'payments', action: 'update', values: { status: 'paid' }, filters: [{ column: 'id', op: 'eq', value: pay.id }] } });
    assert.ok(forge.status >= 400, 'no direct writes to payments');
    assert.ok((await call('/v1/rpc/apex_payment_succeeded', { method: 'POST', token: ta, body: { p_payment_id: pay.id } })).status >= 400);
    const confirmMyself = await call('/v1/db/query', { method: 'POST', token: ta, body: { table: 'turf_bookings', action: 'update', values: { status: 'confirmed' }, filters: [{ column: 'id', op: 'eq', value: booking.id }] } });
    assert.ok(confirmMyself.status >= 400 || (await c.db.query('SELECT status FROM public.turf_bookings WHERE id = $1', [booking.id])).rows[0].status === 'pending_payment', "can't confirm your own booking");
    // Verify asks the gateway: mock says "not paid yet" → still created
    assert.equal((await call(`/v1/payments/${pay.id}/verify`, { method: 'POST', token: ta, body: {} })).json.payment.status, 'created');

    // 4. Webhooks: forged → 400; signed → paid + confirmed; replay → duplicate
    const orderId = (await c.db.query('SELECT provider_order_id FROM public.payments WHERE id = $1', [pay.id])).rows[0].provider_order_id;
    const forged = await call('/v1/payments/webhook/mock', { method: 'POST', raw: Buffer.from(JSON.stringify({ id: 'evil', outcome: 'paid', order_id: orderId, amount: 60000 })), headers: { 'Content-Type': 'application/json', 'x-mock-signature': 'deadbeef' } });
    assert.equal(forged.status, 400);
    assert.equal((await call('/v1/payments/webhook/razorpay', { method: 'POST', raw: Buffer.from('{}'), headers: { 'Content-Type': 'application/json' } })).status, 404, 'inactive provider endpoint is closed');
    const gatewayPayId = `mock_pay_${rnd()}${rnd()}`;
    const paidEvent = { id: `evt_${rnd()}`, type: 'payment.paid', outcome: 'paid', order_id: orderId, payment_id: gatewayPayId, amount: 60000 };
    const ok = await hook(paidEvent);
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.result, 'paid');
    assert.equal((await hook(paidEvent)).json.duplicate, true, 'the same event is applied once');
    const st = await call(`/v1/payments/${pay.id}`, { token: ta });
    assert.deepEqual([st.json.payment.status, st.json.booking.status], ['paid', 'confirmed']);
    assert.equal((await c.db.query("SELECT count(*)::int AS n FROM public.notifications WHERE user_id = $1 AND type = 'payment_received'", [A.user.id])).rows[0].n, 1);
    assert.equal((await call(`/v1/payments/${pay.id}`, { token: B.access_token })).status, 404, "B can't see A's payment");

    // 5. Wrong amount → failed, booking stays held
    const h2 = (await book(ta, 10)).json.data;
    const p2 = (await call('/v1/payments/checkout', { method: 'POST', token: ta, body: { booking_id: h2.id } })).json.payment;
    const o2 = (await c.db.query('SELECT provider_order_id FROM public.payments WHERE id = $1', [p2.id])).rows[0].provider_order_id;
    assert.equal((await hook({ id: `evt_${rnd()}`, outcome: 'paid', order_id: o2, amount: 100 })).json.result, 'amount_mismatch');
    assert.equal((await c.db.query('SELECT status FROM public.payments WHERE id = $1', [p2.id])).rows[0].status, 'failed');
    assert.equal((await c.db.query('SELECT status FROM public.turf_bookings WHERE id = $1', [h2.id])).rows[0].status, 'pending_payment');

    // 6. Hold expiry, then a LATE payment: re-confirmed if the court is free...
    const h3 = (await book(ta, 11)).json.data;
    const p3 = (await call('/v1/payments/checkout', { method: 'POST', token: ta, body: { booking_id: h3.id } })).json.payment;
    await c.db.query("UPDATE public.turf_bookings SET hold_expires_at = NOW() - interval '1 minute' WHERE id = $1", [h3.id]);
    const expired = (await c.db.query('SELECT public.apex_expire_payment_holds() AS r')).rows[0].r;
    assert.ok(expired.holds_released >= 1);
    assert.equal((await c.db.query('SELECT status FROM public.turf_bookings WHERE id = $1', [h3.id])).rows[0].status, 'cancelled');
    assert.equal((await call('/v1/payments/checkout', { method: 'POST', token: ta, body: { booking_id: h3.id } })).json.error.code, 'HOLD_EXPIRED');
    // the checkout row expired with the hold; money arriving anyway must not be lost
    await c.db.query("UPDATE public.payments SET status = 'created' WHERE id = $1", [p3.id]);
    const o3 = (await c.db.query('SELECT provider_order_id FROM public.payments WHERE id = $1', [p3.id])).rows[0].provider_order_id;
    assert.equal((await hook({ id: `evt_${rnd()}`, outcome: 'paid', order_id: o3, amount: 60000 })).json.result, 'paid');
    assert.equal((await c.db.query('SELECT status FROM public.turf_bookings WHERE id = $1', [h3.id])).rows[0].status, 'confirmed', 'late payment re-confirmed a free court');

    // ...or refund_due if the court was taken meanwhile
    const h4 = (await book(ta, 12)).json.data;
    const p4 = (await call('/v1/payments/checkout', { method: 'POST', token: ta, body: { booking_id: h4.id } })).json.payment;
    await c.db.query("UPDATE public.turf_bookings SET hold_expires_at = NOW() - interval '1 minute' WHERE id = $1", [h4.id]);
    await c.db.query('SELECT public.apex_expire_payment_holds()');
    const courts = (await c.db.query("SELECT courts FROM public.turfs WHERE id = 'turf-guindy-ace'")).rows[0].courts;
    const free = courts - (await takenAt(12));
    for (let i = 0; i < free; i++) {
      const other = track(await signIn());
      await c.db.query(`INSERT INTO public.turf_bookings (code, user_id, turf_id, sport, booking_date, slot_hour, price) VALUES ($1, $2, 'turf-guindy-ace', 'tennis', $3, 12, 600)`, [`APX-F${i}${rnd().slice(0, 3)}`, other.user.id, h4.booking_date]);
    }
    await c.db.query("UPDATE public.payments SET status = 'created' WHERE id = $1", [p4.id]);
    const o4 = (await c.db.query('SELECT provider_order_id FROM public.payments WHERE id = $1', [p4.id])).rows[0].provider_order_id;
    assert.equal((await hook({ id: `evt_${rnd()}`, outcome: 'paid', order_id: o4, amount: 60000 })).json.result, 'refund_due');

    // 7. Refunds: players can't; finance can, partial then full; gateway echo counted once
    assert.equal((await call(`/v1/payments/${pay.id}/refund`, { method: 'POST', token: ta, body: { reason: 'I want my money back' } })).status, 403);
    const email = `finance-${rnd()}@test.apex`;
    const { id: finId } = await c.auth.upsertPasswordUser(email, 'correct horse battery');
    await c.db.query(`INSERT INTO public.admin_users (user_id, email, full_name, role_id) VALUES ($1, $2, 'Fin', 'finance_admin')`, [finId, email]);
    const fin = (await call('/v1/auth/token', { method: 'POST', body: { grant_type: 'password', email, password: 'correct horse battery' } })).json.access_token;
    assert.equal((await call(`/v1/payments/${pay.id}/refund`, { method: 'POST', token: fin, body: { reason: 'x' } })).status, 400, 'reason required');
    assert.equal((await call(`/v1/payments/${pay.id}/refund`, { method: 'POST', token: fin, body: { amount_minor: 999999, reason: 'Too much money' } })).status, 400, "can't refund more than was paid");
    const part = await call(`/v1/payments/${pay.id}/refund`, { method: 'POST', token: fin, body: { amount_minor: 20000, reason: 'Court lights failed for 20 minutes' } });
    assert.equal(part.status, 200, part.text);
    assert.equal(part.json.result, 'partially_refunded');
    const refundId = (await c.db.query('SELECT provider_refund_id FROM public.payment_refunds WHERE payment_id = $1', [pay.id])).rows[0].provider_refund_id;
    const echo = await hook({ id: `evt_${rnd()}`, outcome: 'refunded', payment_id: gatewayPayId, refunds: [{ refundId, amountMinor: 20000 }] });
    assert.equal(echo.json.result, 'duplicate', 'gateway echo of the same refund is not counted twice');
    assert.equal((await c.db.query('SELECT refunded_minor FROM public.payments WHERE id = $1', [pay.id])).rows[0].refunded_minor, 20000);
    const rest = await call(`/v1/payments/${pay.id}/refund`, { method: 'POST', token: fin, body: { reason: 'Cancelled by venue, full refund' } });
    assert.equal(rest.json.result, 'refunded');
    assert.equal((await c.db.query('SELECT status FROM public.turf_bookings WHERE id = $1', [booking.id])).rows[0].status, 'cancelled', 'fully refunded booking is released');
    assert.equal((await c.db.query("SELECT count(*)::int AS n FROM public.admin_audit_logs WHERE action = 'payment.refund' AND entity_id = $1", [pay.id])).rows[0].n, 2, 'both refunds audited');
    assert.equal((await call(`/v1/payments/${pay.id}/refund`, { method: 'POST', token: fin, body: { reason: 'one more time please' } })).status, 409, 'nothing left to refund');

    // 8. A player cancelling a PAID booking → refund_due for finance
    const cancel = await call('/v1/rpc/rpc_cancel_turf_booking', { method: 'POST', token: ta, body: { p_booking_id: h3.id } });
    assert.equal(cancel.status, 200, cancel.text);
    assert.equal((await c.db.query('SELECT status FROM public.payments WHERE id = $1', [p3.id])).rows[0].status, 'refund_due');

    // 9. The dev-only simulator behaves like the gateway
    const h5 = (await book(ta, 13)).json.data;
    const p5 = (await call('/v1/payments/checkout', { method: 'POST', token: ta, body: { booking_id: h5.id } })).json.payment;
    const sim = await call(`/v1/payments/${p5.id}/mock-complete`, { method: 'POST', token: ta, body: { outcome: 'paid' } });
    assert.deepEqual([sim.json.payment.status, sim.json.booking.status], ['paid', 'confirmed']);
  } finally {
    // Leave the shared database as we found it: payments off, our courts free
    await c.db.query('DELETE FROM public.payment_refunds WHERE payment_id IN (SELECT id FROM public.payments WHERE user_id = ANY($1))', [testUsers]);
    await c.db.query('DELETE FROM public.payment_events WHERE payment_id IN (SELECT id FROM public.payments WHERE user_id = ANY($1))', [testUsers]);
    await c.db.query('UPDATE public.turf_bookings SET payment_id = NULL WHERE user_id = ANY($1)', [testUsers]);
    await c.db.query('DELETE FROM public.payments WHERE user_id = ANY($1)', [testUsers]);
    await c.db.query('DELETE FROM public.turf_bookings WHERE user_id = ANY($1)', [testUsers]);
    await c.db.query("UPDATE public.platform_settings SET payments_provider = 'none' WHERE id = 1");
    srv.closeAllConnections?.();
    srv.close();
    await c2.db.end();
  }
});

test('partner portal: register → upload → submit → admin review → bookable → desk + private realtime', { skip }, async () => {
  const P = await signIn();
  const pt = P.access_token;
  const uid = P.user.id;
  const player = await signIn();
  const other = await signIn();
  const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  const email = `tm-${rnd()}@test.apex`;
  let turfId;
  try {
    // 1. Wizard steps through the RPC (no direct table writes)
    assert.equal((await q(pt, { table: 'partners', action: 'insert', values: { id: uid, status: 'approved' } })).status >= 400, true, 'partners are not directly writable');
    const s1 = await rpc(pt, 'rpc_save_partner_step', { p_step: 1, p_payload: { business_name: 'Test Arena LLP', contact_name: 'Desk Owner', business_email: 'desk@test.apex' } });
    assert.equal(s1.status, 200, s1.text);
    assert.equal(s1.json.data.partner.status, 'draft');
    const s2 = await rpc(pt, 'rpc_save_partner_step', { p_step: 2, p_payload: { venue_name: 'Test Arena', address: '12 Test Street, Velachery', area: 'Velachery', city: 'Chennai', pin_code: '600042' } });
    assert.equal(s2.status, 200, s2.text);
    turfId = s2.json.data.turf.id;
    assert.equal(s2.json.data.turf.is_active, false, 'new venue is hidden until approved');
    assert.equal((await rpc(pt, 'rpc_save_partner_step', { p_step: 3, p_payload: { sports: [{ sport: 'badminton', courts: 2, surface: 'Wooden', price_per_hour: 400 }] } })).status, 200);
    assert.equal((await rpc(pt, 'rpc_save_partner_step', { p_step: 4, p_payload: { open_hour: 6, close_hour: 23, prices: { badminton: 450 }, amenities: ['Parking'] } })).status, 200);

    // 2. Uploads: public photo + private proof document
    const img = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9, 9]);
    const photo = await api(`/v1/storage/object/venue-photos/${uid}/photo_1.jpg`, { method: 'PUT', token: pt, raw: img, headers: { 'Content-Type': 'image/jpeg' } });
    assert.equal(photo.status, 200, photo.text);
    assert.equal((await api(`/v1/storage/object/venue-photos/${uid}/x.jpg`, { method: 'PUT', token: other.access_token, raw: img, headers: { 'Content-Type': 'image/jpeg' } })).status, 403);
    const pdf = Buffer.from('%PDF-1.4 test');
    const doc = await api(`/v1/storage/object/partner-docs/${uid}/proof_1.pdf`, { method: 'PUT', token: pt, raw: pdf, headers: { 'Content-Type': 'application/pdf' } });
    assert.equal(doc.status, 200, doc.text);
    assert.equal((await api(`/v1/storage/public/partner-docs/${uid}/proof_1.pdf`)).status >= 400, true, 'private bucket is not public');

    const badPhotos = await rpc(pt, 'rpc_save_partner_step', { p_step: 5, p_payload: { photos: ['https://evil.example/x.jpg'], proof_doc_path: `${uid}/proof_1.pdf` } });
    assert.match(badPhotos.text, /Partner app/);
    const noDoc = await rpc(pt, 'rpc_save_partner_step', { p_step: 5, p_payload: { photos: [photo.json.publicUrl], proof_doc_path: `${uid}/missing.pdf` } });
    assert.match(noDoc.text, /not found/);
    const s5 = await rpc(pt, 'rpc_save_partner_step', { p_step: 5, p_payload: { photos: [photo.json.publicUrl], proof_doc_path: `${uid}/proof_1.pdf`, proof_doc_name: 'lease.pdf', proof_doc_type: 'application/pdf', proof_doc_size: pdf.length } });
    assert.equal(s5.status, 200, s5.text);
    assert.equal(s5.json.data.partner.completion_percentage, 100);

    // 3. Signed links to the private doc: owner yes, stranger no
    const own = await api(`/v1/storage/object/sign/partner-docs/${uid}/proof_1.pdf`, { method: 'POST', token: pt, body: { expiresIn: 60 } });
    assert.equal(own.status, 200, own.text);
    const signedPath = new URL(own.json.signedUrl).pathname + new URL(own.json.signedUrl).search;
    const dl = await fetch(base + signedPath);
    assert.equal(dl.status, 200);
    assert.deepEqual(Buffer.from(await dl.arrayBuffer()), pdf);
    assert.equal((await fetch(base + signedPath.replace(/token=[^&]+/, 'token=forged'))).status >= 400, true, 'forged token refused');
    assert.equal((await api(`/v1/storage/object/sign/partner-docs/${uid}/proof_1.pdf`, { method: 'POST', token: other.access_token, body: {} })).status >= 400, true, "a stranger can't sign the partner's doc");

    // 4. Submit; a draft venue is invisible to players
    assert.equal((await rpc(pt, 'rpc_submit_partner_for_review', { p_agreement_accepted: false })).status >= 400, true);
    const sub = await rpc(pt, 'rpc_submit_partner_for_review', { p_agreement_accepted: true });
    assert.equal(sub.status, 200, sub.text);
    const hidden = await q(player.access_token, { table: 'turfs', select: 'id', filters: [{ column: 'id', op: 'eq', value: turfId }] });
    assert.equal(hidden.json.data.length, 0, 'pending venue is not listed');
    assert.equal((await rpc(player.access_token, 'rpc_book_turf', { p_turf_id: turfId, p_sport: 'badminton', p_date: date, p_hour: 18 })).status >= 400, true, 'pending venue is not bookable');

    // 5. Admin review (turf_manager has partners.read + partners.review)
    const { id: adminId } = await c.auth.upsertPasswordUser(email, 'correct horse battery');
    await c.db.query(`INSERT INTO public.admin_users (user_id, email, full_name, role_id) VALUES ($1, $2, 'Turf Manager', 'turf_manager')`, [adminId, email]);
    const at = (await api('/v1/auth/token', { method: 'POST', body: { grant_type: 'password', email, password: 'correct horse battery' } })).json.access_token;
    assert.equal((await rpc(player.access_token, 'admin_list_partners', {})).status >= 400, true, 'players cannot list partners');
    const list = await rpc(at, 'admin_list_partners', { p_status: 'pending_review', p_search: 'Test Arena' });
    assert.equal(list.status, 200, list.text);
    assert.ok(list.json.data.rows.some((r) => r.id === uid && r.photo_count === 1));
    const detail = await rpc(at, 'admin_get_partner', { p_partner_id: uid });
    assert.equal(detail.json.data.turf.id, turfId);
    assert.equal(detail.json.data.sports[0].price_per_hour, 450);
    const adminSign = await api(`/v1/storage/object/sign/partner-docs/${uid}/proof_1.pdf`, { method: 'POST', token: at, body: {} });
    assert.equal(adminSign.status, 200, 'reviewer can open the proof document');
    assert.equal((await rpc(at, 'admin_review_partner', { p_partner_id: uid, p_decision: 'approved', p_reason: 'ok' })).status >= 400, true, 'reason required');
    assert.equal((await rpc(at, 'admin_review_partner', { p_partner_id: uid, p_decision: 'suspended', p_reason: 'not yet approved' })).status >= 400, true, 'invalid transition');

    const live = listen(pt);
    await live.ready;
    const ok = await rpc(at, 'admin_review_partner', { p_partner_id: uid, p_decision: 'approved', p_reason: 'Documents verified on call' });
    assert.equal(ok.status, 200, ok.text);
    assert.ok(await live.waitFor((e) => e.table === 'partners' && e.new?.status === 'approved'), 'partner hears the decision live');
    const note = await q(pt, { table: 'notifications', select: 'type', filters: [{ column: 'user_id', op: 'eq', value: uid }, { column: 'type', op: 'eq', value: 'partner_approved' }] });
    assert.equal(note.json.data.length, 1);
    const hist = await rpc(at, 'admin_get_partner', { p_partner_id: uid });
    assert.equal(hist.json.data.history[0].action, 'partner.approve');

    // 6. Now listed (FK-column embed) and bookable by players; not by the owner
    const shown = await q(player.access_token, { table: 'turfs', select: 'id, partners:owner_partner_id(status), turf_sports(sport, price_per_hour)', filters: [{ column: 'id', op: 'eq', value: turfId }] });
    assert.equal(shown.status, 200, shown.text);
    assert.equal(shown.json.data.length, 1, 'approved venue is listed for players');
    assert.equal(shown.json.data[0].partners, null, "players can't read the partner's record");
    assert.equal(shown.json.data[0].turf_sports[0].price_per_hour, 450, 'sports of an approved venue are public');
    const asAdmin = await q(at, { table: 'turfs', select: 'id, partners:owner_partner_id(status)', filters: [{ column: 'id', op: 'eq', value: turfId }] });
    assert.equal(asAdmin.json.data[0].partners.status, 'approved', 'FK-column embed resolves');
    assert.equal((await rpc(pt, 'rpc_book_turf', { p_turf_id: turfId, p_sport: 'badminton', p_date: date, p_hour: 18 })).status >= 400, true, "can't book your own venue");
    const book = await rpc(player.access_token, 'rpc_book_turf', { p_turf_id: turfId, p_sport: 'badminton', p_date: date, p_hour: 18 });
    assert.equal(book.status, 200, book.text);
    assert.equal(Number(book.json.data.price), 450, 'per-sport price');
    const ev = await live.waitFor((e) => e.table === 'turf_bookings' && e.new?.id === book.json.data.id);
    assert.ok(ev, 'partner gets the booking live');
    assert.equal(ev.new.user_id, undefined, "the partner's copy hides who booked");

    // 7. Desk: the partner sees and checks in their booking; strangers can't
    const desk = await rpc(pt, 'rpc_partner_bookings', { p_tab: 'upcoming' });
    assert.equal(desk.status, 200, desk.text);
    assert.ok(desk.json.data.rows.some((r) => r.id === book.json.data.id));
    assert.equal((await rpc(other.access_token, 'rpc_checkin_booking', { p_booking_id: book.json.data.id })).status >= 400, true);
    const chk = await rpc(pt, 'rpc_checkin_booking', { p_booking_id: book.json.data.id, p_payment_collected: true });
    assert.equal(chk.status, 200, chk.text);
    assert.equal(chk.json.data.status, 'checked_in');
    assert.equal((await q(pt, { table: 'turf_bookings', action: 'update', values: { status: 'completed' }, filters: [{ column: 'id', op: 'eq', value: book.json.data.id }] })).status >= 400, true, 'bookings change only through RPCs');

    // 8. Suspension hides the venue again
    assert.equal((await rpc(at, 'admin_review_partner', { p_partner_id: uid, p_decision: 'suspended', p_reason: 'Complaints under review' })).status, 200);
    const gone = await q(player.access_token, { table: 'turfs', select: 'id', filters: [{ column: 'id', op: 'eq', value: turfId }] });
    assert.equal(gone.json.data.length, 0);
    live.close();
  } finally {
    if (turfId) await c.db.query('DELETE FROM public.turf_bookings WHERE turf_id = $1', [turfId]);
    await c.db.query('DELETE FROM public.admin_users WHERE email = $1', [email]);
  }
});

test('disputes go to admin review (max 16 Elo), Super Admin Elo adjust, players delete own notifications', { skip }, async () => {
  const A = await signIn();
  const B = await signIn();
  await completeProfile(A, 'Disputer A');
  await completeProfile(B, 'Disputer B');
  const setRating = (id, r) => c.db.query(`BEGIN; SELECT set_config('apex.allow_rating_write', 'true', true);
    UPDATE public.profiles SET sports_ratings = jsonb_set(coalesce(sports_ratings, '{}'), '{badminton}', '${Number(r)}') WHERE id = '${id}'; COMMIT;`);
  const rating = async (id) => Number((await c.db.query("SELECT sports_ratings->>'badminton' AS r FROM public.profiles WHERE id = $1", [id])).rows[0].r);
  await setRating(A.user.id, 700);
  await setRating(B.user.id, 1300);

  const post = (await q(A.access_token, { table: 'posts', action: 'insert', select: 'id', values: { user_id: A.user.id, sport: 'badminton', skill_level: 'intermediate', place: 'Adyar court', scheduled_date: istDate(), time_slot: 'evening' } })).json.data[0].id;
  const req = (await q(B.access_token, { table: 'requests', action: 'insert', select: 'id', values: { post_id: post, requester_id: B.user.id, poster_id: A.user.id, sport: 'badminton' } })).json.data[0].id;
  assert.equal((await rpc(A.access_token, 'rpc_accept_match_request', { p_request_id: req })).status, 200);
  const matchId = (await q(A.access_token, { table: 'matches', select: 'id', filters: [{ column: 'post_id', op: 'eq', value: post }] })).json.data[0].id;

  // A claims the win, B disputes: the claim is kept for review and ratings don't move
  assert.equal((await rpc(A.access_token, 'rpc_report_match_result', { p_match_id: matchId, p_winner_id: A.user.id })).status, 200);
  assert.equal((await rpc(A.access_token, 'rpc_dispute_match_result', { p_match_id: matchId })).status >= 400, true, "the reporter can't dispute their own claim");
  assert.equal((await rpc(B.access_token, 'rpc_dispute_match_result', { p_match_id: matchId })).status, 200);
  assert.equal(await rating(A.user.id), 700);

  // Blocking the opponent doesn't escape the review
  assert.equal((await rpc(B.access_token, 'rpc_block_user', { p_target_id: A.user.id })).status, 200);
  const held = (await c.db.query('SELECT status, result_status, reported_winner_id FROM public.matches WHERE id = $1', [matchId])).rows[0];
  assert.deepEqual([held.status, held.result_status, held.reported_winner_id], ['active', 'disputed', A.user.id]);
  await c.db.query('DELETE FROM public.blocked_users WHERE user_id = $1', [B.user.id]);

  // Super Admin awards the disputed win: capped at 16 (uncapped K=32 would be ~31 here)
  const email = `sa-${rnd()}@test.apex`;
  const { id: adminId } = await c.auth.upsertPasswordUser(email, 'correct horse battery');
  await c.db.query(`INSERT INTO public.admin_users (user_id, email, full_name, role_id) VALUES ($1, $2, 'Super', 'super_admin')`, [adminId, email]);
  const sa = (await api('/v1/auth/token', { method: 'POST', body: { grant_type: 'password', email, password: 'correct horse battery' } })).json.access_token;
  const award = await rpc(sa, 'admin_resolve_match', { p_match_id: matchId, p_action: 'award', p_winner_id: A.user.id, p_reason: 'Opponent admitted the loss on call' });
  assert.equal(award.status, 200, award.text);
  assert.equal(award.json.data.delta, 16);
  assert.deepEqual([await rating(A.user.id), await rating(B.user.id)], [716, 1284]);

  // Direct Elo adjust: Super Admin only, bounded, audited, the player is told
  const adj = await rpc(sa, 'admin_adjust_rating', { p_user_id: A.user.id, p_sport: 'badminton', p_delta: 50, p_reason: 'Tournament result entered by hand' });
  assert.equal(adj.status, 200, adj.text);
  assert.equal(await rating(A.user.id), 766);
  assert.equal((await rpc(sa, 'admin_adjust_rating', { p_user_id: A.user.id, p_sport: 'badminton', p_delta: 0, p_reason: 'no change at all' })).status >= 400, true);
  assert.equal((await rpc(sa, 'admin_adjust_rating', { p_user_id: A.user.id, p_sport: 'chess', p_delta: 5, p_reason: 'unknown sport here' })).status >= 400, true);
  assert.equal((await rpc(A.access_token, 'admin_adjust_rating', { p_user_id: A.user.id, p_sport: 'badminton', p_delta: 500, p_reason: 'give myself points' })).status >= 400, true, 'players cannot adjust ratings');
  const hist = (await c.db.query("SELECT delta FROM public.rating_history WHERE user_id = $1 AND source = 'admin_correction'", [A.user.id])).rows;
  assert.deepEqual(hist.map((h) => h.delta), [50]);
  assert.equal((await c.db.query("SELECT count(*)::int AS n FROM public.admin_audit_logs WHERE action = 'rating.adjust' AND entity_id = $1", [A.user.id])).rows[0].n, 1);

  // Inbox: delete one, then the rest; never someone else's
  const mine = (await q(A.access_token, { table: 'notifications', select: 'id, type', filters: [{ column: 'user_id', op: 'eq', value: A.user.id }] })).json.data;
  assert.ok(mine.some((n) => n.type === 'account_notice'), 'player told about the Elo change');
  const theirs = (await q(B.access_token, { table: 'notifications', select: 'id', filters: [{ column: 'user_id', op: 'eq', value: B.user.id }] })).json.data;
  assert.ok(theirs.length > 0);
  await q(A.access_token, { table: 'notifications', action: 'delete', filters: [{ column: 'id', op: 'eq', value: theirs[0].id }] });
  assert.equal((await c.db.query('SELECT count(*)::int AS n FROM public.notifications WHERE id = $1', [theirs[0].id])).rows[0].n, 1, "can't delete another player's notification");
  const one = await q(A.access_token, { table: 'notifications', action: 'delete', filters: [{ column: 'id', op: 'eq', value: mine[0].id }] });
  assert.equal(one.status, 200, one.text);
  const all = await q(A.access_token, { table: 'notifications', action: 'delete', filters: [{ column: 'user_id', op: 'eq', value: A.user.id }] });
  assert.equal(all.status, 200, all.text);
  assert.equal((await c.db.query('SELECT count(*)::int AS n FROM public.notifications WHERE user_id = $1', [A.user.id])).rows[0].n, 0);
  await c.db.query('DELETE FROM public.admin_users WHERE email = $1', [email]);
});

// ---- Migration 030: rules the database enforces itself ----

/** An admin of the given role, signed in with a password; returns the access token */
async function adminToken(role) {
  const email = `admin-${rnd()}@test.apex`;
  const { id } = await c.auth.upsertPasswordUser(email, 'correct horse battery');
  await c.db.query(`INSERT INTO public.admin_users (user_id, email, full_name, role_id) VALUES ($1, $2, 'Test Admin', $3)`, [id, email, role]);
  const s = await api('/v1/auth/token', { method: 'POST', body: { grant_type: 'password', email, password: 'correct horse battery' } });
  assert.equal(s.status, 200, s.text);
  return s.json.access_token;
}

test('posting rules live in the database: complete profile, real sport, no past date, 5 open per sport', { skip }, async () => {
  const P = await signIn();
  const t = P.access_token;
  const post = (values) => q(t, { table: 'posts', action: 'insert', select: 'id', values: { user_id: P.user.id, sport: 'tennis', skill_level: 'beginner', place: 'Rule Ct', scheduled_date: istDate(1), time_slot: 'morning', ...values } });

  const early = await post({});
  assert.equal(early.status, 400);
  assert.match(early.json.error.message, /Complete your profile/);

  await completeProfile(P, 'Rule Keeper');
  const fake = await post({ sport: 'cricket' });
  assert.equal(fake.status, 400);
  assert.match(fake.json.error.message, /APEX sports/);
  const past = await post({ scheduled_date: istDate(-1) });
  assert.equal(past.status, 400);
  assert.match(past.json.error.message, /today or a later date/);

  const ids = [];
  for (let i = 0; i < 5; i++) {
    const r = await post({});
    assert.equal(r.status, 200, r.text);
    ids.push(r.json.data[0].id);
  }
  const sixth = await post({});
  assert.equal(sixth.status, 400);
  assert.match(sixth.json.error.message, /at most 5 open games/);
  assert.equal((await post({ sport: 'badminton' })).status, 200, 'the limit is per sport');

  // Cancelling one frees a slot; reopening it while 5 are open again is refused
  assert.equal((await q(t, { table: 'posts', action: 'update', values: { status: 'cancelled' }, filters: [{ column: 'id', op: 'eq', value: ids[0] }] })).status, 200);
  assert.equal((await post({})).status, 200);
  const reopen = await q(t, { table: 'posts', action: 'update', values: { status: 'open' }, filters: [{ column: 'id', op: 'eq', value: ids[0] }] });
  assert.equal(reopen.status, 400);

  // Moving a game into the past is refused too
  const back = await q(t, { table: 'posts', action: 'update', values: { scheduled_date: istDate(-2) }, filters: [{ column: 'id', op: 'eq', value: ids[1] }] });
  assert.equal(back.status, 400);
});

test('bans are complete: sessions revoked, sign-in, chat and results blocked; reactivation lifts it', { skip }, async () => {
  const num = phone();
  const A = await signIn(num);
  const B = await signIn();
  await completeProfile(A, 'Banned Soon');
  await completeProfile(B, 'Opponent');
  const admin = await adminToken('super_admin');

  const openPost = (await q(A.access_token, { table: 'posts', action: 'insert', select: 'id', values: { user_id: A.user.id, sport: 'badminton', skill_level: 'intermediate', place: 'Ban Ct', scheduled_date: istDate(1), time_slot: 'evening' } })).json.data[0].id;
  const match = (await c.db.query(`INSERT INTO public.matches (player1_id, player2_id, sport, scheduled_date, time_slot) VALUES ($1, $2, 'badminton', $3, 'evening') RETURNING id`, [A.user.id, B.user.id, istDate()])).rows[0].id;
  const say = (who, text) => q(who.access_token, { table: 'messages', action: 'insert', values: { match_id: match, sender_id: who.user.id, content: text } });
  assert.equal((await say(A, 'see you there')).status, 200);

  const ban = await rpc(admin, 'admin_set_player_status', { p_user_id: A.user.id, p_status: 'banned', p_reason: 'Repeated abuse in chat' });
  assert.equal(ban.status, 200, ban.text);

  const u = (await c.db.query('SELECT banned_until FROM auth.users WHERE id = $1', [A.user.id])).rows[0];
  assert.ok(u.banned_until && new Date(u.banned_until).getUTCFullYear() >= 2999, 'auth user banned');
  assert.equal((await c.db.query('SELECT count(*)::int AS n FROM apex_auth.sessions WHERE user_id = $1 AND revoked_at IS NULL', [A.user.id])).rows[0].n, 0, 'sessions revoked');
  assert.equal((await api('/v1/auth/token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: A.refresh_token } })).status >= 400, true, 'refresh refused');
  assert.equal((await c.db.query('SELECT status FROM public.posts WHERE id = $1', [openPost])).rows[0].status, 'cancelled', 'open games cancelled');

  // Until the short-lived access token expires, the database itself refuses chat and results
  const chat = await say(A, 'still here');
  assert.ok(chat.status >= 400, `${chat.status} ${chat.text}`);
  const report = await rpc(A.access_token, 'rpc_report_match_result', { p_match_id: match, p_winner_id: A.user.id });
  assert.ok(report.status >= 400, report.text);
  assert.equal((await say(B, 'hello?')).status, 200, 'the other player is unaffected');

  // Sign-in with the same number is refused
  assert.equal((await api('/v1/auth/otp', { method: 'POST', body: { phone: num } })).status < 500, true);
  const code = c.sms.outbox.at(-1)?.code;
  const again = await api('/v1/auth/verify', { method: 'POST', body: { phone: num, token: code } });
  assert.notEqual(again.status, 200, 'banned number cannot sign in');

  // Reactivation lifts the ban
  assert.equal((await rpc(admin, 'admin_set_player_status', { p_user_id: A.user.id, p_status: 'active', p_reason: 'Appeal accepted' })).status, 200);
  assert.equal((await c.db.query('SELECT banned_until FROM auth.users WHERE id = $1', [A.user.id])).rows[0].banned_until, null);
  const back = await signIn(num);
  assert.equal(back.user.id, A.user.id);
  assert.equal((await say(back, 'I am back')).status, 200);
});

test('public_profiles: guests see only active players with open games; players see everyone', { skip }, async () => {
  const P = await signIn();
  const Q = await signIn();
  await completeProfile(P, 'Visible Poster');
  await completeProfile(Q, 'Quiet Player');
  assert.equal((await q(P.access_token, { table: 'posts', action: 'insert', values: { user_id: P.user.id, sport: 'snooker', skill_level: 'beginner', place: 'Cue Hall', scheduled_date: istDate(2), time_slot: 'evening' } })).status, 200);

  const seen = async (token, id) => (await q(token, { table: 'public_profiles', select: 'id', filters: [{ column: 'id', op: 'eq', value: id }] })).json.data.length;
  assert.equal(await seen(null, P.user.id), 1, 'guest sees a poster with an open game');
  assert.equal(await seen(null, Q.user.id), 0, 'guest cannot list other players');
  assert.equal(await seen(P.access_token, Q.user.id), 1, 'signed-in players still see profiles');

  // The guest feed embed keeps working
  const feed = await q(null, { table: 'posts', select: 'id, poster:public_profiles!posts_user_id_fkey(full_name)', filters: [{ column: 'user_id', op: 'eq', value: P.user.id }] });
  assert.equal(feed.status, 200, feed.text);
  assert.equal(feed.json.data[0].poster.full_name, 'Visible Poster');

  // A suspended poster disappears from the guest view (and their game is cancelled)
  await c.db.query("UPDATE public.profiles SET account_status = 'suspended' WHERE id = $1", [P.user.id]);
  assert.equal(await seen(null, P.user.id), 0);
});

test('profile lock (028) holds for players; admin_correct_player_profile is the audited way out', { skip }, async () => {
  const P = await signIn();
  await completeProfile(P, 'Mistyped Nmae');
  const self = await q(P.access_token, { table: 'profiles', action: 'update', values: { full_name: 'Fixed Name' }, filters: [{ column: 'id', op: 'eq', value: P.user.id }] });
  assert.equal(self.status, 400);
  assert.match(self.json.error.message, /name is locked/);
  const dropSport = await q(P.access_token, { table: 'profiles', action: 'update', values: { sports_experience: [] }, filters: [{ column: 'id', op: 'eq', value: P.user.id }] });
  assert.equal(dropSport.status, 400);

  const args = { p_user_id: P.user.id, p_full_name: 'Mistyped Name', p_age: 26, p_reason: 'Player asked to fix a typo' };
  assert.equal((await rpc(P.access_token, 'admin_correct_player_profile', args)).status, 403, 'players cannot call it');
  const admin = await adminToken('moderator');
  assert.equal((await rpc(admin, 'admin_correct_player_profile', { ...args, p_reason: 'x' })).status, 400, 'reason required');
  assert.equal((await rpc(admin, 'admin_correct_player_profile', { ...args, p_age: 12 })).status, 400, 'age bounds');
  const ok = await rpc(admin, 'admin_correct_player_profile', args);
  assert.equal(ok.status, 200, ok.text);

  const row = (await c.db.query('SELECT full_name, age FROM public.profiles WHERE id = $1', [P.user.id])).rows[0];
  assert.deepEqual(row, { full_name: 'Mistyped Name', age: 26 });
  const log = (await c.db.query("SELECT reason, before_data, after_data FROM public.admin_audit_logs WHERE action = 'player.correct_profile' AND entity_id = $1", [P.user.id])).rows;
  assert.equal(log.length, 1, 'audited');
  assert.equal(log[0].before_data.full_name, 'Mistyped Nmae');
  assert.equal(log[0].after_data.full_name, 'Mistyped Name');
});

test('leaderboard leaves out deleted and restricted players; tournaments need a real sport', { skip }, async () => {
  const A = await signIn();
  const B = await signIn();
  const C = await signIn();
  await completeProfile(A, 'Board One');
  await completeProfile(B, 'Board Two');
  await completeProfile(C, 'Board Three');
  const sport = 'pickleball';
  const play = (w, l) => c.db.query(
    `INSERT INTO public.matches (player1_id, player2_id, sport, status, result_status, reported_winner_id, completed_at)
     VALUES ($1, $2, $3, 'completed', 'confirmed', $1, NOW())`, [w, l, sport]);
  await play(A.user.id, B.user.id);
  await play(C.user.id, A.user.id);

  const board = async () => (await rpc(A.access_token, 'rpc_weekly_leaderboard', { p_sport: sport })).json.data.map((r) => r.user_id);
  let ids = await board();
  for (const p of [A, B, C]) assert.ok(ids.includes(p.user.id));

  await c.db.query('UPDATE public.profiles SET deleted_at = NOW() WHERE id = $1', [B.user.id]);
  await c.db.query("UPDATE public.profiles SET account_status = 'suspended' WHERE id = $1", [C.user.id]);
  ids = await board();
  assert.ok(ids.includes(A.user.id));
  assert.ok(!ids.includes(B.user.id), 'deleted player hidden');
  assert.ok(!ids.includes(C.user.id), 'restricted player hidden');

  const bad = await rpc(A.access_token, 'rpc_set_tournament_entry', { p_sport: 'cricket', p_joining: true });
  assert.equal(bad.status, 400);
  assert.equal((await rpc(A.access_token, 'rpc_set_tournament_entry', { p_sport: sport, p_joining: true })).status, 200);
  assert.equal((await rpc(C.access_token, 'rpc_set_tournament_entry', { p_sport: sport, p_joining: true })).status, 400, 'restricted players cannot enter');
});

test('dates are India time: no function or view uses the server date (CURRENT_DATE)', { skip }, async () => {
  // The server runs in UTC; between 00:00 and 05:30 IST CURRENT_DATE is still yesterday.
  // Everything uses apex_today() (Asia/Kolkata) instead. Migration 031 fixed the last one.
  const { rows } = await c.db.query(
    `SELECT p.oid::regprocedure::text AS name FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.prosrc ~* 'current_date'
     UNION ALL
     SELECT 'view ' || viewname FROM pg_views WHERE schemaname = 'public' AND definition ~* 'current_date'`
  );
  assert.deepEqual(rows.map((r) => r.name), [], 'use public.apex_today() instead of CURRENT_DATE');
});

test('matches close by themselves (032): unanswered results confirm after 48 h, unfinished matches close', { skip }, async () => {
  const { runJobsOnce } = await import('../src/modules/jobs/runner.js');
  const [A, B, C, D] = [await signIn(), await signIn(), await signIn(), await signIn()];
  await completeProfile(A, 'Auto A');
  await completeProfile(B, 'Auto B');
  await completeProfile(C, 'Auto C');
  await completeProfile(D, 'Auto D');
  const mk = async (p1, p2, date) => (await c.db.query(
    `INSERT INTO public.matches (player1_id, player2_id, sport, scheduled_date, time_slot) VALUES ($1, $2, 'badminton', $3, 'evening') RETURNING id`,
    [p1.user.id, p2.user.id, date])).rows[0].id;
  const report = async (who, match, winner) => {
    const r = await rpc(who.access_token, 'rpc_report_match_result', { p_match_id: match, p_winner_id: winner.user.id });
    assert.equal(r.status, 200, r.text);
  };
  const age = (match, hours) => c.db.query(`UPDATE public.matches SET result_reported_at = NOW() - make_interval(hours => $2) WHERE id = $1`, [match, hours]);
  const row = async (match) => (await c.db.query('SELECT status, result_status, confirmed_by_id, result_reported_at FROM public.matches WHERE id = $1', [match])).rows[0];
  const rating = async (p) => Number((await c.db.query("SELECT sports_ratings->>'badminton' AS r FROM public.profiles WHERE id = $1", [p.user.id])).rows[0].r ?? 1000);

  // 1. A reported a win 49 h ago and B never answered → confirmed, Elo applied
  const m1 = await mk(A, B, istDate());
  await report(A, m1, A);
  assert.ok((await row(m1)).result_reported_at, 'report time stamped');
  await age(m1, 49);
  const [a0, b0] = [await rating(A), await rating(B)];
  // 2. Reported 2 h ago → still waiting
  const m2 = await mk(A, C, istDate());
  await report(C, m2, C);
  await age(m2, 2);
  // 3. Disputed → left for an admin
  const m3 = await mk(A, D, istDate());
  await report(D, m3, D);
  assert.equal((await rpc(A.access_token, 'rpc_dispute_match_result', { p_match_id: m3 })).status, 200);
  await age(m3, 100);
  // 4. Played 8 days ago, no result → closed; 5. 6 days ago → still open
  const m4 = await mk(B, C, istDate(-8));
  const m5 = await mk(B, D, istDate(-6));
  // 6. The reporter is banned → not confirmed in their favour
  const m6 = await mk(C, D, istDate());
  await report(C, m6, C);
  await age(m6, 72);
  await c.db.query("UPDATE public.profiles SET account_status = 'banned' WHERE id = $1", [C.user.id]);

  const out = await runJobsOnce(c.db, c.logger);
  assert.ok(out.matches.results_auto_confirmed >= 1, JSON.stringify(out.matches));
  assert.ok(out.matches.matches_closed >= 1, JSON.stringify(out.matches));

  const r1 = await row(m1);
  assert.equal(r1.status, 'completed');
  assert.equal(r1.result_status, 'confirmed');
  assert.equal(r1.confirmed_by_id, null, 'confirmed by the server, not a player');
  assert.ok((await rating(A)) > a0 && (await rating(B)) < b0, 'Elo applied');
  assert.equal((await c.db.query('SELECT count(*)::int n FROM public.rating_history WHERE match_id = $1', [m1])).rows[0].n, 2);
  assert.equal((await c.db.query("SELECT count(*)::int n FROM public.notifications WHERE type = 'result_confirmed' AND (data->>'match_id')::uuid = $1", [m1])).rows[0].n, 2, 'both players told');

  assert.equal((await row(m2)).result_status, 'pending_confirmation', 'fresh report waits');
  assert.equal((await row(m3)).result_status, 'disputed', 'disputes are for admins');
  assert.equal((await row(m4)).status, 'cancelled', 'unfinished match closed');
  const told = (await c.db.query("SELECT user_id FROM public.notifications WHERE type = 'match_cancelled' AND (data->>'match_id')::uuid = $1 AND data->>'reason' = 'no_result'", [m4])).rows.map((r) => r.user_id).sort();
  assert.deepEqual(told, [B.user.id, C.user.id].sort(), 'both players told why');
  assert.equal((await row(m5)).status, 'active', 'not yet a week');
  assert.equal((await row(m6)).result_status, 'pending_confirmation', 'banned reporter: waits for an admin');

  // Restarting the claim restarts the clock
  const m7 = await mk(A, B, istDate());
  await report(A, m7, A);
  await age(m7, 47);
  await report(A, m7, B);
  const fresh = (await row(m7)).result_reported_at;
  assert.ok(Date.now() - new Date(fresh).getTime() < 60_000, 'changing the winner restarts the 48 h');

  // Players can't run it; running again changes nothing
  assert.ok((await rpc(A.access_token, 'apex_close_stale_matches', {})).status >= 400);
  await runJobsOnce(c.db, c.logger);
  assert.equal((await row(m1)).status, 'completed');
  assert.equal((await row(m2)).result_status, 'pending_confirmation');
});
