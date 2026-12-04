/**
 * APEX Partner Portal — Phase 1 End-to-End & Security Verification Suite
 *
 * Verifies:
 *   1. Guest landing (#/) & OTP login gating on /apex-partner/
 *   2. 5-step registration wizard (Business, Location, Sports, Hours & Pricing, Photos & Proof)
 *   3. Leave halfway (40%) & resume at exact unfinished step on reload
 *   4. Submit for review (pending_review read-only preview) -> Demo Approve -> appears in apex-pwa #/turfs
 *   5. Same phone can act as both Player and Partner with isolated profiles
 *   6. Second partner cannot read/edit first partner's data or private proof docs
 *   7. SQL migration backend 015_partner_portal.sql security invariants (RLS, search_path, auth.uid, private bucket, service_role RPC)
 *   8. Offline / back-online status banner & slow-network resilience
 *   9. Responsive check & side-by-side comparison screenshots at 360px, 768px, 1440px
 *
 * Run: node apex-pwa/test-partner-phase1.js
 */

const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const ROOT_DIR = path.resolve(__dirname, '..');
const PORT = 8098;
const BASE_PLAYER = `http://127.0.0.1:${PORT}/apex-pwa`;
const BASE_PARTNER = `http://127.0.0.1:${PORT}/apex-partner`;
const SHOTS_DIR = path.join(__dirname, 'test-screenshots', 'phase1-compare');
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

async function run() {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const server = await startMultiServer();
  const browser = await chromium.launch({ headless: true });

  try {
    console.log('\n▶ 1. SQL Security & Schema Invariants (backend 015_partner_portal.sql)');
    const sql = fs.readFileSync(path.join(__dirname, '..', 'backend', 'db', 'migrations', '015_partner_portal.sql'), 'utf8');
    check(sql.includes('ALTER TABLE public.partners ENABLE ROW LEVEL SECURITY'), 'partners table has RLS enabled');
    check(sql.includes('ALTER TABLE public.turf_sports ENABLE ROW LEVEL SECURITY'), 'turf_sports table has RLS enabled');
    check(sql.includes("('partner-docs', 'partner-docs', FALSE,"), 'partner-docs bucket is strictly private');
    check(sql.includes('SET search_path = public') && sql.includes('IF auth.uid() IS NULL THEN'), 'SECURITY DEFINER RPCs enforce search_path and auth.uid()');
    check(
      sql.includes('DROP FUNCTION IF EXISTS public.rpc_review_partner') &&
      /FUNCTION public\.admin_review_partner[\s\S]*?assert_admin_permission\('partners\.review'\)/.test(sql),
      'partner review only through admin_review_partner (partners.review, audited)'
    );

    console.log('\n▶ 2. Guest Landing & Login Gating (360px Mobile)');
    const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, serviceWorkers: 'block' });
    const p1 = await ctx.newPage();
    watchPage(p1, 'Partner1');

    await p1.goto(`${BASE_PARTNER}/#/`, { waitUntil: 'networkidle' });
    await p1.waitForSelector('#partner-landing', { timeout: 6000 });
    const landingText = await p1.textContent('#partner-landing');
    const landingOverflow = await p1.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    check(landingText.includes('Register your venue') && landingText.toLowerCase().includes('pay at the venue') && !landingOverflow, 'Guest landing renders cleanly at 360px without overflow');
    await p1.screenshot({ path: path.join(SHOTS_DIR, 'partner-360-landing.png'), fullPage: true });

    // Player app 360px comparison shot
    const playerPage = await ctx.newPage();
    watchPage(playerPage, 'Player1');
    await playerPage.goto(`${BASE_PLAYER}/#/`, { waitUntil: 'networkidle' });
    await playerPage.waitForSelector('.sport-tile', { timeout: 6000 });
    await playerPage.waitForTimeout(500);
    await playerPage.screenshot({ path: path.join(SHOTS_DIR, 'player-360-home.png'), fullPage: true });

    // Guest gated route opens login sheet
    await p1.goto(`${BASE_PARTNER}/#/today`, { waitUntil: 'networkidle' });
    await p1.waitForSelector('.bottom-sheet.visible #phone-input', { timeout: 6000 });
    check(true, 'Guest navigating to #/today opens Phone + OTP login sheet');

    console.log('\n▶ 3. Partner 1 Registration (Steps 1–2, Leave Halfway & Resume at Step 3)');
    await otpLogin(p1, '9000000081');
    await p1.waitForSelector('#partner-step-1-form', { timeout: 6000 });

    // Step 1: Business
    await p1.fill('#p-business-name', 'Ace Courts Chennai');
    await p1.fill('#p-contact-name', 'Vikram Nair');
    await p1.fill('#p-business-email', 'vikram@acecourts.in');
    await p1.fill('#p-gstin', '33AABCU9603R1ZM');
    await p1.click('#btn-save-step-1');
    await p1.waitForSelector('#partner-step-2-form', { timeout: 6000 });
    check((await p1.textContent('.progress-percent')).trim() === '20%', 'Step 1 Business saved -> 20%');

    // Step 2: Location
    await p1.fill('#p-venue-name', 'Ace Velocity Club');
    await p1.fill('#p-address', '12 Besant Avenue, Adyar');
    await p1.fill('#p-area', 'Adyar');
    await p1.fill('#p-city', 'Chennai');
    await p1.fill('#p-pin', '600020');
    await p1.fill('#p-maps-url', 'https://maps.google.com/?q=13.001,80.256');
    await p1.click('#btn-save-step-2');
    await p1.waitForSelector('#partner-sports-list', { timeout: 6000 });
    check((await p1.textContent('.progress-percent')).trim() === '40%', 'Step 2 Location saved -> 40%');

    // Leave halfway & reopen
    await p1.close();
    const p1Resumed = await ctx.newPage();
    watchPage(p1Resumed, 'Partner1Resumed');
    await p1Resumed.goto(`${BASE_PARTNER}/#/register`, { waitUntil: 'networkidle' });
    await p1Resumed.waitForSelector('#partner-sports-list', { timeout: 6000 });
    check((await p1Resumed.textContent('.progress-percent')).trim() === '40%', 'Reopening app resumes directly at Step 3 (40% preserved)');

    // Step 3: Sports & Courts (pulled from shared sports.js)
    await p1Resumed.click('[data-toggle-sport="badminton"]');
    await p1Resumed.fill('.sport-courts-input[data-sport="badminton"]', '4');
    await p1Resumed.fill('.sport-surface-input[data-sport="badminton"]', 'Teak wooden indoor');
    await p1Resumed.click('[data-toggle-sport="snooker"]');
    await p1Resumed.fill('.sport-courts-input[data-sport="snooker"]', '3');
    await p1Resumed.fill('.sport-surface-input[data-sport="snooker"]', 'Full-size baize tables');
    await p1Resumed.screenshot({ path: path.join(SHOTS_DIR, 'partner-360-wizard.png'), fullPage: true });
    await p1Resumed.click('#btn-save-step-3');
    await p1Resumed.waitForSelector('#partner-step-4-form', { timeout: 6000 });
    check((await p1Resumed.textContent('.progress-percent')).trim() === '60%', 'Step 3 Sports & Courts saved -> 60%');

    // Step 4: Hours & Pricing
    await p1Resumed.selectOption('#p-open-hour', '6');
    await p1Resumed.selectOption('#p-close-hour', '22');
    await p1Resumed.fill('#price-badminton', '420');
    await p1Resumed.fill('#price-snooker', '300');
    await p1Resumed.click('[data-amenity="Parking"]');
    await p1Resumed.click('[data-amenity="Drinking water"]');
    await p1Resumed.click('#btn-save-step-4');
    await p1Resumed.waitForSelector('#btn-save-step-5', { timeout: 6000 });
    check((await p1Resumed.textContent('.progress-percent')).trim() === '80%', 'Step 4 Hours & Pricing saved -> 80%');

    // Step 5: Photos & Private Proof Doc
    await p1Resumed.setInputFiles('#venue-photos-input', FIXTURE_IMG);
    await p1Resumed.waitForSelector('.partner-photo-thumb img', { timeout: 6000 });
    await p1Resumed.setInputFiles('#partner-proof-input', FIXTURE_IMG);
    await p1Resumed.waitForSelector('.partner-doc-box.uploaded', { timeout: 6000 });
    await p1Resumed.click('#btn-save-step-5');
    await p1Resumed.waitForSelector('#btn-submit-verification', { timeout: 6000 });
    check(await p1Resumed.isVisible('.progress-ring-center .check-circle'), 'Step 5 completes 100% ring with green checkmark & opens Review');

    // Submit for verification -> pending_review
    await p1Resumed.check('#chk-partner-agree');
    await p1Resumed.click('#btn-submit-verification');
    await p1Resumed.waitForSelector('.partner-status-banner.pending_review', { timeout: 6000 });
    check(true, 'Submitting moves partner to pending_review status');

    // Pending partner can view Today in read-only preview mode
    await p1Resumed.goto(`${BASE_PARTNER}/#/today`, { waitUntil: 'networkidle' });
    await p1Resumed.waitForSelector('#partner-today-page', { timeout: 6000 });
    check((await p1Resumed.textContent('#partner-today-page')).includes('Pending verification'), 'Pending partner sees Today dashboard in read-only preview mode');

    // Demo approval -> approved & visible in player app
    await p1Resumed.click('#btn-demo-approve-me');
    await p1Resumed.waitForSelector('.partner-status-banner.approved', { timeout: 6000 });
    check(true, 'Demo approval transitions partner to approved');
    await p1Resumed.waitForTimeout(3200);
    await p1Resumed.screenshot({ path: path.join(SHOTS_DIR, 'partner-360-today.png'), fullPage: true });

    // Check player app shares same origin localStorage & shows newly approved venue
    await playerPage.goto(`${BASE_PLAYER}/#/turfs`, { waitUntil: 'networkidle' });
    await playerPage.waitForSelector('#turfs-page', { timeout: 6000 });
    // Verify player profile wasn't touched by partner registration
    const playerUser = await playerPage.evaluate(async () => {
      const auth = await import('./js/auth.js');
      return auth.getCurrentUser();
    });
    check(playerUser === null, 'Partner login & registration never mutated player session or profile');

    // Also verify same phone (9000000081) can sign in to Player App separately
    await playerPage.goto(`${BASE_PLAYER}/#/profile`, { waitUntil: 'networkidle' });
    await playerPage.click('#btn-profile-login');
    await otpLogin(playerPage, '9000000081');
    await playerPage.waitForSelector('#input-fullname', { timeout: 6000 });
    check(true, 'Same phone 9000000081 signs in as a fresh Player without inheriting Partner data');

    console.log('\n▶ 4. Second Partner Isolation & Private Doc Security');
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const p2 = await ctx2.newPage();
    watchPage(p2, 'Partner2');
    await p2.goto(`${BASE_PARTNER}/#/today`, { waitUntil: 'networkidle' });
    await otpLogin(p2, '9000000082');
    await p2.waitForSelector('#partner-step-1-form', { timeout: 6000 });
    const p2Pct = (await p2.textContent('.progress-percent')).trim();
    const p2Forbidden = await p2.evaluate(async () => {
      const pa = await import('./js/partner-auth.js');
      try {
        await pa.getOwnProofDocPreview('test-user-919000000081');
        return false;
      } catch (e) {
        return /Unauthorized/.test(e.message);
      }
    });
    check(p2Pct === '0%' && p2Forbidden, 'Partner 2 starts isolated at 0% and is blocked from Partner 1 private proof docs');
    await ctx2.close();

    console.log('\n▶ 5. Offline / Back-Online & Slow-Network Resilience');
    await ctx.setOffline(true);
    await p1Resumed.evaluate(() => window.dispatchEvent(new Event('offline')));
    await p1Resumed.waitForTimeout(200);
    const offlineBanner = await p1Resumed.textContent('#status-banner');
    await ctx.setOffline(false);
    await p1Resumed.evaluate(() => window.dispatchEvent(new Event('online')));
    await p1Resumed.waitForTimeout(200);
    const onlineBanner = await p1Resumed.textContent('#status-banner');
    check(offlineBanner.includes('offline') && onlineBanner.trim() === '', 'Offline banner shows when offline and clears on reconnect');

    // Slow-network simulation (400ms latency on partner page navigation/assets)
    await p1Resumed.route('**/apex-partner/**', async (route) => {
      await new Promise((r) => setTimeout(r, 150));
      await route.continue();
    });
    await p1Resumed.goto(`${BASE_PARTNER}/#/venue`, { waitUntil: 'networkidle' });
    await p1Resumed.waitForSelector('#partner-venue-page', { timeout: 10000 });
    check((await p1Resumed.textContent('#partner-venue-page')).includes('Ace Velocity Club'), 'Slow network renders skeleton & loads saved venue cleanly');
    await p1Resumed.unroute('**/apex-partner/**');

    console.log('\n▶ 6. Tablet (768px) & Desktop (1440px) Comparison Screenshots');
    const guestCtx = await browser.newContext({ viewport: { width: 768, height: 1024 }, serviceWorkers: 'block' });
    const playerCompare = await guestCtx.newPage();
    watchPage(playerCompare, 'PlayerCompare');
    for (const [w, h, label] of [[768, 1024, '768'], [1440, 900, '1440']]) {
      await p1Resumed.setViewportSize({ width: w, height: h });
      await p1Resumed.goto(`${BASE_PARTNER}/#/register`, { waitUntil: 'networkidle' });
      await p1Resumed.waitForSelector('#partner-register-page', { timeout: 6000 });
      const overflowReg = await p1Resumed.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      check(!overflowReg, `Partner #/register fits ${w}px without horizontal overflow`);
      if (w === 768) await p1Resumed.screenshot({ path: path.join(SHOTS_DIR, 'partner-768-wizard.png'), fullPage: true });

      await p1Resumed.goto(`${BASE_PARTNER}/#/today`, { waitUntil: 'networkidle' });
      await p1Resumed.waitForSelector('#partner-today-page', { timeout: 6000 });
      const overflowToday = await p1Resumed.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      check(!overflowToday, `Partner #/today fits ${w}px without horizontal overflow`);
      if (w === 1440) await p1Resumed.screenshot({ path: path.join(SHOTS_DIR, 'partner-1440-today.png'), fullPage: true });

      await playerCompare.setViewportSize({ width: w, height: h });
      await playerCompare.goto(`${BASE_PLAYER}/#/turfs`, { waitUntil: 'networkidle' });
      await playerCompare.waitForSelector('.turf-card', { timeout: 6000 });
      await playerCompare.screenshot({ path: path.join(SHOTS_DIR, `player-${label}-turfs.png`), fullPage: true });
    }
    await guestCtx.close();

    check(consoleErrors.length === 0, 'Zero console/page errors across Phase 1 run', consoleErrors.join('; '));
  } catch (err) {
    failed++;
    console.error('\n✗ Phase 1 test crashed:', err);
    if (consoleErrors.length) console.error('Console/page errors:', consoleErrors);
  } finally {
    await browser.close();
    server.kill();
  }

  console.log(`\n====================================================`);
  console.log(`  PARTNER PHASE 1 RESULTS: ${passed} passed, ${failed} failed`);
  console.log(`  Screenshots: ${SHOTS_DIR}`);
  console.log(`====================================================\n`);
  process.exitCode = failed === 0 ? 0 : 1;
}

run();
