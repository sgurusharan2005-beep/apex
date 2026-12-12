/**
 * LIVE-MODE end-to-end test: the real player app in Chromium, talking to the
 * real APEX backend (backend/) and a real Postgres. No demo adapter, no mocks.
 *
 *   TEST_DATABASE_URL=postgres://user:pw@127.0.0.1:5432/apex_test npm run test:live
 *
 * The database must be migrated first (cd backend && npm run migrate).
 * Covers: OTP sign-in through the UI → profile → avatar upload → post a game →
 * second player requests → poster accepts (atomic RPC) → realtime chat →
 * result + Elo → turf booking paid online (mock gateway, through the real
 * booking sheet) → declined payment keeps the hold → account deletion from
 * the Profile screen.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { chromium } = require('playwright');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) {
  console.log('SKIP live backend test: TEST_DATABASE_URL is not set');
  process.exit(0);
}

const ROOT = __dirname;
const API_PORT = 4021;
const WEB_PORT = 8121;
const API = `http://127.0.0.1:${API_PORT}`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const ADMIN_PORT = 8122;
const ADMIN = `http://127.0.0.1:${ADMIN_PORT}`;
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.gif': 'image/gif', '.woff2': 'font/woff2' };

let failures = 0;
const check = (cond, label) => {
  console.log(`${cond ? '✅' : '❌'} ${label}`);
  if (!cond) failures++;
};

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
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch (e) {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`timeout waiting for ${url}`);
}

async function signInThroughUi(page, phone) {
  await page.goto(WEB);
  // Phones get the floating + button, wider screens the header button (main's layout)
  await page.click('#btn-post-game:visible, #btn-header-post:visible');
  await page.waitForSelector('.bottom-sheet.visible', { timeout: 5000 });
  await page.fill('#phone-input', phone);
  await page.click('#btn-send-otp');
  await page.waitForSelector('#otp-inputs-row', { timeout: 8000 });
  const boxes = await page.$$('#otp-inputs-row input');
  for (let i = 0; i < 6; i++) await boxes[i].fill('123456'[i]);
  await page.waitForFunction(() => document.getElementById('profile-setup-container')?.children.length > 0, null, { timeout: 8000 });
}

async function main() {
  const storageDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'apex-live-'));
  const api = spawn(process.execPath, [path.join(ROOT, '..', 'backend', 'src', 'server.js')], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(API_PORT),
      DATABASE_URL: DB,
      DATABASE_SSL: process.env.TEST_DATABASE_SSL || 'disable',
      JWT_SECRET: 'live-test-secret-live-test-secret-123456',
      SMS_PROVIDER: 'console',
      OTP_FIXED_CODE: '123456',
      OTP_RESEND_SECONDS: '0',
      AUTH_RATE_LIMIT_MAX: '1000',
      PUBLIC_API_URL: API,
      CORS_ORIGINS: `${WEB},${ADMIN}`,
      STORAGE_DRIVER: 'local',
      STORAGE_LOCAL_DIR: storageDir,
      LOG_LEVEL: 'error',
      PAYMENT_PROVIDER: 'mock', // development gateway: the real hold → checkout → webhook path, no money
      PAYMENT_RETURN_URL: WEB + '/',
      JOBS_ENABLED: 'false'
    },
    stdio: ['ignore', 'inherit', 'inherit']
  });
  const web = staticServer().listen(WEB_PORT);
  const adminSite = spawn(process.execPath, [path.join(ROOT, '..', 'apex-admin', 'server.js')], { env: { ...process.env, PORT: String(ADMIN_PORT) }, stdio: 'ignore' });
  const browser = await chromium.launch();

  try {
    await waitFor(`${API}/health/ready`);
    const ctx = async () => {
      const c = await browser.newContext();
      await c.addInitScript((apiUrl) => {
        window.APEX_CONFIG = { apiUrl };
        // The "you're matched" screen stays until closed (it's covered by test-chat-reliability.js);
        // close it whenever it pops up so it doesn't block the flows tested here
        new MutationObserver(() => document.getElementById('btn-close-celebration')?.click())
          .observe(document, { childList: true, subtree: true });
      }, API);
      return c;
    };
    const ctxA = await ctx();
    const ctxB = await ctx();
    const A = await ctxA.newPage();
    const B = await ctxB.newPage();
    const errors = [];
    [A, B].forEach((p) => p.on('pageerror', (e) => errors.push(e.message)));

    const rnd = () => String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
    await signInThroughUi(A, `97${rnd()}`);
    check(true, 'Player A signed in with SMS OTP through the real login sheet');
    check(await A.evaluate(() => !(window.localStorage.getItem('apex_test_session'))), 'No demo session was created (live auth)');
    const session = await A.evaluate(() => JSON.parse(localStorage.getItem('apex-auth') || 'null'));
    check(Boolean(session?.access_token && session?.refresh_token), 'Backend session stored (access + refresh token)');

    // Profile + avatar through the app's own service layer
    const profileA = await A.evaluate(async () => {
      const auth = await import('./js/auth.js');
      const png = await (await fetch('./icons/favicon-32.png')).blob();
      const jpeg = new Blob([png], { type: 'image/jpeg' });
      const photo_url = await auth.uploadAvatarBlob(jpeg);
      await auth.saveProfileStep({ full_name: 'Live Arjun', age: 27, sports_experience: [{ sport: 'badminton', level: 'intermediate', years: '1-3' }], photo_url });
      (await import('./js/auth/profile-setup.js')).hideProfileSetup();
      return auth.getCurrentProfile(true);
    });
    check(profileA.completion_percentage === 100, `Profile saved to the backend at 100% (${profileA.completion_percentage}%)`);
    check(profileA.photo_url.startsWith(`${API}/v1/storage/public/avatars/`), 'Avatar uploaded to backend storage');
    const img = await fetch(profileA.photo_url);
    check(img.ok && img.headers.get('content-type') === 'image/jpeg', 'Avatar is publicly served');

    const now = new Date();
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`; // today, local time
    const post = await A.evaluate(async (d) => {
      const posts = await import('./js/services/posts.js');
      return posts.createPost({ sport: 'badminton', skill_level: 'intermediate', place: 'Live Arena', scheduled_date: d, time_slot: 'evening' });
    }, date);
    check(Boolean(post?.id) && !String(post.id).startsWith('local'), 'Post created in Postgres');

    await signInThroughUi(B, `98${rnd()}`);
    await B.evaluate(async () => {
      const auth = await import('./js/auth.js');
      await auth.saveProfileStep({ full_name: 'Live Priya', age: 24, sports_experience: [{ sport: 'badminton', level: 'beginner', years: '0-1' }], photo_url: 'https://example.com/p.jpg' });
      (await import('./js/auth/profile-setup.js')).hideProfileSetup();
    });
    const feed = await B.evaluate(async () => (await import('./js/services/posts.js')).getPostsBySport({ sport: 'badminton' }));
    const feedList = Array.isArray(feed) ? feed : feed?.posts || feed?.data || [];
    check(feedList.some((p) => p.id === post.id), "Player B sees A's open post in the feed");

    const req = await B.evaluate(async (p) => (await import('./js/services/matches.js')).sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: 'badminton' }), post);
    check(Boolean(req?.id), 'B sent a match request');

    const accepted = await A.evaluate(async () => {
      const m = await import('./js/services/matches.js');
      const inbox = await m.getRequestsInbox();
      const r = (inbox.incoming || []).find((x) => x.status === 'pending');
      return m.respondToRequest(r.id, true);
    });
    check(Boolean(accepted), 'A accepted through the atomic RPC');

    const matchId = await A.evaluate(async () => {
      const m = await import('./js/services/matches.js');
      const list = await m.getMatches({ status: 'active' });
      return list[0]?.id;
    });
    check(Boolean(matchId), 'Match exists for both players');

    // Realtime chat: A listens, B sends
    await A.evaluate((id) => {
      window.__got = [];
      import('./js/services/chat.js').then((c) => c.subscribeToMatchMessages(id, (msg) => window.__got.push(msg.content)));
    }, matchId);
    await A.waitForTimeout(1200);
    await B.evaluate(async () => (await import('./js/services/matches.js')).getMatches({ status: 'active' }));
    await B.evaluate(async (id) => (await import('./js/services/chat.js')).sendChatMessage(id, 'Hello from live mode!'), matchId);
    await A.waitForFunction(() => window.__got.includes('Hello from live mode!'), null, { timeout: 8000 }).then(
      () => check(true, 'A received B\'s chat message in realtime'),
      () => check(false, 'A received B\'s chat message in realtime')
    );

    // Notifications created by the other player reach the database (rpc_notify)
    const notifs = await A.evaluate(async () => (await import('./js/services/notifications.js')).getUserNotifications(20));
    check(notifs.some((n) => n.type === 'new_request' && !String(n.id).startsWith('notif-')), "A received B's request notification from the server");

    // Result: B reports A won, A confirms. Elo must change ONCE, equal and opposite.
    const ratingOf = (page) => page.evaluate(async () => (await (await import('./js/auth.js')).getCurrentProfile(true)).sports_ratings.badminton);
    const [beforeA, beforeB] = [await ratingOf(A), await ratingOf(B)];
    await B.evaluate(async ([id, winner]) => (await import('./js/services/matches.js')).reportMatchResult(id, { winnerId: winner }), [matchId, post.user_id]);
    const confirmed = await A.evaluate(async (id) => {
      const m = await import('./js/services/matches.js');
      await m.getMatches({ status: 'all' });
      return m.confirmMatchResult(id);
    }, matchId);
    const [afterA, afterB] = [await ratingOf(A), await ratingOf(B)];
    const dA = afterA - beforeA;
    const dB = afterB - beforeB;
    check(confirmed?.status === 'completed', 'A confirmed the result through rpc_confirm_match_result');
    check(dA > 0 && dA === -dB, `Elo applied once, equal and opposite (A ${beforeA}→${afterA}, B ${beforeB}→${afterB})`);
    check(confirmed.player1_rating_after != null && [afterA, afterB].includes(confirmed.player1_rating_after), 'Match row carries the server-computed ratings');

    // Online payment through the real booking sheet: hold → mock gateway → server-confirmed
    await A.evaluate(() => (location.hash = '#/turfs'));
    await A.waitForSelector('.btn-book-turf', { timeout: 8000 });
    await A.click('.turf-card[data-turf-id="turf-guindy-shuttle"] .btn-book-turf');
    await A.waitForSelector('#btn-confirm-booking', { timeout: 8000 });
    await A.click('.date-chip:nth-child(3)');
    await A.click('.slot-btn:not([disabled])');
    await A.click('#btn-confirm-booking');
    await A.waitForSelector('#mock-pay-container [data-outcome="paid"]', { timeout: 8000 });
    check(await A.isVisible('text=TEST PAYMENT · NO REAL MONEY'), 'Mock gateway is clearly labelled as a test payment');
    await A.click('#mock-pay-container [data-outcome="paid"]');
    await A.waitForSelector('.booking-success', { timeout: 8000 });
    check((await A.textContent('.booking-success')).includes('BOOKING CONFIRMED'), 'Booking confirmed only after the server recorded the payment');
    check((await A.textContent('.booking-success')).includes('online'), 'Success screen says it was paid online');
    const paidList = await A.evaluate(async () => (await import('./js/services/turfs.js')).getMyBookings());
    const paidRow = paidList.upcoming.find((b) => b.payment === 'online');
    check(paidRow?.status === 'confirmed' && Boolean(paidRow.paid_at), 'Server has the booking confirmed and paid');
    await A.evaluate(() => document.getElementById('turf-booking-container')?.replaceChildren());

    // A declined payment keeps the court held (pay later)
    const declined = await A.evaluate(async () => {
      const t = await import('./js/services/turfs.js');
      const day = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
      await t.primeAvailability('turf-guindy-shuttle', day, day);
      const b = await t.createBooking({ turfId: 'turf-guindy-shuttle', sport: 'badminton', date: day, slot: '19:00' });
      const pay = (await import('./js/services/payments.js')).payForBooking(b);
      // Wait for the test-payment sheet to appear (the checkout call is a network round trip)
      let declineBtn = null;
      for (let i = 0; i < 100 && !declineBtn; i++) {
        await new Promise((r) => setTimeout(r, 50));
        declineBtn = document.querySelector('#mock-pay-container [data-outcome="failed"]');
      }
      declineBtn.click();
      let err = null;
      try { await pay; } catch (e) { err = e.message; }
      const mine = await t.getMyBookings();
      return { status: b.status, err, held: mine.upcoming.find((x) => x.id === b.id)?.status };
    });
    check(declined.status === 'pending_payment' && Boolean(declined.err), `Declined payment reported to the player (${declined.err})`);
    check(declined.held === 'pending_payment', 'The court stays held so the player can pay again');

    // Account deletion from the real Profile screen
    await B.evaluate(() => (location.hash = '#/profile'));
    await B.waitForSelector('#btn-delete-account', { timeout: 8000 });
    await B.click('#btn-delete-account');
    await B.waitForSelector('#del-confirm');
    check(await B.isDisabled('#del-go'), 'Delete stays disabled until DELETE is typed');
    await B.fill('#del-confirm', 'DELETE');
    await B.click('#del-go');
    // Done = the sheet closed after success AND the local session is gone (server already revoked it)
    await B.waitForFunction(() => !document.querySelector('#del-go') && !localStorage.getItem('apex-auth'), null, { timeout: 8000 }).then(
      () => check(true, 'Account deleted on the server and the player is signed out'),
      () => check(false, 'Account deleted on the server and the player is signed out')
    );
    const stale = await B.evaluate(() => JSON.parse(localStorage.getItem('apex-auth') || 'null'));
    check(!stale?.refresh_token, 'No session left in the browser');

    // ---------------------------------------------------------------- the admin console sees it all
    // A real admin account, created with the same command operators use
    const adminEmail = `ops-${rnd()}@apex.test`;
    const adminPassword = 'Live-Admin-Password-42';
    await new Promise((resolve, reject) => {
      const p = spawn(process.execPath, ['scripts/create-admin.js', '--email', adminEmail, '--name', 'Live Ops', '--role', 'super_admin', '--password', adminPassword], {
        cwd: path.join(ROOT, '..', 'backend'),
        env: { ...process.env, DATABASE_URL: DB, DATABASE_SSL: process.env.TEST_DATABASE_SSL || 'disable', JWT_SECRET: 'live-test-secret-live-test-secret-123456', NODE_ENV: 'test' },
        stdio: 'ignore'
      });
      p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`admin:create failed (${code})`))));
    });
    const adminCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    await adminCtx.addInitScript((apiUrl) => {
      window.APEX_CONFIG = { apiUrl };
    }, API);
    const ADM = await adminCtx.newPage();
    ADM.on('pageerror', (e) => errors.push(`[admin] ${e.message}`));
    await waitFor(`${ADMIN}/`);
    await ADM.goto(`${ADMIN}/`);
    await ADM.fill('#login-form input[name=email]', adminEmail);
    await ADM.fill('#login-form input[name=password]', adminPassword);
    await ADM.click('#login-form button[type=submit]');
    // Admins set up two-step verification on their first sign-in: read the key, answer with the app's code
    await ADM.waitForSelector('#twostep-key', { state: 'attached', timeout: 10000 });
    const key = (await ADM.textContent('#twostep-key')).replace(/\s/g, '');
    const totp = (secret, step) => {
      const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
      let bits = 0, value = 0;
      const bytes = [];
      for (const ch of secret) {
        value = (value << 5) | A.indexOf(ch);
        bits += 5;
        if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
      }
      const counter = Buffer.alloc(8);
      counter.writeBigUInt64BE(BigInt(step));
      const h = require('crypto').createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
      const o = h[h.length - 1] & 15;
      return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
    };
    await ADM.fill('#twostep-form input[name=code]', totp(key, Math.floor(Date.now() / 30000)));
    await ADM.click('#twostep-form button[type=submit]');
    await ADM.waitForSelector('#twostep-codes', { timeout: 10000 });
    await ADM.check('#twostep-saved');
    await ADM.click('#twostep-continue');
    await ADM.waitForSelector('.sidebar', { timeout: 10000 });
    check(true, 'Admin signed in with password + two-step code (set up on first sign-in)');
    // Navigate and wait until the NEW page has rendered (not the previous one, not the spinner)
    const adminText = async (hash) => {
      const prev = await ADM.evaluate(() => document.querySelector('#main')?.innerHTML || '');
      await ADM.evaluate((h) => (location.hash = h), hash);
      await ADM.waitForFunction(
        (p) => { const m = document.querySelector('#main'); return m && !m.querySelector('.spinner') && m.innerHTML !== p && m.textContent.trim().length > 0; },
        prev,
        { timeout: 10000 }
      ).catch(() => {});
      return ADM.textContent('#main');
    };
    check((await adminText('#/players')).includes('Live Arjun'), 'Admin → Players lists the player who signed up in the app');
    const adminPlayerPage = await adminText(`#/players/${post.user_id}`);
    check(adminPlayerPage.includes('Live Arjun') && /Posted Badminton/.test(adminPlayerPage), 'Admin → player page shows their activity (the game they posted)');
    check((await adminText('#/players')).includes('Deleted player'), 'Admin sees the deleted account as "Deleted player" (history kept, data erased)');
    check((await adminText('#/matchmaking/posts')).includes('Live Arena'), 'Admin → Matchmaking shows the posted game');
    check((await adminText('#/matchmaking/requests')).includes('Live Arjun'), 'Admin → Requests shows the request between the players');
    check((await adminText('#/matches/all')).includes('Completed') || (await adminText('#/matches/all')).toLowerCase().includes('completed'), 'Admin → Matches shows the completed match');
    check((await adminText('#/ratings/history')).includes('Badminton'), 'Admin → Rating history shows the Elo change from that match');
    check((await adminText('#/turfs/bookings')).includes(paidRow?.code || 'APX-'), 'Admin → Bookings shows the court booked in the app');
    const paymentsPage = await adminText('#/payments');
    check(paymentsPage.includes('Paid') && paymentsPage.includes('Failed') && paymentsPage.includes('Declined by the test card'), 'Admin → Payments shows the paid booking and the declined attempt with its reason');
    const dash = await adminText('#/dashboard');
    check(/Total players\s*\d+/.test(dash), 'Admin dashboard counts players from the live database');

    check(errors.length === 0, `No uncaught page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
  } finally {
    await browser.close();
    web.close();
    adminSite.kill();
    api.kill('SIGTERM');
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
  console.log(failures ? `\n❌ ${failures} live-mode check(s) failed` : '\n🏆 LIVE MODE: player app ↔ backend ↔ Postgres all passed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
