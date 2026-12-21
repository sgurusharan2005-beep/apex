/**
 * APEX Partner Portal — Phase 4 & Customer<->Partner Tight Connection E2E Verification
 *
 * Covers:
 * - Phase 4 SQL invariants (rpc_partner_insights, rpc_update_partner_business, rpc_delete_partner_account)
 * - Production multi-app build verification (`build-production.js` -> apex-pwa/dist & apex-partner/dist)
 *   + live boot check of standalone `apex-partner/dist/` with zero broken shared asset imports
 * - Tight Customer <-> Partner live connection:
 *   * Customer #/turfs Verified badge & Partner Portal CTA
 *   * Booking in apex-pwa -> live Partner bell + badge + Today card
 *   * Partner Check-in -> live Customer #/profile "APX-... · CHECKED IN" status
 *   * Customer Cancel -> live Partner "Booking cancelled" notification
 *   * 8-week bar chart & busiest-hour Insights on #/today
 *   * Business/GSTIN re-verification guard & Account Deletion preserving Player profile (same phone)
 * - Partner PWA manifest, offline.html, sw.js shell checks & 360px/768px/1440px comparison screenshots
 */

const fs = require('fs');
const http = require('http');
const path = require('path');
const { execSync, spawn } = require('child_process');
const { chromium } = require('playwright');

const ROOT_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.APEX_TEST_PORT || 8101);
const DIST_PORT = Number(process.env.APEX_DIST_PORT || 8102);
const BASE_PLAYER = `http://127.0.0.1:${PORT}/apex-pwa`;
const BASE_PARTNER = `http://127.0.0.1:${PORT}/apex-partner`;
const SHOTS_DIR = path.join(__dirname, 'test-screenshots', 'phase4-compare');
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

function startStaticDirServer(dir, port) {
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.woff2': 'font/woff2'
  };
  const srv = http.createServer((req, res) => {
    let u = req.url.split('?')[0];
    if (u === '/') u = '/index.html';
    const fp = path.join(dir, u);
    if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': mime[path.extname(fp)] || 'application/octet-stream' });
    fs.createReadStream(fp).pipe(res);
  });
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve(srv)));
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
  await page.fill('#p-gstin', '33AABCU9603R1ZM');
  await page.click('#btn-save-step-1');

  await page.waitForSelector('#partner-step-2-form', { timeout: 12000 });
  await page.fill('#p-venue-name', 'Ace Velocity Club');
  await page.fill('#p-address', '12 Besant Avenue, Adyar');
  await page.fill('#p-area', 'Adyar');
  await page.fill('#p-city', 'Chennai');
  await page.fill('#p-pin', '600020');
  await page.click('#btn-save-step-2');

  await page.waitForSelector('#partner-sports-list', { timeout: 12000 });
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
    console.log('\n▶ 1. Phase 4 SQL Invariants, Partner PWA Shell & Standalone Production Build');
    const sql = fs.readFileSync(path.join(__dirname, '..', 'backend', 'db', 'migrations', '015_partner_portal.sql'), 'utf8');
    const p4Fns = ['rpc_partner_insights', 'rpc_update_partner_business', 'rpc_delete_partner_account'];
    check(
      p4Fns.every((fn) => sql.includes(`CREATE OR REPLACE FUNCTION public.${fn}`)),
      'Phase 4 RPCs (insights, business update, delete partner) defined cleanly'
    );

    const partnerRoot = path.resolve(__dirname, '..', 'apex-partner');
    const manifest = JSON.parse(fs.readFileSync(path.join(partnerRoot, 'manifest.json'), 'utf8'));
    const offlineHtml = fs.readFileSync(path.join(partnerRoot, 'offline.html'), 'utf8');
    const swText = fs.readFileSync(path.join(partnerRoot, 'sw.js'), 'utf8');
    check(
      manifest.name === 'APEX Partner' &&
      manifest.scope === './' &&
      offlineHtml.includes("You're Offline") &&
      /CACHE_NAME = 'apex-partner-shell-v\d+'/.test(swText) &&
      !swText.includes('supabase') &&
      !swText.includes('partner-demo-seed') &&
      !swText.includes('demo-adapter'),
      'Partner PWA manifest.json, offline.html & scoped sw.js verified cleanly'
    );

    // Run production build & verify BOTH apex-pwa/dist and apex-partner/dist
    execSync(`node "${path.join(__dirname, 'build-production.js')}"`, { stdio: 'inherit' });
    const distPartnerDir = path.join(partnerRoot, 'dist');
    check(
      fs.existsSync(path.join(__dirname, 'dist', 'index.html')) &&
      fs.existsSync(path.join(distPartnerDir, 'index.html')) &&
      fs.existsSync(path.join(distPartnerDir, '_shared', 'css', 'styles.css')),
      'Multi-app production build compiled clean standalone apex-pwa/dist & apex-partner/dist'
    );

    // Verify compiled standalone apex-partner/dist boots cleanly with zero 404/console errors
    const distSrv = await startStaticDirServer(distPartnerDir, DIST_PORT);
    const distCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const distPage = await distCtx.newPage();
    const distErrors = [];
    distPage.on('pageerror', (e) => distErrors.push(e.message));
    distPage.on('response', (r) => {
      if (r.status() >= 400) distErrors.push(`${r.status()} ${r.url()}`);
    });
    await distPage.goto(`http://127.0.0.1:${DIST_PORT}/#/`, { waitUntil: 'networkidle' });
    await distPage.waitForSelector('#partner-landing', { timeout: 6000 });
    check(distErrors.length === 0, 'Standalone apex-partner/dist/ boots cleanly with zero errors', distErrors.join('; '));
    await distCtx.close();
    distSrv.close();

    console.log('\n▶ 2. Tight Customer <-> Partner Realtime Sync, Notifications, Check-In & Cancellation');
    const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, serviceWorkers: 'block' });
    const partnerPage = await ctx.newPage();
    watchPage(partnerPage, 'Partner');
    await registerAndApprovePartner1(partnerPage);
    await partnerPage.goto(`${BASE_PARTNER}/#/today`, { waitUntil: 'networkidle' });
    await partnerPage.waitForSelector('#partner-insights-card', { timeout: 6000 });

    const playerPage = await ctx.newPage();
    watchPage(playerPage, 'Player');
    playerPage.on('dialog', (d) => d.accept());
    await playerPage.goto(`${BASE_PLAYER}/#/turfs`, { waitUntil: 'networkidle' });
    await playerPage.waitForSelector('#btn-open-partner-portal', { timeout: 6000 });
    const partnerTurfId = await playerPage.getAttribute('.turf-card[data-turf-id^="turf-p-"]', 'data-turf-id');
    const hasVerifiedPill = (await playerPage.textContent(`.turf-card[data-turf-id="${partnerTurfId}"]`)).includes('Verified');
    check(hasVerifiedPill, 'Customer #/turfs shows Verified badge on partner venue & Partner Portal link');
    await playerPage.screenshot({ path: path.join(SHOTS_DIR, 'player-360-turfs-connected.png'), fullPage: true });

    // Customer opens Ace Velocity Club, signs in as Kiran Rao (9000000002), books Badminton tomorrow 18:00 & Snooker tomorrow 19:00
    await playerPage.goto(`${BASE_PLAYER}/#/turf/${partnerTurfId}`, { waitUntil: 'networkidle' });
    await playerPage.waitForSelector('#btn-partner-book-now', { timeout: 6000 });
    await playerPage.click('#btn-partner-book-now');
    await otpLogin(playerPage, '9000000002');
    await playerPage.waitForSelector('#input-fullname', { timeout: 8000 });
    await playerPage.fill('#input-fullname', 'Kiran Rao');
    await playerPage.click('#step-name-form button[type="submit"]');
    await playerPage.waitForSelector('#input-age', { timeout: 6000 });
    await playerPage.fill('#input-age', '26');
    await playerPage.click('#step-age-form button[type="submit"]');
    await playerPage.waitForSelector('#sports-exp-list', { timeout: 6000 });
    await playerPage.click('.exp-sport-item[data-sport="badminton"] .exp-toggle-row');
    await playerPage.click('#btn-save-exp');
    await playerPage.waitForSelector('#avatar-file-input', { state: 'attached', timeout: 6000 });
    await playerPage.setInputFiles('#avatar-file-input', FIXTURE_IMG);
    await playerPage.waitForSelector('#btn-upload-photo:visible', { timeout: 6000 });
    await playerPage.click('#btn-upload-photo');
    await playerPage.waitForSelector('#btn-finish-all', { timeout: 6000 });
    await playerPage.click('#btn-finish-all');

    await playerPage.waitForSelector('.turf-dialog .slot-grid', { timeout: 6000 });
    await playerPage.click('.turf-dialog .date-chip:nth-child(2)');
    await playerPage.click('.turf-dialog [data-slot="18:00"]');
    await playerPage.click('#btn-confirm-booking');
    await playerPage.waitForSelector('.booking-code-big', { timeout: 6000 });
    const bkCode1 = (await playerPage.textContent('.booking-code-big')).trim();
    await playerPage.click('#btn-booking-done');

    // Book second slot (Snooker tomorrow 19:00) for cancellation sync test
    await playerPage.click('#btn-partner-book-now');
    await playerPage.waitForSelector('.turf-dialog .slot-grid', { timeout: 6000 });
    await playerPage.click('.turf-dialog [data-sport-pick="snooker"]');
    await playerPage.click('.turf-dialog .date-chip:nth-child(2)');
    await playerPage.click('.turf-dialog [data-slot="19:00"]');
    await playerPage.click('#btn-confirm-booking');
    await playerPage.waitForSelector('.booking-code-big', { timeout: 6000 });
    const bkCode2 = (await playerPage.textContent('.booking-code-big')).trim();
    await playerPage.click('#btn-booking-done');

    // Partner sees notification badge light up live from player's bookings
    await partnerPage.waitForFunction(() => Number(document.querySelector('#notif-badge')?.textContent || 0) >= 2, null, { timeout: 6000 });
    check(true, 'Customer bookings notify Partner Portal live via notification bell badge');

    // Partner checks in bkCode1 -> Customer sees CHECKED IN in Profile
    await partnerPage.goto(`${BASE_PARTNER}/#/bookings`, { waitUntil: 'networkidle' });
    await partnerPage.click('[data-booking-tab="upcoming"]');
    await partnerPage.waitForSelector(`.partner-booking-card[data-booking-code="${bkCode1}"] .btn-booking-checkin`, { timeout: 6000 });
    await partnerPage.click(`.partner-booking-card[data-booking-code="${bkCode1}"] .btn-booking-checkin`);
    await partnerPage.waitForSelector(`.partner-booking-card[data-booking-code="${bkCode1}"] .partner-status-pill.checked_in`, { timeout: 6000 });

    await playerPage.goto(`${BASE_PLAYER}/#/profile`, { waitUntil: 'networkidle' });
    await playerPage.waitForSelector('.booking-row', { timeout: 6000 });
    const profileBookingsText = await playerPage.textContent('#my-bookings-mount');
    check(profileBookingsText.includes(`${bkCode1} · CHECKED IN`), 'Customer #/profile updates live to show Partner Desk CHECKED IN status');

    // Customer cancels bkCode2 -> Partner receives "Booking cancelled" notification
    await playerPage.click(`.booking-row:has-text("${bkCode2}") .btn-cancel-booking`);
    await playerPage.waitForFunction((c) => document.querySelector('#my-bookings-mount')?.textContent.includes('CANCELLED') || !document.querySelector(`#my-bookings-mount .btn-cancel-booking`), bkCode2, { timeout: 6000 });
    const partnerCancelNotif = await partnerPage.evaluate((c) => {
      const list = JSON.parse(localStorage.getItem('apex_partner_notifications') || '[]');
      return list.some((n) => n.type === 'booking_cancelled' && n.body.includes(c));
    }, bkCode2);
    check(partnerCancelNotif, 'Customer booking cancellation delivers live "booking_cancelled" alert to Partner Portal');

    console.log('\n▶ 3. Insights (8 Weeks & Busiest Hours) + Account Business Re-Review & Safe Deletion');
    await partnerPage.goto(`${BASE_PARTNER}/#/today`, { waitUntil: 'networkidle' });
    await partnerPage.waitForSelector('#partner-insights-card', { timeout: 6000 });
    const barCount = await partnerPage.$$eval('.insight-bar-col', (els) => els.length);
    const insightsText = await partnerPage.textContent('#partner-insights-card');
    check(
      barCount === 8 && insightsText.includes('1 bookings') && insightsText.includes('₹420 desk value') && insightsText.includes('6–7 PM'),
      `Insights card renders 8 weekly bars, total revenue & busiest hour (bars=${barCount})`
    );
    await partnerPage.waitForTimeout(3200);
    await partnerPage.screenshot({ path: path.join(SHOTS_DIR, 'partner-360-insights.png'), fullPage: true });

    // Edit Business Identity on #/account -> enforces re-review confirmation -> pauses live listing until approved
    await partnerPage.goto(`${BASE_PARTNER}/#/account`, { waitUntil: 'networkidle' });
    await partnerPage.waitForSelector('#partner-business-edit-form', { timeout: 6000 });
    await partnerPage.fill('#acc-business-name', 'Ace Velocity Pvt Ltd');
    await partnerPage.waitForSelector('#acc-rereview-box', { timeout: 6000 });
    await partnerPage.click('#btn-save-business-details');
    check((await partnerPage.textContent('#acc-business-error')).includes('Check the confirmation box'), 'Changing Business Name while approved blocks save without explicit confirmation');

    await partnerPage.check('#chk-acc-confirm-rereview');
    await partnerPage.click('#btn-save-business-details');
    await partnerPage.waitForSelector('.partner-status-banner.pending_review', { timeout: 6000 });
    await playerPage.goto(`${BASE_PLAYER}/#/turfs`, { waitUntil: 'networkidle' });
    await playerPage.waitForSelector('#turfs-page .turf-card', { timeout: 6000 });
    const countPending = await playerPage.$$eval('#turfs-page .turf-card', (els) => els.length);
    // Every catalogue venue (built-in and sample) stays; only the partner's own venue is hidden
    const catalogueVenues = (fs.readFileSync(path.join(__dirname, 'js', 'turf-catalog.js'), 'utf8').match(/id: 'turf-/g) || []).length;
    check(countPending === catalogueVenues, `Re-review move hides venue from Customer App (${countPending} venues) until re-approved`);

    // Re-approve cleanly
    await partnerPage.click('#btn-demo-approve-me');
    await partnerPage.waitForSelector('.partner-status-banner.approved', { timeout: 6000 });
    await partnerPage.waitForTimeout(3200);
    await partnerPage.screenshot({ path: path.join(SHOTS_DIR, 'partner-360-account.png'), fullPage: true });

    console.log('\n▶ 4. Tablet (768px) & Desktop (1440px) Comparison Screenshots Before Account Deletion');
    await partnerPage.setViewportSize({ width: 768, height: 1024 });
    await partnerPage.goto(`${BASE_PARTNER}/#/today`, { waitUntil: 'networkidle' });
    await partnerPage.waitForSelector('#partner-insights-card', { timeout: 6000 });
    check(await partnerPage.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'Partner #/today + Insights fits 768px cleanly');
    await partnerPage.screenshot({ path: path.join(SHOTS_DIR, 'partner-768-today-insights.png'), fullPage: true });

    await playerPage.setViewportSize({ width: 768, height: 1024 });
    await playerPage.goto(`${BASE_PLAYER}/#/profile`, { waitUntil: 'networkidle' });
    await playerPage.waitForSelector('.booking-row', { timeout: 6000 });
    await playerPage.screenshot({ path: path.join(SHOTS_DIR, 'player-768-profile-checkedin.png'), fullPage: true });

    await partnerPage.setViewportSize({ width: 1440, height: 900 });
    await partnerPage.goto(`${BASE_PARTNER}/#/account`, { waitUntil: 'networkidle' });
    await partnerPage.waitForSelector('#partner-business-edit-form', { timeout: 6000 });
    check(await partnerPage.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'Partner #/account fits 1440px cleanly');
    await partnerPage.screenshot({ path: path.join(SHOTS_DIR, 'partner-1440-account.png'), fullPage: true });

    await playerPage.setViewportSize({ width: 1440, height: 900 });
    await playerPage.goto(`${BASE_PLAYER}/#/turfs`, { waitUntil: 'networkidle' });
    await playerPage.waitForSelector('#btn-open-partner-portal', { timeout: 6000 });
    await playerPage.screenshot({ path: path.join(SHOTS_DIR, 'player-1440-turfs-cta.png'), fullPage: true });

    // Create Player profile on SAME phone 9000000081, then delete Partner account & prove Player stays untouched
    const samePhoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const samePlayer = await samePhoneCtx.newPage();
    await samePlayer.goto(`${BASE_PLAYER}/#/profile`, { waitUntil: 'networkidle' });
    await samePlayer.click('#btn-profile-login');
    await otpLogin(samePlayer, '9000000081');
    await samePlayer.waitForSelector('#input-fullname', { timeout: 12000 });
    await samePlayer.fill('#input-fullname', 'Vikram Dual Role');
    await samePlayer.click('#step-name-form button[type="submit"]');
    await samePlayer.waitForSelector('#input-age', { timeout: 6000 });
    await samePlayer.fill('#input-age', '30');
    await samePlayer.click('#step-age-form button[type="submit"]');
    await samePlayer.waitForSelector('#sports-exp-list', { timeout: 6000 });
    await samePlayer.click('.exp-sport-item[data-sport="badminton"] .exp-toggle-row');
    await samePlayer.click('#btn-save-exp');
    await samePlayer.waitForSelector('#avatar-file-input', { state: 'attached', timeout: 6000 });
    await samePlayer.setInputFiles('#avatar-file-input', FIXTURE_IMG);
    await samePlayer.waitForSelector('#btn-upload-photo:visible', { timeout: 6000 });
    await samePlayer.click('#btn-upload-photo');
    await samePlayer.waitForSelector('#btn-finish-all', { timeout: 6000 });
    await samePlayer.click('#btn-finish-all');

    // Now delete Partner account in ctx (same browser storage would share localStorage if same ctx, so test on same ctx partnerPage + seed apex_profile_9000000081 into ctx)
    await partnerPage.evaluate(() => {
      localStorage.setItem('apex_profile_test-user-919000000081', JSON.stringify({
        id: 'test-user-919000000081',
        full_name: 'Vikram Dual Role',
        age: 30,
        completion_percentage: 100
      }));
    });
    await partnerPage.click('#btn-delete-partner-account');
    await partnerPage.fill('#input-confirm-delete', 'DELETE');
    await partnerPage.click('#btn-delete-partner-account');
    await partnerPage.waitForSelector('#partner-landing', { timeout: 6000 });

    const deletionVerification = await partnerPage.evaluate((turfId) => {
      const pRec = localStorage.getItem('apex_partner_record_test-user-919000000081');
      const turfs = JSON.parse(localStorage.getItem('apex_local_turfs') || '[]');
      const playerProfile = JSON.parse(localStorage.getItem('apex_profile_test-user-919000000081') || 'null');
      return !pRec && !turfs.some((t) => t.id === turfId) && playerProfile?.full_name === 'Vikram Dual Role';
    }, partnerTurfId);
    check(deletionVerification, 'Deleting Partner Account removes partner & venue listing while keeping same-phone Player profile intact');
    await samePhoneCtx.close();

    // Offline & back online check
    await ctx.setOffline(true);
    await partnerPage.evaluate(() => window.dispatchEvent(new Event('offline')));
    await partnerPage.waitForTimeout(150);
    const offlineBanner = await partnerPage.textContent('#status-banner');
    await ctx.setOffline(false);
    await partnerPage.evaluate(() => window.dispatchEvent(new Event('online')));
    await partnerPage.waitForTimeout(150);
    check(offlineBanner.includes('offline') && (await partnerPage.textContent('#status-banner')).trim() === '', 'Partner offline & reconnect banner recovers cleanly');

    check(consoleErrors.length === 0, 'Zero console/page errors across Phase 4 run', consoleErrors.join('; '));
  } catch (err) {
    failed++;
    console.error('\n✗ Phase 4 test crashed:', err);
    if (consoleErrors.length) console.error('Console/page errors:', consoleErrors);
    try {
      const pages = browser.contexts().flatMap((c) => c.pages());
      for (const p of pages) {
        const txt = await p.evaluate(() => document.body?.innerText?.slice(0, 300) || '');
        console.error('Open page:', p.url(), '->', JSON.stringify(txt));
      }
    } catch (e) {}
  } finally {
    await browser.close();
    server.kill();
  }

  console.log(`\n====================================================`);
  console.log(`  PARTNER PHASE 4 RESULTS: ${passed} passed, ${failed} failed`);
  console.log(`  Screenshots: ${SHOTS_DIR}`);
  console.log(`====================================================\n`);
  process.exitCode = failed === 0 ? 0 : 1;
}

run();
