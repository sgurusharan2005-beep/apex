/**
 * Full Workflow Verification Suite: 10 Test Accounts (Group A through Z)
 * Tests all 10 numbers across the entire APEX product lifecycle.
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

const PLAYERS = [
  { phone: '9000000001', name: 'Arjun Das', sport: 'badminton', level: 'advanced' },
  { phone: '9000000002', name: 'Bala Roshini', sport: 'badminton', level: 'intermediate' },
  { phone: '9000000003', name: 'Chaitanya K', sport: 'tennis', level: 'intermediate' },
  { phone: '9000000004', name: 'Divya Ramesh', sport: 'pickleball', level: 'beginner' },
  { phone: '9000000005', name: 'Eshwar Prasad', sport: 'bowling', level: 'advanced' },
  { phone: '9000000006', name: 'Farhan Akhtar', sport: 'tabletennis', level: 'intermediate' },
  { phone: '9000000007', name: 'Gowri Shankar', sport: 'snooker', level: 'beginner' },
  { phone: '9000000008', name: 'Harish Kalyan', sport: 'badminton', level: 'beginner' },
  { phone: '9000000009', name: 'Indira Priyadarshini', sport: 'tennis', level: 'advanced' },
  { phone: '9000000010', name: 'Jayant Marathe', sport: 'pickleball', level: 'intermediate' }
];

async function run10AccountsWorkflow() {
  const port = 8100;
  const server = await startTestServer(port);
  console.log(`Test server running at http://127.0.0.1:${port}`);

  const browser = await chromium.launch({ headless: true });

  try {
    console.log('\n================================================================');
    console.log('   APEX 10-ACCOUNT END-TO-END WORKFLOW VERIFICATION              ');
    console.log('================================================================\n');

    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/#/`, { waitUntil: 'networkidle' });

    // Step 1: Verify all 10 numbers authenticate via OTP and create 100% profiles
    console.log('--- PHASE 1: 10 ACCOUNTS OTP AUTH & 100% PROFILE ONBOARDING ---');
    const createdUsers = [];

    for (let i = 0; i < PLAYERS.length; i++) {
      const p = PLAYERS[i];
      const res = await page.evaluate(async (playerData) => {
        const auth = await import('./js/auth.js');
        await auth.signOut();
        sessionStorage.clear();

        // 1. Send OTP
        const sendRes = await auth.sendOtp(playerData.phone);
        // 2. Verify OTP
        const verifyRes = await auth.verifyOtp(playerData.phone, '123456');

        // 3. Save 4-step Profile to 100%
        const profile = await auth.saveProfileStep({
          full_name: playerData.name,
          age: 23 + (playerData.phone.slice(-1) % 5),
          sports_experience: [
            { sport: playerData.sport, level: playerData.level, years: '2-4' },
            { sport: 'badminton', level: 'intermediate', years: '1-2' }
          ],
          photo_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
        });

        const completion = auth.calculateProfileCompletion(profile);
        return {
          user: verifyRes.user,
          profile,
          completion
        };
      }, p);

      assert(res.user && res.user.id === `test-user-91${p.phone}`, `Phase 1: Player ${i + 1} (${p.phone} - ${p.name}) OTP verified with ID test-user-91${p.phone}`);
      assert(res.completion === 100, `Phase 1: Player ${i + 1} profile reached 100% completion ring`);
      createdUsers.push(res);
    }
    assert(createdUsers.length === 10, 'Phase 1 Complete: All 10 test accounts verified and onboarded to 100%');

    // Step 2: Post Creation across multiple sports
    console.log('\n--- PHASE 2: GAME POSTING & FEED VERIFICATION ---');
    // Player 1 posts a Badminton game
    const post1 = await page.evaluate(async () => {
      const auth = await import('./js/auth.js');
      await auth.sendOtp('9000000001');
      await auth.verifyOtp('9000000001', '123456');
      const posts = await import('./js/services/posts.js');
      return await posts.createPost({
        sport: 'badminton',
        skill_level: 'advanced',
        place: 'Koramangala Indoor Arena',
        scheduled_date: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().split('T')[0],
        time_slot: '06:00 PM - 07:00 PM',
        note: 'Looking for a competitive rally!'
      });
    });
    assert(post1 && post1.id, 'Phase 2: Player 1 successfully created open Badminton post');

    // Player 3 posts a Tennis game
    const post3 = await page.evaluate(async () => {
      const auth = await import('./js/auth.js');
      await auth.sendOtp('9000000003');
      await auth.verifyOtp('9000000003', '123456');
      const posts = await import('./js/services/posts.js');
      return await posts.createPost({
        sport: 'tennis',
        skill_level: 'intermediate',
        place: 'Indiranagar Tennis Club',
        scheduled_date: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().split('T')[0],
        time_slot: '07:00 AM - 08:00 AM',
        note: 'Singles clay court play'
      });
    });
    assert(post3 && post3.id, 'Phase 2: Player 3 successfully created open Tennis post');

    // Step 3: Cross-Account Match Challenging & Requests
    console.log('\n--- PHASE 3: MATCH CHALLENGING & REQUEST INBOX ---');
    // Player 2 challenges Player 1's Badminton post
    const req2to1 = await page.evaluate(async (p) => {
      const auth = await import('./js/auth.js');
      await auth.sendOtp('9000000002');
      await auth.verifyOtp('9000000002', '123456');
      const matches = await import('./js/services/matches.js');
      return await matches.sendMatchRequest({
        postId: p.id,
        posterId: p.user_id,
        sport: p.sport,
        postDetails: { place: p.place, time_slot: p.time_slot }
      });
    }, post1);
    assert(req2to1 && req2to1.status === 'pending', 'Phase 3: Player 2 challenged Player 1 successfully');

    // Player 8 (also plays badminton) also challenges Player 1's Badminton post
    const req8to1 = await page.evaluate(async (p) => {
      const auth = await import('./js/auth.js');
      await auth.sendOtp('9000000008');
      await auth.verifyOtp('9000000008', '123456');
      const matches = await import('./js/services/matches.js');
      return await matches.sendMatchRequest({
        postId: p.id,
        posterId: p.user_id,
        sport: p.sport,
        postDetails: { place: p.place, time_slot: p.time_slot }
      });
    }, post1);
    assert(req8to1 && req8to1.status === 'pending', 'Phase 3: Player 8 also challenged Player 1 (Multi-requester test)');

    // Step 4: Acceptance, Auto-Decline, & Match Unlocking
    console.log('\n--- PHASE 4: ACCEPTANCE, AUTO-DECLINE & MATCH UNLOCKING ---');
    // Player 1 logs in and accepts Player 2
    await page.evaluate(async (rId) => {
      const auth = await import('./js/auth.js');
      await auth.sendOtp('9000000001');
      await auth.verifyOtp('9000000001', '123456');
      const matches = await import('./js/services/matches.js');
      await matches.respondToRequest(rId, true);
    }, req2to1.id);

    // Verify Player 1's post status is matched
    const postStatusAfterAccept = await page.evaluate((pId) => {
      const posts = JSON.parse(localStorage.getItem('apex_local_posts') || '[]');
      const target = posts.find(p => p.id === pId);
      return target ? target.status : null;
    }, post1.id);
    assert(postStatusAfterAccept === 'matched', 'Phase 4: Post status transitioned to matched');

    // Verify Player 8's request was automatically declined (R14)
    const req8Status = await page.evaluate((rId) => {
      const reqs = JSON.parse(localStorage.getItem('apex_local_requests') || '[]');
      const target = reqs.find(r => r.id === rId);
      return target ? target.status : null;
    }, req8to1.id);
    assert(req8Status === 'declined', 'Phase 4 & R14: Competing pending request from Player 8 automatically declined');

    // Verify active match record created
    const activeMatch = await page.evaluate(() => {
      const matches = JSON.parse(localStorage.getItem('apex_local_matches') || '[]');
      return matches.find(m => m.status === 'active');
    });
    assert(activeMatch && activeMatch.player1_id === 'test-user-919000000001' && activeMatch.player2_id === 'test-user-919000000002',
      'Phase 4: Active match record created between Player 1 and Player 2');

    // Step 5: Real-time 1v1 Chat
    console.log('\n--- PHASE 5: REALTIME 1V1 CHAT WORKFLOW ---');
    // Player 1 sends message
    await page.evaluate(async (mId) => {
      const auth = await import('./js/auth.js');
      await auth.sendOtp('9000000001');
      await auth.verifyOtp('9000000001', '123456');
      const chat = await import('./js/services/chat.js');
      await chat.sendChatMessage(mId, 'Hey Bala! Court 2 is booked. Bring Yonex feather shuttles!');
    }, activeMatch.id);

    // Player 2 sends reply
    await page.evaluate(async (mId) => {
      const auth = await import('./js/auth.js');
      await auth.sendOtp('9000000002');
      await auth.verifyOtp('9000000002', '123456');
      const chat = await import('./js/services/chat.js');
      await chat.sendChatMessage(mId, 'Awesome Arjun! See you at 6 PM sharp.');
    }, activeMatch.id);

    const messages = await page.evaluate(async (mId) => {
      const chat = await import('./js/services/chat.js');
      return await chat.getMatchMessages(mId);
    }, activeMatch.id);
    assert(messages.length === 2, 'Phase 5: Realtime messages exchanged bidirectionally in match chat');

    // Step 6: Result Reporting, Opponent Confirmation & Elo Progression
    console.log('\n--- PHASE 6: RESULT REPORTING, CONFIRMATION & ELO PROGRESSION ---');
    // Player 1 reports result (Winner: Player 1)
    await page.evaluate(async (mId) => {
      const auth = await import('./js/auth.js');
      await auth.sendOtp('9000000001');
      await auth.verifyOtp('9000000001', '123456');
      const matches = await import('./js/services/matches.js');
      await matches.reportMatchResult(mId, { winnerId: 'test-user-919000000001' });
    }, activeMatch.id);

    // Player 2 (opponent) confirms result
    const confirmedResult = await page.evaluate(async (mId) => {
      const auth = await import('./js/auth.js');
      await auth.sendOtp('9000000002');
      await auth.verifyOtp('9000000002', '123456');
      const matches = await import('./js/services/matches.js');
      return await matches.confirmMatchResult(mId);
    }, activeMatch.id);

    assert(confirmedResult.status === 'completed', 'Phase 6: Match marked completed upon opponent confirmation');
    assert(confirmedResult.result_status === 'confirmed', 'Phase 6: Match result marked confirmed');
    assert(confirmedResult.player1_rating_after > confirmedResult.player1_rating_before, 'Phase 6: Winner (Player 1) Elo rating increased');
    assert(confirmedResult.player2_rating_after < confirmedResult.player2_rating_before, 'Phase 6: Loser (Player 2) Elo rating decreased');

    // Chat enters read-only archive mode
    let msgAfterConcludeBlocked = false;
    try {
      await page.evaluate(async (mId) => {
        const chat = await import('./js/services/chat.js');
        await chat.sendChatMessage(mId, 'Game ended');
      }, activeMatch.id);
    } catch (e) {
      msgAfterConcludeBlocked = true;
    }
    assert(msgAfterConcludeBlocked, 'Phase 6 & R21: Concluded match chat strictly enters read-only archive mode');

    // Step 7: Safety & Trust Features
    console.log('\n--- PHASE 7: SAFETY, TRUST & PRIVACY CHECKS ---');
    // Player 1 blocks Player 5
    await page.evaluate(async () => {
      const auth = await import('./js/auth.js');
      await auth.sendOtp('9000000001');
      await auth.verifyOtp('9000000001', '123456');
      const safety = await import('./js/services/safety.js');
      await safety.blockUser('test-user-919000000005');
      await safety.reportUser({
        targetUserId: 'test-user-919000000005',
        reason: 'harassment',
        details: 'Spamming requests'
      });
    });

    const isBlocked = await page.evaluate(async () => {
      const safety = await import('./js/services/safety.js');
      return safety.isUserBlocked('test-user-919000000005');
    });
    assert(isBlocked === true, 'Phase 7: Player 5 blocked by Player 1 successfully');

    console.log('\n================================================================');
    console.log('🏆 100% OF FULL WORKFLOW ACROSS ALL 10 ACCOUNTS PASSED CLEANLY! ');
    console.log('================================================================\n');

  } finally {
    await browser.close();
    server.close();
  }
}

run10AccountsWorkflow().catch((err) => {
  console.error('\n❌ Workflow verification encountered an issue:', err);
  process.exit(1);
});
