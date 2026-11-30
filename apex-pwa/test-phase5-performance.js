/**
 * Playwright E2E Performance & Load Test Suite for APEX - Phase 5
 * 
 * 5.1 Realistic load:
 *     - 10 concurrent users
 *     - 50 messages each in 5 active matches (500 messages total)
 *     - 100 rapid feed fetches with filters
 * 5.2 Latency benchmarking:
 *     - Measure min, p50, p95, max latency for:
 *       1. Post fetch (feed)
 *       2. Request send
 *       3. Match accept
 *       4. Message send
 *       5. Result confirm
 * 5.3 App responsiveness & memory stability:
 *     - Zero UI freeze > 100 ms during load
 *     - Heap memory delta < 15 MB across 20 consecutive screen switches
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

function startTestServer(port = 8099) {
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

function getLocalDateString(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function calculatePercentiles(latencies) {
  if (!latencies || latencies.length === 0) return { count: 0, min: 0, p50: 0, p95: 0, max: 0 };
  const sorted = [...latencies].sort((a, b) => a - b);
  const min = Number(sorted[0].toFixed(2));
  const max = Number(sorted[sorted.length - 1].toFixed(2));
  const p50 = Number(sorted[Math.floor(sorted.length * 0.50)].toFixed(2));
  const p95 = Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))].toFixed(2));
  return { count: sorted.length, min, p50, p95, max };
}

async function runPerformanceSuite() {
  const port = 8099;
  const srv = await startTestServer(port);

  console.log(`====================================================`);
  console.log(`   APEX PHASE 5: PERFORMANCE & LOAD BENCHMARKING    `);
  console.log(`====================================================`);
  console.log(`Test server running at http://127.0.0.1:${port}`);

  const browser = await chromium.launch({ headless: true });
  const contexts = [];
  const pages = [];

  try {
    console.log('\n▶ Spawning 10 Concurrent User Browser Contexts...');
    for (let i = 1; i <= 10; i++) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const p = await ctx.newPage();
      await p.goto(`http://127.0.0.1:${port}/#/`, { waitUntil: 'networkidle' });
      contexts.push(ctx);
      pages.push(p);

      const phone = `+9190000${String(i).padStart(5, '0')}`;
      await p.evaluate(async ({ phoneNum, idx }) => {
        const auth = await import('./js/auth.js');
        await auth.signOut();
        await auth.sendOtp(phoneNum);
        await auth.verifyOtp(phoneNum, '123456');
        await auth.saveProfileStep({
          full_name: `Benchmark Player ${idx}`,
          age: 25,
          sports_experience: [
            { sport: 'badminton', level: 'intermediate', years: '3-5' },
            { sport: 'tennis', level: 'intermediate', years: '3-5' },
            { sport: 'pickleball', level: 'intermediate', years: '3-5' },
            { sport: 'bowling', level: 'intermediate', years: '3-5' },
            { sport: 'tabletennis', level: 'intermediate', years: '3-5' }
          ],
          photo_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
        });
      }, { phoneNum: phone, idx: i });
    }

    // Measure responsiveness probe during load
    let maxLagMs = 0;
    const probeInterval = await pages[0].evaluateHandle(() => {
      let last = performance.now();
      let maxDelta = 0;
      const timer = setInterval(() => {
        const now = performance.now();
        const delta = now - last - 16;
        if (delta > maxDelta) maxDelta = delta;
        last = now;
      }, 16);
      return {
        timer,
        getMaxLag: () => maxDelta
      };
    });

    // =========================================================================
    // 5.1 & 5.2.1: 100 RAPID FEED FETCHES WITH FILTERS
    // =========================================================================
    console.log('\n▶ Benchmarking 100 Rapid Feed Fetches with Multi-attribute Filters...');
    const feedLatencies = [];
    const filterCombinations = [
      { sport: 'badminton', skill: 'all', timeframe: 'all' },
      { sport: 'tennis', skill: 'intermediate', timeframe: 'today' },
      { sport: 'pickleball', skill: 'all', timeframe: 'week' },
      { sport: 'bowling', skill: 'beginner', timeframe: 'all' },
      { sport: 'tabletennis', skill: 'all', timeframe: 'today' }
    ];

    for (let f = 0; f < 100; f++) {
      const flt = filterCombinations[f % filterCombinations.length];
      const pageToUse = pages[f % 10];
      const duration = await pageToUse.evaluate(async (filter) => {
        const posts = await import('./js/services/posts.js');
        const start = performance.now();
        await posts.getPostsBySport({
          sport: filter.sport,
          skill: filter.skill,
          timeframe: filter.timeframe,
          page: 1,
          pageSize: 20
        });
        return performance.now() - start;
      }, flt);
      feedLatencies.push(duration);
    }

    const feedStats = calculatePercentiles(feedLatencies);
    assert(
      feedStats.count === 100 && feedStats.p95 < 250,
      '5.1 & 5.2.1: 100 Rapid feed fetches with filters completed within performance SLA',
      `count=${feedStats.count}, p50=${feedStats.p50}ms, p95=${feedStats.p95}ms, min=${feedStats.min}ms, max=${feedStats.max}ms`
    );

    // =========================================================================
    // 5.1 & 5.2.2: 500 CONCURRENT CHAT MESSAGES ACROSS 5 ACTIVE MATCHES
    // =========================================================================
    console.log('\n▶ Benchmarking 500 Messages across 5 Active Matches (10 Concurrent Users x 50 msgs)...');
    // Setup 5 matches between pairs: (1,6), (2,7), (3,8), (4,9), (5,10)
    const activeMatchIds = [];
    const sportOptions = ['badminton', 'tennis', 'pickleball', 'bowling', 'tabletennis'];

    for (let m = 0; m < 5; m++) {
      const posterPage = pages[m];
      const requesterPage = pages[m + 5];
      const sp = sportOptions[m];

      const postObj = await posterPage.evaluate(async ({ sport, date }) => {
        const posts = await import('./js/services/posts.js');
        return await posts.createPost({
          sport,
          skill_level: 'intermediate',
          place: `Performance Court ${sport}`,
          scheduled_date: date,
          time_slot: 'Evening · 5–8 PM',
          note: `Load test ${sport}`
        });
      }, { sport: sp, date: getLocalDateString(0) });

      // Sync post to requester
      const postsRaw = await posterPage.evaluate(() => localStorage.getItem('apex_local_posts'));
      await requesterPage.evaluate((raw) => localStorage.setItem('apex_local_posts', raw), postsRaw);

      const reqObj = await requesterPage.evaluate(async (p) => {
        const matches = await import('./js/services/matches.js');
        return await matches.sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport });
      }, postObj);

      // Sync request to poster
      const reqsRaw = await requesterPage.evaluate(() => localStorage.getItem('apex_local_requests'));
      await posterPage.evaluate((raw) => localStorage.setItem('apex_local_requests', raw), reqsRaw);

      const matchObj = await posterPage.evaluate(async (r) => {
        const matches = await import('./js/services/matches.js');
        return await matches.respondToRequest(r.id, true);
      }, reqObj);

      // Sync match to requester
      const matchesRaw = await posterPage.evaluate(() => localStorage.getItem('apex_local_matches'));
      await requesterPage.evaluate((raw) => localStorage.setItem('apex_local_matches', raw), matchesRaw);

      activeMatchIds.push(matchObj.id);
    }

    // Now, all 10 concurrent users send 50 messages each (10 x 50 = 500 messages total)
    const messageLatencies = [];
    const messageTasks = [];

    for (let u = 0; u < 10; u++) {
      const userPage = pages[u];
      const matchIndex = u % 5;
      const targetMatchId = activeMatchIds[matchIndex];

      messageTasks.push((async () => {
        const userDurations = [];
        for (let msgIdx = 0; msgIdx < 50; msgIdx++) {
          const fakeTime = new Date(Date.now() - (60 - msgIdx) * 1000).toISOString();
          const latency = await userPage.evaluate(async ({ mId, text, time }) => {
            const chat = await import('./js/services/chat.js');
            const start = performance.now();
            await chat.sendChatMessage(mId, text, { createdAt: time });
            return performance.now() - start;
          }, { mId: targetMatchId, text: `Load msg #${msgIdx} from User ${u + 1}`, time: fakeTime });
          userDurations.push(latency);
        }
        return userDurations;
      })());
    }

    const messageResults = await Promise.all(messageTasks);
    messageResults.forEach(batch => messageLatencies.push(...batch));

    const msgStats = calculatePercentiles(messageLatencies);
    assert(
      msgStats.count === 500 && msgStats.p95 < 200,
      '5.1 & 5.2.2: 500 Concurrent chat messages sent across 5 active matches within performance SLA',
      `count=${msgStats.count}, p50=${msgStats.p50}ms, p95=${msgStats.p95}ms, min=${msgStats.min}ms, max=${msgStats.max}ms`
    );

    // =========================================================================
    // 5.2.3: REQUEST SEND, MATCH ACCEPT, AND RESULT CONFIRM LATENCIES
    // =========================================================================
    console.log('\n▶ Benchmarking Request Send, Match Accept, and Result Confirm Operations...');
    const requestLatencies = [];
    const acceptLatencies = [];
    const confirmLatencies = [];

    for (let i = 0; i < 10; i++) {
      // 1. Post creation & request send
      const d = new Date();
      d.setDate(d.getDate() + 1);
      const postDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

      const post = await pages[0].evaluate(async (date) => {
        const posts = await import('./js/services/posts.js');
        return await posts.createPost({
          sport: 'badminton',
          skill_level: 'intermediate',
          place: 'Benchmark Venue',
          scheduled_date: date,
          time_slot: `Slot #${Date.now()}`,
          note: 'Benchmarking post'
        });
      }, postDate);

      // Sync post to page 1
      const pRaw = await pages[0].evaluate(() => localStorage.getItem('apex_local_posts'));
      await pages[1].evaluate((r) => localStorage.setItem('apex_local_posts', r), pRaw);

      // Measure request send latency
      const { req, duration: reqDuration } = await pages[1].evaluate(async (p) => {
        const matches = await import('./js/services/matches.js');
        const start = performance.now();
        const r = await matches.sendMatchRequest({ postId: p.id, posterId: p.user_id, sport: p.sport });
        const duration = performance.now() - start;
        return { req: r, duration };
      }, post);
      requestLatencies.push(reqDuration);

      // Sync request to page 0
      const reqRaw = await pages[1].evaluate(() => localStorage.getItem('apex_local_requests'));
      await pages[0].evaluate((r) => localStorage.setItem('apex_local_requests', r), reqRaw);

      // Measure match accept latency
      const { match, duration: acceptDuration } = await pages[0].evaluate(async (r) => {
        const matches = await import('./js/services/matches.js');
        const start = performance.now();
        const m = await matches.respondToRequest(r.id, true);
        const duration = performance.now() - start;
        return { match: m, duration };
      }, req);
      acceptLatencies.push(acceptDuration);

      // Sync match to page 1
      const mRaw = await pages[0].evaluate(() => localStorage.getItem('apex_local_matches'));
      await pages[1].evaluate((r) => localStorage.setItem('apex_local_matches', r), mRaw);

      // Page 0 reports result (with scheduled date set to today so result confirm can run)
      await pages[0].evaluate(async (mId) => {
        const matches = await import('./js/services/matches.js');
        const all = JSON.parse(localStorage.getItem('apex_local_matches') || '[]');
        const target = all.find(m => m.id === mId);
        if (target) {
          const d = new Date();
          target.scheduled_date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
          localStorage.setItem('apex_local_matches', JSON.stringify(all));
        }
        await matches.reportMatchResult(mId, { winnerId: 'test-user-919000000001' });
      }, match.id);

      const mReported = await pages[0].evaluate(() => localStorage.getItem('apex_local_matches'));
      await pages[1].evaluate((r) => localStorage.setItem('apex_local_matches', r), mReported);

      // Measure confirm result latency
      const confirmDuration = await pages[1].evaluate(async (mId) => {
        const matches = await import('./js/services/matches.js');
        const start = performance.now();
        await matches.confirmMatchResult(mId);
        return performance.now() - start;
      }, match.id);
      confirmLatencies.push(confirmDuration);
    }

    const reqStats = calculatePercentiles(requestLatencies);
    const acceptStats = calculatePercentiles(acceptLatencies);
    const confirmStats = calculatePercentiles(confirmLatencies);

    console.log('\n========================================================================');
    console.log('            APEX CORE TRANSACTION LATENCY BENCHMARK TABLE               ');
    console.log('========================================================================');
    console.table([
      { Operation: 'Post Fetch (Feed)', Count: feedStats.count, Min: `${feedStats.min} ms`, p50: `${feedStats.p50} ms`, p95: `${feedStats.p95} ms`, Max: `${feedStats.max} ms`, SLA: '< 250 ms' },
      { Operation: 'Message Send', Count: msgStats.count, Min: `${msgStats.min} ms`, p50: `${msgStats.p50} ms`, p95: `${msgStats.p95} ms`, Max: `${msgStats.max} ms`, SLA: '< 200 ms' },
      { Operation: 'Request Send', Count: reqStats.count, Min: `${reqStats.min} ms`, p50: `${reqStats.p50} ms`, p95: `${reqStats.p95} ms`, Max: `${reqStats.max} ms`, SLA: '< 300 ms' },
      { Operation: 'Match Accept', Count: acceptStats.count, Min: `${acceptStats.min} ms`, p50: `${acceptStats.p50} ms`, p95: `${acceptStats.p95} ms`, Max: `${acceptStats.max} ms`, SLA: '< 300 ms' },
      { Operation: 'Result Confirm (Elo)', Count: confirmStats.count, Min: `${confirmStats.min} ms`, p50: `${confirmStats.p50} ms`, p95: `${confirmStats.p95} ms`, Max: `${confirmStats.max} ms`, SLA: '< 300 ms' }
    ]);

    assert(
      reqStats.p95 < 300 && acceptStats.p95 < 300 && confirmStats.p95 < 300,
      '5.2: All transactional operations (Request, Accept, Confirm) passed p95 SLA targets',
      `request p95=${reqStats.p95}ms, accept p95=${acceptStats.p95}ms, confirm p95=${confirmStats.p95}ms`
    );

    // =========================================================================
    // 5.3: UI RESPONSIVENESS (ZERO FREEZE > 100MS)
    // =========================================================================
    console.log('\n▶ Verifying UI Responsiveness (Event Loop Freezing Probe)...');
    maxLagMs = await pages[0].evaluate((probe) => {
      clearInterval(probe.timer);
      return probe.getMaxLag();
    }, probeInterval);

    assert(
      maxLagMs < 100,
      '5.3.a: UI remains fluid and responsive (no frame freeze > 100ms under load)',
      `maxEventLoopLag=${maxLagMs.toFixed(2)}ms (SLA: < 100ms)`
    );

    // =========================================================================
    // 5.3.b: MEMORY LEAK CHECK ACROSS 20 CONSECUTIVE SCREEN SWITCHES
    // =========================================================================
    console.log('\n▶ Verifying Memory Stability across 20 Consecutive Screen Switches...');
    const testPage = pages[0];
    const cdp = await contexts[0].newCDPSession(testPage);

    // Initial GC & baseline heap measurement
    await cdp.send('HeapProfiler.collectGarbage');
    const initialHeapBytes = await testPage.evaluate(() => performance.memory?.usedJSHeapSize || 0);
    const initialHeapMB = initialHeapBytes / (1024 * 1024);

    const routes = ['#/', '#/sport/badminton', '#/matches', '#/chat', '#/profile'];
    for (let cycle = 0; cycle < 4; cycle++) {
      for (const route of routes) {
        await testPage.evaluate((h) => { window.location.hash = h; }, route);
        await testPage.waitForTimeout(60);
      }
    }

    // Return to home
    await testPage.evaluate(() => { window.location.hash = '#/'; });
    await testPage.waitForTimeout(100);

    // Post-transition GC & final heap measurement
    await cdp.send('HeapProfiler.collectGarbage');
    const finalHeapBytes = await testPage.evaluate(() => performance.memory?.usedJSHeapSize || 0);
    const finalHeapMB = finalHeapBytes / (1024 * 1024);
    const heapDeltaMB = finalHeapMB - initialHeapMB;

    console.log(`   Heap Initial: ${initialHeapMB.toFixed(2)} MB`);
    console.log(`   Heap Final:   ${finalHeapMB.toFixed(2)} MB`);
    console.log(`   Heap Delta:   ${heapDeltaMB.toFixed(2)} MB`);

    assert(
      heapDeltaMB < 15,
      '5.3.b: Memory leak check passed (heap growth < 15 MB across 20 screen switches)',
      `delta=${heapDeltaMB.toFixed(2)}MB (threshold: < 15MB)`
    );

  } catch (err) {
    console.error('Fatal execution error in Phase 5 suite:', err);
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
  console.log(`PHASE 5 PERFORMANCE RESULTS: ${passCount} PASSED, ${failCount} FAILED`);
  console.log('====================================================\n');

  if (!allPassed) {
    process.exit(1);
  }
}

runPerformanceSuite().catch((err) => {
  console.error('Unhandled rejection:', err);
  process.exit(1);
});
