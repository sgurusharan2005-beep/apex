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
import { loadConfig } from '../src/config/index.js';
import { createContainer } from '../src/app.js';
import { createLogger } from '../src/lib/logger.js';

const DB = process.env.TEST_DATABASE_URL;
const skip = !DB && 'TEST_DATABASE_URL not set';

let c;
let server;
let base;
const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-storage-'));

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

test('health endpoints', { skip }, async () => {
  assert.equal((await api('/health/live')).status, 200);
  const ready = await api('/health/ready');
  assert.equal(ready.status, 200);
  assert.equal(ready.json.checks.database, 'ok');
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

  // A posts a game
  const today = new Date().toISOString().slice(0, 10);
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
  assert.equal(hijack.status, 400, hijack.text);
  assert.match(hijack.json.error.message, /Only the post author/);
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
  await q(tb, { table: 'matches', action: 'update', values: { result_status: 'pending_confirmation', reported_winner_id: A.user.id, reported_by_id: B.user.id }, filters: [{ column: 'id', op: 'eq', value: matchId }] });
  const selfConfirm = await rpc(tb, 'rpc_confirm_match_result', { p_match_id: matchId });
  assert.equal(selfConfirm.status, 400, selfConfirm.text);
  assert.match(selfConfirm.json.error.message, /Opponent must confirm/);
  const outsider = await rpc(tc, 'rpc_confirm_match_result', { p_match_id: matchId });
  assert.match(outsider.json.error.message, /not a participant/);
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
});

test('PostgREST-style aliased + hinted embeds used by the app', { skip }, async () => {
  const A = await signIn();
  const B = await signIn();
  await q(A.access_token, { table: 'profiles', action: 'update', values: { full_name: 'Poster A' }, filters: [{ column: 'id', op: 'eq', value: A.user.id }] });
  await q(B.access_token, { table: 'profiles', action: 'update', values: { full_name: 'Requester B' }, filters: [{ column: 'id', op: 'eq', value: B.user.id }] });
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

test('rpc_notify: only counterparts, only player event types; rating seeds bounded', { skip }, async () => {
  const A = await signIn();
  const B = await signIn();
  const S = await signIn(); // stranger
  const date = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const post = await q(A.access_token, { table: 'posts', action: 'insert', select: 'id', values: { user_id: A.user.id, sport: 'tennis', skill_level: 'beginner', place: 'Notify Ct', scheduled_date: date, time_slot: 'morning' } });
  await q(B.access_token, { table: 'requests', action: 'insert', values: { post_id: post.json.data[0].id, requester_id: B.user.id, poster_id: A.user.id, sport: 'tennis' } });

  // Direct inserts are still refused (no INSERT policy)
  const direct = await q(B.access_token, { table: 'notifications', action: 'insert', values: { user_id: A.user.id, type: 'new_request', title: 'x', body: 'y' } });
  assert.equal(direct.status, 403);

  const ok = await rpc(B.access_token, 'rpc_notify', { p_user_id: A.user.id, p_type: 'new_request', p_title: 'New Match Request!', p_body: 'B wants to play', p_data: { post_id: 'p1' } });
  assert.equal(ok.status, 200, ok.text);
  const inbox = await q(A.access_token, { table: 'notifications', select: 'type, data', filters: [{ column: 'user_id', op: 'eq', value: A.user.id }] });
  assert.equal(inbox.json.data[0].type, 'new_request');
  assert.equal(inbox.json.data[0].data.sender_id, B.user.id, 'sender is stamped server-side');

  const spam = await rpc(S.access_token, 'rpc_notify', { p_user_id: A.user.id, p_type: 'new_request', p_title: 'Win a prize', p_body: 'click' });
  assert.equal(spam.status, 403, 'strangers cannot notify');
  const fake = await rpc(B.access_token, 'rpc_notify', { p_user_id: A.user.id, p_type: 'account_notice', p_title: 'Your account is suspended', p_body: 'x' });
  assert.equal(fake.status, 400, 'admin-only types are refused');
  const booking = await rpc(B.access_token, 'rpc_notify', { p_user_id: A.user.id, p_type: 'booking_confirmed', p_title: 'Turf booked', p_body: 'x' });
  assert.equal(booking.status, 403);
  assert.equal((await rpc(B.access_token, 'rpc_notify', { p_user_id: B.user.id, p_type: 'booking_confirmed', p_title: 'Turf booked ✅', p_body: 'ok' })).status, 200);

  // Onboarding seeds only
  const seedOk = await q(S.access_token, { table: 'profiles', action: 'update', values: { sports_ratings: { tennis: 1225, badminton: 1000 } }, filters: [{ column: 'id', op: 'eq', value: S.user.id }] });
  assert.equal(seedOk.status, 200, seedOk.text);
  const seedCheat = await q(S.access_token, { table: 'profiles', action: 'update', values: { sports_ratings: { tennis: 3000 } }, filters: [{ column: 'id', op: 'eq', value: S.user.id }] });
  assert.equal(seedCheat.status, 400);
  assert.match(seedCheat.json.error.message, /declared level/);
});
