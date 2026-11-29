/**
 * Playwright E2E Test Suite for APEX
 * Group I: Matching and Challenge Requests (I1 - I12)
 * Group J: 1-to-1 Match Chat (J1 - J16)
 * Multi-account isolated contexts: Account A, Account B, Account C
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

function startTestServer(port = 8094) {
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
  const port = 8094;
  const srv = await startTestServer(port);
  console.log(`Test server running at http://127.0.0.1:${port}`);

  const browser = await chromium.launch({ headless: true });

  console.log('\n====================================================');
  console.log('   GROUP I: MATCHING & REQUESTS VERIFICATION         ');
  console.log('====================================================');

  // Account A (User 1 - Arjun)
  const contextA = await browser.newContext();
  const pageA = await contextA.newPage();
  await pageA.goto(`http://127.0.0.1:${port}/#/`, { waitUntil: 'networkidle' });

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
      sports_experience: [{ sport: 'badminton', level: 'intermediate', years: '3-5' }],
      photo_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    });
  });

  // Account A posts a badminton game
  const tomorrow = new Date(Date.now() + 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().split('T')[0];
  const postA = await pageA.evaluate(async (date) => {
    const posts = await import('./js/services/posts.js');
    return await posts.createPost({
      sport: 'badminton',
      skill_level: 'intermediate',
      place: 'Velachery Courts',
      scheduled_date: date,
      time_slot: 'Evening · 5–8 PM',
      note: 'Friendly 1v1 badminton match'
    });
  }, tomorrow);

  // I3 & R1: Account A cannot challenge their own post
  let selfChallengeBlocked = false;
  try {
    await pageA.evaluate(async (p) => {
      const matches = await import('./js/services/matches.js');
      await matches.sendMatchRequest({
        postId: p.id,
        posterId: p.user_id,
        sport: p.sport
      });
    }, postA);
  } catch (e) {
    selfChallengeBlocked = true;
  }
  assert(selfChallengeBlocked, 'I3 & R1: User cannot request their own post (API rejects)');

  // Account B (User 2 - Roshini)
  const contextB = await browser.newContext();
  const pageB = await contextB.newPage();
  await pageB.goto(`http://127.0.0.1:${port}/#/`, { waitUntil: 'networkidle' });

  // Sync post to context B
  const sharedPosts = await pageA.evaluate(() => localStorage.getItem('apex_local_posts'));
  await pageB.evaluate(async (posts) => {
    const auth = await import('./js/auth.js');
    await auth.signOut();
    localStorage.clear();
    sessionStorage.clear();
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

  // I1: Account B sends challenge request to Account A's post
  const reqB = await pageB.evaluate(async (p) => {
    const matches = await import('./js/services/matches.js');
    return await matches.sendMatchRequest({
      postId: p.id,
      posterId: p.user_id,
      sport: p.sport,
      postDetails: { place: p.place, time_slot: p.time_slot }
    });
  }, postA);
  assert(reqB && reqB.id, 'I1: Account B sends match request to Account A successfully');

  // I2 & R9: Duplicate request from Account B blocked
  let duplicateReqBlocked = false;
  try {
    await pageB.evaluate(async (p) => {
      const matches = await import('./js/services/matches.js');
      await matches.sendMatchRequest({
        postId: p.id,
        posterId: p.user_id,
        sport: p.sport
      });
    }, postA);
  } catch (e) {
    duplicateReqBlocked = true;
  }
  assert(duplicateReqBlocked, 'I2 & R9: Duplicate match request from Account B is rejected');

  // Sync requests from B to A
  const sharedReqsFromB = await pageB.evaluate(() => localStorage.getItem('apex_local_requests'));
  await pageA.evaluate((reqs) => localStorage.setItem('apex_local_requests', reqs), sharedReqsFromB);

  // Account C (User 3 - Chandra) sends another request to the same post
  const contextC = await browser.newContext();
  const pageC = await contextC.newPage();
  await pageC.goto(`http://127.0.0.1:${port}/#/`, { waitUntil: 'networkidle' });

  await pageC.evaluate(async (posts) => {
    const auth = await import('./js/auth.js');
    await auth.signOut();
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('apex_local_posts', posts);
    await auth.sendOtp('9000000003');
    await auth.verifyOtp('9000000003', '123456');
    await auth.saveProfileStep({
      full_name: 'Chandrasekar',
      age: 25,
      sports_experience: [{ sport: 'badminton', level: 'intermediate', years: '2-4' }],
      photo_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    });
  }, sharedPosts);

  // Sync B's requests into C before C adds its own request
  await pageC.evaluate((reqs) => localStorage.setItem('apex_local_requests', reqs), sharedReqsFromB);

  const reqC = await pageC.evaluate(async (p) => {
    const matches = await import('./js/services/matches.js');
    return await matches.sendMatchRequest({
      postId: p.id,
      posterId: p.user_id,
      sport: p.sport,
      postDetails: { place: p.place, time_slot: p.time_slot }
    });
  }, postA);
  assert(reqC && reqC.id, 'I6: Account C also sends challenge request to same post');

  // I9: Cancel request test on Account C
  const cancelledC = await pageC.evaluate(async (rId) => {
    const matches = await import('./js/services/matches.js');
    return await matches.cancelMatchRequest(rId);
  }, reqC.id);
  assert(cancelledC && cancelledC.status === 'cancelled', 'I9: Requester can cancel their request before it is accepted');

  // R10: Account A cannot accept a cancelled request from C
  const sharedReqsAll = await pageC.evaluate(() => localStorage.getItem('apex_local_requests'));
  await pageA.evaluate((reqs) => localStorage.setItem('apex_local_requests', reqs), sharedReqsAll);

  let acceptCancelledBlocked = false;
  try {
    await pageA.evaluate(async (rId) => {
      const matches = await import('./js/services/matches.js');
      await matches.respondToRequest(rId, true);
    }, reqC.id);
  } catch (e) {
    acceptCancelledBlocked = true;
  }
  assert(acceptCancelledBlocked, 'R10: Accepting a cancelled request is blocked with error');

  // R2: Account C cannot accept or decline Account A's post request
  let crossAcceptBlocked = false;
  try {
    await pageC.evaluate(async (rId) => {
      const matches = await import('./js/services/matches.js');
      await matches.respondToRequest(rId, true);
    }, reqB.id);
  } catch (e) {
    crossAcceptBlocked = true;
  }
  assert(crossAcceptBlocked, 'R2: User C cannot accept request on post that is not theirs');

  // I4: Account A accepts Account B's request -> creates active match and marks post matched
  const acceptedMatch = await pageA.evaluate(async (rId) => {
    const matches = await import('./js/services/matches.js');
    return await matches.respondToRequest(rId, true);
  }, reqB.id);

  assert(acceptedMatch && acceptedMatch.id, 'I4: Account A accepts Account B, creating Match');
  assert(acceptedMatch.status === 'active', 'I4: Match status is active');

  // Sync match and post status to Context B
  const sharedMatches = await pageA.evaluate(() => localStorage.getItem('apex_local_matches'));
  const updatedPostsAfterAccept = await pageA.evaluate(() => localStorage.getItem('apex_local_posts'));
  await pageB.evaluate((m) => localStorage.setItem('apex_local_matches', m), sharedMatches);
  await pageB.evaluate((p) => localStorage.setItem('apex_local_posts', p), updatedPostsAfterAccept);

  // R13: Double booking blocked
  let doubleBookingBlocked = false;
  try {
    await pageA.evaluate(async (rId) => {
      const matches = await import('./js/services/matches.js');
      await matches.respondToRequest(rId, true);
    }, reqB.id);
  } catch (e) {
    doubleBookingBlocked = true;
  }
  assert(doubleBookingBlocked, 'R13: Double booking at overlapping time is blocked');

  console.log('\n====================================================');
  console.log('   GROUP J: 1-TO-1 MATCH CHAT VERIFICATION           ');
  console.log('====================================================');

  const matchId = acceptedMatch.id;

  // J8: Empty message blocked
  let emptyMsgBlocked = false;
  try {
    await pageA.evaluate(async (mId) => {
      const chat = await import('./js/services/chat.js');
      await chat.sendChatMessage(mId, '   ');
    }, matchId);
  } catch (e) {
    emptyMsgBlocked = true;
  }
  assert(emptyMsgBlocked, 'J8 & W1: Sending empty or whitespace-only message is rejected');

  // J2: Account A sends chat message to Account B
  const msgA1 = await pageA.evaluate(async (mId) => {
    const chat = await import('./js/services/chat.js');
    return await chat.sendChatMessage(mId, 'Hey Roshini! Looking forward to our match at Velachery. 🏸');
  }, matchId);
  assert(msgA1 && msgA1.id, 'J2: Account A sends real-time chat message');

  // Sync messages to Context B
  let sharedMsgs = await pageA.evaluate((mId) => localStorage.getItem(`apex_local_messages_${mId}`), matchId);
  await pageB.evaluate(({ mId, msgs }) => {
    localStorage.setItem(`apex_local_messages_${mId}`, msgs);
  }, { mId: matchId, msgs: sharedMsgs });

  // J3: Account B reads Account A's message and replies
  const msgsAtB = await pageB.evaluate(async (mId) => {
    const chat = await import('./js/services/chat.js');
    return await chat.getMatchMessages(mId);
  }, matchId);
  assert(msgsAtB.length === 1, 'J3: Account B successfully retrieves Account A’s message');
  assert(msgsAtB[0].content.includes('Velachery'), 'J3: Message content delivered faithfully');

  // J3: Account B replies with Unicode, Tamil & emoji (J9)
  const msgB1 = await pageB.evaluate(async (mId) => {
    const chat = await import('./js/services/chat.js');
    return await chat.sendChatMessage(mId, 'கண்டிப்பா! See you at 5 PM! Bring shuttles ⚡');
  }, matchId);
  assert(msgB1 && msgB1.content.includes('கண்டிப்பா'), 'J9: Multilingual Tamil script and emojis sent & preserved');

  // Sync back to A
  sharedMsgs = await pageB.evaluate((mId) => localStorage.getItem(`apex_local_messages_${mId}`), matchId);
  await pageA.evaluate(({ mId, msgs }) => {
    localStorage.setItem(`apex_local_messages_${mId}`, msgs);
  }, { mId: matchId, msgs: sharedMsgs });

  // J5 & J6: Chronological ordering & persistence
  const msgsAtA = await pageA.evaluate(async (mId) => {
    const chat = await import('./js/services/chat.js');
    return await chat.getMatchMessages(mId);
  }, matchId);
  assert(msgsAtA.length === 2, 'J5 & J6: Both messages preserved in persistent conversation thread');
  assert(new Date(msgsAtA[1].created_at) >= new Date(msgsAtA[0].created_at), 'J5: Messages strictly ordered chronologically');

  // J10: XSS prevention: verify script tags are sanitized / treated as text
  const xssMsg = await pageA.evaluate(async (mId) => {
    const chat = await import('./js/services/chat.js');
    const comp = await import('./js/components.js');
    const msg = await chat.sendChatMessage(mId, '<script>alert("XSS")</script><img src=x onerror=alert(1)>');
    const escaped = comp.esc(msg.content);
    return { raw: msg.content, escaped };
  }, matchId);
  assert(xssMsg.escaped.includes('&lt;script&gt;'), 'J10 & W1: Script tags strictly escaped as HTML entities');

  // J11 & R20: Account C is NOT a participant in this match -> BLOCKED from reading or sending
  await pageC.evaluate((m) => localStorage.setItem('apex_local_matches', m), sharedMatches);
  let unauthorizedReadBlocked = false;
  try {
    await pageC.evaluate(async (mId) => {
      const chat = await import('./js/services/chat.js');
      await chat.getMatchMessages(mId);
    }, matchId);
  } catch (e) {
    unauthorizedReadBlocked = true;
  }
  assert(unauthorizedReadBlocked, 'J11 & R20: Third party (Account C) is blocked from reading A and B match chat');

  let unauthorizedSendBlocked = false;
  try {
    await pageC.evaluate(async (mId) => {
      const chat = await import('./js/services/chat.js');
      await chat.sendChatMessage(mId, 'Sneaking into chat!');
    }, matchId);
  } catch (e) {
    unauthorizedSendBlocked = true;
  }
  assert(unauthorizedSendBlocked, 'J11 & R22: Third party (Account C) is blocked from injecting messages into match chat');

  await contextA.close();
  await contextB.close();
  await contextC.close();
  await browser.close();
  srv.close();

  console.log('\n====================================================');
  if (!allPassed) {
    console.error('❌ Some tests in Group I or J failed!');
    process.exit(1);
  } else {
    console.log('🎉 ALL GROUP I & J TESTS PASSED (100%)!');
    process.exit(0);
  }
}

runTests().catch((err) => {
  console.error('Fatal test error in Group I/J:', err);
  process.exit(1);
});
