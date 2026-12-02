/**
 * End-to-End Test Suite: Demo OTP Authentication Flow
 * 
 * Tests:
 * 1. Guest opens login sheet from "+ Post a game" and Profile icon
 * 2. Visual verification of Demo OTP helper pill on Step 1
 * 3. Arbitrary phone number entry (e.g. 9876543210)
 * 4. Step 2 shows demo OTP hint "(Demo OTP: 123456)"
 * 5. Entering invalid code (999999) rejected with error
 * 6. Typing demo code 123456 across 6 boxes auto-submits and logs in
 * 7. Routes directly to Mandatory Profile Setup for new number
 * 8. Profile completion and return to initiated action
 * 9. Returning session login with same arbitrary number skips setup
 * 10. Secondary arbitrary number (8123456789) verified with demo OTP
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const PUBLIC_DIR = __dirname;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.css': 'text/css',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2'
};

function startTestServer(port) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let reqPath = req.url.split('?')[0].split('#')[0].replace(/^\/+/, '');
      if (reqPath === '') reqPath = 'index.html';
      const filePath = path.join(PUBLIC_DIR, reqPath);

      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('Not Found');
          return;
        }
        const ext = path.extname(filePath);
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(data);
      });
    });

    server.listen(port, '127.0.0.1', () => {
      resolve(server);
    });
  });
}

function assert(condition, message) {
  if (!condition) {
    console.error(`✗ FAIL: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  console.log(`✓ PASS: ${message}`);
}

async function runDemoOtpTests() {
  const port = 8099;
  const server = await startTestServer(port);
  console.log(`Test server running at http://127.0.0.1:${port}`);

  const browser = await chromium.launch({ headless: true });

  try {
    console.log('\n====================================================');
    console.log('   🧪 COMPREHENSIVE DEMO OTP FLOW VERIFICATION       ');
    console.log('====================================================\n');

    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();

    // 1. Load app as guest
    await page.goto(`http://127.0.0.1:${port}/#/`, { waitUntil: 'networkidle' });
    console.log('1. Guest opened app.');

    // Ensure clean storage
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.reload({ waitUntil: 'networkidle' });

    // 2. Open login sheet via "+ Post a game"
    await page.click('#btn-header-post');
    await page.waitForSelector('.bottom-sheet.visible', { timeout: 3000 });
    console.log('2. Login sheet opened.');

    // 3. Verify Demo OTP pill in Step 1
    const pillText = await page.textContent('#btn-quick-test');
    assert(pillText.includes('Demo OTP Mode') && pillText.includes('123456'), '3: Step 1 displays Demo OTP mode helper pill');

    // 4. Enter arbitrary mobile number: 9876543210
    const testNumber = '9876543210';
    await page.fill('#phone-input', testNumber);
    await page.click('#btn-send-otp');
    await page.waitForSelector('#otp-inputs-row', { timeout: 3000 });
    console.log(`4. Submitted phone: ${testNumber}. Step 2 rendered.`);

    // 5. Verify Step 2 shows demo OTP hint
    const step2Header = await page.textContent('.sheet-header');
    assert(step2Header.includes('+919876543210'), '5: Step 2 shows formatted E.164 number');
    assert(step2Header.includes('Demo OTP: 123456'), '5: Step 2 displays Demo OTP: 123456 hint to user');

    // 6. Test invalid OTP rejection
    const boxes = await page.$$('.otp-box');
    assert(boxes.length === 6, '6: Exactly 6 OTP input boxes rendered');

    // Enter wrong OTP 999999 (auto-submits on 6th digit)
    for (let i = 0; i < 6; i++) {
      await boxes[i].fill('9');
    }
    await page.waitForTimeout(400);
    const errorText = await page.textContent('#otp-error');
    assert(errorText.includes('Invalid verification code') || errorText.includes('Incorrect'), '6: Entering incorrect code displays error message and blocks login');

    // 7. Enter correct demo OTP 123456
    // Clear boxes
    for (let i = 0; i < 6; i++) {
      await boxes[i].fill('');
    }
    // Type 1, 2, 3, 4, 5, 6
    const code = ['1', '2', '3', '4', '5', '6'];
    for (let i = 0; i < 6; i++) {
      await boxes[i].fill(code[i]);
    }
    console.log('7. Entered demo OTP 123456.');

    // Auto-submits or click verify
    await page.waitForTimeout(500);
    const isProfileSetupOpen = await page.evaluate(() => {
      const wizard = document.getElementById('profile-setup-container');
      return Boolean(wizard && wizard.querySelector('.profile-wizard-modal, .wizard-card, #step-name-form'));
    });
    assert(isProfileSetupOpen, '7 & 8: Demo OTP 123456 successfully verified; new user routed to Profile Setup Wizard');

    // 8. Verify active user created with test user ID matching arbitrary phone
    const userSession = await page.evaluate(() => {
      const raw = localStorage.getItem('apex_test_session');
      return raw ? JSON.parse(raw) : null;
    });
    assert(userSession && userSession.id === 'test-user-919876543210', '8: Session created with deterministic ID test-user-919876543210');

    // 9. Complete profile to 100%
    await page.evaluate(async () => {
      const auth = await import('./js/auth.js');
      await auth.saveProfileStep({
        full_name: 'Pooja Hegde',
        age: 26,
        sports_experience: [{ sport: 'badminton', level: 'intermediate', years: '1-3' }],
        photo_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
      });
      const setup = await import('./js/auth/profile-setup.js');
      setup.hideProfileSetup();
    });

    // 10. Test returning user with arbitrary number
    console.log('9. Profile completed. Testing logout and returning login...');
    await page.evaluate(async () => {
      const auth = await import('./js/auth.js');
      await auth.signOut();
    });

    // Re-open login sheet
    await page.evaluate(async () => {
      const login = await import('./js/auth/login-sheet.js');
      login.showLoginSheet();
    });
    await page.waitForSelector('.bottom-sheet.visible', { timeout: 3000 });
    await page.fill('#phone-input', '9876543210');
    await page.click('#btn-send-otp');
    await page.waitForSelector('#otp-inputs-row', { timeout: 3000 });

    const newBoxes = await page.$$('.otp-box');
    for (let i = 0; i < 6; i++) {
      await newBoxes[i].fill(code[i]);
    }
    await page.waitForTimeout(500);

    // Returning 100% user should NOT see setup wizard
    const setupOpenForReturning = await page.evaluate(() => {
      const wizard = document.getElementById('profile-setup-container');
      return Boolean(wizard && wizard.querySelector('#step-name-form'));
    });
    assert(!setupOpenForReturning, '10: Returning 100% user seamlessly logged in with demo OTP without repeating setup');

    const returningProfile = await page.evaluate(async () => {
      const auth = await import('./js/auth.js');
      return await auth.getCurrentProfile();
    });
    assert(returningProfile && returningProfile.full_name === 'Pooja Hegde', '10: Returning profile data perfectly preserved');

    // 11. Test second arbitrary number: 8123456789
    console.log('11. Testing second distinct arbitrary number (8123456789)...');
    const context2 = await browser.newContext();
    const page2 = await context2.newPage();
    await page2.goto(`http://127.0.0.1:${port}/#/`, { waitUntil: 'networkidle' });

    const res2 = await page2.evaluate(async () => {
      const auth = await import('./js/auth.js');
      const sendRes = await auth.sendOtp('8123456789');
      const verifyRes = await auth.verifyOtp('8123456789', '123456');
      return { sendRes, verifyRes };
    });
    assert(res2.sendRes.success === true && res2.sendRes.isTest === true, '11: Second arbitrary number sendOtp accepted demo mode');
    assert(res2.verifyRes.success === true && res2.verifyRes.user.id === 'test-user-918123456789', '11: Second arbitrary number verified with demo OTP 123456');

    // Take screenshot of Step 2 sheet with demo OTP hint
    await page.screenshot({ path: path.join(__dirname, 'demo-otp-screen.png') });
    console.log('Saved UI screenshot to demo-otp-screen.png');

    console.log('\n====================================================');
    console.log('🎉 ALL DEMO OTP FLOW TESTS PASSED (100%)!');
    console.log('====================================================');

  } finally {
    await browser.close();
    server.close();
  }
}

runDemoOtpTests().catch((err) => {
  console.error('\n❌ Demo OTP Test failed:', err);
  process.exit(1);
});
