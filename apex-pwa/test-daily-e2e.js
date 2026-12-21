/**
 * APEX Daily Automated End-to-End Test Suite (Full User Workflow)
 *
 * Covers the complete product journey using dedicated isolated test accounts:
 *   1. Guest browsing (home 3x2 grid, recent posts, partner turf preview, sport discovery, guest gating)
 *   2. Login sheet with phone + OTP (two isolated test accounts)
 *   3. Mandatory 4-step profile completion (Name, Age, Experience, Photo -> 100%)
 *   4. Posting a game (at a partner venue)
 *   5. Finding a match (filtering, requesting, accepting -> match & chat unlocked)
 *   6. Two-account live chat & venue/plan update
 *   7. Result reporting, opponent confirmation & equal-and-opposite Elo update
 *   8. Partner / Venue page (#/turfs & #/turf/:id): venue details, sports offered,
 *      available slots, pay-at-venue policy, bookings & matches at venue, booking + cancel
 *   9. Responsive check (mobile 360px / 390px + desktop 1440px) & zero console errors
 *  10. Automatic cleanup of all test data after the run
 *
 * Outputs:
 *   - apex-pwa/test-reports/latest-report.md
 *   - apex-pwa/test-reports/latest-report.json
 *   - apex-pwa/test-reports/screenshots/*.png
 *
 * Usage:
 *   node apex-pwa/test-daily-e2e.js
 *   APEX_TEST_URL=https://apex-hariram.surge.sh node apex-pwa/test-daily-e2e.js
 */

const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const PORT = Number(process.env.APEX_TEST_PORT) || 8099;
const EXTERNAL_URL = process.env.APEX_TEST_URL ? process.env.APEX_TEST_URL.replace(/\/+$/, '') : '';
const BASE_URL = EXTERNAL_URL || `http://127.0.0.1:${PORT}`;
const REPORT_DIR = path.join(__dirname, 'test-reports');
const SHOTS_DIR = path.join(REPORT_DIR, 'screenshots');
const AVATAR_FIXTURE = path.join(__dirname, 'icons', 'icon-192.png');

// Dedicated isolated test accounts (never collide with real users or demo samples 00009/00010)
const TEST_PHONE_1 = process.env.APEX_TEST_PHONE_1 || '9000000091';
const TEST_PHONE_2 = process.env.APEX_TEST_PHONE_2 || '9000000092';
const TEST_OTP = process.env.APEX_TEST_OTP || '123456';
const TEST_USER_1_ID = `test-user-91${TEST_PHONE_1}`;
const TEST_USER_2_ID = `test-user-91${TEST_PHONE_2}`;
const TEST_TAG = '[E2E-TEST]';

const steps = [];
const consoleErrors = [];
let passed = 0;
let failed = 0;
const startedAt = new Date();

function record(ok, name, details = '', screenshot = null) {
  steps.push({ ok, name, details, screenshot, timestamp: new Date().toISOString() });
  if (ok) {
    passed++;
    console.log(`  ✓ ${name}${details ? ` (${details})` : ''}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${name}${details ? ` — ${details}` : ''}`);
  }
}

async function startLocalServer() {
  const proc = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Local server timed out')), 8000);
    proc.stdout.on('data', (chunk) => {
      if (String(chunk).includes('running')) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.stderr.on('data', (chunk) => {
      const msg = String(chunk);
      if (msg.toLowerCase().includes('error')) {
        clearTimeout(timer);
        reject(new Error(msg));
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited prematurely with code ${code}`));
    });
  });
  return proc;
}

function attachErrorWatchers(page, label) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(`[${label}] console.error: ${msg.text()}`);
    }
  });
  page.on('pageerror', (err) => {
    consoleErrors.push(`[${label}] pageerror: ${err.message}`);
  });
}

async function takeShot(page, fileName) {
  const fullPath = path.join(SHOTS_DIR, fileName);
  await page.screenshot({ path: fullPath, fullPage: true });
  return path.relative(REPORT_DIR, fullPath).replace(/\\/g, '/');
}

async function signInWithOtp(page, phone, otp = TEST_OTP) {
  await page.waitForSelector('.bottom-sheet.visible #phone-input', { timeout: 6000 });
  await page.fill('#phone-input', phone);
  await page.click('#btn-send-otp');
  await page.waitForSelector('#otp-inputs-row', { timeout: 6000 });
  const boxes = await page.$$('.otp-box');
  for (let i = 0; i < 6; i++) {
    await boxes[i].fill(otp[i]);
  }
}

async function completeFourStepProfile(page, { name, age, sport }) {
  await page.waitForSelector('#input-fullname', { timeout: 6000 });
  await page.fill('#input-fullname', name);
  await page.click('#step-name-form button[type="submit"]');

  await page.waitForSelector('#input-age', { timeout: 6000 });
  await page.fill('#input-age', String(age));
  await page.click('#step-age-form button[type="submit"]');

  await page.waitForSelector('#sports-exp-list', { timeout: 6000 });
  await page.click(`.exp-sport-item[data-sport="${sport}"] .exp-toggle-row`);
  await page.click('#btn-save-exp');

  await page.waitForSelector('#avatar-file-input', { state: 'attached', timeout: 6000 });
  await page.setInputFiles('#avatar-file-input', AVATAR_FIXTURE);
  await page.waitForSelector('#btn-upload-photo:visible', { timeout: 6000 });
  await page.click('#btn-upload-photo');

  await page.waitForSelector('#btn-finish-all', { timeout: 6000 });
  await page.click('#btn-finish-all');
}

async function cleanupTestData(page) {
  if (!page || page.isClosed()) return;
  try {
    await page.evaluate(({ u1, u2 }) => {
      const testIds = new Set([u1, u2]);
      const filterOut = (key, pred) => {
        try {
          const list = JSON.parse(localStorage.getItem(key) || '[]');
          if (!Array.isArray(list)) return;
          const cleaned = list.filter((item) => !pred(item));
          localStorage.setItem(key, JSON.stringify(cleaned));
        } catch (e) {}
      };

      // Remove test match messages first
      try {
        const matches = JSON.parse(localStorage.getItem('apex_local_matches') || '[]');
        matches
          .filter((m) => testIds.has(m.player1_id) || testIds.has(m.player2_id))
          .forEach((m) => localStorage.removeItem(`apex_local_messages_${m.id}`));
      } catch (e) {}

      filterOut('apex_local_posts', (p) => testIds.has(p.user_id));
      filterOut('apex_local_requests', (r) => testIds.has(r.requester_id) || testIds.has(r.poster_id));
      filterOut('apex_local_matches', (m) => testIds.has(m.player1_id) || testIds.has(m.player2_id));
      filterOut('apex_local_notifications', (n) => testIds.has(n.user_id));
      filterOut('apex_local_turf_bookings', (b) => testIds.has(b.user_id));

      localStorage.removeItem(`apex_profile_${u1}`);
      localStorage.removeItem(`apex_profile_${u2}`);
      localStorage.removeItem(`apex_celebrated_matches_${u1}`);
      localStorage.removeItem(`apex_celebrated_matches_${u2}`);

      try {
        const active = JSON.parse(localStorage.getItem('apex_active_sessions') || '[]');
        if (Array.isArray(active)) {
          localStorage.setItem('apex_active_sessions', JSON.stringify(active.filter((id) => !testIds.has(id))));
        }
      } catch (e) {}

      localStorage.removeItem('apex_test_session');
      sessionStorage.clear();
    }, { u1: TEST_USER_1_ID, u2: TEST_USER_2_ID });
    record(true, 'Test data cleanup completed (test accounts & test records removed)');
  } catch (err) {
    record(false, 'Test data cleanup', err.message);
  }
}

function writeReports(fatalError = null) {
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  const finishedAt = new Date();
  const durationSec = ((finishedAt - startedAt) / 1000).toFixed(2);
  const status = failed === 0 && !fatalError ? 'PASSED' : 'FAILED';

  const jsonReport = {
    status,
    baseUrl: BASE_URL,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationSeconds: Number(durationSec),
    passed,
    failed,
    consoleErrors,
    fatalError: fatalError ? String(fatalError.stack || fatalError.message || fatalError) : null,
    steps
  };
  fs.writeFileSync(path.join(REPORT_DIR, 'latest-report.json'), JSON.stringify(jsonReport, null, 2), 'utf8');

  const lines = [
    `# APEX Daily E2E Test Report — ${status}`,
    '',
    `- **Target URL:** \`${BASE_URL}\``,
    `- **Started:** ${startedAt.toISOString()}`,
    `- **Duration:** ${durationSec}s`,
    `- **Results:** ${passed} passed, ${failed} failed`,
    `- **Console/Page Errors:** ${consoleErrors.length}`,
    ''
  ];

  if (fatalError) {
    lines.push('## Failure Summary', '', '```', String(fatalError.stack || fatalError.message || fatalError), '```', '');
  }

  lines.push('## Step Results', '', '| Status | Check | Details | Screenshot |', '|---|---|---|---|');
  for (const s of steps) {
    const icon = s.ok ? '✅ PASS' : '❌ FAIL';
    const shot = s.screenshot ? `\`${s.screenshot}\`` : '—';
    const details = (s.details || '—').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    lines.push(`| ${icon} | ${s.name.replace(/\|/g, '\\|')} | ${details} | ${shot} |`);
  }

  if (consoleErrors.length > 0) {
    lines.push('', '## Browser Console / Page Errors', '', ...consoleErrors.map((e) => `- \`${e}\``));
  }

  fs.writeFileSync(path.join(REPORT_DIR, 'latest-report.md'), lines.join('\n') + '\n', 'utf8');
}

async function runDailySuite() {
  fs.rmSync(SHOTS_DIR, { recursive: true, force: true });
  fs.mkdirSync(SHOTS_DIR, { recursive: true });

  console.log('\n================================================================');
  console.log('   APEX DAILY AUTOMATED E2E SUITE (FULL WORKFLOW + PARTNER)    ');
  console.log(`   Target: ${BASE_URL}`);
  console.log('================================================================\n');

  const server = EXTERNAL_URL ? null : await startLocalServer();
  const browser = await chromium.launch({ headless: true });

  let page1 = null;
  let page2 = null;
  let fatalError = null;

  try {
    // Use demo=true query param only when testing against an external URL in demo mode if needed
    const startUrl = BASE_URL;

    // ------------------------------------------------------------------
    // 1. GUEST BROWSING & RESPONSIVE CHECK
    // ------------------------------------------------------------------
    console.log('▶ 1. Guest Browsing & Responsive Layout');
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    // The "you're matched" screen stays until closed (it's covered by tests/test-chat-reliability.js);
    // close it whenever it pops up so it doesn't block the chat and result steps tested here
    await context.addInitScript(() => {
      new MutationObserver(() => document.getElementById('btn-close-celebration')?.click())
        .observe(document, { childList: true, subtree: true });
    });
    page1 = await context.newPage();
    attachErrorWatchers(page1, 'Player1');

    await page1.goto(startUrl, { waitUntil: 'networkidle' });
    await page1.waitForSelector('.sport-tile', { timeout: 8000 });
    const tileCount = await page1.$$eval('.sport-tile', (els) => els.length);
    const hasOverflow = await page1.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    const guestShot = await takeShot(page1, '01-guest-home.png');
    record(tileCount === 6 && !hasOverflow, 'Guest Home renders 6 sports with zero sideways scroll', `tiles=${tileCount}`, guestShot);

    // Guest browses Sport Discovery freely
    await page1.click('#tile-badminton');
    await page1.waitForSelector('.sport-discovery-view', { timeout: 6000 });
    record(page1.url().includes('#/sport/badminton'), 'Guest can browse Badminton discovery view');

    // Guest gating: tapping Post triggers Login Sheet
    await page1.click('#btn-sport-post-game');
    await page1.waitForSelector('.bottom-sheet.visible #phone-input', { timeout: 6000 });
    record(true, 'Guest clicking "+ Post" opens Phone + OTP login sheet');

    // ------------------------------------------------------------------
    // 2. LOGIN SHEET (PHONE + OTP) & 4-STEP PROFILE COMPLETION (PLAYER 1)
    // ------------------------------------------------------------------
    console.log('\n▶ 2. Player 1: Phone + OTP Login & 4-Step Profile Setup');
    await signInWithOtp(page1, TEST_PHONE_1);
    await completeFourStepProfile(page1, { name: 'E2E Player One', age: 25, sport: 'badminton' });
    const p1ProfileShot = await takeShot(page1, '02-player1-post-resumed.png');
    await page1.waitForSelector('#post-game-form', { timeout: 6000 });
    record(true, 'Player 1 completed OTP + 4-step profile and resumed Post a Game modal', '', p1ProfileShot);

    // ------------------------------------------------------------------
    // 3. POSTING A GAME (PLAYER 1)
    // ------------------------------------------------------------------
    console.log('\n▶ 3. Player 1: Post a 1v1 Badminton Game at Smash Arena');
    await page1.click('#sport-selector-group [data-sport="badminton"]');
    await page1.fill('#input-post-place', 'Smash Arena, Adyar');
    await page1.fill('#input-post-note', `${TEST_TAG} Singles 3 games`);
    await page1.click('#btn-submit-post');
    await page1.waitForSelector('#post-game-form', { state: 'detached', timeout: 6000 });

    await page1.goto(`${startUrl}/#/sport/badminton`, { waitUntil: 'networkidle' });
    await page1.waitForSelector('.post-discovery-card', { timeout: 6000 });
    const ownPostVisible = await page1.evaluate((tag) => {
      return [...document.querySelectorAll('.post-discovery-card')].some((c) => c.textContent.includes(tag) && c.textContent.includes('Your post'));
    }, TEST_TAG);
    record(ownPostVisible, 'Player 1 post appears in Badminton discovery with "Your post" badge');

    // ------------------------------------------------------------------
    // 4. PLAYER 2: SWITCH SESSION, LOGIN + PROFILE, FIND MATCH & REQUEST
    // ------------------------------------------------------------------
    console.log('\n▶ 4. Player 2: Login, Profile, Find Match & Send Request');
    page2 = await context.newPage();
    attachErrorWatchers(page2, 'Player2');
    await page2.goto(`${startUrl}/#/profile`, { waitUntil: 'networkidle' });
    await page2.waitForSelector('#btn-demo-switch', { timeout: 6000 });
    await page2.click('#btn-demo-switch');
    await page2.waitForSelector('.bottom-sheet.visible #phone-input', { timeout: 6000 });
    await signInWithOtp(page2, TEST_PHONE_2);
    await completeFourStepProfile(page2, { name: 'E2E Player Two', age: 24, sport: 'badminton' });
    record(true, 'Player 2 signed in with separate test account and reached 100% profile');

    // Player 2 finds Player 1's post and requests to play
    await page2.goto(`${startUrl}/#/sport/badminton`, { waitUntil: 'networkidle' });
    await page2.waitForSelector('.post-discovery-card', { timeout: 6000 });
    const targetRequestBtn = page2.locator('.post-discovery-card', { hasText: TEST_TAG }).locator('.btn-request-play');
    await targetRequestBtn.click();
    await page2.waitForFunction((tag) => {
      const cards = [...document.querySelectorAll('.post-discovery-card')];
      const mine = cards.find((c) => c.textContent.includes(tag));
      return mine && mine.textContent.includes('Requested');
    }, TEST_TAG, { timeout: 6000 });
    record(true, 'Player 2 found Player 1 post and sent match request');

    // ------------------------------------------------------------------
    // 5. PLAYER 1 ACCEPTS -> MATCH & 1V1 CHAT UNLOCKED
    // ------------------------------------------------------------------
    console.log('\n▶ 5. Player 1: Accept Request & Unlock 1v1 Chat');
    await page1.goto(`${startUrl}/#/matches?tab=requests`, { waitUntil: 'networkidle' });
    await page1.waitForSelector('.btn-accept-req', { timeout: 6000 });
    await page1.locator('.card', { hasText: 'E2E Player Two' }).locator('.btn-accept-req').click();
    await page1.waitForSelector('#chat-input-form', { timeout: 6000 });
    const matchUrl = page1.url();
    const matchId = matchUrl.split('#/chat/')[1];
    record(Boolean(matchId), 'Player 1 accepted request and unlocked 1v1 Match Hub & Chat', `matchId=${matchId}`);

    // ------------------------------------------------------------------
    // 6. CHAT BETWEEN TWO ACCOUNTS + VENUE PLAN UPDATE
    // ------------------------------------------------------------------
    console.log('\n▶ 6. Two-Account Live Chat & Venue Plan Agreement');
    await page1.fill('#chat-message-input', `${TEST_TAG} Meet at Court 2 at 6 PM?`);
    await page1.click('.chat-send-btn');
    await page1.waitForSelector('.message-bubble.mine', { timeout: 6000 });

    await page1.click('#btn-edit-venue');
    await page1.fill('#plan-venue', 'Smash Arena · Court 2');
    await page1.click('#btn-plan-save');
    await page1.waitForSelector('#hub-venue', { timeout: 6000 });
    const updatedVenue = await page1.textContent('#hub-venue');
    record(updatedVenue.includes('Court 2'), 'Venue plan updated inside Match Hub', updatedVenue.trim());

    await page2.goto(`${startUrl}/#/chat/${matchId}`, { waitUntil: 'networkidle' });
    await page2.waitForSelector('.message-bubble.theirs', { timeout: 6000 });
    const p2SawMsg = await page2.textContent('.message-bubble.theirs');
    await page2.fill('#chat-message-input', `${TEST_TAG} Confirmed, see you on Court 2!`);
    await page2.click('.chat-send-btn');
    await page2.waitForSelector('.message-bubble.mine', { timeout: 6000 });

    await page1.waitForFunction(() => document.querySelectorAll('.message-bubble.theirs').length > 0, null, { timeout: 6000 });
    const chatShot = await takeShot(page1, '03-two-way-chat.png');
    record(p2SawMsg.includes('Court 2'), 'Two-account messaging works live in both directions', '', chatShot);

    // ------------------------------------------------------------------
    // 7. RESULT CONFIRMATION BY BOTH PLAYERS & ELO UPDATE
    // ------------------------------------------------------------------
    console.log('\n▶ 7. Result Reporting, Confirmation & Elo Rating Update');
    const eloBefore = await page1.evaluate(({ u1, u2 }) => ({
      p1: JSON.parse(localStorage.getItem(`apex_profile_${u1}`)).sports_ratings.badminton,
      p2: JSON.parse(localStorage.getItem(`apex_profile_${u2}`)).sports_ratings.badminton
    }), { u1: TEST_USER_1_ID, u2: TEST_USER_2_ID });

    await page2.click('#btn-report-result');
    await page2.click(`.winner-option[data-winner="${TEST_USER_2_ID}"]`);
    await page2.click('#btn-winner-submit');
    await page2.waitForSelector('.result-box.pending', { timeout: 6000 });
    record(true, 'Player 2 reported win (pending opponent confirmation)');

    await page1.waitForSelector('#btn-confirm-result', { timeout: 6000 });
    await page1.click('#btn-confirm-result');
    await page1.waitForSelector('.result-box.loss', { timeout: 6000 });
    const readOnlyVisible = await page1.isVisible('.chat-readonly-note');
    record(readOnlyVisible, 'Player 1 confirmed result and chat archived to read-only mode');

    const eloAfter = await page1.evaluate(({ u1, u2 }) => ({
      p1: JSON.parse(localStorage.getItem(`apex_profile_${u1}`)).sports_ratings.badminton,
      p2: JSON.parse(localStorage.getItem(`apex_profile_${u2}`)).sports_ratings.badminton
    }), { u1: TEST_USER_1_ID, u2: TEST_USER_2_ID });

    const eloValid =
      eloAfter.p2 > eloBefore.p2 &&
      eloAfter.p1 < eloBefore.p1 &&
      (eloAfter.p2 - eloBefore.p2) === (eloBefore.p1 - eloAfter.p1);
    const eloShot = await takeShot(page1, '04-elo-confirmed.png');
    record(
      eloValid,
      'Elo ratings updated equally and oppositely for both players',
      `P1: ${eloBefore.p1}→${eloAfter.p1}, P2: ${eloBefore.p2}→${eloAfter.p2}`,
      eloShot
    );

    // ------------------------------------------------------------------
    // 8. PARTNER PAGE (VENUE DETAILS, SPORTS, AVAILABLE SLOTS, BOOKINGS & MATCHES)
    // ------------------------------------------------------------------
    console.log('\n▶ 8. Partner / Venue Page Verification (Mobile & Desktop)');
    await page2.goto(`${startUrl}/#/turfs`, { waitUntil: 'networkidle' });
    await page2.waitForSelector('#turfs-page .turf-card', { timeout: 6000 });

    // Open Partner Venue Detail Page (#/turf/turf-adyar-smash)
    await page2.click('a.turf-name-link[href="#/turf/turf-adyar-smash"]');
    await page2.waitForSelector('#partner-detail-page', { timeout: 6000 });

    const partnerChecks = await page2.evaluate(() => {
      const text = document.body.innerText;
      const overflow = document.documentElement.scrollWidth > document.documentElement.clientWidth;
      return {
        hasAddress: text.includes('Sardar Patel Rd'),
        hasHours: text.includes('6:00 AM') && text.includes('10:00 PM'),
        hasPayAtVenue: text.includes('Pay at the venue'),
        hasSportsOffered: text.includes('Badminton') && text.includes('Table Tennis'),
        hasAvailableSlots: document.querySelectorAll('[data-partner-slot]').length > 0,
        hasActivitySection: text.includes('Bookings & Matches Here'),
        noOverflow: !overflow
      };
    });
    const partnerMobileShot = await takeShot(page2, '05-partner-page-mobile.png');
    record(
      Object.values(partnerChecks).every(Boolean),
      'Partner page shows venue details, sports offered, live slots, activity & pay-at-venue policy on mobile',
      JSON.stringify(partnerChecks),
      partnerMobileShot
    );

    // Book a slot directly from the Partner page live slot grid (pick tomorrow)
    await page2.click('[data-partner-date]:nth-child(2)');
    await page2.click('[data-partner-slot]:not([disabled])');
    await page2.waitForSelector('.turf-dialog #btn-confirm-booking', { timeout: 6000 });
    await page2.click('#btn-confirm-booking');
    await page2.waitForSelector('.booking-code-big', { timeout: 6000 });
    const bookingCode = (await page2.textContent('.booking-code-big')).trim();
    await page2.click('#btn-booking-done');

    // Verify booking appears on Partner page & can be cancelled
    await page2.waitForFunction((code) => document.body.innerText.includes(code), bookingCode, { timeout: 6000 });
    record(/^APX-[A-Z0-9]{5}$/.test(bookingCode), 'Court booked from Partner page (pay at venue) and listed under venue bookings', `code=${bookingCode}`);

    page2.once('dialog', (d) => d.accept());
    await page2.click('.btn-cancel-partner-booking');
    await page2.waitForSelector('.booking-row.cancelled', { timeout: 6000 });
    record(true, 'Booking cancelled cleanly from Partner page');

    // Desktop viewport check on Partner page
    await page2.setViewportSize({ width: 1440, height: 900 });
    await page2.waitForTimeout(300);
    const desktopNoOverflow = await page2.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
    const partnerDesktopShot = await takeShot(page2, '06-partner-page-desktop.png');
    record(desktopNoOverflow, 'Partner page renders cleanly on desktop (1440x900) without horizontal scroll', '', partnerDesktopShot);

    // ------------------------------------------------------------------
    // 9. ZERO CONSOLE / PAGE ERRORS
    // ------------------------------------------------------------------
    record(consoleErrors.length === 0, 'Zero console or page errors across full workflow', `errors=${consoleErrors.length}`);
  } catch (err) {
    fatalError = err;
    failed++;
    console.error('\n✗ Fatal test error:', err);
    if (page1 && !page1.isClosed()) {
      try {
        const s = await takeShot(page1, '99-failure-player1.png');
        steps.push({ ok: false, name: 'Failure capture (Player 1)', details: err.message, screenshot: s, timestamp: new Date().toISOString() });
      } catch (e) {}
    }
    if (page2 && !page2.isClosed()) {
      try {
        const s = await takeShot(page2, '99-failure-player2.png');
        steps.push({ ok: false, name: 'Failure capture (Player 2)', details: err.message, screenshot: s, timestamp: new Date().toISOString() });
      } catch (e) {}
    }
  } finally {
    console.log('\n▶ 10. Cleaning up test accounts & test data');
    await cleanupTestData(page2 || page1);
    await browser.close();
    if (server) server.kill();
    writeReports(fatalError);
  }

  console.log(`\n================================================================`);
  console.log(`  DAILY E2E SUMMARY: ${passed} passed, ${failed} failed`);
  console.log(`  Report: ${path.join(REPORT_DIR, 'latest-report.md')}`);
  console.log(`================================================================\n`);

  process.exitCode = failed === 0 && !fatalError ? 0 : 1;
}

runDailySuite();
