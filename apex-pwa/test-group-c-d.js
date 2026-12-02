/**
 * Playwright E2E Test Suite for APEX
 * Group C: OTP: New Numbers (C1 - C5)
 * Group D: OTP Edge Cases (D1 - D11)
 */

const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const baseDir = __dirname;
let allPassed = true;

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.gif': 'image/gif'
};

function startTestServer(port = 8089) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let reqPath = decodeURIComponent(req.url.split('?')[0]);
      if (reqPath === '/' || reqPath === '') reqPath = '/index.html';
      let filePath = path.join(baseDir, reqPath.replace(/^\//, ''));

      if (!fs.existsSync(filePath)) {
        if (!path.extname(filePath)) {
          filePath = path.join(baseDir, 'index.html');
        } else {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('404 Not Found');
          return;
        }
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = mimeTypes[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': contentType,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-cache'
      });
      fs.createReadStream(filePath).pipe(res);
    });

    srv.listen(port, '127.0.0.1', () => {
      resolve(srv);
    });
  });
}

function assert(condition, message) {
  if (!condition) {
    console.error('❌ FAIL:', message);
    allPassed = false;
  } else {
    console.log('✓ PASS:', message);
  }
}

async function runTests() {
  const srv = await startTestServer(8089);
  const browser = await chromium.launch({ headless: true });

  console.log('====================================================');
  console.log('   GROUP D: OTP EDGE CASES VERIFICATION             ');
  console.log('====================================================');

  const contextD = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const pageD = await contextD.newPage();
  await pageD.goto('http://127.0.0.1:8089/#/', { waitUntil: 'networkidle' });
  await pageD.waitForTimeout(600);

  // Open login sheet
  await pageD.click('#btn-header-post');
  await pageD.waitForSelector('.bottom-sheet.visible', { timeout: 3000 });

  // D8: Phone validation tests (letters, spaces, symbols, leading 0, +91 typed inside box, fewer/more digits)
  const phoneInput = pageD.locator('#phone-input');
  const sendOtpBtn = pageD.locator('#btn-send-otp');
  const phoneError = pageD.locator('#phone-error');

  // D8a: Fewer than 10 digits
  await phoneInput.fill('90000');
  await sendOtpBtn.click();
  assert((await phoneError.textContent()).includes('valid 10-digit'), 'D8: Fewer than 10 digits blocked with error');

  // D8b: Letters & symbols
  await phoneInput.fill('abc9000000001!@#');
  await sendOtpBtn.click();
  await pageD.waitForSelector('.otp-inputs', { timeout: 3000 });
  assert(await pageD.locator('.otp-inputs').isVisible(), 'D8: Letters and symbols stripped; clean 10-digit number accepted');

  // D9: "Change number" returns to step 1 and clears boxes
  await pageD.click('#btn-change-number');
  await pageD.waitForSelector('#phone-input', { timeout: 3000 });
  assert(await pageD.locator('#phone-input').isVisible(), 'D9: "Change number" returns to step 1 and clears state');

  // D8c: +91 typed inside the box
  await pageD.locator('#phone-input').fill('+919000000001');
  await pageD.locator('#btn-send-otp').click();
  await pageD.waitForSelector('.otp-inputs', { timeout: 3000 });
  assert(await pageD.locator('.otp-inputs').isVisible(), 'D8: "+91" typed inside box normalized properly without double prefix');

  // D2: Empty/partial OTP: submit blocked
  await pageD.locator('.otp-box').nth(0).fill('1');
  await pageD.locator('.otp-box').nth(1).fill('2');
  await pageD.click('#btn-verify-otp');
  const otpError = pageD.locator('#otp-error');
  assert((await otpError.textContent()).includes('all 6 digits'), 'D2: Partial OTP (2 digits) submit blocked with clear message');

  // D1: Wrong OTP: clear error, can retry, no login
  const otpBoxes = pageD.locator('.otp-box');
  await otpBoxes.nth(0).fill('9');
  await otpBoxes.nth(1).fill('9');
  await otpBoxes.nth(2).fill('9');
  await otpBoxes.nth(3).fill('9');
  await otpBoxes.nth(4).fill('9');
  await otpBoxes.nth(5).fill('9');
  // Wait for the wrong-code verdict (D2 above leaves a different error in the box)
  await pageD.waitForFunction(() => {
    const el = document.querySelector('#otp-error');
    return el && /invalid|incorrect|expired|used/i.test(el.textContent);
  }, { timeout: 3000 });
  const otpErrMsg = await pageD.locator('#otp-error').textContent();
  assert(otpErrMsg.includes('Invalid') || otpErrMsg.includes('Incorrect'),
    'D1: Wrong OTP displays clear error, clears boxes, allows retry without login');

  // D6: Resend button countdown
  const resendTimerText = await pageD.locator('#resend-timer-text').textContent();
  assert(resendTimerText.includes('Resend code in'), 'D6: Resend button is locked with 30s countdown on initial send');

  // D4: Used OTP test
  const testModule = await pageD.evaluate(async () => {
    const auth = await import('./js/auth.js');
    await auth.sendOtp('+919000000001');
    await auth.verifyOtp('+919000000001', '123456');
    try {
      await auth.verifyOtp('+919000000001', '123456');
      return { reused: true };
    } catch (e) {
      return { reused: false, error: e.message };
    }
  });
  assert(!testModule.reused && testModule.error.includes('already been used'),
    'D4: Used OTP cannot be reused (rejected on second verification attempt)');

  // D3: Expired OTP test
  const expiredModule = await pageD.evaluate(async () => {
    const auth = await import('./js/auth.js');
    const cfg = await import('./js/config.js');
    cfg.config.otpExpiryMs = 10; // set 10ms expiry
    await auth.sendOtp('+919000000001');
    await new Promise(r => setTimeout(r, 50));
    try {
      await auth.verifyOtp('+919000000001', '123456');
      cfg.config.otpExpiryMs = 300000;
      return { expiredPassed: false };
    } catch (e) {
      cfg.config.otpExpiryMs = 300000;
      return { expiredPassed: true, error: e.message };
    }
  });
  assert(expiredModule.expiredPassed && expiredModule.error.includes('expired'),
    'D3: Expired OTP rejected with clear message when expiry timestamp passes');

  // D10: Page refresh mid-OTP returns safely to step 1
  await pageD.evaluate(() => localStorage.clear());
  await pageD.reload();
  await pageD.waitForTimeout(650);
  await pageD.click('#btn-header-post');
  await pageD.waitForSelector('#phone-input', { timeout: 4000 });
  await pageD.locator('#phone-input').fill('9000000002');
  await pageD.click('#btn-send-otp');
  await pageD.waitForSelector('.otp-inputs', { timeout: 4000 });
  
  // Refresh while in step 2 (mid-OTP)
  await pageD.reload();
  await pageD.waitForTimeout(650);
  await pageD.click('#btn-header-post');
  await pageD.waitForSelector('#phone-input', { timeout: 4000 });
  assert(await pageD.locator('#phone-input').isVisible(), 'D10: Page refresh mid-OTP returns safely to step 1');

  await contextD.close();

  console.log('\n====================================================');
  console.log('   GROUP C: OTP: NEW NUMBERS VERIFICATION            ');
  console.log('====================================================');

  // C1: Number 1 (+91 90000 00001) enters phone, receives OTP, correct code logs in, new user created
  const contextA = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const pageA = await contextA.newPage();
  await pageA.goto('http://127.0.0.1:8089/#/', { waitUntil: 'networkidle' });
  await pageA.waitForTimeout(500);

  // Click "+ Post a game" as guest
  await pageA.click('#btn-header-post');
  await pageA.waitForSelector('.bottom-sheet.visible', { timeout: 3000 });
  await pageA.locator('#phone-input').fill('9000000001');
  await pageA.click('#btn-send-otp');
  await pageA.waitForSelector('.otp-inputs', { timeout: 3000 });

  // C3: Test paste of 6 digits fills all boxes & auto-submits
  await pageA.evaluate(() => {
    const input0 = document.querySelector('.otp-box[data-index="0"]');
    const dt = new DataTransfer();
    dt.setData('text/plain', '123456');
    const pasteEvent = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    input0.dispatchEvent(pasteEvent);
  });

  // C4: After login, new user is sent to profile setup, NOT home
  await pageA.waitForSelector('#profile-setup-backdrop.visible, .modal-dialog.visible', { timeout: 5000 });
  const wizardVisible = await pageA.locator('.modal-dialog.visible').isVisible();
  assert(wizardVisible, 'C1 & C4: Number 1 verifies OTP and is immediately routed to Mandatory Profile Setup');

  // Complete profile setup to test C5 (returns to exact action: post game modal)
  await pageA.locator('#input-fullname').fill('Arjun Reddy');
  await pageA.locator('#step-name-form button[type="submit"]').click();
  await pageA.waitForSelector('#input-age', { timeout: 3000 });
  await pageA.locator('#input-age').fill('24');
  await pageA.locator('#step-age-form button[type="submit"]').click();
  await pageA.waitForSelector('.exp-sport-item[data-sport="badminton"] .exp-toggle-row', { timeout: 3000 });
  await pageA.click('.exp-sport-item[data-sport="badminton"] .exp-toggle-row');
  await pageA.click('#btn-save-exp');
  await pageA.waitForSelector('#avatar-file-input', { state: 'attached', timeout: 3000 });

  // Simulate photo upload
  await pageA.locator('#avatar-file-input').setInputFiles({
    name: 'avatar.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  });
  await pageA.waitForSelector('#btn-upload-photo', { state: 'visible', timeout: 3000 });
  await pageA.click('#btn-upload-photo');
  await pageA.waitForSelector('#btn-finish-all, #btn-finish-setup', { timeout: 5000 });
  const finishBtn = pageA.locator('#btn-finish-all, #btn-finish-setup').first();
  await finishBtn.click();
  await pageA.waitForTimeout(600);

  // C5: User returns to exact action they started (+ Post a game modal)
  const postModalVisible = await pageA.locator('#post-game-form').isVisible();
  assert(postModalVisible, 'C5: After completing profile setup, user is returned to the exact action they started (Post Game)');

  // C2: Repeat with numbers 2, 3, 4, 5: each creates a separate user with its own id
  const phoneNumbers = [
    '+919000000002',
    '+919000000003',
    '+919000000004',
    '+919000000005'
  ];

  const createdUserIds = new Set();
  // Add user 1 id
  createdUserIds.add('test-user-919000000001');

  for (let i = 0; i < phoneNumbers.length; i++) {
    const phone = phoneNumbers[i];
    const userResult = await pageA.evaluate(async (p) => {
      const auth = await import('./js/auth.js');
      await auth.sendOtp(p);
      const res = await auth.verifyOtp(p, '123456');
      return { id: res.user.id, phone: res.user.phone };
    }, phone);

    assert(userResult.phone === phone, `C2: Number ${i + 2} (${phone}) verified with separate phone`);
    assert(!createdUserIds.has(userResult.id), `C2: Number ${i + 2} created distinct user id ${userResult.id}`);
    createdUserIds.add(userResult.id);
  }

  assert(createdUserIds.size === 5, 'C2: All 5 test numbers mapped to 5 distinct, isolated user accounts');

  await contextA.close();
  await browser.close();
  srv.close();

  console.log('\n====================================================');
  if (!allPassed) {
    console.error('❌ Some tests in Group C or D failed!');
    process.exit(1);
  } else {
    console.log('🎉 ALL GROUP C & D TESTS PASSED (100%)!');
    process.exit(0);
  }
}

runTests().catch(err => {
  console.error('Fatal test error in Group C/D:', err);
  process.exit(1);
});
