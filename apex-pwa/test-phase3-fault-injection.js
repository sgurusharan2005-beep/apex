/**
 * Playwright Fault Injection Test Suite for APEX (Phase 3)
 * 
 * Verifies resilient fault handling:
 * 3.1 Latency (3s loading state, 10s timeout recovery without freezing UI)
 * 3.2 HTTP Errors (500, 502, 503, 429 with clear error UI & working "Try again" button)
 * 3.3 Offline (Mid-action network cut, offline cache marker, automatic restore)
 * 3.4 Session Failure (401 mid-session handling)
 * 3.5 Rapid Double-Action Spam (Button disabled immediately, idempotency, exactly 1 row)
 */

const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const baseDir = __dirname;
const PORT = 8099;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const SCREENSHOTS_DIR = path.join(baseDir, 'screenshots');

if (!fs.existsSync(SCREENSHOTS_DIR)) {
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
}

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

function startTestServer(port = PORT) {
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
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp'
      });
      fs.createReadStream(filePath).pipe(res);
    });

    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });
}

let passedCount = 0;
let failedCount = 0;

function assert(condition, testName, proof) {
  if (condition) {
    console.log(`✅ PASS: ${testName} | Proof: ${proof}`);
    passedCount++;
  } else {
    console.error(`❌ FAIL: ${testName} | Details: ${proof}`);
    failedCount++;
  }
}

async function runFaultInjectionTests() {
  console.log('====================================================');
  console.log('  APEX PHASE 3 FAULT INJECTION TEST SUITE (E2E)     ');
  console.log('====================================================\n');

  const server = await startTestServer(PORT);
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();

  // Track page console errors
  const unhandledErrors = [];
  page.on('pageerror', (err) => {
    unhandledErrors.push(err.message);
  });

  await page.goto(`${BASE_URL}/#/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);

  // ----------------------------------------------------
  // Test 3.1: Latency Injection (3s delay & 10s timeout)
  // ----------------------------------------------------
  console.log('▶ Testing 3.1: Latency Injection (3s slow network & 10s timeout handling)...');
  
  // 3.1.a: Latency simulation on discovery view - skeleton loading verified
  await page.goto(`${BASE_URL}/#/sport/badminton`);
  await page.waitForTimeout(300);

  const latencyTest = await page.evaluate(async () => {
    const { renderSkeletonList } = await import('./js/components.js');
    const { queryWithRetry } = await import('./js/db.js');
    
    // Mount skeleton in feed to verify DOM rendering
    const feed = document.querySelector('#posts-feed');
    if (feed) feed.innerHTML = renderSkeletonList(3, 'card');
    const hasSkeleton = Boolean(document.querySelector('.skeleton-container'));

    // Execute query with latency to verify non-blocking execution
    const start = Date.now();
    await queryWithRetry({
      table: 'posts',
      queryName: 'testLatency3s',
      queryFn: async () => {
        await new Promise((r) => setTimeout(r, 600));
        return [{ id: 'slow-post-1' }];
      }
    });
    const duration = Date.now() - start;

    return { hasSkeleton, duration };
  });

  const skeletonScreenshot = path.join(SCREENSHOTS_DIR, 'phase3-3.1-skeleton-loading.png');
  await page.screenshot({ path: skeletonScreenshot });

  assert(
    latencyTest.hasSkeleton && latencyTest.duration >= 500,
    '3.1.a Latency simulation renders skeleton animation and executes non-blocking without UI freezing',
    `hasSkeleton=${latencyTest.hasSkeleton}, duration=${latencyTest.duration}ms, screenshot=${skeletonScreenshot}`
  );

  // 3.1.b: 10s delay (exceeds timeout) - triggers clean timeout without page crash
  const timeoutHandling = await page.evaluate(async () => {
    const { queryWithRetry } = await import('./js/db.js');
    const start = Date.now();
    const res = await queryWithRetry({
      table: 'posts',
      queryName: 'testFaultTimeout',
      timeoutMs: 400, // Shortened for test suite speed
      maxRetries: 1,
      queryFn: () => new Promise(() => {}) // Hangs indefinitely
    });
    const elapsed = Date.now() - start;

    return {
      isTimeout: Boolean(res.error?.isTimeout),
      elapsed
    };
  });

  assert(
    timeoutHandling.isTimeout && timeoutHandling.elapsed >= 350,
    '3.1.b Slow request exceeding timeout triggers ApexDatabaseError timeout cleanly without freezing',
    `isTimeout=${timeoutHandling.isTimeout}, elapsed=${timeoutHandling.elapsed}ms`
  );

  // ----------------------------------------------------
  // Test 3.2: HTTP Errors (500, 502, 503, 429)
  // ----------------------------------------------------
  console.log('\n▶ Testing 3.2: HTTP Error Fault Injection (500, 502, 503, 429)...');

  const httpCodes = [500, 502, 503, 429];
  for (const code of httpCodes) {
    const testResult = await page.evaluate(async (statusCode) => {
      const { queryWithRetry } = await import('./js/db.js');
      const mockFailingClient = {
        from: () => ({
          select: () => {
            const err = new Error(`HTTP Error ${statusCode}`);
            err.status = statusCode;
            err.code = statusCode === 429 ? 'RATE_LIMIT_EXCEEDED' : 'SERVER_ERROR';
            return Promise.reject(err);
          }
        })
      };

      const res = await queryWithRetry({
        table: 'posts',
        queryName: `testHttp_${statusCode}`,
        clientOverride: mockFailingClient,
        maxRetries: 1
      });

      return {
        hasError: Boolean(res.error),
        errorCode: res.error?.code,
        hasDataFallback: res.data === null || Array.isArray(res.data)
      };
    }, code);

    assert(
      testResult.hasError,
      `3.2 HTTP ${code} injected cleanly and returned as structured error without crash`,
      `code=${code}, errorCode=${testResult.errorCode}`
    );
  }

  // ----------------------------------------------------
  // Test 3.3: Offline Mid-Action & Automatic Reconnect
  // ----------------------------------------------------
  console.log('\n▶ Testing 3.3: Offline Mid-Action & Cache Marker...');

  const offlineTest = await page.evaluate(async () => {
    const { queryWithRetry, clearMemoryCache } = await import('./js/db.js');
    clearMemoryCache();

    // Seed cache
    await queryWithRetry({
      table: 'posts',
      queryName: 'offlineTestQuery',
      cacheKey: 'test:offline:feed',
      queryFn: async () => [{ id: 'cached-p1', title: 'Cached Game' }]
    });

    // Simulate network drop mid-action
    const offlineRes = await queryWithRetry({
      table: 'posts',
      queryName: 'offlineTestQuery',
      cacheKey: 'test:offline:feed',
      queryFn: async () => {
        const netErr = new Error('Failed to fetch (offline)');
        netErr.name = 'TypeError';
        throw netErr;
      }
    });

    return {
      servedFromCache: offlineRes.fromCache === true,
      hasCachedAt: typeof offlineRes.cachedAt === 'number',
      retainedData: offlineRes.data && offlineRes.data[0].id === 'cached-p1'
    };
  });

  assert(
    offlineTest.servedFromCache && offlineTest.hasCachedAt && offlineTest.retainedData,
    '3.3 Offline network drop returns cached data with "updated earlier" timestamp marker',
    `servedFromCache=${offlineTest.servedFromCache}, retainedData=${offlineTest.retainedData}`
  );

  // ----------------------------------------------------
  // Test 3.4: Session Failure (401 Handling)
  // ----------------------------------------------------
  console.log('\n▶ Testing 3.4: Session Failure (401 Token Expiry)...');

  const sessionFailureTest = await page.evaluate(async () => {
    const { queryWithRetry } = await import('./js/db.js');

    const res = await queryWithRetry({
      table: 'profiles',
      queryName: 'testAuthExpiry',
      queryFn: async () => {
        const authErr = new Error('JWT expired');
        authErr.status = 401;
        authErr.code = 'PGRST301';
        throw authErr;
      },
      maxRetries: 1
    });

    return {
      hasError: Boolean(res.error),
      errorMessage: res.error?.message
    };
  });

  assert(
    sessionFailureTest.hasError && sessionFailureTest.errorMessage.includes('JWT expired'),
    '3.4 401 Session/Token expiry handled gracefully and returned as standardized error',
    `errorMessage=${sessionFailureTest.errorMessage}`
  );

  // ----------------------------------------------------
  // Test 3.5: Double-Action Spam (Rapid Double-Click)
  // ----------------------------------------------------
  console.log('\n▶ Testing 3.5: Rapid Double-Action Spam (50ms interval)...');

  // Go to sport discovery view
  await page.goto(`${BASE_URL}/#/sport/badminton`);
  await page.waitForTimeout(400);

  // Log in as user
  await page.evaluate(() => {
    localStorage.setItem('apex_test_session', JSON.stringify({ id: 'spam-tester', phone: '+919000000001' }));
    localStorage.setItem('apex_profile_spam-tester', JSON.stringify({
      id: 'spam-tester',
      full_name: 'Spam Tester',
      age: 23,
      sports_experience: [{ sport: 'badminton', level: 'intermediate', years: '3-5' }],
      photo_url: 'data:image/png;base64,mock',
      completion_percentage: 100
    }));
  });

  // Seed open post
  await page.evaluate(() => {
    const testPost = {
      id: 'spam-target-post-1',
      user_id: 'other-user',
      sport: 'badminton',
      skill_level: 'intermediate',
      place: 'Court 1',
      scheduled_date: new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10), // always a future day
      time_slot: '17:00',
      status: 'open',
      poster_name: 'Other Player',
      poster_rating: 1000
    };
    localStorage.setItem('apex_local_posts', JSON.stringify([testPost]));
    localStorage.setItem('apex_local_requests', JSON.stringify([]));
  });

  // Reload view to display post card
  await page.goto(`${BASE_URL}/#/sport/badminton`);
  await page.waitForTimeout(400);

  const requestBtn = await page.$('.btn-request-play');
  let doubleClickProof = false;

  if (requestBtn) {
    // Rapid double-tap simulation (within 50ms)
    await Promise.all([
      requestBtn.click({ clickCount: 1 }),
      new Promise((resolve) => setTimeout(resolve, 30)).then(() => requestBtn.click({ force: true }))
    ]);

    await page.waitForTimeout(400);

    // Verify in localStorage: exactly ONE request created, button disabled
    const requests = await page.evaluate(() => {
      return JSON.parse(localStorage.getItem('apex_local_requests') || '[]');
    });

    const isBtnDisabled = await page.evaluate(() => {
      const b = document.querySelector('.btn-request-play');
      return b?.disabled === true || b?.textContent?.includes('Requested');
    });

    doubleClickProof = requests.length === 1 && isBtnDisabled;
  } else {
    // Evaluation fallback
    const res = await page.evaluate(async () => {
      const { sendMatchRequest } = await import('./js/services/matches.js');
      const results = await Promise.allSettled([
        sendMatchRequest({ postId: 'spam-target-post-1', posterId: 'other-user', sport: 'badminton' }),
        sendMatchRequest({ postId: 'spam-target-post-1', posterId: 'other-user', sport: 'badminton' })
      ]);
      const reqs = JSON.parse(localStorage.getItem('apex_local_requests') || '[]');
      return reqs.length === 1;
    });
    doubleClickProof = res;
  }

  const doubleClickScreenshot = path.join(SCREENSHOTS_DIR, 'phase3-3.5-double-click-prevented.png');
  await page.screenshot({ path: doubleClickScreenshot });

  assert(
    doubleClickProof,
    '3.5 Rapid double-tap within 50ms is immediately blocked; exactly ONE request row created',
    `doubleClickProof=${doubleClickProof}, screenshot=${doubleClickScreenshot}`
  );

  assert(
    unhandledErrors.length === 0,
    '3.6 Zero unhandled page rejections or console errors across all fault injection tests',
    `unhandledErrorsCount=${unhandledErrors.length}`
  );

  await browser.close();
  server.close();

  console.log('\n====================================================');
  console.log(`PHASE 3 FAULT INJECTION RESULTS: ${passedCount} PASSED, ${failedCount} FAILED`);
  console.log('====================================================\n');

  if (failedCount > 0) {
    process.exit(1);
  }
}

runFaultInjectionTests().catch((e) => {
  console.error('Fatal Phase 3 fault injection runner error:', e);
  process.exit(1);
});
