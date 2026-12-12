/**
 * APEX — REAL end-to-end UI test (no localStorage shortcuts)
 *
 * Drives the actual app in Chromium exactly like two users would, using two
 * tabs of the same browser (demo mode keeps one session per tab):
 *
 *   Player 1 (tab A): guest → Post a game → OTP login → 4-step profile → posts
 *   Player 2 (tab B): sign in → Request to play → OTP → profile → request sent
 *   Player 1: sees badge → accepts → chat unlocks → messages → edits plan
 *   Player 2: replies → reports "I won"
 *   Player 1: confirms → Elo updates for BOTH players (equal & opposite)
 *   Both: Past tab / profile show the result
 *
 * Also checks: zero console errors, no clipped sport tiles at 360/375/390px,
 * screenshots of key screens at phone / tablet / desktop.
 *
 * Run:  node apex-pwa/test-e2e-real-ui.js
 */

const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const PORT = 8097;
const BASE = `http://localhost:${PORT}`;
const SHOTS = path.join(__dirname, 'test-screenshots');
const PHOTO = path.join(__dirname, 'icons', 'icon-192.png');

let passed = 0;
let failed = 0;
function check(cond, label, extra = '') {
  if (cond) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.log(`  ✗ FAIL: ${label} ${extra}`);
  }
}

async function startServer() {
  const proc = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 8000);
    proc.stdout.on('data', (d) => {
      if (String(d).includes('running')) {
        clearTimeout(t);
        resolve();
      }
    });
    proc.on('exit', (code) => reject(new Error(`server exited ${code}`)));
  });
  return proc;
}

function watchErrors(page, label, sink) {
  page.on('console', (m) => {
    if (m.type() === 'error') sink.push(`[${label}] ${m.text()}`);
  });
  page.on('pageerror', (e) => sink.push(`[${label}] ${e.message}`));
}

async function login(page, phone) {
  await page.waitForSelector('.bottom-sheet.visible #phone-input', { timeout: 5000 });
  await page.fill('#phone-input', phone);
  await page.click('#btn-send-otp');
  await page.waitForSelector('#otp-inputs-row', { timeout: 5000 });
  const boxes = await page.$$('.otp-box');
  const code = '123456';
  for (let i = 0; i < 6; i++) await boxes[i].fill(code[i]);
}

async function completeProfile(page, { name, age, sport }) {
  await page.waitForSelector('#input-fullname', { timeout: 5000 });
  await page.fill('#input-fullname', name);
  await page.click('#step-name-form button[type="submit"]');
  await page.waitForSelector('#input-age', { timeout: 5000 });
  await page.fill('#input-age', String(age));
  await page.click('#step-age-form button[type="submit"]');
  await page.waitForSelector('#sports-exp-list', { timeout: 5000 });
  await page.click(`.exp-sport-item[data-sport="${sport}"] .exp-toggle-row`);
  await page.click('#btn-save-exp');
  await page.waitForSelector('#avatar-file-input', { state: 'attached', timeout: 5000 });
  await page.setInputFiles('#avatar-file-input', PHOTO);
  await page.waitForSelector('#btn-upload-photo:visible', { timeout: 5000 });
  await page.click('#btn-upload-photo');
  await page.waitForSelector('#btn-finish-all', { timeout: 5000 });
}

async function tilesFit(page) {
  return page.evaluate(() => {
    const W = document.documentElement.clientWidth;
    return [...document.querySelectorAll('.sport-tile')].every((t) => t.getBoundingClientRect().right <= W + 0.5);
  });
}

async function run() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const server = await startServer();
  const browser = await chromium.launch();
  const errors = [];

  try {
    // ------------------------------------------------------------------
    console.log('\n▶ 1. Responsive layout (no clipped tiles, no horizontal scroll)');
    for (const w of [360, 375, 390, 414, 768, 1024, 1440]) {
      const ctx = await browser.newContext({ viewport: { width: w, height: 800 }, serviceWorkers: 'block' });
      const p = await ctx.newPage();
      watchErrors(p, `layout-${w}`, errors);
      await p.goto(BASE);
      await p.waitForSelector('.sport-tile');
      await p.waitForTimeout(900);
      const fit = await tilesFit(p);
      const scrollW = await p.evaluate(() => document.documentElement.scrollWidth);
      check(fit && scrollW <= w, `${w}px: all 6 sport tiles fully visible, no sideways scroll`, `(scrollWidth=${scrollW})`);
      await ctx.close();
    }

    // ------------------------------------------------------------------
    console.log('\n▶ 2. Player 1 (tab A): guest → post a game → OTP → profile → post');
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const A = await ctx.newPage();
    watchErrors(A, 'A', errors);
    await A.goto(BASE);
    await A.waitForSelector('#btn-post-game');
    await A.screenshot({ path: path.join(SHOTS, 'phone-01-home-guest.png') });

    await A.click('#btn-post-game');
    await A.waitForSelector('#btn-quick-test');
    await A.screenshot({ path: path.join(SHOTS, 'phone-02-login-sheet.png') });
    check(await A.isVisible('.demo-account-chip'), 'Login sheet shows demo quick-pick accounts');

    await login(A, '9000000001');
    await completeProfile(A, { name: 'Ravi Kumar', age: 25, sport: 'badminton' });
    await A.screenshot({ path: path.join(SHOTS, 'phone-03-profile-complete.png') });
    await A.click('#btn-finish-all');

    // Pending action resumes: Post a Game modal opens
    await A.waitForSelector('#post-game-form', { timeout: 5000 });
    check(true, 'After 100% profile, the "Post a game" action resumes automatically');
    await A.click('#sport-selector-group [data-sport="badminton"]');
    await A.fill('#input-post-place', 'Adyar Indoor Stadium');
    await A.fill('#input-post-note', 'Singles, bring your racket');
    await A.screenshot({ path: path.join(SHOTS, 'phone-04-post-form.png') });
    await A.click('#btn-submit-post');
    await A.waitForSelector('#post-game-form', { state: 'detached', timeout: 5000 });
    await A.goto(`${BASE}/#/sport/badminton`);
    await A.waitForSelector('.post-discovery-card');
    check(await A.isVisible('.badge-owner'), 'Own post shows "Your post" badge (no request button)');

    // ------------------------------------------------------------------
    console.log('\n▶ 3. Player 2 (tab B): request to play → OTP → profile → request auto-sent');
    const B = await ctx.newPage();
    watchErrors(B, 'B', errors);
    await B.goto(`${BASE}/#/profile`);
    await B.waitForSelector('#btn-signout');
    check((await B.textContent('h3')).includes('Ravi Kumar'), 'New tab restores the last signed-in user');
    await B.click('#btn-demo-switch');
    await B.waitForSelector('.bottom-sheet.visible #phone-input');
    await B.click('#btn-close-sheet');
    await B.waitForSelector('#btn-profile-login');

    // Tab A must still be Player 1 (per-tab sessions)
    await A.goto(`${BASE}/#/profile`);
    await A.waitForSelector('#btn-signout');
    check((await A.textContent('h3')).includes('Ravi Kumar'), 'Tab A stays signed in as Player 1 after tab B switches player');

    await B.goto(`${BASE}/#/sport/badminton`);
    await B.waitForSelector('.btn-request-play');
    await B.click('.btn-request-play');
    await login(B, '9000000002');
    await completeProfile(B, { name: 'Sneha Iyer', age: 23, sport: 'badminton' });
    await B.click('#btn-finish-all');
    await B.waitForSelector('.btn-requested', { timeout: 5000 });
    check(true, 'Request is sent automatically after login + profile ("Requested" state)');
    await B.screenshot({ path: path.join(SHOTS, 'phone-05-requested.png') });

    const req = await B.evaluate(() => JSON.parse(localStorage.getItem('apex_local_requests') || '[]')[0]);
    check(req && req.poster_id === 'test-user-919000000001', 'Request is addressed to the real poster', `(poster_id=${req && req.poster_id})`);

    // ------------------------------------------------------------------
    console.log('\n▶ 4. Player 1 accepts → match + chat unlocked');
    await A.goto(`${BASE}/#/`);
    await A.waitForTimeout(500);
    const badge = await A.textContent('.nav-tab [data-badge="matches"]');
    check(badge.trim() === '1' && (await A.isVisible('.nav-tab [data-badge="matches"]')), 'Matches tab shows 1 pending request badge');
    check(await A.isVisible('#btn-notifications #notif-badge'), 'Bell shows unread notification badge');
    await A.click('#btn-notifications');
    await A.waitForSelector('.notif-item');
    check((await A.textContent('.notif-item')).includes('New Match Request'), 'Notifications panel lists the new request');
    await A.screenshot({ path: path.join(SHOTS, 'phone-06-notifications.png') });
    await A.click('#btn-notif-close');

    await A.goto(`${BASE}/#/matches?tab=requests`);
    await A.waitForSelector('.btn-accept-req');
    await A.screenshot({ path: path.join(SHOTS, 'phone-07-requests.png') });
    await A.click('.btn-accept-req');
    await A.waitForSelector('#chat-input-form', { timeout: 5000 });
    check(A.url().includes('#/chat/'), 'Accepting opens the 1v1 Chat & Match Hub');
    await A.waitForSelector('.match-celebration-dialog.visible', { timeout: 5000 });
    check(await A.isVisible('.match-celebration-dialog.visible'), 'Player 1 (accepted) sees the match screen first');
    check((await A.$$('.confetti-piece')).length === 0, 'Match screen has no confetti');
    await A.waitForTimeout(1500);
    check(await A.isVisible('.match-celebration-dialog.visible'), 'Match screen stays until closed');
    check(!/Match on|Match Accepted/i.test(await A.textContent('.toast-container').catch(() => '')), 'No pop-up notification on top of the match screen');
    await A.click('#btn-close-celebration');
    await A.waitForSelector('.match-celebration-dialog.visible', { state: 'detached', timeout: 3000 }).catch(() => {});

    // Player 2 sees the match screen too, wherever they are
    await B.waitForSelector('.match-celebration-dialog.visible', { timeout: 6000 }).catch(() => {});
    check(await B.isVisible('.match-celebration-dialog.visible'), 'Player 2 (requester) sees the match screen as soon as it is accepted');
    await B.click('#btn-close-celebration').catch(() => {});

    const postStatus = await A.evaluate(() => JSON.parse(localStorage.getItem('apex_local_posts'))[0].status);
    check(postStatus === 'matched', 'Post is marked matched (removed from open feed)');

    // ------------------------------------------------------------------
    console.log('\n▶ 5. Chat both ways + plan update');
    await A.fill('#chat-message-input', 'Hi Sneha! Court 3 at 6 PM?');
    await A.click('.chat-send-btn');
    await A.waitForSelector('.message-bubble.mine');

    await A.click('#btn-edit-venue');
    await A.fill('#plan-venue', 'Adyar Indoor Stadium · Court 3');
    await A.click('#btn-plan-save');
    await A.waitForSelector('#hub-venue');
    check((await A.textContent('#hub-venue')).includes('Court 3'), 'Venue updated via inline plan form');

    await B.goto(`${BASE}/#/chat`);
    await B.waitForSelector('.convo-item');
    check(await B.isVisible('.unread-badge'), 'Player 2 sees unread badge on the conversation');
    await B.click('.convo-item');
    await B.waitForSelector('.message-bubble.theirs');
    check((await B.textContent('.message-bubble.theirs')).includes('Court 3'), 'Player 2 receives Player 1 message');
    await B.fill('#chat-message-input', 'Perfect, see you there!');
    await B.click('.chat-send-btn');
    await B.waitForSelector('.message-bubble.mine');

    // Live cross-tab update in tab A
    await A.waitForFunction(() => document.querySelectorAll('.message-bubble.theirs').length > 0, null, { timeout: 5000 });
    check(true, 'Player 1 sees the reply live (no reload)');

    // ------------------------------------------------------------------
    console.log('\n▶ 6. Result: Player 2 reports win → Player 1 confirms → Elo both ways');
    const before = await A.evaluate(() => ({
      a: JSON.parse(localStorage.getItem('apex_profile_test-user-919000000001')).sports_ratings.badminton,
      b: JSON.parse(localStorage.getItem('apex_profile_test-user-919000000002')).sports_ratings.badminton
    }));

    await B.click('#btn-report-result');
    await B.click('.winner-option[data-winner="test-user-919000000002"]');
    await B.screenshot({ path: path.join(SHOTS, 'phone-08-report-result.png') });
    await B.click('#btn-winner-submit');
    await B.waitForSelector('.result-box.pending');
    check(true, 'Reporter sees "waiting for opponent to confirm"');

    await A.waitForSelector('#btn-confirm-result', { timeout: 5000 });
    await A.screenshot({ path: path.join(SHOTS, 'phone-09-confirm-result.png') });
    await A.click('#btn-confirm-result');
    await A.waitForSelector('.result-box.loss', { timeout: 5000 });
    check(await A.isVisible('.chat-readonly-note'), 'Chat becomes read-only after the match is completed');

    const after = await A.evaluate(() => ({
      a: JSON.parse(localStorage.getItem('apex_profile_test-user-919000000001')).sports_ratings.badminton,
      b: JSON.parse(localStorage.getItem('apex_profile_test-user-919000000002')).sports_ratings.badminton
    }));
    check(after.b > before.b, `Winner (Player 2) rating went up: ${before.b} → ${after.b}`);
    check(after.a < before.a, `Loser (Player 1) rating went down: ${before.a} → ${after.a}`);
    check(after.b - before.b === before.a - after.a, 'Elo deltas are equal and opposite');

    await B.goto(`${BASE}/#/matches?tab=past`);
    await B.waitForSelector('.result-win');
    check(true, 'Player 2 Past tab shows WIN');
    await B.screenshot({ path: path.join(SHOTS, 'phone-10-past-win.png') });
    await B.goto(`${BASE}/#/profile`);
    await B.waitForSelector('.stats-strip');
    check((await B.textContent('.stats-strip')).includes('1'), 'Profile stats strip shows the game');
    await B.screenshot({ path: path.join(SHOTS, 'phone-11-profile.png'), fullPage: true });

    // ------------------------------------------------------------------
    console.log('\n▶ 6b. Sports list + turf booking (Player 2, tab B)');
    await B.goto(`${BASE}/#/`);
    await B.waitForSelector('#tile-bowling');
    check(await B.isVisible('#tile-bowling'), 'Bowling tile is on the home grid');
    check((await B.$('#tile-cricket')) === null, 'Cricket is removed from the home grid');

    // Home shows a compact, limited preview with "See all"
    await B.waitForSelector('#turf-booking-section .turf-mini');
    const miniCount = await B.$$eval('#turf-booking-section .turf-mini', (els) => els.length);
    check(miniCount === 4, `Home turf preview shows 4 small boxes on a phone (got ${miniCount})`);
    await B.locator('#turf-booking-section').scrollIntoViewIfNeeded();
    await B.screenshot({ path: path.join(SHOTS, 'phone-12b-turf-preview.png') });
    await B.click('#btn-turfs-see-all');
    await B.waitForSelector('#turfs-page .turf-card');
    check(B.url().endsWith('#/turfs'), '"See all" opens the dedicated Turfs page');
    const allTurfs = await B.$$eval('#turfs-page .turf-card', (els) => els.length);
    await B.click('[data-turf-filter="bowling"]');
    await B.waitForSelector('#turfs-page .turf-card');
    const bowlingTurfs = await B.$$eval('#turfs-page .turf-name', (els) => els.map((e) => e.textContent));
    check(bowlingTurfs.length > 0 && bowlingTurfs.length < allTurfs, `Sport filter narrows turfs (${allTurfs} → ${bowlingTurfs.length} bowling venues)`);
    await B.screenshot({ path: path.join(SHOTS, 'phone-13-turf-section.png') });

    await B.click('#turfs-page .btn-book-turf');
    await B.waitForSelector('.turf-dialog .slot-grid');
    // Pick tomorrow so slots are never "already started"
    await B.click('.turf-dialog .date-chip:nth-child(2)');
    await B.click('.turf-dialog .slot-btn:not([disabled])');
    await B.screenshot({ path: path.join(SHOTS, 'phone-14-turf-booking-sheet.png') });
    await B.click('#btn-confirm-booking');
    await B.waitForSelector('.booking-code-big');
    const code = (await B.textContent('.booking-code-big')).trim();
    check(/^APX-[A-Z0-9]{5}$/.test(code), `Booking confirmed with code ${code}`);
    await B.screenshot({ path: path.join(SHOTS, 'phone-15-turf-booked.png') });
    await B.click('#btn-booking-done');

    // Same slot again is marked as yours and cannot be double-booked
    await B.click('#turfs-page .btn-book-turf');
    await B.waitForSelector('.turf-dialog .slot-grid');
    await B.click('.turf-dialog .date-chip:nth-child(2)');
    check(await B.isVisible('.slot-btn.mine'), 'Your booked slot shows as "Yours" in the calendar');
    const dupBlocked = await B.evaluate(async () => {
      const t = await import('./js/services/turfs.js');
      const b = JSON.parse(localStorage.getItem('apex_local_turf_bookings'))[0];
      try {
        await t.createBooking({ turfId: b.turf_id, sport: b.sport, date: b.date, slot: b.slot });
        return false;
      } catch (e) {
        return /already have a booking/.test(e.message);
      }
    });
    check(dupBlocked, 'Booking the same hour twice is blocked');
    await B.click('#btn-close-turf');

    await B.goto(`${BASE}/#/profile`);
    await B.waitForSelector('.booking-row');
    check((await B.textContent('.booking-row')).includes(code), 'Profile lists the booking with its code');
    B.once('dialog', (d) => d.accept());
    await B.click('.btn-cancel-booking');
    await B.waitForSelector('.booking-row.cancelled');
    check(true, 'Upcoming booking can be cancelled from Profile');

    // ------------------------------------------------------------------
    console.log('\n▶ 7. Demo tools + desktop/tablet screenshots');
    await A.goto(`${BASE}/#/profile`);
    await A.click('#btn-demo-seed');
    await A.waitForSelector('.notification-toast:has-text("sample games")', { timeout: 5000 });
    await A.goto(`${BASE}/#/`);
    await A.waitForSelector('.post-card');
    const cards = await A.$$eval('.post-card', (els) => els.length);
    check(cards >= 5, `"Load sample games" fills the home feed (${cards} cards)`);
    await A.screenshot({ path: path.join(SHOTS, 'phone-12-home-with-games.png'), fullPage: true });

    for (const [label, w, h] of [['tablet', 820, 1180], ['desktop', 1440, 900]]) {
      await A.setViewportSize({ width: w, height: h });
      await A.goto(`${BASE}/#/`);
      await A.waitForTimeout(700);
      await A.screenshot({ path: path.join(SHOTS, `${label}-home.png`) });
      await A.goto(`${BASE}/#/turfs`);
      await A.waitForSelector('#turfs-page .turf-card');
      await A.waitForTimeout(700);
      await A.screenshot({ path: path.join(SHOTS, `${label}-turfs.png`) });
      await A.goto(`${BASE}/#/sport/badminton`);
      await A.waitForSelector('.post-discovery-card');
      await A.screenshot({ path: path.join(SHOTS, `${label}-sport.png`) });
      const matchId = await A.evaluate(() => JSON.parse(localStorage.getItem('apex_local_matches'))[0].id);
      await A.goto(`${BASE}/#/chat/${matchId}`);
      await A.waitForSelector('.match-hub-card');
      await A.screenshot({ path: path.join(SHOTS, `${label}-match-hub.png`) });
      await A.goto(`${BASE}/#/profile`);
      await A.waitForSelector('.stats-strip');
      await A.screenshot({ path: path.join(SHOTS, `${label}-profile.png`) });
    }

    // ------------------------------------------------------------------
    console.log('\n▶ 8. Console errors');
    check(errors.length === 0, 'Zero console / page errors across the whole run', `\n    ${errors.join('\n    ')}`);
  } catch (err) {
    failed++;
    console.error('\n✗ Test crashed:', err.message);
    if (errors.length) console.error('Console errors so far:\n  ' + errors.join('\n  '));
  } finally {
    await browser.close();
    server.kill();
  }

  console.log(`\n${failed === 0 ? '✅' : '❌'} ${passed} passed, ${failed} failed. Screenshots: ${SHOTS}`);
  process.exitCode = failed === 0 ? 0 : 1;
}

run();
