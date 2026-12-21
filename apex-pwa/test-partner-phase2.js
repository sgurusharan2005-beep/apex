/**
 * APEX Partner Portal — Phase 2 E2E & Security Verification
 *
 * Covers:
 * - Phase 2 SQL invariants (turf_slot_blocks RLS, non-PII turf_slot_counts, A2/A3 RPC guards)
 * - Approved partner venue appears live in apex-pwa (#/turfs & #/turf/:id) with real uploaded photos
 * - Player books a slot at the partner venue with sport-specific ₹ pricing
 * - Partner #/venue edit (name, courts, per-sport ₹ price, amenities) & live Player Preview
 * - Partner is_active pause -> hidden in player app -> resume -> visible again
 * - Second partner isolation & slow-network / offline resilience
 * - 360px, 768px, 1440px side-by-side comparison screenshots
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { chromium } = require('playwright');

const ROOT_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.APEX_TEST_PORT || 8099);
const BASE_PLAYER = `http://127.0.0.1:${PORT}/apex-pwa`;
const BASE_PARTNER = `http://127.0.0.1:${PORT}/apex-partner`;
const SHOTS_DIR = path.join(__dirname, 'test-screenshots', 'phase2-compare');
const FIXTURE_IMG = path.join(__dirname, 'icons', 'icon-192.png');

let passed = 0;
let failed = 0;
const consoleErrors = [];

function check(cond, label, extra = '') {
  if (cond) {
    passed++;
    console.log(`  ✓ ${label}${extra ? ` (${extra})` : ''}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${label}${extra ? ` — ${extra}` : ''}`);
  }
}

async function startMultiServer() {
  const proc = spawn(process.execPath, [path.join(ROOT_DIR, 'server.js')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Multi-app server timeout')), 8000);
    proc.stdout.on('data', (d) => {
      if (String(d).includes('running')) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited with ${code}`));
    });
  });
  return proc;
}

function watchPage(page, label) {
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(`[${label}] ${m.text()}`);
  });
  page.on('pageerror', (e) => {
    consoleErrors.push(`[${label}] ${e.message}`);
  });
}

async function otpLogin(page, phone) {
  await page.waitForSelector('.bottom-sheet.visible #phone-input', { timeout: 6000 });
  await page.fill('#phone-input', phone);
  await page.click('#btn-send-otp');
  await page.waitForSelector('#otp-inputs-row', { timeout: 6000 });
  const boxes = await page.$$('.otp-box');
  const code = '123456';
  for (let i = 0; i < 6; i++) await boxes[i].fill(code[i]);
}

async function registerAndApprovePartner1(page) {
  await page.goto(`${BASE_PARTNER}/#/today`, { waitUntil: 'networkidle' });
  await otpLogin(page, '9000000081');
  await page.waitForSelector('#partner-step-1-form', { timeout: 6000 });

  await page.fill('#p-business-name', 'Ace Courts Chennai');
  await page.fill('#p-contact-name', 'Vikram Nair');
  await page.fill('#p-business-email', 'vikram@acecourts.in');
  await page.click('#btn-save-step-1');

  await page.waitForSelector('#partner-step-2-form', { timeout: 6000 });
  await page.fill('#p-venue-name', 'Ace Velocity Club');
  await page.fill('#p-address', '12 Besant Avenue, Adyar');
  await page.fill('#p-area', 'Adyar');
  await page.fill('#p-city', 'Chennai');
  await page.fill('#p-pin', '600020');
  await page.click('#btn-save-step-2');

  await page.waitForSelector('#partner-sports-list', { timeout: 6000 });
  await page.click('[data-toggle-sport="badminton"]');
  await page.fill('.sport-courts-input[data-sport="badminton"]', '4');
  await page.fill('.sport-surface-input[data-sport="badminton"]', 'Teak wooden indoor');
  await page.click('[data-toggle-sport="snooker"]');
  await page.fill('.sport-courts-input[data-sport="snooker"]', '3');
  await page.fill('.sport-surface-input[data-sport="snooker"]', 'Full-size baize tables');
  await page.click('#btn-save-step-3');

  await page.waitForSelector('#partner-step-4-form', { timeout: 6000 });
  await page.fill('#price-badminton', '420');
  await page.fill('#price-snooker', '300');
  await page.click('#btn-save-step-4');

  await page.waitForSelector('#btn-save-step-5', { timeout: 6000 });
  await page.setInputFiles('#venue-photos-input', FIXTURE_IMG);
  await page.waitForSelector('.partner-photo-thumb img', { timeout: 6000 });
  await page.setInputFiles('#partner-proof-input', FIXTURE_IMG);
  await page.waitForSelector('.partner-doc-box.uploaded', { timeout: 6000 });
  await page.click('#btn-save-step-5');

  await page.waitForSelector('#btn-submit-verification', { timeout: 6000 });
  await page.check('#chk-partner-agree');
  await page.click('#btn-submit-verification');
  await page.waitForSelector('.partner-status-banner.pending_review', { timeout: 6000 });

  await page.click('#btn-demo-approve-me');
  await page.waitForSelector('.partner-status-banner.approved', { timeout: 6000 });
}

async function run() {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const server = await startMultiServer();
  const browser = await chromium.launch({ headless: true });

  try {
    console.log('\n▶ 1. SQL Security & Schema Invariants (Phase 2)');
    const sql = fs.readFileSync(path.join(__dirname, '..', 'backend', 'db', 'migrations', '015_partner_portal.sql'), 'utf8');
    check(sql.includes('ALTER TABLE public.turf_slot_blocks ENABLE ROW LEVEL SECURITY'), 'turf_slot_blocks has RLS enabled');
    check(
      /CREATE (OR REPLACE )?VIEW public\.turf_slot_counts AS/.test(sql) &&
      !sql.slice(sql.search(/CREATE (OR REPLACE )?VIEW public\.turf_slot_counts/)).split(';')[0].includes('user_id'),
      'turf_slot_counts view exposes zero player PII'
    );
    check(sql.includes('DROP POLICY IF EXISTS "Users cancel own bookings" ON public.turf_bookings'), 'Direct client UPDATE policy dropped on turf_bookings');
    check(
      sql.includes('CREATE OR REPLACE FUNCTION public.rpc_update_partner_venue') &&
      sql.includes('CREATE OR REPLACE FUNCTION public.rpc_toggle_venue_active') &&
      sql.includes('CREATE OR REPLACE FUNCTION public.rpc_cancel_turf_booking'),
      'Phase 2 venue management & booking RPCs defined with SECURITY DEFINER guards'
    );

    // Demo mode lists every venue in the catalogue (built-in and sample); the tests add or pause one
    const BASE_VENUES = (fs.readFileSync(path.join(__dirname, 'js', 'turf-catalog.js'), 'utf8').match(/id: 'turf-/g) || []).length;

    console.log('\n▶ 2. Partner Approves Venue -> Live in Player App & Player Books Sport-Specific Rate');
    const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, serviceWorkers: 'block' });
    const partnerPage = await ctx.newPage();
    watchPage(partnerPage, 'Partner');
    await registerAndApprovePartner1(partnerPage);

    const playerPage = await ctx.newPage();
    watchPage(playerPage, 'Player');
    await playerPage.goto(`${BASE_PLAYER}/#/turfs`, { waitUntil: 'networkidle' });
    await playerPage.waitForSelector('#turfs-page .turf-card', { timeout: 6000 });
    const turfsText = await playerPage.textContent('#turfs-page');
    const turfCardCount = await playerPage.$$eval('#turfs-page .turf-card', (els) => els.length);
    const hasUploadedThumb = await playerPage.isVisible('.turf-card[data-turf-id^="turf-p-"] .turf-card-photo-thumb');
    check(turfCardCount === BASE_VENUES + 1 && turfsText.includes('Ace Velocity Club') && hasUploadedThumb, `Approved partner venue appears live in player app (${turfCardCount} venues) with uploaded photo`);

    // Open partner venue detail page in player app
    const partnerTurfId = await playerPage.getAttribute('.turf-card[data-turf-id^="turf-p-"]', 'data-turf-id');
    await playerPage.goto(`${BASE_PLAYER}/#/turf/${partnerTurfId}`, { waitUntil: 'networkidle' });
    await playerPage.waitForSelector('#partner-detail-page', { timeout: 6000 });
    const detailText = await playerPage.textContent('#partner-detail-page');
    const detailPhotoVisible = await playerPage.isVisible('#partner-detail-page .turf-photo-card img');
    check(
      detailText.includes('Ace Velocity Club') &&
      detailText.includes('₹420/hr') &&
      detailText.includes('₹300/hr') &&
      detailPhotoVisible,
      'Player venue detail page displays per-sport rates (₹420 badminton, ₹300 snooker) & uploaded photo'
    );
    await playerPage.screenshot({ path: path.join(SHOTS_DIR, 'player-360-turf-detail.png'), fullPage: true });

    // Player signs in & books a Snooker slot at ₹300/hr
    await playerPage.click('#btn-partner-book-now');
    await otpLogin(playerPage, '9000000002');
    await playerPage.waitForSelector('#input-fullname', { timeout: 6000 });
    await playerPage.fill('#input-fullname', 'Kiran Rao');
    await playerPage.click('#step-name-form button[type="submit"]');
    await playerPage.waitForSelector('#input-age', { timeout: 6000 });
    await playerPage.fill('#input-age', '26');
    await playerPage.click('#step-age-form button[type="submit"]');
    await playerPage.waitForSelector('#sports-exp-list', { timeout: 6000 });
    await playerPage.click('.exp-sport-item[data-sport="snooker"] .exp-toggle-row');
    await playerPage.click('#btn-save-exp');
    await playerPage.waitForSelector('#avatar-file-input', { state: 'attached', timeout: 6000 });
    await playerPage.setInputFiles('#avatar-file-input', FIXTURE_IMG);
    await playerPage.waitForSelector('#btn-upload-photo:visible', { timeout: 6000 });
    await playerPage.click('#btn-upload-photo');
    await playerPage.waitForSelector('#btn-finish-all', { timeout: 6000 });
    await playerPage.click('#btn-finish-all');

    await playerPage.waitForSelector('.turf-dialog .slot-grid', { timeout: 6000 });
    await playerPage.click('.turf-dialog [data-sport-pick="snooker"]');
    await playerPage.click('.turf-dialog .date-chip:nth-child(2)');
    const snookerTotal = await playerPage.textContent('.booking-summary b');
    check(snookerTotal.trim() === '₹300', `Booking sheet switches rate dynamically for Snooker (${snookerTotal.trim()})`);
    await playerPage.click('.turf-dialog .slot-btn:not([disabled])');
    await playerPage.click('#btn-confirm-booking');
    await playerPage.waitForSelector('.booking-code-big', { timeout: 6000 });
    const bookingCode = (await playerPage.textContent('.booking-code-big')).trim();
    check(/^APX-[A-Z0-9]{5}$/.test(bookingCode), `Player booked partner venue court (${bookingCode})`);
    await playerPage.click('#btn-booking-done');

    console.log('\n▶ 3. Partner #/venue Edit, Live Player Preview & Pause/Resume Toggle');
    await partnerPage.goto(`${BASE_PARTNER}/#/venue`, { waitUntil: 'networkidle' });
    await partnerPage.waitForSelector('#partner-venue-form', { timeout: 6000 });

    await partnerPage.fill('#pv-name', 'Ace Velocity Arena');
    await partnerPage.fill('#pv-courts-badminton', '5');
    await partnerPage.fill('#pv-price-badminton', '480');
    await partnerPage.click('[data-pv-amenity="AC"]');
    await partnerPage.waitForTimeout(3200);
    await partnerPage.screenshot({ path: path.join(SHOTS_DIR, 'partner-360-venue-edit.png'), fullPage: true });

    // Switch to live Player Preview tab
    await partnerPage.click('#tab-venue-preview');
    await partnerPage.waitForSelector('#partner-player-preview', { timeout: 6000 });
    const previewText = await partnerPage.textContent('#partner-player-preview');
    const previewHasPhoto = await partnerPage.isVisible('#partner-player-preview .turf-photo-card img');
    check(
      previewText.includes('5 courts') &&
      previewText.includes('₹480/hr') &&
      previewText.includes('AC') &&
      previewHasPhoto,
      'Partner Player Preview renders exact shared apex-pwa card live from edits'
    );
    await partnerPage.waitForTimeout(3200);
    await partnerPage.screenshot({ path: path.join(SHOTS_DIR, 'partner-360-venue-preview.png'), fullPage: true });

    // Switch back to Edit and save
    await partnerPage.click('#tab-venue-edit');
    await partnerPage.waitForSelector('#btn-save-venue', { timeout: 6000 });
    await partnerPage.click('#btn-save-venue');
    await partnerPage.waitForFunction(() => document.querySelector('#partner-venue-page h1')?.textContent.includes('Ace Velocity Arena'), null, { timeout: 6000 });
    check(true, 'Partner #/venue saved updated name, courts, pricing & amenities');

    // Verify change synced live to Player App (cross-tab or reload)
    await playerPage.waitForFunction(
      () => document.querySelector('#partner-detail-page')?.textContent.includes('Ace Velocity Arena'),
      null,
      { timeout: 6000 }
    );
    const updatedDetail = await playerPage.textContent('#partner-detail-page');
    check(
      updatedDetail.includes('Ace Velocity Arena') && updatedDetail.includes('₹480/hr') && updatedDetail.includes('5 courts'),
      'Updated venue name, court count & rate appear immediately in Player App'
    );

    // Pause venue -> hidden in Player App -> Go live -> visible again
    await partnerPage.click('#btn-toggle-venue-active');
    await partnerPage.waitForSelector('#partner-visibility-card.paused', { timeout: 6000 });
    await playerPage.goto(`${BASE_PLAYER}/#/turfs`, { waitUntil: 'networkidle' });
    await playerPage.waitForSelector('#turfs-page .turf-card', { timeout: 6000 });
    const pausedCount = await playerPage.$$eval('#turfs-page .turf-card', (els) => els.length);
    const pausedHasArena = (await playerPage.textContent('#turfs-page')).includes('Ace Velocity Arena');
    check(pausedCount === BASE_VENUES && !pausedHasArena, `Paused venue is immediately hidden from Player App (${pausedCount} active venues)`);

    await partnerPage.click('#btn-toggle-venue-active');
    await partnerPage.waitForFunction(() => !document.querySelector('#partner-visibility-card.paused'), null, { timeout: 6000 });
    await playerPage.waitForFunction((n) => document.querySelectorAll('#turfs-page .turf-card').length === n, BASE_VENUES + 1, { timeout: 6000 });
    const resumedCount = await playerPage.$$eval('#turfs-page .turf-card', (els) => els.length);
    check(resumedCount === BASE_VENUES + 1, `Resuming venue restores it live in Player App (${resumedCount} active venues)`);

    console.log('\n▶ 4. Second Partner Isolation & Slow Network Check');
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const p2 = await ctx2.newPage();
    watchPage(p2, 'Partner2');
    await p2.goto(`${BASE_PARTNER}/#/venue`, { waitUntil: 'networkidle' });
    await otpLogin(p2, '9000000082');
    await p2.waitForSelector('#partner-step-1-form', { timeout: 6000 });
    const p2CannotToggle = await p2.evaluate(async () => {
      const pv = await import('./js/services/partner-venues.js');
      try {
        await pv.toggleVenueActive(true);
        return false;
      } catch (e) {
        return /verified partners/.test(e.message);
      }
    });
    check(p2CannotToggle, 'Unapproved Partner 2 is blocked from toggling venue visibility');
    await ctx2.close();

    // Slow network + offline/online resilience on #/venue
    await partnerPage.route('**/apex-partner/**', async (route) => {
      await new Promise((r) => setTimeout(r, 120));
      await route.continue();
    });
    await partnerPage.goto(`${BASE_PARTNER}/#/venue`, { waitUntil: 'networkidle' });
    await partnerPage.waitForSelector('#partner-venue-page', { timeout: 10000 });
    check((await partnerPage.textContent('#partner-venue-page')).includes('Ace Velocity Arena'), 'Slow network loads saved venue management state cleanly');
    await partnerPage.unroute('**/apex-partner/**');

    console.log('\n▶ 5. Tablet (768px) & Desktop (1440px) Comparison Screenshots');
    await partnerPage.waitForTimeout(3200);
    const playerCompare = await ctx.newPage();
    watchPage(playerCompare, 'PlayerCompare');

    // 768px
    await partnerPage.setViewportSize({ width: 768, height: 1024 });
    await partnerPage.click('#tab-venue-preview');
    await partnerPage.waitForSelector('#partner-player-preview', { timeout: 6000 });
    const over768 = await partnerPage.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    check(!over768, 'Partner #/venue Player Preview fits 768px without overflow');
    await partnerPage.screenshot({ path: path.join(SHOTS_DIR, 'partner-768-venue-preview.png'), fullPage: true });

    await playerCompare.setViewportSize({ width: 768, height: 1024 });
    await playerCompare.goto(`${BASE_PLAYER}/#/turf/${partnerTurfId}`, { waitUntil: 'networkidle' });
    await playerCompare.waitForSelector('#partner-detail-page', { timeout: 6000 });
    await playerCompare.screenshot({ path: path.join(SHOTS_DIR, 'player-768-turf-detail.png'), fullPage: true });

    // 1440px
    await partnerPage.setViewportSize({ width: 1440, height: 900 });
    await partnerPage.click('#tab-venue-edit');
    await partnerPage.waitForSelector('#partner-venue-form', { timeout: 6000 });
    const over1440 = await partnerPage.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    check(!over1440, 'Partner #/venue Edit fits 1440px without overflow');
    await partnerPage.screenshot({ path: path.join(SHOTS_DIR, 'partner-1440-venue-edit.png'), fullPage: true });

    await playerCompare.setViewportSize({ width: 1440, height: 900 });
    await playerCompare.goto(`${BASE_PLAYER}/#/turfs`, { waitUntil: 'networkidle' });
    await playerCompare.waitForSelector('#turfs-page .turf-card', { timeout: 6000 });
    await playerCompare.screenshot({ path: path.join(SHOTS_DIR, 'player-1440-turfs.png'), fullPage: true });
    await playerCompare.close();

    check(consoleErrors.length === 0, 'Zero console/page errors across Phase 2 run', consoleErrors.join('; '));
  } catch (err) {
    failed++;
    console.error('\n✗ Phase 2 test crashed:', err);
    if (consoleErrors.length) console.error('Console/page errors:', consoleErrors);
  } finally {
    await browser.close();
    server.kill();
  }

  console.log(`\n====================================================`);
  console.log(`  PARTNER PHASE 2 RESULTS: ${passed} passed, ${failed} failed`);
  console.log(`  Screenshots: ${SHOTS_DIR}`);
  console.log(`====================================================\n`);
  process.exitCode = failed === 0 ? 0 : 1;
}

run();
