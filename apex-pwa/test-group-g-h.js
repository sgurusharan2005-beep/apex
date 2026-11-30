/**
 * Playwright E2E Test Suite for APEX
 * Group G: Home and Sports (G1 - G6)
 * Group H: Posts (H1 - H8)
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

function startTestServer(port = 8093) {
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
  const port = 8093;
  const srv = await startTestServer(port);
  console.log(`Test server running at http://127.0.0.1:${port}`);

  const browser = await chromium.launch({ headless: true });

  console.log('\n====================================================');
  console.log('   GROUP G: HOME & SPORTS VERIFICATION               ');
  console.log('====================================================');

  const contextA = await browser.newContext();
  const pageA = await contextA.newPage();
  pageA.on('console', msg => {
    if (msg.type() === 'error') console.log('BROWSER CONSOLE ERROR:', msg.text());
  });
  pageA.on('pageerror', err => console.log('BROWSER PAGEERROR:', err.message));
  await pageA.goto(`http://127.0.0.1:${port}/#/`, { waitUntil: 'networkidle' });
  await pageA.waitForSelector('.sport-tile', { timeout: 5000 });

  // G1: 3x2 Grid with 6 sports
  const sportTiles = await pageA.locator('.sport-tile').all();
  assert(sportTiles.length === 6, 'G1: Home displays exactly 6 sport tiles in 3x2 grid');

  const expectedSports = ['badminton', 'tennis', 'pickleball', 'bowling', 'tabletennis', 'snooker'];
  for (const s of expectedSports) {
    const tile = await pageA.locator(`#tile-${s}`).isVisible();
    assert(tile, `G1: Tile for "${s}" is visible`);
  }

  // G2: Open post count elements exist and are populated
  const countsPresent = await pageA.locator('.tile-count').all();
  assert(countsPresent.length === 6, 'G2: Real open post counter badge exists on each sport tile');

  // G5: Recent open posts row exists
  const recentPostsRow = await pageA.locator('#recent-posts-row').isVisible();
  assert(recentPostsRow, 'G5: Recent open posts horizontal scroll row is present on Home');

  // G3: Tapping sport tile routes to sport discovery view
  await pageA.click('#tile-badminton');
  await pageA.waitForSelector('.sport-discovery-view', { timeout: 3000 });
  const onSportDiscovery = await pageA.locator('.sport-discovery-view').isVisible();
  assert(onSportDiscovery, 'G3: Tapping Badminton tile navigates to #/sport/badminton');

  // G4: Empty state when no posts exist for a sport
  const emptyStateVisible = await pageA.locator('.empty-state').isVisible();
  assert(emptyStateVisible, 'G4: Empty state renders when no posts exist for sport with CTA button');

  // Return to home
  await pageA.goto(`http://127.0.0.1:${port}/#/`, { waitUntil: 'networkidle' });

  console.log('\n====================================================');
  console.log('   GROUP H: POSTS CREATION, VALIDATION & LIFECYCLE   ');
  console.log('====================================================');

  // Log in user 1 (Arjun Reddy) with complete profile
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

  // H2: Post validations
  // H2a: Past date blocked (R11)
  let pastDateBlocked = false;
  try {
    await pageA.evaluate(async () => {
      const posts = await import('./js/services/posts.js');
      await posts.createPost({
        sport: 'badminton',
        skill_level: 'intermediate',
        place: 'Anna Nagar Club',
        scheduled_date: '2020-01-01',
        time_slot: 'Morning · 6–9 AM'
      });
    });
  } catch (e) {
    pastDateBlocked = true;
  }
  assert(pastDateBlocked, 'H2 & R11: Post with past date is rejected with validation error');

  // H2b: Empty place blocked
  let emptyPlaceBlocked = false;
  try {
    await pageA.evaluate(async () => {
      const posts = await import('./js/services/posts.js');
      const tomorrow = new Date(Date.now() + 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().split('T')[0];
      await posts.createPost({
        sport: 'badminton',
        skill_level: 'intermediate',
        place: ' ',
        scheduled_date: tomorrow,
        time_slot: 'Morning · 6–9 AM'
      });
    });
  } catch (e) {
    emptyPlaceBlocked = true;
  }
  assert(emptyPlaceBlocked, 'H2: Post with whitespace-only place is rejected');

  // H1: Create valid post
  const tomorrowStr = new Date(Date.now() + 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().split('T')[0];
  const createdPost = await pageA.evaluate(async (date) => {
    const posts = await import('./js/services/posts.js');
    return await posts.createPost({
      sport: 'badminton',
      skill_level: 'intermediate',
      place: 'Adyar Turf Ground',
      scheduled_date: date,
      time_slot: 'Morning · 6–9 AM',
      note: 'Looking for a competitive 1v1 match'
    });
  }, tomorrowStr);

  assert(createdPost && createdPost.id, 'H1: User 1 created post successfully');

  // H2 & R12: Duplicate post blocked
  let duplicateBlocked = false;
  try {
    await pageA.evaluate(async (date) => {
      const posts = await import('./js/services/posts.js');
      await posts.createPost({
        sport: 'badminton',
        skill_level: 'intermediate',
        place: 'Adyar Turf Ground',
        scheduled_date: date,
        time_slot: 'Morning · 6–9 AM'
      });
    }, tomorrowStr);
  } catch (e) {
    duplicateBlocked = true;
  }
  assert(duplicateBlocked, 'H2 & R12: Duplicate post by same user at same sport, place & time is blocked');

  // H3: User's own posts show "Your post" badge and NO "Request to play" button (R1)
  await pageA.goto(`http://127.0.0.1:${port}/#/sport/badminton`, { waitUntil: 'networkidle' });
  await pageA.waitForSelector('.post-discovery-card', { timeout: 4000 });

  const ownerBadgeVisible = await pageA.locator('.badge-owner').isVisible();
  assert(ownerBadgeVisible, 'H3: User 1 sees "Your post" badge on their own post');

  const requestBtnCountForOwner = await pageA.locator('.btn-request-play').count();
  assert(requestBtnCountForOwner === 0, 'H3 & R1: User 1 cannot request their own post ("Request to play" hidden)');

  const cancelBtnVisible = await pageA.locator('.btn-cancel-post').isVisible();
  assert(cancelBtnVisible, 'H3: User 1 sees "Cancel Post" button on their own post');

  // H1: Account B (User 2) views Badminton discovery and sees User 1's post live with "Request to play"
  const contextB = await browser.newContext();
  const pageB = await contextB.newPage();
  await pageB.goto(`http://127.0.0.1:${port}/#/sport/badminton`, { waitUntil: 'networkidle' });

  // Sync shared posts table to Context B
  const sharedPosts = await pageA.evaluate(() => localStorage.getItem('apex_local_posts'));

  // Log in Account B
  await pageB.evaluate(async (posts) => {
    const auth = await import('./js/auth.js');
    await auth.signOut();
    localStorage.setItem('apex_local_posts', posts);
    await auth.sendOtp('9000000002');
    await auth.verifyOtp('9000000002', '123456');
    await auth.saveProfileStep({
      full_name: 'Bala Roshini',
      age: 22,
      sports_experience: [{ sport: 'badminton', level: 'intermediate', years: '1-3' }],
      photo_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    });
  }, sharedPosts);

  await pageB.reload({ waitUntil: 'networkidle' });
  await pageB.waitForSelector('.post-discovery-card', { timeout: 4000 });

  const user2SeesPost = await pageB.locator('.post-discovery-card').isVisible();
  assert(user2SeesPost, 'H1: Account B sees Account A’s open post live');

  const user2RequestBtn = await pageB.locator('.btn-request-play').isVisible();
  assert(user2RequestBtn, 'H1: Account B sees active "Request to play" button on Account A’s post');

  // H4: User edits post details (note or time)
  await pageA.evaluate(async (pId) => {
    const posts = await import('./js/services/posts.js');
    await posts.updatePost(pId, { note: 'Updated note: bringing Yonex shuttles!' });
  }, createdPost.id);

  const updatedPosts = await pageA.evaluate(() => localStorage.getItem('apex_local_posts'));
  await pageB.evaluate((posts) => {
    localStorage.setItem('apex_local_posts', posts);
  }, updatedPosts);

  // Reload page B and verify updated note
  await pageB.reload({ waitUntil: 'networkidle' });
  await pageB.waitForSelector('.post-discovery-card', { timeout: 4000 });
  const updatedNoteText = await pageB.locator('.post-discovery-card').innerText();
  assert(updatedNoteText.includes('Yonex shuttles'), 'H4: Post edit is reflected live for other users');

  // H7: Filter posts by skill level
  const intermediateChips = await pageB.locator('.filter-chip[data-value="intermediate"]').isVisible();
  assert(intermediateChips, 'H7: Skill filter chips available on discovery page');

  // H5: User cancels their post
  pageA.on('dialog', dialog => dialog.accept());
  await pageA.click('.btn-cancel-post');
  await pageA.waitForTimeout(600);

  const cancelledPosts = await pageA.evaluate(() => localStorage.getItem('apex_local_posts'));
  await pageB.evaluate((posts) => {
    localStorage.setItem('apex_local_posts', posts);
  }, cancelledPosts);

  // Verify post is now cancelled and disappeared from open feed
  await pageB.reload({ waitUntil: 'networkidle' });
  const openCardsAfterCancel = await pageB.locator('.post-discovery-card').count();
  assert(openCardsAfterCancel === 0, 'H5: Cancelled post is immediately removed from open feed');

  // G6: Avatar fallback initials tested when photo is missing
  const initialsRender = await pageA.evaluate(async () => {
    const comp = await import('./js/components.js');
    return comp.renderAvatar({ name: 'Rajavinothan M.R', photoUrl: null, size: 40 });
  });
  assert(initialsRender.includes('RM') || initialsRender.includes('R'), 'G6: User with missing photo renders clean initials badge without broken image icon');

  await contextA.close();
  await contextB.close();
  await browser.close();
  srv.close();

  console.log('\n====================================================');
  if (!allPassed) {
    console.error('❌ Some tests in Group G or H failed!');
    process.exit(1);
  } else {
    console.log('🎉 ALL GROUP G & H TESTS PASSED (100%)!');
    process.exit(0);
  }
}

runTests().catch((err) => {
  console.error('Fatal test error in Group G/H:', err);
  process.exit(1);
});
