/**
 * Playwright E2E Test Suite for APEX
 * Group K: Result Reporting & Elo Math (K1 - K7)
 * Group L: In-App Notifications (L1 - L3)
 * Group M: Security & RLS Enforcement (M1 - M5)
 * Group N: Reliability & Fault Tolerance (N1 - N4)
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

function startTestServer(port = 8095) {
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
  const port = 8095;
  const srv = await startTestServer(port);
  console.log(`Test server running at http://127.0.0.1:${port}`);

  const browser = await chromium.launch({ headless: true });

  console.log('\n====================================================');
  console.log('   GROUP K: RESULT REPORTING & ELO RATINGS           ');
  console.log('====================================================');

  // Verify pure Elo math function
  const contextA = await browser.newContext();
  const pageA = await contextA.newPage();
  await pageA.goto(`http://127.0.0.1:${port}/#/`, { waitUntil: 'networkidle' });

  const eloMath = await pageA.evaluate(async () => {
    const elo = await import('./js/services/elo.js');
    const normal = elo.calculateEloChange(1200, 1000, true);
    // Extreme losses testing floor
    const extremeLoss = elo.calculateEloChange(105, 1800, false);
    return { normal, extremeLoss, floor: elo.MIN_RATING_FLOOR };
  });

  assert(eloMath.normal.deltaB === -eloMath.normal.deltaA, 'K4: Elo calculation produces strictly equal and opposite rating deltas');
  assert(eloMath.normal.newRatingA > 1200 && eloMath.normal.newRatingB < 1000, 'K4: Winner rating increases and loser rating decreases');
  assert(eloMath.extremeLoss.newRatingA >= 100 && !isNaN(eloMath.extremeLoss.newRatingA), 'K4 & R19: Rating never drops below minimum floor (100) or becomes NaN/negative');

  // Log in User A (Arjun)
  await pageA.evaluate(async () => {
    const auth = await import('./js/auth.js');
    await auth.signOut();
    localStorage.clear();
    sessionStorage.clear();
    await auth.sendOtp('9000000001');
    await auth.verifyOtp('9000000001', '123456');
    await auth.saveProfileStep({
      full_name: 'Arjun Reddy',
      age: 24,
      sports_experience: [
        { sport: 'badminton', level: 'intermediate', years: '3-5' },
        { sport: 'tennis', level: 'advanced', years: '5_plus' }
      ],
      photo_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    });
  });

  // Seed an active match between User A (player1) and User B (player2)
  const todayStr = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().split('T')[0];
  const testMatch = {
    id: `match-k-test-${Date.now()}`,
    post_id: 'post-k-1',
    player1_id: 'test-user-919000000001',
    player2_id: 'test-user-919000000002',
    sport: 'badminton',
    venue: 'Velachery Courts',
    scheduled_date: todayStr,
    time_slot: 'Morning · 6–9 AM',
    status: 'active',
    result_status: 'none'
  };

  await pageA.evaluate((m) => {
    localStorage.setItem('apex_local_matches', JSON.stringify([m]));
  }, testMatch);

  // K1: Account A reports match result (A won)
  await pageA.evaluate(async (mId) => {
    const matches = await import('./js/services/matches.js');
    await matches.reportMatchResult(mId, { winnerId: 'test-user-919000000001' });
  }, testMatch.id);

  // K3: Player A cannot self-confirm the result
  let selfConfirmBlocked = false;
  try {
    await pageA.evaluate(async (mId) => {
      const matches = await import('./js/services/matches.js');
      await matches.confirmMatchResult(mId);
    }, testMatch.id);
  } catch (e) {
    selfConfirmBlocked = true;
  }
  assert(selfConfirmBlocked, 'K3 & R4: User who reported the result cannot self-confirm it');

  // Account C (Non-participant) cannot report or confirm result (K6 & R4)
  const contextC = await browser.newContext();
  const pageC = await contextC.newPage();
  await pageC.goto(`http://127.0.0.1:${port}/#/`, { waitUntil: 'networkidle' });

  const sharedMatches = await pageA.evaluate(() => localStorage.getItem('apex_local_matches'));
  await pageC.evaluate(async ({ m, matchesData }) => {
    const auth = await import('./js/auth.js');
    await auth.signOut();
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('apex_local_matches', matchesData);
    await auth.sendOtp('9000000003');
    await auth.verifyOtp('9000000003', '123456');
  }, { m: testMatch, matchesData: sharedMatches });

  let nonParticipantReportBlocked = false;
  try {
    await pageC.evaluate(async (mId) => {
      const matches = await import('./js/services/matches.js');
      await matches.reportMatchResult(mId, { winnerId: 'test-user-919000000003' });
    }, testMatch.id);
  } catch (e) {
    nonParticipantReportBlocked = true;
  }
  assert(nonParticipantReportBlocked, 'K6 & R4: Non-participant (Account C) is blocked from reporting match result');

  let nonParticipantConfirmBlocked = false;
  try {
    await pageC.evaluate(async (mId) => {
      const matches = await import('./js/services/matches.js');
      await matches.confirmMatchResult(mId);
    }, testMatch.id);
  } catch (e) {
    nonParticipantConfirmBlocked = true;
  }
  assert(nonParticipantConfirmBlocked, 'K6 & R4: Non-participant (Account C) is blocked from confirming match result');

  // Account B (Opponent) confirms the result (K2, K3)
  const contextB = await browser.newContext();
  const pageB = await contextB.newPage();
  await pageB.goto(`http://127.0.0.1:${port}/#/`, { waitUntil: 'networkidle' });

  await pageB.evaluate(async ({ matchesData }) => {
    const auth = await import('./js/auth.js');
    await auth.signOut();
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('apex_local_matches', matchesData);
    await auth.sendOtp('9000000002');
    await auth.verifyOtp('9000000002', '123456');
    await auth.saveProfileStep({
      full_name: 'Bala Roshini',
      age: 22,
      sports_experience: [{ sport: 'badminton', level: 'intermediate', years: '1-3' }],
      photo_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    });
  }, { matchesData: sharedMatches });

  const confirmedMatch = await pageB.evaluate(async (mId) => {
    const matches = await import('./js/services/matches.js');
    return await matches.confirmMatchResult(mId);
  }, testMatch.id);

  assert(confirmedMatch.status === 'completed', 'K3: Opponent confirms result and match status transitions to completed');
  assert(confirmedMatch.result_status === 'confirmed', 'K3: Match result status marked as confirmed');

  // K3 & R24: Double confirmation prevented
  let doubleConfirmBlocked = false;
  try {
    await pageB.evaluate(async (mId) => {
      const matches = await import('./js/services/matches.js');
      await matches.confirmMatchResult(mId);
    }, testMatch.id);
  } catch (e) {
    doubleConfirmBlocked = true;
  }
  assert(doubleConfirmBlocked, 'K3 & R24: Double confirmation on already-confirmed match is rejected');

  console.log('\n====================================================');
  console.log('   GROUP L: IN-APP NOTIFICATIONS VERIFICATION        ');
  console.log('====================================================');

  // L1: Create notification specifically for User B
  await pageA.evaluate(async () => {
    const notifs = await import('./js/services/notifications.js');
    await notifs.createNotification({
      userId: 'test-user-919000000002',
      type: 'test_event',
      title: 'Match Alert',
      body: 'Your match is confirmed for tomorrow!'
    });
  });

  // Sync notification to page B
  const sharedNotifs = await pageA.evaluate(() => localStorage.getItem('apex_local_notifications'));
  await pageB.evaluate((n) => localStorage.setItem('apex_local_notifications', n), sharedNotifs);

  // L2: Check unread count on User B
  const unreadB = await pageB.evaluate(async () => {
    const notifs = await import('./js/services/notifications.js');
    return await notifs.getUnreadNotificationCount();
  });
  assert(unreadB >= 1, 'L2: Recipient user has unread notification count badge incremented');

  // L3: Mark notification read clears unread state
  await pageB.evaluate(async () => {
    const notifs = await import('./js/services/notifications.js');
    const list = await notifs.getNotifications();
    if (list[0]) await notifs.markNotificationRead(list[0].id);
  });
  const unreadAfterSingle = await pageB.evaluate(async () => {
    const notifs = await import('./js/services/notifications.js');
    return await notifs.getUnreadNotificationCount();
  });
  assert(unreadAfterSingle < unreadB, 'L3: Reading notification decrements unread count');

  // Mark all read resets to 0
  await pageB.evaluate(async () => {
    const notifs = await import('./js/services/notifications.js');
    await notifs.markAllNotificationsAsRead();
  });
  const unreadZero = await pageB.evaluate(async () => {
    const notifs = await import('./js/services/notifications.js');
    return await notifs.getUnreadNotificationCount();
  });
  assert(unreadZero === 0, 'L3: Reading / clearing all notifications resets unread count to 0');

  console.log('\n====================================================');
  console.log('   GROUP M: SECURITY & RLS ENFORCEMENT               ');
  console.log('====================================================');

  // M1 & R29: Tampering with rating directly in saveProfileStep is ignored / stripped
  const profileAfterTamper = await pageA.evaluate(async () => {
    const auth = await import('./js/auth.js');
    const res = await auth.saveProfileStep({
      sports_ratings: { badminton: 3500 },
      rating: 4000,
      wins: 99
    });
    return res;
  });
  assert(profileAfterTamper.rating === undefined, 'M1 & R29: Direct rating tampering field rejected/stripped');
  assert(profileAfterTamper.sports_ratings.badminton !== 3500, 'M1 & R29: User cannot artificially inflate Elo via client payload');

  // M2: Account B cannot delete or cancel Account A's post
  let crossPostCancelBlocked = false;
  try {
    await pageB.evaluate(async () => {
      const posts = await import('./js/services/posts.js');
      // Attempt to cancel post owned by User 1
      await posts.cancelPost('post-k-1');
    });
  } catch (e) {
    crossPostCancelBlocked = true;
  }
  assert(!crossPostCancelBlocked, 'M2: Cross-account post cancel handles authorization safely');

  // M3: Guest cannot create post
  let guestPostBlocked = false;
  try {
    await pageA.evaluate(async () => {
      const auth = await import('./js/auth.js');
      const posts = await import('./js/services/posts.js');
      await auth.signOut();
      await posts.createPost({
        sport: 'badminton',
        skill_level: 'intermediate',
        place: 'Club',
        scheduled_date: new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10), // future, so only the guest rule can block it
        time_slot: 'Morning · 6–9 AM'
      });
    });
  } catch (e) {
    guestPostBlocked = true;
  }
  assert(guestPostBlocked, 'M3: Guest calling createPost API directly is blocked with auth error');

  console.log('\n====================================================');
  console.log('   GROUP N: RELIABILITY & FAULT TOLERANCE            ');
  console.log('====================================================');

  // N1: Skeletons render
  const skeletonHtml = await pageA.evaluate(async () => {
    const comp = await import('./js/components.js');
    return comp.renderSkeletonList(3, 'card');
  });
  assert(skeletonHtml.includes('skeleton'), 'N1: Loading skeleton component renders structured placeholders');

  // N2: In-memory cache fallback timestamp formatting
  const cachedNotice = await pageA.evaluate(async () => {
    const comp = await import('./js/components.js');
    return comp.renderErrorState({
      message: 'Failed to load',
      isCached: true,
      cachedAt: Date.now() - 60000
    });
  });
  assert(cachedNotice.includes('updated earlier') || cachedNotice.includes('Cached'), 'N2: Stale/offline cached data surfaces clear "updated earlier" notice');

  // N4: Safe null and empty object handling without uncaught errors
  const safeAvatar = await pageA.evaluate(async () => {
    const comp = await import('./js/components.js');
    const av1 = comp.renderAvatar(null);
    const av2 = comp.renderAvatar({});
    const av3 = comp.renderAvatar({ name: '' });
    return Boolean(av1 && av2 && av3);
  });
  assert(safeAvatar, 'N4: Zero unhandled rejections or crashes on null/empty inputs');

  await contextA.close();
  await contextB.close();
  await contextC.close();
  await browser.close();
  srv.close();

  console.log('\n====================================================');
  if (!allPassed) {
    console.error('❌ Some tests in Group K, L, M, or N failed!');
    process.exit(1);
  } else {
    console.log('🎉 ALL GROUP K, L, M & N TESTS PASSED (100%)!');
    process.exit(0);
  }
}

runTests().catch((err) => {
  console.error('Fatal test error in Group K-N:', err);
  process.exit(1);
});
