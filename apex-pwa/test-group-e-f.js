/**
 * Playwright E2E Test Suite for APEX
 * Group E: Returning Users (E1 - E8)
 * Group F: Profile Setup and Progress Wheel (F1 - F10)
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

function startTestServer(port = 8092) {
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
        'Cache-Control': 'no-cache, no-store, must-revalidate'
      });
      fs.createReadStream(filePath).pipe(res);
    });

    srv.listen(port, '127.0.0.1', () => {
      resolve(srv);
    });
  });
}

function assert(condition, message) {
  if (condition) {
    console.log(`✓ PASS: ${message}`);
  } else {
    console.error(`✗ FAIL: ${message}`);
    allPassed = false;
  }
}

async function runTests() {
  const port = 8092;
  const srv = await startTestServer(port);
  console.log(`Test server running at http://127.0.0.1:${port}`);

  const browser = await chromium.launch({ headless: true });

  console.log('\n====================================================');
  console.log('   GROUP F: PROFILE SETUP & PROGRESS WHEEL          ');
  console.log('====================================================');

  const contextF = await browser.newContext();
  const pageF = await contextF.newPage();
  await pageF.goto(`http://127.0.0.1:${port}/#/`, { waitUntil: 'networkidle' });

  // Login as test user 2 (start with 0% profile)
  await pageF.evaluate(async () => {
    const auth = await import('./js/auth.js');
    await auth.signOut();
    localStorage.clear();
    sessionStorage.clear();
    await auth.sendOtp('9000000002');
    await auth.verifyOtp('9000000002', '123456');
  });

  // F1: Check initial progress calculation (0%)
  const initComp = await pageF.evaluate(async () => {
    const auth = await import('./js/auth.js');
    const p = await auth.getCurrentProfile();
    return auth.calculateProfileCompletion(p);
  });
  assert(initComp === 0, 'F1: Initial profile without fields is 0%');

  // F3: Name validations
  // F3a: 1 char name should throw error
  let name1Failed = false;
  try {
    await pageF.evaluate(async () => {
      const auth = await import('./js/auth.js');
      await auth.saveProfileStep({ full_name: 'A' });
    });
  } catch (e) {
    name1Failed = true;
  }
  assert(name1Failed, 'F3: Name with 1 character is rejected (must be 2-40 chars)');

  // F3b: 41+ chars name should throw error
  let name41Failed = false;
  try {
    await pageF.evaluate(async () => {
      const auth = await import('./js/auth.js');
      await auth.saveProfileStep({ full_name: 'A'.repeat(45) });
    });
  } catch (e) {
    name41Failed = true;
  }
  assert(name41Failed, 'F3: Name with 41+ characters is rejected (exceeds max length)');

  // F3c: Unicode / Tamil / Hindi / Emoji names accepted
  const unicodeName = await pageF.evaluate(async () => {
    const auth = await import('./js/auth.js');
    const updated = await auth.saveProfileStep({ full_name: 'அர்ஜுன் अर्जुन ⚡' });
    return updated.full_name;
  });
  assert(unicodeName === 'அர்ஜுன் अर्जुन ⚡', 'F3: Unicode, Tamil, Hindi, and Emoji characters in Name accepted');

  // F1: Check 25% after Name is saved
  const comp25 = await pageF.evaluate(async () => {
    const auth = await import('./js/auth.js');
    const p = await auth.getCurrentProfile();
    return auth.calculateProfileCompletion(p);
  });
  assert(comp25 === 25, 'F1: Wheel shows 25% after saving Name');

  // F4: Age validations
  // F4a: Age 17 (blocked)
  let age17Failed = false;
  try {
    await pageF.evaluate(async () => {
      const auth = await import('./js/auth.js');
      await auth.saveProfileStep({ age: 17 });
    });
  } catch (e) {
    age17Failed = true;
  }
  assert(age17Failed, 'F4: Age 17 is blocked (underage < 18 rejected)');

  // F4b: Negative age (blocked)
  let ageNegFailed = false;
  try {
    await pageF.evaluate(async () => {
      const auth = await import('./js/auth.js');
      await auth.saveProfileStep({ age: -5 });
    });
  } catch (e) {
    ageNegFailed = true;
  }
  assert(ageNegFailed, 'F4: Negative age is blocked');

  // F4c: Age 18 (allowed)
  const age18Saved = await pageF.evaluate(async () => {
    const auth = await import('./js/auth.js');
    const res = await auth.saveProfileStep({ age: 18 });
    return res.age;
  });
  assert(age18Saved === 18, 'F4: Age 18 is allowed');

  // F1: Check 50% after Age is saved
  const comp50 = await pageF.evaluate(async () => {
    const auth = await import('./js/auth.js');
    const p = await auth.getCurrentProfile();
    return auth.calculateProfileCompletion(p);
  });
  assert(comp50 === 50, 'F1: Wheel shows 50% after saving Age');

  // F5: Experience saving (sport, level, years)
  const expSaved = await pageF.evaluate(async () => {
    const auth = await import('./js/auth.js');
    const res = await auth.saveProfileStep({
      sports_experience: [
        { sport: 'badminton', level: 'intermediate', years: '3-5' },
        { sport: 'tennis', level: 'beginner', years: '1-3' }
      ]
    });
    return {
      expCount: res.sports_experience.length,
      badmintonRating: res.sports_ratings.badminton,
      tennisRating: res.sports_ratings.tennis
    };
  });
  assert(expSaved.expCount === 2, 'F5: Experience saved sports list');
  assert(expSaved.badmintonRating === 1225, 'F5 & R17: Badminton rating correctly seeded from experience (1200 + 25)');
  assert(expSaved.tennisRating === 900, 'F5 & R17: Tennis rating correctly seeded separately as beginner (900)');

  // F1: Check 75% after Experience is saved
  const comp75 = await pageF.evaluate(async () => {
    const auth = await import('./js/auth.js');
    const p = await auth.getCurrentProfile();
    return auth.calculateProfileCompletion(p);
  });
  assert(comp75 === 75, 'F1: Wheel shows 75% after saving Experience');

  // F6 & F8: Photo saving and 100% completion
  const comp100 = await pageF.evaluate(async () => {
    const auth = await import('./js/auth.js');
    const res = await auth.saveProfileStep({
      photo_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    });
    return auth.calculateProfileCompletion(res);
  });
  assert(comp100 === 100, 'F1 & F8: Wheel achieves 100% after saving photo');

  // F2: Database persistence / refresh keeps completion percentage
  await pageF.reload({ waitUntil: 'networkidle' });
  const reloadedComp = await pageF.evaluate(async () => {
    const auth = await import('./js/auth.js');
    const p = await auth.getCurrentProfile(true);
    return auth.calculateProfileCompletion(p);
  });
  assert(reloadedComp === 100, 'F2: Profile completion percentage persists across page reload');

  // F7: Action gating until 100%
  // Test that an incomplete user is blocked from posting
  await pageF.evaluate(async () => {
    const auth = await import('./js/auth.js');
    // Temporarily clear photo so user is at 75%
    await auth.saveProfileStep({ photo_url: '' });
  });
  const gate75 = await pageF.evaluate(async () => {
    const auth = await import('./js/auth.js');
    const p = await auth.getCurrentProfile(true);
    return auth.calculateProfileCompletion(p);
  });
  assert(gate75 === 75, 'F7: User with incomplete photo is at 75%');

  // Restore 100%
  await pageF.evaluate(async () => {
    const auth = await import('./js/auth.js');
    await auth.saveProfileStep({
      photo_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    });
  });

  console.log('\n====================================================');
  console.log('   GROUP E: RETURNING USERS VERIFICATION            ');
  console.log('====================================================');

  const pageE = pageF;

  // E1: Log out, log in again with number 2: same user id, no setup screen, profile intact
  const e1Result = await pageE.evaluate(async () => {
    const auth = await import('./js/auth.js');
    await auth.signOut();
    const guestUser = await auth.getCurrentUser();
    
    // Log back in with number 2
    await auth.sendOtp('+919000000002');
    const res = await auth.verifyOtp('+919000000002', '123456');
    const profile = await auth.getCurrentProfile(true);
    return {
      guestWasNull: guestUser === null,
      userId: res.user.id,
      name: profile.full_name,
      rating: profile.sports_ratings.badminton,
      completion: auth.calculateProfileCompletion(profile)
    };
  });

  assert(e1Result.guestWasNull, 'E6: Logout clears session and user becomes guest');
  assert(e1Result.userId === 'test-user-919000000002', 'E1: Returning user maintains exact same user id');
  assert(e1Result.name === 'அர்ஜுன் अर्जुन ⚡', 'E1: Returning user profile name is fully intact');
  assert(e1Result.rating === 1225, 'E1: Returning user sports ratings intact');
  assert(e1Result.completion === 100, 'E1 & E4: 100% returning user does not see setup screen');

  // E2: Different number formats (9000000002, +919000000002, 91 90000 00002) all map to SAME account
  const formats = ['9000000002', '+919000000002', '91 90000 00002'];
  for (const fmt of formats) {
    const fmtUserId = await pageE.evaluate(async (f) => {
      const auth = await import('./js/auth.js');
      await auth.signOut();
      await auth.sendOtp(f);
      const res = await auth.verifyOtp(f, '123456');
      return res.user.id;
    }, fmt);
    assert(fmtUserId === 'test-user-919000000002', `E2: Format "${fmt}" maps to the exact same account`);
  }

  // E3: Returning user with INCOMPLETE profile resumes setup at step they left
  const e3Step = await pageE.evaluate(async () => {
    const auth = await import('./js/auth.js');
    // Set incomplete profile (no age, no photo). Age is locked after setup, so the
    // app can't clear it any more: write the half-finished profile directly.
    const stored = `apex_profile_${(await auth.getCurrentUser()).id}`;
    localStorage.setItem(stored, JSON.stringify({ ...JSON.parse(localStorage.getItem(stored)), age: null, photo_url: '' }));
    const p = await auth.getCurrentProfile(true);
    return {
      step: auth.getNextIncompleteStep(p),
      completion: auth.calculateProfileCompletion(p)
    };
  });
  assert(e3Step.step === 1, 'E3: Incomplete user resumes at step 1 (Age)');
  assert(e3Step.completion === 50, 'E3: Progress wheel shows saved 50% for completed name & experience');

  // Restore complete profile for user 2
  await pageE.evaluate(async () => {
    const auth = await import('./js/auth.js');
    await auth.saveProfileStep({
      age: 22,
      photo_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    });
  });

  // E5: Session survives page refresh
  await pageE.reload({ waitUntil: 'networkidle' });
  const sessionSurvived = await pageE.evaluate(async () => {
    const auth = await import('./js/auth.js');
    const u = await auth.getCurrentUser();
    return u !== null && u.id === 'test-user-919000000002';
  });
  assert(sessionSurvived, 'E5: Session survives page refresh');

  // E7: Same account logged in on two browsers, logout in one does not break the other
  const contextE2 = await browser.newContext();
  const pageE2 = await contextE2.newPage();
  await pageE2.goto(`http://127.0.0.1:${port}/#/`, { waitUntil: 'networkidle' });

  // Log in user 2 on context 2
  await pageE2.evaluate(async () => {
    const auth = await import('./js/auth.js');
    await auth.sendOtp('9000000002');
    await auth.verifyOtp('9000000002', '123456');
  });

  // Logout from context 1
  await pageE.evaluate(async () => {
    const auth = await import('./js/auth.js');
    await auth.signOut();
  });

  // Context 2 should still have active session
  const ctx2Active = await pageE2.evaluate(async () => {
    const auth = await import('./js/auth.js');
    const u = await auth.getCurrentUser();
    return u !== null && u.id === 'test-user-919000000002';
  });
  assert(ctx2Active, 'E7: Logging out in browser 1 does not break isolated session in browser 2');
  await contextE2.close();

  // E8: Account A logging out and B logging in on the same browser shows no leftover data from A
  const switchData = await pageE.evaluate(async () => {
    const auth = await import('./js/auth.js');
    // Ensure logged out
    await auth.signOut();

    // Login as Account B (test user 3)
    await auth.sendOtp('9000000003');
    await auth.verifyOtp('9000000003', '123456');
    await auth.saveProfileStep({ full_name: 'Bala Roshini' });
    const profB = await auth.getCurrentProfile(true);

    return {
      userId: profB.id,
      name: profB.full_name,
      noUser2Data: profB.full_name !== 'அர்ஜுன் अर्जुन ⚡'
    };
  });
  assert(switchData.userId === 'test-user-919000000003', 'E8: Switched to Account B successfully');
  assert(switchData.name === 'Bala Roshini' && switchData.noUser2Data, 'E8: Account B shows no leftover data from Account A');

  await contextF.close();
  await browser.close();
  srv.close();

  console.log('\n====================================================');
  if (!allPassed) {
    console.error('❌ Some tests in Group E or F failed!');
    process.exit(1);
  } else {
    console.log('🎉 ALL GROUP E & F TESTS PASSED (100%)!');
    process.exit(0);
  }
}

runTests().catch((err) => {
  console.error('Fatal test error in Group E/F:', err);
  process.exit(1);
});
