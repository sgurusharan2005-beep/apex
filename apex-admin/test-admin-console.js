/**
 * APEX Admin Console: end-to-end against the REAL stack
 *
 *   browser (admin site) → APEX API (backend/) → Postgres (fresh throwaway DB)
 *
 * Nothing is mocked. The test:
 *  1. creates a throwaway database, runs the backend's own migrations into it,
 *     seeds players / games / bookings and admin accounts (bcrypt passwords)
 *  2. starts the API (backend/src/server.js) and the admin site
 *  3. drives the console in a real browser
 *  4. asserts on what actually changed in Postgres: statuses, Elo, audit rows,
 *     notifications, and that the database itself refuses what a role may not do
 *  5. drops the database
 *
 * Needs a Postgres the test may create databases on:
 *   TEST_PG_ADMIN_URL=postgres://postgres@localhost:5432/postgres npm run test:admin
 */

const { chromium } = require('playwright');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sync } = require('./sync-shared.js');

const ROOT = path.resolve(__dirname, '..');
const BACKEND = path.join(ROOT, 'backend');
const backendRequire = require('module').createRequire(path.join(BACKEND, 'package.json'));
const pg = backendRequire('pg');
const bcrypt = backendRequire('bcryptjs');

const ADMIN_URL = process.env.TEST_PG_ADMIN_URL;
const PASSWORD = 'Correct-Horse-Battery-9';
const port = () => 20000 + Math.floor(Math.random() * 20000);
const ADMIN_PORT = port();
const API_PORT = port();
const SITE = `http://localhost:${ADMIN_PORT}`;
const API = `http://localhost:${API_PORT}`;
let failures = 0;

function check(cond, label) {
  if (cond) console.log(`  PASS: ${label}`);
  else {
    failures++;
    console.error(`  FAIL: ${label}`);
  }
}

/** Everything in public/ is downloadable: it must never hold a secret. */
function findSecretLeaks() {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  return walk(path.join(__dirname, 'public'))
    .filter((f) => /\.(js|html|css|json)$/.test(f))
    .filter((f) => {
      const src = fs.readFileSync(f, 'utf8');
      if (/sb_secret_[A-Za-z0-9_-]{10,}|JWT_SECRET\s*[:=]\s*['"][^'"]{8,}|postgres(ql)?:\/\/[^'"\s]*:[^'"\s@]+@/i.test(src)) return true;
      return (src.match(/eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/g) || []).some((jwt) => {
        try {
          return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()).role === 'service_role';
        } catch (e) {
          return false;
        }
      });
    })
    .map((f) => path.relative(__dirname, f));
}

function run(cmd, args, env, label) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: BACKEND, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`${label} failed (${code}):\n${out.slice(-3000)}`))));
  });
}

function startServer(cmd, args, env, cwd, readyUrl) {
  const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  p.stdout.on('data', (d) => (log += d));
  p.stderr.on('data', (d) => (log += d));
  const ready = (async () => {
    for (let i = 0; i < 100; i++) {
      if (p.exitCode !== null) throw new Error(`server exited early:\n${log.slice(-3000)}`);
      try {
        const r = await fetch(readyUrl);
        if (r.status < 500) return;
      } catch (e) {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`server did not start:\n${log.slice(-3000)}`);
  })();
  return { proc: p, ready, log: () => log };
}

// ---------------------------------------------------------------- seed
const ID = {
  super: '00000000-0000-4000-a000-00000000000a',
  ops: '00000000-0000-4000-a000-00000000000b',
  mod: '00000000-0000-4000-a000-00000000000c',
  asha: '00000000-0000-4000-b000-000000000001',
  ravi: '00000000-0000-4000-b000-000000000002',
  zoya: '00000000-0000-4000-b000-000000000003',
  post1: '00000000-0000-4000-c000-000000000001',
  post2: '00000000-0000-4000-c000-000000000002',
  post3: '00000000-0000-4000-c000-000000000003',
  stale: '00000000-0000-4000-d000-000000000001',
  done: '00000000-0000-4000-d000-000000000002',
  rep: '00000000-0000-4000-e000-000000000001',
  booking: '00000000-0000-4000-f000-000000000001',
  paidBooking: '00000000-0000-4000-f000-000000000002',
  payment: '00000000-0000-4000-f100-000000000001'
};

async function seed(db) {
  const hash = await bcrypt.hash(PASSWORD, 10);
  const q = (sql, params) => db.query(sql, params);
  await q(`INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at) VALUES
    ($1, 'super@apex.test', $4, NOW()), ($2, 'ops@apex.test', $4, NOW()), ($3, 'mod@apex.test', $4, NOW())`, [ID.super, ID.ops, ID.mod, hash]);
  await q(`INSERT INTO public.admin_users (user_id, email, full_name, role_id) VALUES
    ($1, 'super@apex.test', 'Sam Super', 'super_admin'), ($2, 'ops@apex.test', 'Olu Ops', 'operations_admin'), ($3, 'mod@apex.test', 'Mia Mod', 'moderator')`, [ID.super, ID.ops, ID.mod]);
  // Players: the on_auth_user_created trigger creates their profiles
  await q(`INSERT INTO auth.users (id, phone, phone_confirmed_at) VALUES ($1, '910000000101', NOW()), ($2, '910000000102', NOW()), ($3, '910000000103', NOW())`, [ID.asha, ID.ravi, ID.zoya]);
  await q(`UPDATE public.profiles SET full_name = 'Asha Kumar', age = 27, sports_experience = '[{"sport":"badminton","level":"advanced"},{"sport":"tennis","level":"beginner"}]', sports_ratings = '{"badminton":1550,"tennis":900}' WHERE id = $1`, [ID.asha]);
  await q(`UPDATE public.profiles SET full_name = 'Ravi Menon', age = 31, sports_experience = '[{"sport":"badminton","level":"intermediate"}]', sports_ratings = '{"badminton":1225}' WHERE id = $1`, [ID.ravi]);
  await q(`UPDATE public.profiles SET full_name = 'Zoya Ali', age = 22, sports_experience = '[{"sport":"tennis","level":"intermediate"}]', sports_ratings = '{"tennis":1200}' WHERE id = $1`, [ID.zoya]);
  await q(`INSERT INTO public.posts (id, user_id, sport, skill_level, place, scheduled_date, time_slot, status) VALUES
    ($1, $4, 'badminton', 'advanced', 'Smash Arena, Adyar', CURRENT_DATE + 1, 'Evening (5:00 – 8:00 PM)', 'open'),
    ($2, $6, 'tennis', 'intermediate', 'Ace Tennis, Guindy', CURRENT_DATE + 3, 'Morning (6:00 – 9:00 AM)', 'open'),
    ($3, $5, 'badminton', 'intermediate', 'Shuttle Republic, Guindy', CURRENT_DATE - 1, 'Night (8:00 – 10:00 PM)', 'matched')`,
  [ID.post1, ID.post2, ID.post3, ID.asha, ID.ravi, ID.zoya]);
  await q(`INSERT INTO public.matches (id, post_id, player1_id, player2_id, sport, scheduled_date, time_slot, status, result_status, reported_winner_id, reported_by_id, created_at, updated_at) VALUES
    ($1, $2, $3, $4, 'badminton', CURRENT_DATE - 1, 'Night (8:00 – 10:00 PM)', 'active', 'pending_confirmation', $3, $3, NOW() - interval '3 days', NOW() - interval '3 days')`,
  [ID.stale, ID.post3, ID.ravi, ID.asha]);
  await q(`INSERT INTO public.reports (id, reporter_id, reported_user_id, reason, details) VALUES ($1, $2, $3, 'no_show', 'Did not turn up')`, [ID.rep, ID.zoya, ID.ravi]);
  await q(`INSERT INTO public.turf_bookings (id, code, user_id, turf_id, sport, booking_date, slot_hour, price) VALUES ($1, 'APX-TEST1', $2, 'turf-adyar-smash', 'badminton', CURRENT_DATE + 2, 18, 350)`, [ID.booking, ID.asha]);
  // A booking paid online through the (mock) gateway
  await q(`INSERT INTO public.turf_bookings (id, code, user_id, turf_id, sport, booking_date, slot_hour, price, payment, paid_at) VALUES ($1, 'APX-PAID1', $2, 'turf-guindy-ace', 'tennis', CURRENT_DATE + 3, 9, 600, 'online', NOW())`, [ID.paidBooking, ID.zoya]);
  await q(`INSERT INTO public.payments (id, user_id, booking_id, provider, mode, provider_order_id, provider_payment_id, amount_minor, currency, status, paid_at) VALUES ($1, $2, $3, 'mock', 'test', 'mock_order_seed', 'mock_pay_seed', 60000, 'INR', 'paid', NOW())`, [ID.payment, ID.zoya, ID.paidBooking]);
  await q('UPDATE public.turf_bookings SET payment_id = $1 WHERE id = $2', [ID.payment, ID.paidBooking]);
}

// ---------------------------------------------------------------- two-step codes (what an authenticator app computes)
const totpSecrets = new Map(); // email -> secret read from the setup screen
const totpLastStep = new Map(); // a code works once, so never reuse a step
function totpCode(secret, step) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, value = 0;
  const bytes = [];
  for (const ch of secret.replace(/\s/g, '').toUpperCase()) {
    value = (value << 5) | A.indexOf(ch);
    bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}
const nowStep = () => Math.floor(Date.now() / 30000);
async function nextTotp(email) {
  let step = nowStep();
  if (totpLastStep.has(email) && step <= totpLastStep.get(email)) step = totpLastStep.get(email) + 1;
  while (step > nowStep() + 1) await new Promise((r) => setTimeout(r, 1000));
  totpLastStep.set(email, step);
  return totpCode(totpSecrets.get(email), step);
}
const backupCodes = new Map(); // email -> backup codes shown at setup

// ---------------------------------------------------------------- UI helpers
/**
 * Password, then (for admins) the two-step screen: set up on first sign-in (reads the key,
 * saves the backup codes), otherwise enter the current code. Stops at a password error.
 */
async function signIn(page, email, password = PASSWORD, { twoStep = true } = {}) {
  if (await page.$('[data-signout]')) await page.click('[data-signout]');
  await page.waitForSelector('#login-form');
  await page.fill('#login-form input[name=email]', email);
  await page.fill('#login-form input[name=password]', password);
  await page.click('#login-form button[type=submit]');
  await page.waitForSelector('#login-form .form-error:not([hidden]), #twostep-form, .sidebar');
  if (!twoStep || !(await page.$('#twostep-form'))) return;
  if (await page.$('#twostep-key')) {
    totpSecrets.set(email, (await page.textContent('#twostep-key')).replace(/\s/g, ''));
    await page.fill('#twostep-form input[name=code]', await nextTotp(email));
    await page.click('#twostep-form button[type=submit]');
    await page.waitForSelector('#twostep-codes');
    backupCodes.set(email, await page.$$eval('#twostep-codes code', (els) => els.map((e) => e.textContent.trim())));
    await page.check('#twostep-saved');
    await page.click('#twostep-continue');
  } else {
    await page.fill('#twostep-form input[name=code]', await nextTotp(email));
    await page.click('#twostep-form button[type=submit]');
  }
  await page.waitForSelector('.sidebar', { state: 'attached' });
}

async function go(page, hash) {
  await page.evaluate((h) => (location.hash = h), hash);
  await page.waitForTimeout(120);
  await page.waitForFunction(() => !document.querySelector('#main .spinner'));
  await page.waitForTimeout(150);
}

async function confirmWithReason(page, reason = 'Automated admin test action', typed = null) {
  await page.waitForSelector('.modal');
  if (await page.$('.modal textarea[name=reason]')) await page.fill('.modal textarea[name=reason]', reason);
  if (typed) await page.fill('.modal input[name=typed]', typed);
  await page.click('.modal button[type=submit]');
  await page.waitForSelector('.modal', { state: 'detached' });
  await page.waitForFunction(() => !document.querySelector('#main .spinner'));
}

// ---------------------------------------------------------------- run
(async () => {
  console.log('\n[0] Separate app: shared files match apex-pwa, no secrets in public/');
  const drift = sync({ check: true });
  check(drift.length === 0, drift.length ? `shared files in sync (drifted: ${drift.join(', ')}; run node apex-admin/sync-shared.js)` : 'shared files in sync with apex-pwa (incl. the APEX API client)');
  const leaks = findSecretLeaks();
  check(leaks.length === 0, `no secrets anywhere in public/ ${leaks.join(', ')}`);
  check(!fs.existsSync(path.join(__dirname, 'public/js/vendor/supabase.js')), 'no Supabase client shipped: the console talks only to the APEX API');

  if (!ADMIN_URL) {
    console.error('\n  FAIL: set TEST_PG_ADMIN_URL to a Postgres the test may create a throwaway database on, e.g.\n        TEST_PG_ADMIN_URL=postgres://postgres@localhost:5432/postgres npm run test:admin');
    process.exit(1);
  }

  const dbName = `apex_admin_e2e_${crypto.randomBytes(4).toString('hex')}`;
  const adminDb = new pg.Client({ connectionString: ADMIN_URL });
  await adminDb.connect();
  await adminDb.query(`CREATE DATABASE ${dbName}`);
  const dbUrl = (() => {
    const u = new URL(ADMIN_URL);
    u.pathname = `/${dbName}`;
    return u.toString();
  })();
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-admin-e2e-'));
  let api;
  let site;
  let browser;
  const db = new pg.Client({ connectionString: dbUrl });

  try {
    console.log(`\n[1] Real stack: migrate ${dbName}, seed, start API + admin site`);
    await run(process.execPath, ['scripts/migrate.js'], {
      DATABASE_URL: dbUrl,
      MIGRATION_DATABASE_URL: dbUrl,
      DATABASE_SSL: 'disable',
      JWT_SECRET: crypto.randomBytes(48).toString('base64url')
    }, 'migrate');
    await db.connect();
    await seed(db);
    api = startServer(process.execPath, ['src/server.js'], {
      NODE_ENV: 'test',
      PORT: String(API_PORT),
      DATABASE_URL: dbUrl,
      DATABASE_SSL: 'disable',
      JWT_SECRET: crypto.randomBytes(48).toString('base64url'),
      CORS_ORIGINS: SITE,
      SMS_PROVIDER: 'memory',
      STORAGE_DRIVER: 'local',
      STORAGE_LOCAL_DIR: storageDir,
      LOG_LEVEL: 'warn',
      AUTH_RATE_LIMIT_MAX: '1000', // the test signs in many times from one IP
      PAYMENT_PROVIDER: 'mock', // development gateway: refunds go through the real API code path
      PAYMENT_RETURN_URL: 'http://localhost/',
      JOBS_ENABLED: 'false'
    }, BACKEND, `${API}/health/ready`);
    site = startServer(process.execPath, [path.join(__dirname, 'server.js')], { PORT: String(ADMIN_PORT) }, __dirname, `${SITE}/`);
    await Promise.all([api.ready, site.ready]);
    check(true, 'API and admin site are up');

    browser = await chromium.launch();
    const errors = [];
    const watch = (page) => {
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      page.on('console', (m) => m.type() === 'error' && !/status of 4\d\d/.test(m.text()) && errors.push(`console: ${m.text()}`));
    };

    console.log('\n[2] Serving, and nothing without an API URL');
    const bare = await browser.newPage();
    watch(bare);
    const res = await bare.goto(`${SITE}/`);
    check(res.headers()['x-frame-options'] === 'DENY', 'served with X-Frame-Options: DENY');
    for (const p of ['/server.js', '/test-admin-console.js', '/README.md', '/sync-shared.js', '/../apex-pwa/index.html', '/%2e%2e/server.js']) {
      check((await bare.request.get(SITE + p)).status() >= 400, `not served: ${p}`);
    }
    await bare.waitForSelector('#setup-required');
    check(!(await bare.$('#login-form')) && !(await bare.$('.sidebar')), 'without apiUrl: setup screen only');
    await bare.close();

    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    watch(page);
    await page.addInitScript((url) => {
      window.APEX_CONFIG = { apiUrl: url };
    }, API);
    const apiCalls = [];
    page.on('request', (r) => r.url().startsWith(API) && apiCalls.push(r.url()));

    console.log('\n[3] Sign-in through the API is admin-only');
    await page.goto(`${SITE}/`);
    await page.waitForSelector('#login-form');
    await signIn(page, 'super@apex.test', 'wrong-password-123');
    await page.waitForSelector('#login-form .form-error:not([hidden])');
    check((await page.textContent('#login-form .form-error')).includes('Incorrect email or password'), 'wrong password is refused');
    await db.query(`INSERT INTO auth.users (email, encrypted_password, email_confirmed_at) VALUES ('notadmin@apex.test', $1, NOW())`, [await bcrypt.hash(PASSWORD, 10)]);
    await signIn(page, 'notadmin@apex.test');
    await page.waitForSelector('#login-form .form-error:not([hidden])');
    check((await page.textContent('#login-form .form-error')).includes('not an active APEX admin'), 'a valid account that is not an admin is refused');
    // The signup trigger gives every account a player profile; drop this throwaway one so player counts stay exact
    await db.query("DELETE FROM auth.users WHERE email = 'notadmin@apex.test'");
    // Correct password: not in yet. First sign-in shows two-step setup with a QR code
    await signIn(page, 'super@apex.test', PASSWORD, { twoStep: false });
    check(await page.isVisible('img.twostep-qr') && Boolean(await page.$('#twostep-key')), 'first admin sign-in asks to set up two-step verification (QR code + key)');
    const pwOnlyToken = await page.evaluate(() => JSON.parse(localStorage.getItem('apex-admin-auth')).access_token);
    const early = await fetch(`${API}/v1/rpc/admin_list_profiles`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pwOnlyToken}` }, body: '{"p_limit":5}' });
    check(early.status === 403, `the database refuses admin actions after the password alone (HTTP ${early.status})`);
    await page.fill('#twostep-form input[name=code]', '000000');
    await page.click('#twostep-form button[type=submit]');
    await page.waitForSelector('#twostep-form .form-error:not([hidden])');
    check((await page.textContent('#twostep-form .form-error')).includes('not right'), 'a wrong code is refused');
    totpSecrets.set('super@apex.test', (await page.textContent('#twostep-key')).replace(/\s/g, ''));
    await page.fill('#twostep-form input[name=code]', await nextTotp('super@apex.test'));
    await page.click('#twostep-form button[type=submit]');
    await page.waitForSelector('#twostep-codes');
    backupCodes.set('super@apex.test', await page.$$eval('#twostep-codes code', (els) => els.map((e) => e.textContent.trim())));
    check(backupCodes.get('super@apex.test').length === 10, '10 backup codes are shown once after setup');
    check(await page.isDisabled('#twostep-continue'), 'cannot continue until the admin confirms the backup codes are saved');
    await page.check('#twostep-saved');
    await page.click('#twostep-continue');
    await page.waitForSelector('.sidebar');
    check(await page.isVisible('text=Live · APEX API'), 'signed in after the code; console labelled as live via the APEX API');
    const factor = (await db.query(`SELECT f.status FROM apex_auth.mfa_factors f JOIN auth.users u ON u.id = f.user_id WHERE u.email = 'super@apex.test'`)).rows[0];
    check(factor?.status === 'active', 'two-step verification is stored as active in Postgres');
    const lastLogin = await db.query(`SELECT last_login_at FROM public.admin_users WHERE email = 'super@apex.test'`);
    check(Boolean(lastLogin.rows[0]?.last_login_at), 'admin_record_login stored the login in Postgres');
    check(apiCalls.every((u) => u.startsWith(API)) && !apiCalls.some((u) => /supabase/.test(u)), 'every data call went to the APEX API');

    console.log('\n[4] Every route renders from real data');
    const routes = ['dashboard', 'analytics', 'players', `players/${ID.asha}`, `players/${ID.asha}/sports`, `players/${ID.asha}/matches`, `players/${ID.asha}/notes`,
      'sports', 'matchmaking/posts', 'matchmaking/requests', 'matchmaking/queue', 'matchmaking/insights', 'matchmaking/settings', 'matches/all', 'matches/review',
      'ratings/leaderboard/badminton', 'ratings/history', 'ratings/corrections', 'ratings/integrity',
      'turfs/venues', 'turfs/bookings', 'turfs/utilisation', 'safety', 'safety/blocks', `safety/case/${ID.rep}`, 'communication',
      'payments', 'subscriptions', 'tournaments', 'marketing', 'support', 'audit', 'settings'];
    for (const r of routes) {
      const before = errors.length;
      await go(page, `#/${r}`);
      const failed = await page.$('#main .state-error');
      check(!failed && errors.length === before, `#/${r}${failed ? `: ${(await failed.textContent()).trim().slice(0, 160)}` : ''}`);
    }
    await go(page, '#/dashboard');
    check((await page.textContent('.kpi:first-child .kpi-value')).trim() === '3', 'dashboard counts the 3 players (admins excluded)');
    check((await page.textContent('.attention')).includes('Match results need review'), 'the stale result shows in Needs attention');
    await go(page, '#/turfs/venues');
    check((await page.textContent('#main')).includes('Smash Arena'), 'venues come from the turfs table (seeded by migration 007)');

    console.log('\n[5] Actions change the real database, with audit rows');
    const audit = async (action) => (await db.query('SELECT count(*)::int AS n FROM public.admin_audit_logs WHERE action = $1', [action])).rows[0].n;

    await go(page, `#/players/${ID.asha}`);
    await page.click('[data-act=verify]');
    await confirmWithReason(page, 'Profile reviewed by the APEX team');
    const verification = (await db.query('SELECT is_verified, verified_at FROM public.profiles WHERE id = $1', [ID.asha])).rows[0];
    check(verification.is_verified && Boolean(verification.verified_at), 'Admin verified the player in Postgres');
    check((await audit('player.verify')) === 1, 'player verification was audited');
    check((await db.query("SELECT count(*)::int AS n FROM public.notifications WHERE user_id = $1 AND data->>'kind' = 'verification' AND data->>'verified' = 'true'", [ID.asha])).rows[0].n === 1, 'player received the verification notification');
    await page.waitForSelector('.profile-id h1 .badge-ok');
    check(await page.isVisible('.profile-id h1 .badge-ok'), 'Admin profile shows the verified badge after the action');

    await go(page, `#/players/${ID.zoya}`);
    await page.click('[data-act=suspend]');
    await page.click('.modal button[type=submit]');
    check(await page.isVisible('.modal .form-error'), 'empty reason is rejected in the UI');
    await confirmWithReason(page, 'Repeated no-shows reported');
    let row = (await db.query('SELECT account_status, status_reason FROM public.profiles WHERE id = $1', [ID.zoya])).rows[0];
    check(row.account_status === 'suspended' && row.status_reason === 'Repeated no-shows reported', 'player suspended in Postgres with the reason');
    check((await db.query("SELECT status FROM public.posts WHERE id = $1", [ID.post2])).rows[0].status === 'cancelled', "suspended player's open post was closed");
    check((await db.query("SELECT count(*)::int AS n FROM public.notifications WHERE user_id = $1 AND title = 'Your account is suspended'", [ID.zoya])).rows[0].n === 1, 'player got the suspension notification (migration 007 trigger)');
    check((await audit('player.status')) === 1, 'audit row written for the suspension');

    await go(page, `#/players/${ID.ravi}`);
    await page.click('[data-act=ban]');
    await page.fill('.modal textarea[name=reason]', 'Harassment confirmed');
    await page.fill('.modal input[name=typed]', 'ban');
    await page.click('.modal button[type=submit]');
    check(await page.isVisible('.modal .form-error'), 'ban needs BAN typed exactly');
    await page.fill('.modal input[name=typed]', 'BAN');
    await page.click('.modal button[type=submit]');
    await page.waitForSelector('.modal', { state: 'detached' });
    check((await db.query('SELECT account_status FROM public.profiles WHERE id = $1', [ID.ravi])).rows[0].account_status === 'banned', 'player banned in Postgres');

    await go(page, '#/matchmaking/posts');
    await page.click(`[data-cancel-post="${ID.post1}"]`);
    await confirmWithReason(page, 'Duplicate listing');
    check((await db.query('SELECT status FROM public.posts WHERE id = $1', [ID.post1])).rows[0].status === 'cancelled', 'post removed in Postgres');

    await go(page, `#/matches/review/${ID.stale}`);
    await page.click('[data-resolve]');
    await page.check(`.modal input[name=decision][value="${ID.asha}"]`);
    await confirmWithReason(page, 'Both players confirmed by phone that Asha won');
    const m = (await db.query('SELECT status, reported_winner_id FROM public.matches WHERE id = $1', [ID.stale])).rows[0];
    check(m.status === 'completed' && m.reported_winner_id === ID.asha, 'match resolved for the awarded winner');
    const r = (await db.query(`SELECT id, sports_ratings->>'badminton' AS b FROM public.profiles WHERE id IN ($1, $2)`, [ID.asha, ID.ravi])).rows;
    const asha = Number(r.find((x) => x.id === ID.asha).b);
    const ravi = Number(r.find((x) => x.id === ID.ravi).b);
    check(asha > 1550 && ravi < 1225 && asha - 1550 === 1225 - ravi, `Elo applied by the database (Asha ${asha}, Ravi ${ravi})`);
    check((await db.query('SELECT original_reported_winner_id FROM public.match_resolutions WHERE match_id = $1', [ID.stale])).rows[0]?.original_reported_winner_id === ID.ravi, 'original reported result preserved');

    // Four-eyes, enforced by the database: ops requests, ops cannot decide, super approves
    await signIn(page, 'ops@apex.test');
    await page.waitForSelector('.sidebar');
    check(!(await page.isVisible('a[data-route=audit]')), 'operations admin has no Audit Log menu');
    await go(page, `#/players/${ID.asha}`);
    await page.click('[data-act=rating]');
    await page.selectOption('.modal select[name=sport]', 'tennis');
    await page.fill('.modal input[name=rating]', '1300');
    await confirmWithReason(page, 'Rating seeded from wrong level at signup');
    const corr = (await db.query("SELECT id, status FROM public.rating_corrections WHERE user_id = $1", [ID.asha])).rows[0];
    check(corr?.status === 'pending', 'rating correction requested (pending)');
    await go(page, '#/ratings/corrections');
    check(!(await page.$('[data-approve]')), 'the requester sees no Approve button');
    const ownToken = await page.evaluate(() => JSON.parse(localStorage.getItem('apex-admin-auth') || 'null')?.access_token);
    const selfApprove = await fetch(`${API}/v1/rpc/admin_decide_rating_correction`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownToken}` },
      body: JSON.stringify({ p_id: corr.id, p_approve: true, p_note: 'approving my own request' })
    });
    check(selfApprove.status >= 400, `the database refuses self-approval even when called directly (HTTP ${selfApprove.status})`);
    const opsAudit = await fetch(`${API}/v1/db/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownToken}` },
      body: JSON.stringify({ table: 'admin_audit_logs', action: 'select', select: '*', limit: 5 })
    });
    const opsAuditBody = await opsAudit.json().catch(() => ({}));
    check(opsAudit.status >= 400 || (Array.isArray(opsAuditBody.data) && opsAuditBody.data.length === 0), 'RLS hides the audit log from an operations admin calling the API directly');

    await signIn(page, 'super@apex.test');
    await page.waitForSelector('.sidebar');
    await go(page, '#/ratings/corrections');
    await page.click('[data-approve]');
    await confirmWithReason(page, 'Verified against signup form');
    const tennis = (await db.query(`SELECT sports_ratings->>'tennis' AS t FROM public.profiles WHERE id = $1`, [ID.asha])).rows[0].t;
    check(Number(tennis) === 1300, 'approved correction applied in Postgres');

    await go(page, `#/safety/case/${ID.rep}`);
    await page.selectOption('#case-form select[name=status]', 'resolved');
    await page.fill('#case-form textarea[name=note]', 'Warned player; first offence');
    await page.click('#case-form button[type=submit]');
    await page.waitForTimeout(800);
    check((await db.query('SELECT status FROM public.reports WHERE id = $1', [ID.rep])).rows[0].status === 'resolved', 'safety case resolved in Postgres');
    check((await db.query("SELECT count(*)::int AS n FROM public.notifications WHERE user_id = $1 AND title = 'Thanks for your report'", [ID.zoya])).rows[0].n === 1, 'reporter thanked');

    await go(page, '#/turfs/bookings');
    await page.click(`[data-cancel-booking="${ID.booking}"]`);
    await confirmWithReason(page, 'Venue closed for maintenance');
    check((await db.query('SELECT status FROM public.turf_bookings WHERE id = $1', [ID.booking])).rows[0].status === 'cancelled', 'booking cancelled in Postgres');

    await go(page, '#/communication');
    await page.fill('#bc input[name=title]', 'Courts reopened');
    await page.fill('#bc textarea[name=body]', 'Smash Arena is open again from Monday.');
    await page.click('#bc button[type=submit]');
    await confirmWithReason(page);
    const sent = (await db.query("SELECT user_id FROM public.notifications WHERE type = 'announcement' AND title = 'Courts reopened'")).rows.map((x) => x.user_id);
    check(sent.length === 1 && sent[0] === ID.asha, `announcement reached only active players (got ${sent.length})`);

    await go(page, '#/matchmaking/settings');
    await page.fill('input[name=skill_weight]', '60');
    await page.click('#mm-settings button[type=submit]');
    check((await page.textContent('#mm-settings .form-error')).includes('100'), 'weights not totalling 100 are rejected');

    await go(page, '#/audit');
    check((await page.$$('#audit tbody tr')).length >= 7, 'audit log page lists the actions from Postgres');

    console.log('\n[5b] Payments: real ledger, refunds through the API');
    await go(page, '#/payments');
    check((await page.textContent('#main')).includes('₹600.00'), 'collected revenue comes from the payments table');
    check((await page.textContent('#main')).includes('APX-PAID1'), 'payment is linked to its booking');
    check(await page.isVisible('text=Test mode'), 'test-mode payments are clearly labelled');
    // A dialog from an earlier step may still be animating out; don't fill that one
    await page.waitForSelector('.modal', { state: 'detached' });
    await page.click(`[data-refund="${ID.payment}"]`);
    await page.waitForSelector('.modal input[name=amount]');
    await page.fill('.modal input[name=amount]', '100');
    await page.fill('.modal textarea[name=reason]', 'Court lights failed for twenty minutes');
    await page.click('.modal button[type=submit]');
    await page.waitForSelector('.modal', { state: 'detached' });
    const pay = (await db.query('SELECT status, refunded_minor FROM public.payments WHERE id = $1', [ID.payment])).rows[0];
    check(pay.status === 'partially_refunded' && pay.refunded_minor === 10000, `partial refund recorded in Postgres (${pay.status}, ${pay.refunded_minor})`);
    check((await db.query('SELECT count(*)::int AS n FROM public.payment_refunds WHERE payment_id = $1', [ID.payment])).rows[0].n === 1, 'refund ledger row written');
    check((await audit('payment.refund')) === 1, 'refund audited with the reason');
    check((await db.query("SELECT count(*)::int AS n FROM public.notifications WHERE user_id = $1 AND type = 'payment_refunded'", [ID.zoya])).rows[0].n === 1, 'player told about the refund');

    console.log('\n[6] RBAC');
    await signIn(page, 'mod@apex.test');
    await page.waitForSelector('.sidebar');
    check(!(await page.isVisible('a[data-route=turfs]')), 'moderator has no Turfs menu');
    check(!(await page.isVisible('a[data-route=payments]')), 'moderator has no Payments menu');
    const modToken = await page.evaluate(() => JSON.parse(localStorage.getItem('apex-admin-auth') || 'null')?.access_token);
    const modRefund = await fetch(`${API}/v1/payments/${ID.payment}/refund`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modToken}` }, body: JSON.stringify({ reason: 'moderator trying a refund' }) });
    check(modRefund.status === 403, `the API refuses refunds without finance.refund (HTTP ${modRefund.status})`);
    await go(page, '#/turfs');
    check(await page.isVisible('text=No access'), 'moderator blocked from #/turfs by URL');

    console.log('\n[7] Session lifecycle');
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('apex-admin-auth'));
      s.access_token = 'expired.invalid.token';
      s.expires_at = Math.floor(Date.now() / 1000) - 10;
      localStorage.setItem('apex-admin-auth', JSON.stringify(s));
    });
    await page.reload();
    await page.waitForSelector('.sidebar, #login-form', { timeout: 10000 });
    check(await page.isVisible('.sidebar'), 'an expired access token is refreshed silently on reload');
    await page.click('[data-signout]');
    await page.waitForSelector('#login-form');
    check((await page.evaluate(() => localStorage.getItem('apex-admin-auth'))) === null, 'sign out clears the stored session');
    const live = (await db.query(`SELECT count(*)::int AS n FROM apex_auth.sessions s JOIN auth.users u ON u.id = s.user_id WHERE u.email = 'mod@apex.test' AND s.revoked_at IS NULL`)).rows[0].n;
    check(live === 0, 'sign out revoked the session on the server');

    console.log('\n[8] Mobile layout');
    await page.setViewportSize({ width: 390, height: 844 });
    // Lost phone: a backup code works once (and on a phone-sized screen)
    await signIn(page, 'super@apex.test', PASSWORD, { twoStep: false });
    check(!(await page.$('#twostep-key')), 'a second sign-in asks for the code, not setup again');
    await page.click('[data-switch]');
    await page.fill('#twostep-form input[name=code]', backupCodes.get('super@apex.test')[0]);
    await page.click('#twostep-form button[type=submit]');
    await page.waitForSelector('.sidebar', { state: 'attached' });
    check(await page.isVisible('text=9 left'), 'signed in with a backup code; the console says how many are left');
    await page.waitForSelector('.toast', { state: 'detached', timeout: 15000 });
    await page.click('[data-signout]');
    await page.waitForSelector('#login-form');
    await signIn(page, 'super@apex.test', PASSWORD, { twoStep: false });
    await page.click('[data-switch]');
    await page.fill('#twostep-form input[name=code]', backupCodes.get('super@apex.test')[0]);
    await page.click('#twostep-form button[type=submit]');
    await page.waitForSelector('#twostep-form .form-error:not([hidden])');
    check((await page.textContent('#twostep-form .form-error')).includes('not right'), 'a used backup code is refused');
    await page.click('[data-cancel]');
    await signIn(page, 'super@apex.test');
    await page.waitForSelector('.sidebar', { state: 'attached' });
    await go(page, '#/players');
    check(await page.isVisible('.nav-toggle'), 'mobile nav toggle visible');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(overflow <= 1, `no horizontal overflow on 390px (${overflow}px)`);

    check(errors.length === 0, `no console/page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  } catch (e) {
    failures++;
    console.error('  FAIL: unexpected error', e);
    if (api) console.error('--- API log (tail) ---\n' + api.log().slice(-2500));
  } finally {
    await browser?.close();
    api?.proc.kill();
    site?.proc.kill();
    await db.end().catch(() => {});
    await adminDb.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch((e) => console.error('could not drop test db:', e.message));
    await adminDb.end();
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
  console.log(failures ? `\n❌ Admin console: ${failures} failure(s)` : '\n✅ Admin console: all checks passed');
  process.exit(failures ? 1 : 0);
})();
