// Chat reliability: the real player app ↔ the real APEX API ↔ real Postgres, with
// faults injected on the app's API traffic (slow reply, dropped connection,
// reply lost after the server saved, server refusal, history unreachable).
// Port of main's Supabase-mock version to the backend architecture.
//
//   TEST_DATABASE_URL=postgres://user:pw@127.0.0.1:5432/apex_test node apex-pwa/tests/test-chat-reliability.js
//
// The database must be migrated (backend: npm run migrate). Set CHROME_PATH to use an installed Chrome.
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');
const { chromium } = require('playwright');
const { Client } = require(path.join(__dirname, '..', '..', 'backend', 'node_modules', 'pg'));

const DB = process.env.TEST_DATABASE_URL;
if (!DB) {
  console.log('TEST_DATABASE_URL not set: skipping (needs a migrated Postgres).');
  process.exit(0);
}
const ROOT = path.join(__dirname, '..');
const API_PORT = 4031;
const WEB_PORT = 8131;
const API = `http://127.0.0.1:${API_PORT}`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const OTP = '123456';
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.gif': 'image/gif', '.webp': 'image/webp' };

let passed = 0;
let failed = 0;
const check = (c, label, extra = '') => {
  c ? passed++ : failed++;
  console.log(`  ${c ? '✓' : '✗ FAIL:'} ${label} ${c ? '' : extra}`);
};
const rnd = () => String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
const istDate = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

function staticServer() {
  return http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/') p = '/index.html';
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
}

async function waitFor(url, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch (e) {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`timeout waiting for ${url}`);
}

async function call(p, body, token) {
  const res = await fetch(API + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${p} ${res.status}: ${JSON.stringify(json)}`);
  return json;
}
const query = (token, q) => call('/v1/db/query', q, token);
const rpc = (token, fn, args) => call(`/v1/rpc/${fn}`, args, token);

async function player(name) {
  const phone = `+9197${rnd()}`;
  await call('/v1/auth/otp', { phone });
  const s = await call('/v1/auth/verify', { phone, token: OTP });
  await query(s.access_token, {
    table: 'profiles', action: 'upsert',
    values: { id: s.user.id, full_name: name, age: 26, sports_experience: [{ sport: 'badminton', level: 'intermediate', years: '3-5' }], photo_url: `https://cdn.example.test/avatars/${s.user.id}/p.jpg` }
  });
  return s;
}

(async () => {
  const api = spawn(process.execPath, ['src/server.js'], {
    cwd: path.join(ROOT, '..', 'backend'),
    env: {
      ...process.env, NODE_ENV: 'test', PORT: String(API_PORT), DATABASE_URL: DB, DATABASE_SSL: process.env.TEST_DATABASE_SSL || 'disable',
      JWT_SECRET: 'chat-test-secret-chat-test-secret-123456', SMS_PROVIDER: 'console', OTP_FIXED_CODE: OTP, OTP_RESEND_SECONDS: '0',
      AUTH_RATE_LIMIT_MAX: '1000', RATE_LIMIT_MAX: '100000', CORS_ORIGINS: WEB, STORAGE_DRIVER: 'local', PAYMENT_PROVIDER: 'none', JOBS_ENABLED: 'false', LOG_LEVEL: 'error'
    },
    stdio: ['ignore', 'ignore', 'inherit']
  });
  const web = staticServer().listen(WEB_PORT);
  const pg = new Client({ connectionString: DB });
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const errors = [];
  try {
    await pg.connect();
    await waitFor(`${API}/health/live`);

    // ---------------------------------------------------------------- a real match between two players
    const me = await player('Arjun Live');
    const yadav = await player('Yadav');
    const post = await query(yadav.access_token, { table: 'posts', action: 'insert', select: 'id', values: { user_id: yadav.user.id, sport: 'badminton', skill_level: 'intermediate', place: 'Chat Arena', scheduled_date: istDate(), time_slot: 'evening' } });
    const req = await query(me.access_token, { table: 'requests', action: 'insert', select: 'id', values: { post_id: post.data[0].id, requester_id: me.user.id, poster_id: yadav.user.id, sport: 'badminton' } });
    await rpc(yadav.access_token, 'rpc_accept_match_request', { p_request_id: req.data[0].id });
    const M = (await query(yadav.access_token, { table: 'matches', select: 'id', filters: [{ column: 'post_id', op: 'eq', value: post.data[0].id }] })).data[0].id;
    await query(yadav.access_token, { table: 'messages', action: 'insert', values: { id: '11111111-1111-4111-8111-' + rnd().padStart(12, '0'), match_id: M, sender_id: yadav.user.id, content: 'hello from yadav' } });

    // ---------------------------------------------------------------- the app, signed in as me, with fault injection
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    await ctx.route('**/js/env.js', (r) => r.fulfill({ contentType: 'application/javascript', body: `window.APEX_CONFIG = { apiUrl: ${JSON.stringify(API)} };` }));
    await ctx.addInitScript((session) => {
      if (!sessionStorage.getItem('seeded')) {
        localStorage.setItem('apex-auth', JSON.stringify(session));
        sessionStorage.setItem('seeded', '1');
      }
    }, me);

    const faults = { insert: [], failHistory: false, rpcFail: false };
    const insertLog = [];
    const rpcLog = [];
    await ctx.route(`${API}/v1/db/query`, async (route) => {
      const req = route.request();
      let body = {};
      try {
        body = JSON.parse(req.postData() || '{}');
      } catch (e) {}
      if (body.table === 'messages' && body.action === 'insert') {
        const v = Array.isArray(body.values) ? body.values[0] : body.values;
        insertLog.push({ id: v?.id, content: v?.content });
        const f = faults.insert.shift();
        if (f && f.startsWith('delay:')) {
          await new Promise((r) => setTimeout(r, Number(f.split(':')[1])));
          return route.continue();
        }
        if (f === 'network') return route.abort('failed');
        if (f === 'lostresponse') {
          await route.fetch(); // the server stores it...
          return route.abort('failed'); // ...but the app never hears back
        }
        if (f === 'rls') {
          return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: { message: 'new row violates row-level security policy for table "messages"', code: '42501', details: null, hint: null } }) });
        }
        return route.continue();
      }
      if (body.table === 'messages' && (!body.action || body.action === 'select') && faults.failHistory) return route.abort('failed');
      return route.continue();
    });
    await ctx.route(`${API}/v1/rpc/**`, (route) => {
      const name = route.request().url().split('/v1/rpc/')[1].split('?')[0];
      rpcLog.push(name);
      if (faults.rpcFail && name === 'rpc_report_match_result') {
        return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Your opponent already reported a result. Please confirm or dispute it.', code: 'P0001', details: null, hint: null } }) });
      }
      return route.continue();
    });

    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await waitFor(`${WEB}/`);
    await page.goto(`${WEB}/#/chat/${M}`);
    await page.waitForSelector('.message-bubble.theirs', { timeout: 15000 });

    console.log('\n▶ Match screen first (once per match, per device)');
    await page.waitForSelector('.match-celebration-dialog.visible', { timeout: 6000 }).catch(() => {});
    check(await page.isVisible('.match-celebration-dialog.visible'), 'A new match shows the match screen on opening the app');
    await page.click('#btn-close-celebration');
    await page.waitForTimeout(400);
    await page.reload();
    await page.waitForSelector('.message-bubble.theirs', { timeout: 15000 });
    await page.waitForTimeout(2000);
    check(!(await page.isVisible('.match-celebration-dialog.visible')), 'Shown only once per match');

    const mine = (text) => page.$$eval('.message-row.mine', (rows, t) => rows.filter((r) => r.querySelector('.message-text')?.textContent === t).map((r) => ({ id: r.dataset.msgId, meta: r.querySelector('.message-time')?.textContent || r.querySelector('.msg-retry')?.textContent || '' })), text);
    const dbCount = async (text) => Number((await pg.query('SELECT count(*) FROM public.messages WHERE match_id = $1 AND content = $2', [M, text])).rows[0].count);
    const dbHasId = async (id) => (await pg.query('SELECT 1 FROM public.messages WHERE id = $1', [id])).rowCount === 1;
    const send = async (text) => {
      await page.fill('#chat-message-input', text);
      await page.press('#chat-message-input', 'Enter');
    };

    console.log('\n▶ History + read receipts');
    check((await page.textContent('.message-bubble.theirs')).includes('hello from yadav'), 'History shows the opponent message');
    await page.waitForTimeout(600);
    check(rpcLog.includes('rpc_mark_messages_read'), 'Opening the chat marks opponent messages read (RPC)');

    console.log('\n▶ Normal send (response + realtime echo)');
    await send('msg one');
    await page.waitForTimeout(800);
    let r = await mine('msg one');
    check(r.length === 1, 'Message shown exactly once', JSON.stringify(r));
    check(r[0] && !/Sending|Not sent/.test(r[0].meta), 'Message marked as sent', JSON.stringify(r));
    check((await dbCount('msg one')) === 1, 'Stored exactly once in the database');
    check(r[0] && (await dbHasId(r[0].id)), 'Screen id = database id (client-generated UUID)');
    check((await page.inputValue('#chat-message-input')) === '', 'Input cleared after Enter');

    console.log('\n▶ THE VANISHING BUG: refresh while a send is still in flight');
    faults.insert.push('delay:2500');
    await send('slow msg');
    await page.waitForTimeout(300);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(700);
    r = await mine('slow msg');
    check(r.length === 1 && /Sending/.test(r[0].meta), 'Still on screen as "Sending…" after a refresh without it', JSON.stringify(r));
    await page.waitForTimeout(3000);
    r = await mine('slow msg');
    check(r.length === 1 && !/Sending|Not sent/.test(r[0].meta), 'Becomes sent once the server answers, shown once', JSON.stringify(r));

    console.log('\n▶ Network drop on first attempt, automatic retry');
    faults.insert.push('network', 'ok');
    await send('retry msg');
    await page.waitForTimeout(2500);
    r = await mine('retry msg');
    check(r.length === 1 && !/Sending|Not sent/.test(r[0].meta), 'Delivered after automatic retry', JSON.stringify(r));
    check((await dbCount('retry msg')) === 1, 'No duplicate created by the retry');
    const attempts = insertLog.filter((l) => l.content === 'retry msg');
    check(attempts.length === 2 && attempts[0].id === attempts[1].id, `Retried with the same id (${attempts.length} attempts)`);

    console.log('\n▶ Saved on server but response lost → retry sees duplicate → success');
    faults.insert.push('lostresponse');
    await send('lost response msg');
    await page.waitForTimeout(2500);
    r = await mine('lost response msg');
    check(r.length === 1 && !/Sending|Not sent/.test(r[0].meta), 'Shown once as sent', JSON.stringify(r));
    check((await dbCount('lost response msg')) === 1, 'Stored exactly once');

    console.log('\n▶ Server rejects → stays on screen with "Tap to retry"');
    faults.insert.push('rls');
    await send('rejected msg');
    await page.waitForTimeout(900);
    r = await mine('rejected msg');
    check(r.length === 1 && /Not sent/.test(r[0].meta), 'Failed message visible with "Not sent · Tap to retry"', JSON.stringify(r));
    check(/row-level|no longer active/i.test(await page.textContent('.toast-container').catch(() => '')), 'Error toast explains why');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(900);
    r = await mine('rejected msg');
    check(r.length === 1 && /Not sent/.test(r[0].meta), 'Refresh does NOT remove the failed message', JSON.stringify(r));
    await page.click('.msg-retry');
    await page.waitForTimeout(1200);
    r = await mine('rejected msg');
    check(r.length === 1 && !/Sending|Not sent/.test(r[0].meta), 'Tap to retry delivers it', JSON.stringify(r));
    check((await dbCount('rejected msg')) === 1, 'Stored once after retry');

    console.log('\n▶ Realtime message from opponent');
    await query(yadav.access_token, { table: 'messages', action: 'insert', values: { match_id: M, sender_id: yadav.user.id, content: 'live from yadav' } });
    await page.waitForFunction(() => [...document.querySelectorAll('.message-row.theirs .message-text')].some((e) => e.textContent === 'live from yadav'), null, { timeout: 8000 }).catch(() => {});
    const theirs = await page.$$eval('.message-row.theirs .message-text', (els) => els.map((e) => e.textContent));
    check(theirs.filter((t) => t === 'live from yadav').length === 1, 'Opponent message appears live, once');
    await page.waitForTimeout(800);
    check((await pg.query('SELECT is_read FROM public.messages WHERE match_id = $1 AND content = $2', [M, 'live from yadav'])).rows[0]?.is_read === true, 'Marked read on the server');

    console.log('\n▶ Rapid Enter presses');
    for (const t of ['fast 1', 'fast 2', 'fast 3']) await send(t);
    await page.waitForTimeout(2000);
    const texts = await page.$$eval('.message-row .message-text', (els) => els.map((e) => e.textContent));
    const order = ['fast 1', 'fast 2', 'fast 3'].map((t) => texts.indexOf(t));
    check(order.every((i) => i >= 0) && order[0] < order[1] && order[1] < order[2], 'All three shown in order', JSON.stringify(order));
    const fastCounts = [];
    for (const t of ['fast 1', 'fast 2', 'fast 3']) fastCounts.push(await dbCount(t));
    check(fastCounts.every((n) => n === 1), 'All three stored once', JSON.stringify(fastCounts));

    console.log('\n▶ Server unreachable during refresh');
    faults.failHistory = true;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(5000);
    const countDuring = await page.$$eval('.message-row', (els) => els.length);
    check(countDuring >= 9, `Messages stay on screen while offline (${countDuring})`);
    check(await page.isVisible('.chat-sync-note'), 'Shows "showing messages from earlier" note');
    faults.failHistory = false;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(1500);
    check(!(await page.isVisible('.chat-sync-note')), 'Note clears when the server is back');

    console.log('\n▶ Match action errors are shown, not hidden');
    faults.rpcFail = true;
    await page.click('#btn-report-result');
    await page.click('.winner-option >> nth=0');
    await page.click('#btn-winner-submit');
    await page.waitForTimeout(900);
    const bodyText = await page.textContent('body');
    check(/already reported a result/.test(bodyText), 'Server rejection message is shown to the player');
    check(await page.isEnabled('#btn-winner-submit'), 'Submit button re-enabled so the player can try again');

    console.log('\n▶ Console');
    const real = errors.filter((e) => !/favicon|net::ERR|Failed to load resource|\[APEX DB Mutation Error\]|\[APEX Chat\]/i.test(e));
    check(real.length === 0, 'No page errors', JSON.stringify(real.slice(0, 5)));
  } catch (e) {
    failed++;
    console.log('✗ crashed:', e.message);
  } finally {
    await browser.close();
    await pg.end().catch(() => {});
    web.close();
    api.kill();
  }
  console.log(`\n${failed ? '❌' : '✅'} ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
