/**
 * LIVE-MODE end-to-end test: the real player app in Chromium, talking to the
 * real APEX backend (backend/) and a real Postgres. No demo adapter, no mocks.
 *
 *   TEST_DATABASE_URL=postgres://user:pw@127.0.0.1:5432/apex_test npm run test:live
 *
 * The database must be migrated first (cd backend && npm run migrate).
 * Covers: OTP sign-in through the UI → profile → avatar upload → post a game →
 * second player requests → poster accepts (atomic RPC) → realtime chat.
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
  await page.click('#btn-post-game');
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
      JWT_SECRET: 'live-test-secret-live-test-secret-123456',
      SMS_PROVIDER: 'console',
      OTP_FIXED_CODE: '123456',
      OTP_RESEND_SECONDS: '0',
      AUTH_RATE_LIMIT_MAX: '1000',
      PUBLIC_API_URL: API,
      CORS_ORIGINS: WEB,
      STORAGE_DRIVER: 'local',
      STORAGE_LOCAL_DIR: storageDir,
      LOG_LEVEL: 'error'
    },
    stdio: ['ignore', 'inherit', 'inherit']
  });
  const web = staticServer().listen(WEB_PORT);
  const browser = await chromium.launch();

  try {
    await waitFor(`${API}/health/ready`);
    const ctx = async () => {
      const c = await browser.newContext();
      await c.addInitScript((apiUrl) => {
        window.APEX_CONFIG = { apiUrl };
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

    check(errors.length === 0, `No uncaught page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
  } finally {
    await browser.close();
    web.close();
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
