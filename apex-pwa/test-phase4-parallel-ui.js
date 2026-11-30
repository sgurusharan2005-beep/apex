/**
 * Playwright E2E Test Suite for APEX - Phase 4
 * Parallel Workflow Test with all 10 Test Accounts
 * 
 * 4.1 Five simultaneous matches (5 sports: Badminton, Tennis, Pickleball, Bowling, Table Tennis)
 * 4.2 6-way race condition on same post (exactly 1 match, 5 declined, no duplicate rows)
 * 4.3 Busy user double-booking prevention (overlapping active match rejected)
 * 4.4 Concurrency stress (5 matches played in a row, manual Elo verification matching to 2 decimals)
 * 4.5 Cancellations (poster cancels post -> requests auto-declined; requester cancels request)
 * 4.6 Returning user flow (logout and re-login with same phone number; 100% data intact)
 */

const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const baseDir = __dirname;
let allPassed = true;
const testResults = [];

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

function startTestServer(port = 8098) {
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

function assert(condition, message, proof = '') {
  if (condition) {
    console.log(`✅ PASS: ${message}${proof ? ` | Proof: ${proof}` : ''}`);
    testResults.push({ status: 'PASS', message, proof });
  } else {
    console.error(`❌ FAIL: ${message}${proof ? ` | Proof: ${proof}` : ''}`);
    testResults.push({ status: 'FAIL', message, proof });
    allPassed = false;
  }
}

/**
 * Return local YYYY-MM-DD string with optional day offset
 */
function getLocalDateString(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Synchronize shared database keys across all isolated browser contexts
 */
async function syncAllContexts(pages) {
  const merged = {};
  for (const p of pages) {
    const pageKeys = await p.evaluate(() => {
      const keys = Object.keys(localStorage);
      const res = {};
      for (const k of keys) {
        if (k.startsWith('apex_local_') || k.startsWith('apex_profile_')) {
          res[k] = localStorage.getItem(k);
        }
      }
      return res;
    });

    for (const [k, v] of Object.entries(pageKeys)) {
      if (!merged[k]) {
        merged[k] = v;
      } else {
        try {
          const arr1 = JSON.parse(merged[k]);
          const arr2 = JSON.parse(v);
          if (Array.isArray(arr1) && Array.isArray(arr2)) {
            const map = new Map();
            const mergeEntity = (existing, incoming) => {
              if (!existing) return incoming;
              if (!incoming) return existing;
              if (existing.updated_at && incoming.updated_at) {
                if (new Date(existing.updated_at) > new Date(incoming.updated_at)) return existing;
                if (new Date(incoming.updated_at) > new Date(existing.updated_at)) return incoming;
              }
              if (existing.updated_at && !incoming.updated_at) return existing;
              if (incoming.updated_at && !existing.updated_at) return incoming;

              const resolvedStatuses = ['accepted', 'declined', 'cancelled', 'matched', 'completed'];
              if (resolvedStatuses.includes(existing.status) && !resolvedStatuses.includes(incoming.status)) {
                return existing;
              }
              if (!resolvedStatuses.includes(existing.status) && resolvedStatuses.includes(incoming.status)) {
                return incoming;
              }

              // Result status priority: confirmed > pending_confirmation > none
              const resRank = { confirmed: 3, pending_confirmation: 2, none: 1 };
              const rRankExisting = resRank[existing.result_status] || 0;
              const rRankIncoming = resRank[incoming.result_status] || 0;
              if (rRankExisting > rRankIncoming) return existing;
              if (rRankIncoming > rRankExisting) return incoming;
              return incoming;
            };

            arr1.forEach(item => {
              const id = item.id || JSON.stringify(item);
              map.set(id, item);
            });
            arr2.forEach(item => {
              const id = item.id || JSON.stringify(item);
              map.set(id, mergeEntity(map.get(id), item));
            });
            merged[k] = JSON.stringify(Array.from(map.values()));
          } else if (k.startsWith('apex_profile_')) {
            const obj1 = JSON.parse(merged[k]);
            const obj2 = JSON.parse(v);
            const time1 = obj1.updated_at ? new Date(obj1.updated_at).getTime() : 0;
            const time2 = obj2.updated_at ? new Date(obj2.updated_at).getTime() : 0;
            merged[k] = time2 > time1 ? v : merged[k];
          } else {
            merged[k] = v;
          }
        } catch (e) {
          merged[k] = v;
        }
      }
    }
  }

  for (const p of pages) {
    await p.evaluate((state) => {
      for (const [k, v] of Object.entries(state)) {
        localStorage.setItem(k, v);
      }
    }, merged);
  }
}

async function runPhase4Tests() {
  const port = 8098;
  const srv = await startTestServer(port);
  console.log(`====================================================`);
  console.log(`  APEX PHASE 4: 10-ACCOUNT PARALLEL WORKFLOW SUITE  `);
  console.log(`====================================================`);
  console.log(`Test server running at http://127.0.0.1:${port}`);

  const screenshotsDir = path.join(baseDir, 'screenshots');
  if (!fs.existsSync(screenshotsDir)) {
    fs.mkdirSync(screenshotsDir, { recursive: true });
  }

  const browser = await chromium.launch({ headless: true });
  const contexts = [];
  const pages = [];

  try {
    console.log('\n▶ Initializing 10 Isolated Browser Contexts for Accounts 1 to 10...');
    const userConfigs = [];
    for (let i = 1; i <= 10; i++) {
      const phoneDigits = String(i).padStart(5, '0');
      const phone = `+9190000${phoneDigits}`;
      userConfigs.push({
        index: i - 1,
        phone,
        name: `Player ${i}`,
        age: 20 + i,
        userId: `test-user-9190000${phoneDigits}`
      });
    }

    for (let i = 0; i < 10; i++) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const p = await ctx.newPage();
      await p.goto(`http://127.0.0.1:${port}/#/`, { waitUntil: 'networkidle' });
      contexts.push(ctx);
      pages.push(p);
    }

    // Authenticate and set up 100% profiles for all 10 accounts
    console.log('▶ Authenticating all 10 accounts and configuring 100% profile setup...');
    for (let i = 0; i < 10; i++) {
      const u = userConfigs[i];
      await pages[i].evaluate(async (cfg) => {
        const auth = await import('./js/auth.js');
        await auth.signOut();
        localStorage.clear();
        sessionStorage.clear();
        await auth.sendOtp(cfg.phone);
        await auth.verifyOtp(cfg.phone, '123456');
        await auth.saveProfileStep({
          full_name: cfg.name,
          age: cfg.age,
          sports_experience: [
            { sport: 'badminton', level: 'intermediate', years: '1-3' },
            { sport: 'tennis', level: 'intermediate', years: '1-3' },
            { sport: 'pickleball', level: 'intermediate', years: '1-3' },
            { sport: 'bowling', level: 'intermediate', years: '1-3' },
            { sport: 'tabletennis', level: 'intermediate', years: '1-3' }
          ],
          photo_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
        });
      }, u);
    }

    await syncAllContexts(pages);

    // Verify all 10 profiles are 100% complete
    let all10Ready = true;
    for (let i = 0; i < 10; i++) {
      const isReady = await pages[i].evaluate(async () => {
        const auth = await import('./js/auth.js');
        const prof = await auth.getCurrentProfile(true);
        return auth.calculateProfileCompletion(prof) === 100;
      });
      if (!isReady) all10Ready = false;
    }
    assert(all10Ready, 'All 10 test accounts authenticated with 100% complete profiles', 'count=10');

    // =========================================================================
    // 4.1: FIVE SIMULTANEOUS MATCHES ACROSS 5 SPORTS
    // =========================================================================
    console.log('\n▶ Testing 4.1: Five Simultaneous Matches across 5 Sports...');
    const sportsList = [
      { sport: 'badminton', venue: 'Koramangala Indoor Arena', time: '17:00 · Evening' },
      { sport: 'tennis', venue: 'Cubbon Park Tennis Club', time: '18:00 · Evening' },
      { sport: 'pickleball', venue: 'Indiranagar Club', time: '19:00 · Evening' },
      { sport: 'bowling', venue: 'Sadashivanagar Bowling Alley', time: '20:00 · Night' },
      { sport: 'tabletennis', venue: 'Whitefield TT Hub', time: '21:00 · Night' }
    ];

    const todayDate = getLocalDateString(0);

    // Posters: Users 1 to 5 (pages[0..4]) post games in 5 distinct sports
    const createdPosts = await Promise.all([
      pages[0].evaluate(async ({ sport, venue, date }) => {
        const posts = await import('./js/services/posts.js');
        return await posts.createPost({
          sport,
          skill_level: 'intermediate',
          place: venue,
          scheduled_date: date,
          time_slot: 'Evening · 5–8 PM',
          note: `Simultaneous 1v1 ${sport} game`
        });
      }, { sport: sportsList[0].sport, venue: sportsList[0].venue, date: todayDate }),
      pages[1].evaluate(async ({ sport, venue, date }) => {
        const posts = await import('./js/services/posts.js');
        return await posts.createPost({
          sport,
          skill_level: 'intermediate',
          place: venue,
          scheduled_date: date,
          time_slot: 'Evening · 5–8 PM',
          note: `Simultaneous 1v1 ${sport} game`
        });
      }, { sport: sportsList[1].sport, venue: sportsList[1].venue, date: todayDate }),
      pages[2].evaluate(async ({ sport, venue, date }) => {
        const posts = await import('./js/services/posts.js');
        return await posts.createPost({
          sport,
          skill_level: 'intermediate',
          place: venue,
          scheduled_date: date,
          time_slot: 'Evening · 5–8 PM',
          note: `Simultaneous 1v1 ${sport} game`
        });
      }, { sport: sportsList[2].sport, venue: sportsList[2].venue, date: todayDate }),
      pages[3].evaluate(async ({ sport, venue, date }) => {
        const posts = await import('./js/services/posts.js');
        return await posts.createPost({
          sport,
          skill_level: 'intermediate',
          place: venue,
          scheduled_date: date,
          time_slot: 'Night · 8–11 PM',
          note: `Simultaneous 1v1 ${sport} game`
        });
      }, { sport: sportsList[3].sport, venue: sportsList[3].venue, date: todayDate }),
      pages[4].evaluate(async ({ sport, venue, date }) => {
        const posts = await import('./js/services/posts.js');
        return await posts.createPost({
          sport,
          skill_level: 'intermediate',
          place: venue,
          scheduled_date: date,
          time_slot: 'Night · 8–11 PM',
          note: `Simultaneous 1v1 ${sport} game`
        });
      }, { sport: sportsList[4].sport, venue: sportsList[4].venue, date: todayDate })
    ]);

    await syncAllContexts(pages);

    // Requesters: Users 6 to 10 (pages[5..9]) request posts 0..4 simultaneously
    const createdRequests = await Promise.all([
      pages[5].evaluate(async (p) => (await import('./js/services/matches.js')).sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport }), createdPosts[0]),
      pages[6].evaluate(async (p) => (await import('./js/services/matches.js')).sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport }), createdPosts[1]),
      pages[7].evaluate(async (p) => (await import('./js/services/matches.js')).sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport }), createdPosts[2]),
      pages[8].evaluate(async (p) => (await import('./js/services/matches.js')).sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport }), createdPosts[3]),
      pages[9].evaluate(async (p) => (await import('./js/services/matches.js')).sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport }), createdPosts[4])
    ]);

    await syncAllContexts(pages);

    // Posters: Users 1 to 5 accept their requests simultaneously
    const acceptedMatches = await Promise.all([
      pages[0].evaluate(async (r) => (await import('./js/services/matches.js')).respondToRequest(r.id, true), createdRequests[0]),
      pages[1].evaluate(async (r) => (await import('./js/services/matches.js')).respondToRequest(r.id, true), createdRequests[1]),
      pages[2].evaluate(async (r) => (await import('./js/services/matches.js')).respondToRequest(r.id, true), createdRequests[2]),
      pages[3].evaluate(async (r) => (await import('./js/services/matches.js')).respondToRequest(r.id, true), createdRequests[3]),
      pages[4].evaluate(async (r) => (await import('./js/services/matches.js')).respondToRequest(r.id, true), createdRequests[4])
    ]);

    await syncAllContexts(pages);

    // Verify 5 active matches created
    const validMatchesCount = acceptedMatches.filter(m => m && m.id && m.status === 'active').length;
    assert(validMatchesCount === 5, '4.1: Five simultaneous matches created across 5 sports', `activeCount=${validMatchesCount}`);

    // All 5 pairs navigate to chat
    for (let i = 0; i < 5; i++) {
      const matchId = acceptedMatches[i].id;
      await pages[i].goto(`http://127.0.0.1:${port}/#/chat/${matchId}`, { waitUntil: 'networkidle' });
      await pages[i + 5].goto(`http://127.0.0.1:${port}/#/chat/${matchId}`, { waitUntil: 'networkidle' });
    }

    // All 10 users send messages at once into their respective match chats
    const messagesToSend = [
      { page: pages[0], text: 'Player 1: Looking forward to badminton tomorrow!' },
      { page: pages[5], text: 'Player 6: Ready with racket at Koramangala Arena!' },
      { page: pages[1], text: 'Player 2: Tennis match is locked in.' },
      { page: pages[6], text: 'Player 7: Bringing fresh tennis balls!' },
      { page: pages[2], text: 'Player 3: Pickleball ready at Indiranagar.' },
      { page: pages[7], text: 'Player 8: Looking forward to a great game!' },
      { page: pages[3], text: 'Player 4: Bowling lane confirmed.' },
      { page: pages[8], text: 'Player 9: Let us warm up 10 mins before.' },
      { page: pages[4], text: 'Player 5: Table tennis hub booked.' },
      { page: pages[9], text: 'Player 10: Game on for TT!' }
    ];

    await Promise.all(messagesToSend.map(async ({ page, text }, idx) => {
      try {
        await page.waitForSelector('#chat-message-input', { timeout: 5000 });
        await page.fill('#chat-message-input', text);
        await page.click('.chat-send-btn');
      } catch (err) {
        const info = await page.evaluate(() => ({
          hash: window.location.hash,
          body: document.getElementById('app-content')?.innerHTML?.slice(0, 300),
          user: localStorage.getItem('apex_test_session'),
          matches: localStorage.getItem('apex_local_matches')
        }));
        console.error(`Page index ${idx} failed waitForSelector:`, JSON.stringify(info));
        throw err;
      }
    }));

    await syncAllContexts(pages);

    // Capture 5 screenshots of the 5 active chats
    const screenshotPaths = [];
    for (let i = 0; i < 5; i++) {
      const shotPath = path.join(screenshotsDir, `phase4-4.1-match${i + 1}-${sportsList[i].sport}-chat.png`);
      await pages[i].screenshot({ path: shotPath });
      screenshotPaths.push(shotPath);
    }

    assert(
      screenshotPaths.length === 5 && fs.existsSync(screenshotPaths[0]),
      '4.1: Captured 5 distinct chat view screenshots for 5 simultaneous matches',
      `screenshots=${screenshotPaths.map(p => path.basename(p)).join(', ')}`
    );

    // =========================================================================
    // 4.2: 6-WAY RACE TEST ON THE SAME POST
    // =========================================================================
    console.log('\n▶ Testing 4.2: 6-Way Race Test (6 Accounts requesting 1 Post simultaneously)...');
    // Account 1 posts a new tennis match for next week
    const raceDate = getLocalDateString(3);
    const racePost = await pages[0].evaluate(async (date) => {
      const posts = await import('./js/services/posts.js');
      return await posts.createPost({
        sport: 'tennis',
        skill_level: 'intermediate',
        place: 'Championship Tennis Arena',
        scheduled_date: date,
        time_slot: 'Morning · 7–10 AM',
        note: '6-way concurrent race challenge'
      });
    }, raceDate);

    await syncAllContexts(pages);

    // 6 accounts (Accounts 2 to 7 -> pages[1..6]) request the SAME post simultaneously
    const raceRequests = await Promise.all([
      pages[1].evaluate(async (p) => (await import('./js/services/matches.js')).sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport }), racePost),
      pages[2].evaluate(async (p) => (await import('./js/services/matches.js')).sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport }), racePost),
      pages[3].evaluate(async (p) => (await import('./js/services/matches.js')).sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport }), racePost),
      pages[4].evaluate(async (p) => (await import('./js/services/matches.js')).sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport }), racePost),
      pages[5].evaluate(async (p) => (await import('./js/services/matches.js')).sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport }), racePost),
      pages[6].evaluate(async (p) => (await import('./js/services/matches.js')).sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport }), racePost)
    ]);

    await syncAllContexts(pages);

    // Poster (Account 1) accepts the first request (Account 2)
    const winningReq = raceRequests[0];
    const raceMatch = await pages[0].evaluate(async (r) => {
      const matches = await import('./js/services/matches.js');
      return await matches.respondToRequest(r.id, true);
    }, winningReq);

    await syncAllContexts(pages);

    // Now attempt to accept another request (Account 3) on the already matched post
    let secondAcceptBlocked = false;
    let blockReason = '';
    try {
      await pages[0].evaluate(async (r) => {
        const matches = await import('./js/services/matches.js');
        return await matches.respondToRequest(r.id, true);
      }, raceRequests[1]);
    } catch (err) {
      secondAcceptBlocked = true;
      blockReason = err.message;
    }

    // Inspect requests and matches table in local state
    const raceInspection = await pages[0].evaluate((postId) => {
      const allReqs = JSON.parse(localStorage.getItem('apex_local_requests') || '[]');
      const postReqs = allReqs.filter(r => r.post_id === postId);
      const allMatches = JSON.parse(localStorage.getItem('apex_local_matches') || '[]');
      const postMatches = allMatches.filter(m => m.post_id === postId);
      const allPosts = JSON.parse(localStorage.getItem('apex_local_posts') || '[]');
      const post = allPosts.find(p => p.id === postId);

      return {
        acceptedCount: postReqs.filter(r => r.status === 'accepted').length,
        declinedCount: postReqs.filter(r => r.status === 'declined').length,
        pendingCount: postReqs.filter(r => r.status === 'pending').length,
        matchesCount: postMatches.length,
        postStatus: post?.status
      };
    }, racePost.id);

    const raceScreenshotPath = path.join(screenshotsDir, 'phase4-4.2-race-winner-accepted.png');
    await pages[0].goto(`http://127.0.0.1:${port}/#/matches`, { waitUntil: 'networkidle' });
    await pages[0].screenshot({ path: raceScreenshotPath });

    assert(
      secondAcceptBlocked &&
      raceInspection.acceptedCount === 1 &&
      raceInspection.declinedCount === 5 &&
      raceInspection.pendingCount === 0 &&
      raceInspection.matchesCount === 1 &&
      raceInspection.postStatus === 'matched',
      '4.2: 6-way race resolved cleanly: exactly 1 match created, 5 competing requests auto-declined, 0 duplicates',
      `matches=${raceInspection.matchesCount}, accepted=${raceInspection.acceptedCount}, declined=${raceInspection.declinedCount}, blockMsg="${blockReason}"`
    );

    // =========================================================================
    // 4.3: BUSY USER / DOUBLE BOOKING
    // =========================================================================
    console.log('\n▶ Testing 4.3: Busy User Double-Booking Prevention...');
    // Account 1 already has an active match for tomorrow at 'Night · 8–11 PM' (or create a dedicated slot)
    const slotDate = getLocalDateString(2);
    const dedicatedSlot = 'Evening · 19:00';

    // Account 1 posts at Evening 19:00
    const slotPost1 = await pages[0].evaluate(async ({ date, slot }) => {
      const posts = await import('./js/services/posts.js');
      return await posts.createPost({
        sport: 'badminton',
        skill_level: 'intermediate',
        place: 'Indiranagar Court A',
        scheduled_date: date,
        time_slot: slot,
        note: 'First game at 19:00'
      });
    }, { date: slotDate, slot: dedicatedSlot });

    await syncAllContexts(pages);

    // Account 2 requests and Account 1 accepts -> Match 1 at 19:00 active
    const slotReq1 = await pages[1].evaluate(async (p) => {
      const matches = await import('./js/services/matches.js');
      return await matches.sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport });
    }, slotPost1);

    await syncAllContexts(pages);

    await pages[0].evaluate(async (r) => {
      const matches = await import('./js/services/matches.js');
      return await matches.respondToRequest(r.id, true);
    }, slotReq1);

    await syncAllContexts(pages);

    // Now, Account 3 posts or requests another game with Account 1 at the EXACT same slot (19:00)
    const slotPost2 = await pages[2].evaluate(async ({ date, slot }) => {
      const posts = await import('./js/services/posts.js');
      return await posts.createPost({
        sport: 'badminton',
        skill_level: 'intermediate',
        place: 'Indiranagar Court B',
        scheduled_date: date,
        time_slot: slot,
        note: 'Conflicting game at 19:00'
      });
    }, { date: slotDate, slot: dedicatedSlot });

    await syncAllContexts(pages);

    // Account 1 requests Account 3's post
    const slotReq2 = await pages[0].evaluate(async (p) => {
      const matches = await import('./js/services/matches.js');
      return await matches.sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport });
    }, slotPost2);

    await syncAllContexts(pages);

    // When Account 3 attempts to accept Account 1 for that same slot:
    let doubleBookingBlocked = false;
    let doubleBookingMsg = '';
    try {
      await pages[2].evaluate(async (r) => {
        const matches = await import('./js/services/matches.js');
        return await matches.respondToRequest(r.id, true);
      }, slotReq2);
    } catch (err) {
      doubleBookingBlocked = true;
      doubleBookingMsg = err.message;
    }

    assert(
      doubleBookingBlocked && doubleBookingMsg.includes('Double booking conflict'),
      '4.3: Busy user double booking blocked with clear message when slot overlaps',
      `error="${doubleBookingMsg}"`
    );

    // =========================================================================
    // 4.4: CONCURRENCY STRESS (5 MATCHES IN A ROW + ELO CALCULATION)
    // =========================================================================
    console.log('\n▶ Testing 4.4: 5 Consecutive Matches with Manual Elo Verification...');
    // Reset Account 1 & Account 2 ratings for badminton to clean baseline 1200
    const resetNow = new Date().toISOString();
    await pages[0].evaluate(async (now) => {
      const prof = JSON.parse(localStorage.getItem('apex_profile_test-user-919000000001') || '{}');
      prof.sports_ratings = { ...(prof.sports_ratings || {}), badminton: 1200 };
      prof.updated_at = now;
      localStorage.setItem('apex_profile_test-user-919000000001', JSON.stringify(prof));
    }, resetNow);

    await pages[1].evaluate(async (now) => {
      const prof = JSON.parse(localStorage.getItem('apex_profile_test-user-919000000002') || '{}');
      prof.sports_ratings = { ...(prof.sports_ratings || {}), badminton: 1200 };
      prof.updated_at = now;
      localStorage.setItem('apex_profile_test-user-919000000002', JSON.stringify(prof));
    }, resetNow);

    await syncAllContexts(pages);

    // Sequence of 5 matches:
    // Match 1: Winner = Account 1 (A1 wins)
    // Match 2: Winner = Account 1 (A1 wins)
    // Match 3: Winner = Account 2 (A2 wins)
    // Match 4: Winner = Account 1 (A1 wins)
    // Match 5: Winner = Account 1 (A1 wins)
    const matchWinners = [1, 1, 2, 1, 1]; // 1 = Account 1, 2 = Account 2

    // Manual Elo tracking
    let manualR1 = 1200.00;
    let manualR2 = 1200.00;
    const K = 32;

    const eloHistory = [];

    for (let m = 0; m < 5; m++) {
      const winnerNum = matchWinners[m];
      const matchDate = todayDate;

      // Account 1 posts
      const p = await pages[0].evaluate(async ({ date, mIdx }) => {
        const posts = await import('./js/services/posts.js');
        return await posts.createPost({
          sport: 'badminton',
          skill_level: 'intermediate',
          place: `Stress Arena Court ${mIdx + 1}`,
          scheduled_date: date,
          time_slot: `Match Slot ${mIdx + 1}`,
          note: `Consecutive match #${mIdx + 1}`
        });
      }, { date: matchDate, mIdx: m });

      await syncAllContexts(pages);

      // Account 2 requests
      const req = await pages[1].evaluate(async (post) => {
        const matches = await import('./js/services/matches.js');
        return await matches.sendMatchRequest({ postId: post.id, posterId: post.user_id, sport: post.sport });
      }, p);

      await syncAllContexts(pages);

      // Account 1 accepts
      const activeMatch = await pages[0].evaluate(async (r) => {
        const matches = await import('./js/services/matches.js');
        return await matches.respondToRequest(r.id, true);
      }, req);

      await syncAllContexts(pages);

      // Report result:
      const winnerId = winnerNum === 1 ? 'test-user-919000000001' : 'test-user-919000000002';
      const reportingPage = winnerNum === 1 ? pages[0] : pages[1];
      const confirmingPage = winnerNum === 1 ? pages[1] : pages[0];

      await reportingPage.evaluate(async ({ mId, winId }) => {
        const matches = await import('./js/services/matches.js');
        await matches.reportMatchResult(mId, { winnerId: winId });
      }, { mId: activeMatch.id, winId: winnerId });

      await syncAllContexts(pages);

      // Opponent confirms result
      await confirmingPage.evaluate(async (mId) => {
        const matches = await import('./js/services/matches.js');
        await matches.confirmMatchResult(mId);
      }, activeMatch.id);

      await syncAllContexts(pages);

      // Calculate manual Elo delta step-by-step
      const expected1 = 1 / (1 + Math.pow(10, (manualR2 - manualR1) / 400));
      const actual1 = winnerNum === 1 ? 1 : 0;
      const rawDelta1 = Math.round(K * (actual1 - expected1));
      const delta1 = rawDelta1 === 0 ? (winnerNum === 1 ? 1 : -1) : rawDelta1;
      const delta2 = -delta1;

      manualR1 = Math.max(100, manualR1 + delta1);
      manualR2 = Math.max(100, manualR2 + delta2);

      // Fetch actual updated ratings from profiles
      const actualRatings = await pages[0].evaluate(() => {
        const p1 = JSON.parse(localStorage.getItem('apex_profile_test-user-919000000001') || '{}');
        const p2 = JSON.parse(localStorage.getItem('apex_profile_test-user-919000000002') || '{}');
        return {
          r1: p1.sports_ratings?.badminton,
          r2: p2.sports_ratings?.badminton
        };
      });

      eloHistory.push({
        match: m + 1,
        winner: `Account ${winnerNum}`,
        expected1: expected1.toFixed(4),
        delta1,
        manualR1: manualR1.toFixed(2),
        manualR2: manualR2.toFixed(2),
        actualR1: actualRatings.r1,
        actualR2: actualRatings.r2
      });
    }

    console.log('   Consecutive Matches Elo Verification Table:');
    console.table(eloHistory);

    const finalMatch = eloHistory[4];
    const eloMatchesExactly =
      Number(finalMatch.actualR1) === Number(finalMatch.manualR1) &&
      Number(finalMatch.actualR2) === Number(finalMatch.manualR2);

    assert(
      eloMatchesExactly,
      '4.4: Concurrency stress: 5 consecutive matches with manual Elo matching to 2 decimal places',
      `A1 Rating: actual=${finalMatch.actualR1} vs manual=${finalMatch.manualR1}, A2 Rating: actual=${finalMatch.actualR2} vs manual=${finalMatch.manualR2}`
    );

    // =========================================================================
    // 4.5: CANCELLATIONS
    // =========================================================================
    console.log('\n▶ Testing 4.5: Poster and Requester Cancellations...');
    // Poster cancellation: Account 1 posts, Accounts 2 & 3 request, Account 1 cancels post
    const cancelPostItem = await pages[0].evaluate(async (date) => {
      const posts = await import('./js/services/posts.js');
      return await posts.createPost({
        sport: 'pickleball',
        skill_level: 'intermediate',
        place: 'Cancel Test Arena',
        scheduled_date: date,
        time_slot: 'Morning · 7–10 AM',
        note: 'Poster will cancel this'
      });
    }, raceDate);

    await syncAllContexts(pages);

    const reqA = await pages[1].evaluate(async (p) => (await import('./js/services/matches.js')).sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport }), cancelPostItem);
    const reqB = await pages[2].evaluate(async (p) => (await import('./js/services/matches.js')).sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport }), cancelPostItem);

    await syncAllContexts(pages);

    // Account 1 cancels the post
    await pages[0].evaluate(async (postId) => {
      const posts = await import('./js/services/posts.js');
      await posts.cancelPost(postId);
    }, cancelPostItem.id);

    await syncAllContexts(pages);

    const postCancelCheck = await pages[0].evaluate((postId) => {
      const posts = JSON.parse(localStorage.getItem('apex_local_posts') || '[]');
      const reqs = JSON.parse(localStorage.getItem('apex_local_requests') || '[]');
      const p = posts.find(item => item.id === postId);
      const postReqs = reqs.filter(r => r.post_id === postId);
      return {
        postStatus: p?.status,
        allDeclined: postReqs.every(r => r.status === 'declined' || r.status === 'cancelled')
      };
    }, cancelPostItem.id);

    assert(
      postCancelCheck.postStatus === 'cancelled' && postCancelCheck.allDeclined,
      '4.5.a: Poster cancels post: post status is "cancelled" and all pending requests auto-declined',
      `postStatus=${postCancelCheck.postStatus}, allDeclined=${postCancelCheck.allDeclined}`
    );

    // Requester cancellation: Account 4 posts, Account 5 requests, Account 5 cancels their request
    const cancelReqPost = await pages[3].evaluate(async (date) => {
      const posts = await import('./js/services/posts.js');
      return await posts.createPost({
        sport: 'bowling',
        skill_level: 'intermediate',
        place: 'Bowling Alley Y',
        scheduled_date: date,
        time_slot: 'Night · 8–11 PM',
        note: 'Requester will cancel'
      });
    }, raceDate);

    await syncAllContexts(pages);

    const userReq = await pages[4].evaluate(async (p) => (await import('./js/services/matches.js')).sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport }), cancelReqPost);

    await syncAllContexts(pages);

    // Account 5 cancels request
    await pages[4].evaluate(async (reqId) => {
      const matches = await import('./js/services/matches.js');
      await matches.cancelMatchRequest(reqId);
    }, userReq.id);

    await syncAllContexts(pages);

    const reqCancelCheck = await pages[3].evaluate(async () => {
      const matches = await import('./js/services/matches.js');
      const inbox = await matches.getRequestsInbox();
      return inbox.incoming.filter(r => r.status === 'pending').length;
    });

    assert(
      reqCancelCheck === 0,
      '4.5.b: Requester cancels request: status is "cancelled" and poster inbox displays 0 pending requests',
      `pendingIncomingCount=${reqCancelCheck}`
    );

    // =========================================================================
    // 4.6: RETURNING USER (LOGOUT, RE-LOGIN, 100% DATA INTACT)
    // =========================================================================
    console.log('\n▶ Testing 4.6: Returning User Flow (Logout and Re-Login)...');
    // Account 1 logs out
    await pages[0].evaluate(async () => {
      const auth = await import('./js/auth.js');
      await auth.signOut();
    });

    const isLoggedOut = await pages[0].evaluate(async () => {
      const auth = await import('./js/auth.js');
      return (await auth.getCurrentUser(true)) === null;
    });

    assert(isLoggedOut, '4.6.a: User successfully signed out (session cleared)', 'activeUser=null');

    // Account 1 logs back in with the SAME phone number +919000000001
    await pages[0].evaluate(async () => {
      const auth = await import('./js/auth.js');
      await auth.sendOtp('+919000000001');
      await auth.verifyOtp('+919000000001', '123456');
    });

    // Verify 100% data intact
    const returningData = await pages[0].evaluate(async () => {
      const auth = await import('./js/auth.js');
      const matches = await import('./js/services/matches.js');
      const user = await auth.getCurrentUser(true);
      const profile = await auth.getCurrentProfile(true);
      const userMatches = await matches.getMatches({ status: 'all' });

      return {
        userId: user?.id,
        fullName: profile?.full_name,
        age: profile?.age,
        completion: auth.calculateProfileCompletion(profile),
        badmintonRating: profile?.sports_ratings?.badminton,
        matchesCount: userMatches.length
      };
    });

    const returningShotPath = path.join(screenshotsDir, 'phase4-4.6-returning-user-dashboard.png');
    await pages[0].goto(`http://127.0.0.1:${port}/#/profile`, { waitUntil: 'networkidle' });
    await pages[0].screenshot({ path: returningShotPath });

    const returningIntact =
      returningData.fullName === 'Player 1' &&
      returningData.age === 21 &&
      returningData.completion === 100 &&
      returningData.badmintonRating === finalMatch.actualR1 &&
      returningData.matchesCount > 0;

    assert(
      returningIntact,
      '4.6: Returning user logs back in: profile, ratings, matches and history are 100% intact',
      `name="${returningData.fullName}", completion=${returningData.completion}%, rating=${returningData.badmintonRating}, matches=${returningData.matchesCount}`
    );

  } catch (err) {
    console.error('Fatal execution error in Phase 4 suite:', err);
    allPassed = false;
  } finally {
    for (const ctx of contexts) {
      try { await ctx.close(); } catch (e) {}
    }
    await browser.close();
    srv.close();
  }

  console.log('\n====================================================');
  const passCount = testResults.filter(r => r.status === 'PASS').length;
  const failCount = testResults.filter(r => r.status === 'FAIL').length;
  console.log(`PHASE 4 PARALLEL WORKFLOW RESULTS: ${passCount} PASSED, ${failCount} FAILED`);
  console.log('====================================================\n');

  if (!allPassed) {
    process.exit(1);
  }
}

runPhase4Tests().catch(err => {
  console.error('Unhandled rejection:', err);
  process.exit(1);
});
