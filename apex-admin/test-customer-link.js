/**
 * APEX customer ↔ admin link: end-to-end, two tabs, one origin (dev-server.js)
 *
 *   Tab P = a real player (OTP login + profile setup through the real UI)
 *   Tab A = the admin console (demo Super Admin)
 *
 * Proves both directions:
 *   customer → admin: new player, requests, reports and bookings appear in the admin
 *   admin → customer: rules, suspension, verification, announcements, report
 *                     outcomes and booking cancellations reach the player,
 *                     live in the open tab (no reload)
 *
 *   node apex-admin/test-customer-link.js
 */

const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8200 + Math.floor(Math.random() * 500);
const BASE = `http://localhost:${PORT}`;
const PHOTO = path.join(ROOT, 'apex-pwa', 'icons', 'icon-192.png');
const OTHER = 'u-link-other';
let failures = 0;

function check(cond, label) {
  if (cond) console.log(`  PASS: ${label}`);
  else {
    failures++;
    console.error(`  FAIL: ${label}`);
  }
}

// ---------------------------------------------------------------- player helpers (real UI)
async function playerSignUp(P, phone, name) {
  await P.goto(`${BASE}/`);
  await P.waitForSelector('#btn-post-game');
  await P.click('#btn-post-game');
  await P.waitForSelector('.bottom-sheet.visible #phone-input');
  await P.fill('#phone-input', phone);
  await P.click('#btn-send-otp');
  await P.waitForSelector('#otp-inputs-row');
  const boxes = await P.$$('.otp-box');
  for (let i = 0; i < 6; i++) await boxes[i].fill('123456'[i]);
  await P.waitForSelector('#input-fullname');
  await P.fill('#input-fullname', name);
  await P.click('#step-name-form button[type="submit"]');
  await P.waitForSelector('#input-age');
  await P.fill('#input-age', '26');
  await P.click('#step-age-form button[type="submit"]');
  await P.waitForSelector('#sports-exp-list');
  await P.click('.exp-sport-item[data-sport="badminton"] .exp-toggle-row');
  await P.click('#btn-save-exp');
  await P.waitForSelector('#avatar-file-input', { state: 'attached' });
  await P.setInputFiles('#avatar-file-input', PHOTO);
  await P.waitForSelector('#btn-upload-photo:visible');
  await P.click('#btn-upload-photo');
  await P.waitForSelector('#btn-finish-all');
  await P.click('#btn-finish-all');
  await P.waitForTimeout(400);
  await P.evaluate(() => {
    document.querySelectorAll('.modal-dialog.visible, .bottom-sheet.visible').forEach((m) => m.classList.remove('visible'));
    document.querySelectorAll('.modal-backdrop.visible, .sheet-backdrop.visible').forEach((m) => m.classList.remove('visible'));
    location.hash = '#/';
  });
  return P.evaluate(async () => (await import('/js/auth.js')).getCurrentUser().then((u) => u.id));
}

/** Run a player-app service call in the player's tab; returns { ok, value | error } */
function playerCall(P, mod, fn, arg) {
  return P.evaluate(
    async ({ mod, fn, arg }) => {
      try {
        const m = await import(mod);
        return { ok: true, value: await m[fn](arg) };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    },
    { mod, fn, arg }
  );
}

const playerNotifs = (P, uid) =>
  P.evaluate((uid) => JSON.parse(localStorage.getItem('apex_local_notifications') || '[]').filter((n) => n.user_id === uid), uid);

// ---------------------------------------------------------------- admin helpers (reverted-UI selectors)
async function adminSignIn(A) {
  await A.goto(`${BASE}/admin/`);
  await A.waitForSelector('#demo-form, .sidebar');
  if (await A.$('#demo-form')) {
    await A.selectOption('select[name=role]', 'super_admin');
    await A.click('#demo-form button[type=submit]');
  }
  await A.waitForSelector('.sidebar');
}

async function adminGo(A, hash) {
  await A.evaluate((h) => (location.hash = h), hash);
  await A.waitForTimeout(150);
  await A.waitForFunction(() => !document.querySelector('#main .spinner'));
  await A.waitForTimeout(150);
}

async function adminConfirm(A, reason) {
  await A.waitForSelector('.modal');
  if (await A.$('.modal textarea[name=reason]')) await A.fill('.modal textarea[name=reason]', reason);
  if (await A.$('.modal input[name=typed]')) await A.fill('.modal input[name=typed]', 'BAN');
  await A.click('.modal button[type=submit]');
  await A.waitForSelector('.modal', { state: 'detached' });
}

// ---------------------------------------------------------------- run
(async () => {
  const server = spawn(process.execPath, [path.join(ROOT, 'dev-server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'pipe' });
  await new Promise((r) => server.stdout.once('data', r));
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  // Both apps run in demo mode, whatever keys env.js ships with: never touch live data
  await ctx.route('**/js/env.js', (route) => route.fulfill({ contentType: 'application/javascript', body: "window.APEX_CONFIG = { supabaseUrl: '', supabaseAnonKey: '' };" }));
  const errors = [];
  const P = await ctx.newPage();
  const A = await ctx.newPage();
  for (const [label, pg] of [['player', P], ['admin', A]]) {
    pg.on('pageerror', (e) => errors.push(`[${label}] ${e.message}`));
  }

  try {
    console.log('\n[0] One origin: both apps served, admin hardened');
    const adminRes = await A.request.get(`${BASE}/admin/`);
    check(adminRes.status() === 200 && adminRes.headers()['x-frame-options'] === 'DENY', 'admin at /admin/ with X-Frame-Options: DENY');
    check((await A.request.get(`${BASE}/admin`, { maxRedirects: 0 })).status() === 301, '/admin redirects to /admin/');
    check((await A.request.get(`${BASE}/sql/migrations/03_customer_admin_link.sql`)).status() === 404, 'player-app SQL is not served');

    console.log('\n[1] Customer → admin: a real sign-up appears in the admin');
    const uid = await playerSignUp(P, '9000000071', 'Link Tester');
    check(Boolean(uid), `player signed up through the real UI (${uid})`);
    // Another player's open posts to request
    await P.evaluate((other) => {
      const d = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
      localStorage.setItem(`apex_profile_${other}`, JSON.stringify({ id: other, full_name: 'Other Player', age: 30, sports_experience: [{ sport: 'badminton', level: 'intermediate', years: '1-3' }], sports_ratings: { badminton: 1000 }, completion_percentage: 100, created_at: new Date().toISOString() }));
      const posts = JSON.parse(localStorage.getItem('apex_local_posts') || '[]');
      [1, 2].forEach((n) => posts.unshift({ id: `link-post-${n}`, user_id: other, poster_name: 'Other Player', sport: 'badminton', skill_level: 'intermediate', place: 'Smash Arena, Adyar', scheduled_date: d(n), time_slot: 'Evening (5:00 – 8:00 PM)', status: 'open', created_at: new Date().toISOString() }));
      localStorage.setItem('apex_local_posts', JSON.stringify(posts));
    }, OTHER);
    await adminSignIn(A);
    await adminGo(A, '#/players');
    check((await A.textContent('#main')).includes('Link Tester'), 'admin Players list shows the new player');

    console.log('\n[2] Admin rule → customer: max open requests = 1');
    await adminGo(A, '#/matchmaking/settings');
    await A.fill('#mm-settings input[name=max_pending_requests]', '1');
    await A.click('#mm-settings button[type=submit]');
    await adminConfirm(A, 'Testing the request cap');
    const r1 = await playerCall(P, '/js/services/matches.js', 'sendMatchRequest', { postId: 'link-post-1' });
    const r2 = await playerCall(P, '/js/services/matches.js', 'sendMatchRequest', { postId: 'link-post-2' });
    check(r1.ok, `first request goes through${r1.ok ? '' : `: ${r1.error}`}`);
    check(!r2.ok && /limit 1/.test(r2.error), `second request blocked by the admin rule (${r2.error || 'not blocked'})`);
    await adminGo(A, '#/matchmaking/requests');
    check((await A.textContent('#main')).includes('Link Tester'), "admin sees the player's request");

    console.log('\n[3] Admin suspends → player tab reacts live (no reload)');
    await adminGo(A, `#/players/${encodeURIComponent(uid)}`);
    await A.click('[data-act=suspend]');
    await adminConfirm(A, 'Two no-shows this week');
    await P.waitForSelector('#account-banner.is-suspended', { timeout: 5000 }).catch(() => {});
    check(await P.isVisible('#account-banner.is-suspended'), 'suspension banner appears in the open player tab');
    check((await P.textContent('#account-banner')).includes('Two no-shows this week'), 'banner shows the admin’s reason');
    const post = await playerCall(P, '/js/services/posts.js', 'createPost', { sport: 'badminton', skill_level: 'intermediate', place: 'Smash Arena', scheduled_date: new Date(Date.now() + 86400000).toISOString().slice(0, 10), time_slot: 'Evening (5:00 – 8:00 PM)' });
    check(!post.ok && /suspended/.test(post.error), `suspended player can't post (${post.error || 'allowed!'})`);
    const book = await playerCall(P, '/js/services/turfs.js', 'createBooking', { turfId: 'turf-guindy-shuttle', sport: 'badminton', date: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10), slot: '18:00' });
    check(!book.ok && /suspended/.test(book.error), `suspended player can't book a turf (${book.error || 'allowed!'})`);
    check((await playerNotifs(P, uid)).some((n) => n.title === 'Your account is suspended'), 'player got the suspension notice');

    console.log('\n[4] Admin reactivates + verifies → banner gone, badge shown');
    await adminGo(A, `#/players/${encodeURIComponent(uid)}`);
    await A.click('[data-act=reactivate]');
    await adminConfirm(A, 'Appeal accepted');
    await adminGo(A, `#/players/${encodeURIComponent(uid)}`);
    await A.click('[data-act=verify]');
    await adminConfirm(A, 'ID checked at the venue');
    await P.waitForSelector('#account-banner', { state: 'detached', timeout: 5000 }).catch(() => {});
    check(!(await P.$('#account-banner')), 'banner removed live after reactivation');
    await P.evaluate(() => (location.hash = '#/profile'));
    await P.waitForSelector('.verified-pill', { timeout: 5000 }).catch(() => {});
    check(await P.isVisible('.verified-pill'), 'profile shows “Verified” badge');
    const titles = (await playerNotifs(P, uid)).map((n) => n.title);
    check(titles.includes('Your account is active again') && titles.includes("You're verified ✓"), 'player got reactivation + verification notices');

    console.log('\n[5] Customer books a turf → admin sees it → admin cancels → player notified');
    const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const bk = await playerCall(P, '/js/services/turfs.js', 'createBooking', { turfId: 'turf-guindy-shuttle', sport: 'badminton', date, slot: '18:00' });
    check(bk.ok, `active player can book again${bk.ok ? ` (${bk.value.code})` : `: ${bk.error}`}`);
    await adminGo(A, '#/turfs/bookings');
    check(bk.ok && (await A.textContent('#main')).includes(bk.value.code), 'admin Bookings shows the code');
    if (bk.ok) {
      await A.click(`[data-cancel-booking="${bk.value.id}"]`);
      await adminConfirm(A, 'Court closed for maintenance');
      const mine = await playerCall(P, '/js/services/turfs.js', 'getMyBookings');
      check(mine.ok && mine.value.past.some((b) => b.id === bk.value.id && b.status === 'cancelled'), 'player’s booking list shows it cancelled');
      check((await playerNotifs(P, uid)).some((n) => n.type === 'booking_cancelled'), 'player got the cancellation notice');
    }

    console.log('\n[6] Customer reports → admin resolves → reporter thanked (outcome private)');
    const rep = await playerCall(P, '/js/services/safety.js', 'reportUser', { targetUserId: OTHER, reason: 'no_show', details: 'Did not turn up' });
    check(rep.ok, `player filed a report${rep.ok ? '' : `: ${rep.error}`}`);
    await adminGo(A, '#/safety');
    check((await A.textContent('#main')).includes('Other Player'), 'admin Safety lists the case');
    const repId = await A.evaluate(() => JSON.parse(localStorage.getItem('apex_local_reports') || '[]')[0]?.id);
    await adminGo(A, `#/safety/case/${encodeURIComponent(repId)}`);
    await A.selectOption('#case-form select[name=status]', 'resolved');
    await A.fill('#case-form textarea[name=note]', 'Warned the other player');
    await A.click('#case-form button[type=submit]');
    await A.waitForFunction(() => document.querySelector('#main')?.textContent.includes('Resolution'));
    const thanks = (await playerNotifs(P, uid)).find((n) => n.title === 'Thanks for your report');
    check(Boolean(thanks), 'reporter got “Thanks for your report”');
    check(thanks && !/Warned/.test(thanks.body), 'the internal resolution note is not shown to the reporter');

    console.log('\n[7] Admin announcement → player bell; tapping it stays put');
    await adminGo(A, '#/communication');
    await A.fill('#bc input[name=title]', 'Courts reopened');
    await A.fill('#bc textarea[name=body]', 'Smash Arena is open again from Monday.');
    await A.click('#bc button[type=submit]');
    await A.waitForSelector('.modal');
    await A.click('.modal button[type=submit]');
    await A.waitForSelector('.modal', { state: 'detached' });
    check((await playerNotifs(P, uid)).some((n) => n.type === 'announcement' && n.title === 'Courts reopened'), 'player received the announcement');
    await P.evaluate(() => (location.hash = '#/'));
    await P.waitForTimeout(400);
    await P.click('#btn-notifications');
    await P.waitForSelector('.notif-item');
    const before = await P.evaluate(() => location.hash);
    await P.click('.notif-item:has-text("Courts reopened")');
    await P.waitForTimeout(300);
    check((await P.evaluate(() => location.hash)) === before, 'tapping an announcement does not jump to Matches');

    check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  } catch (e) {
    failures++;
    console.error('  FAIL: unexpected error', e);
  } finally {
    await browser.close();
    server.kill();
  }
  console.log(failures ? `\n❌ Customer ↔ admin link: ${failures} failure(s)` : '\n✅ Customer ↔ admin link: all checks passed');
  process.exit(failures ? 1 : 0);
})();
