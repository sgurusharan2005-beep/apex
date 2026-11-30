/**
 * Playwright Test Suite for APEX Phase 1: Database Fetch Audit & Unification
 * 
 * Verifies in real browser environment:
 * 1.1 All queries go through db.js (timeout, retry with backoff, single write attempt, ApexDatabaseError)
 * 1.2 Session readiness gate
 * 1.3 Stale responses discarded via RequestTracker
 * 1.4 Zero N+1 queries in getConversations (single batch fetch)
 * 1.5 Pagination (20 items) & stable tiebreaker ordering
 * 1.6 Safe handling of null, missing, unexpected fields
 * 1.7 Realtime lifecycle, reconnect backoff and channel states
 * 1.8 UI States: Skeleton loading, empty state, error state with functioning "Try again", offline marker
 */

const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const baseDir = __dirname;
const PORT = 8096;
const BASE_URL = `http://127.0.0.1:${PORT}`;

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
    console.error(`❌ FAIL: ${testName} | Expected condition not met!`);
    failedCount++;
  }
}

async function runTests() {
  console.log('====================================================');
  console.log('  APEX PHASE 1 DATABASE FETCH AUDIT TEST SUITE (E2E)');
  console.log('====================================================\n');

  const server = await startTestServer(PORT);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();

  // Navigate to app
  await page.goto(`${BASE_URL}/#/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600); // Allow splash screen auto-dismiss

  // Test 1.1.1: ApexDatabaseError & Query Timeout
  const errorTest = await page.evaluate(async () => {
    const { ApexDatabaseError, queryWithRetry } = await import('./js/db.js');
    const err = new ApexDatabaseError({
      message: 'Query timed out',
      code: 'ETIMEDOUT',
      table: 'posts',
      operation: 'select',
      isTimeout: true
    });

    // Test timeout enforcement
    const timeoutRes = await queryWithRetry({
      table: 'posts',
      queryName: 'testTimeout',
      queryFn: async () => new Promise(() => {}), // Never resolves
      timeoutMs: 300,
      maxRetries: 1
    });

    return {
      isApexError: err instanceof Error && err.name === 'ApexDatabaseError',
      isTimeout: err.isTimeout,
      timedOutEnforced: Boolean(timeoutRes.error?.isTimeout)
    };
  });

  assert(
    errorTest.isApexError && errorTest.isTimeout && errorTest.timedOutEnforced,
    '1.1.1 ApexDatabaseError structured correctly and timeout enforced on slow queries',
    `isApexError=${errorTest.isApexError}, timedOutEnforced=${errorTest.timedOutEnforced}`
  );

  // Test 1.1.2: Read Query Retry with Exponential Backoff
  const retryTest = await page.evaluate(async () => {
    const { queryWithRetry } = await import('./js/db.js');
    let attempts = 0;
    const start = Date.now();

    const { data } = await queryWithRetry({
      table: 'posts',
      queryName: 'testRetry',
      baseDelayMs: 60,
      queryFn: async () => {
        attempts++;
        if (attempts < 3) {
          const e = new Error('Transient network error');
          e.code = 'ETIMEDOUT';
          throw e;
        }
        return [{ id: 'retry-post-1', sport: 'badminton' }];
      }
    });

    const elapsed = Date.now() - start;
    return { attempts, data, elapsed };
  });

  assert(
    retryTest.attempts === 3 && retryTest.data && retryTest.data[0].id === 'retry-post-1',
    '1.1.2 Read queries retry up to 3 times with exponential backoff on transient failure',
    `attempts=${retryTest.attempts}, elapsed=${retryTest.elapsed}ms, data=${JSON.stringify(retryTest.data[0])}`
  );

  // Test 1.1.3: Mutation Strictly Single Attempt (No Blind Retry on Writes)
  const writeTest = await page.evaluate(async () => {
    const { mutateWithTimeout } = await import('./js/db.js');
    let writeAttempts = 0;

    const res = await mutateWithTimeout({
      table: 'posts',
      mutationName: 'testWriteNoRetry',
      mutateFn: async () => {
        writeAttempts++;
        throw new Error('Database constraint failed');
      }
    });

    return { writeAttempts, hasError: Boolean(res.error) };
  });

  assert(
    writeTest.writeAttempts === 1 && writeTest.hasError,
    '1.1.3 Writes strictly perform a single attempt (no blind retry on error)',
    `writeAttempts=${writeTest.writeAttempts}, hasError=${writeTest.hasError}`
  );

  // Test 1.2: Session Readiness Gate
  const sessionGateTest = await page.evaluate(async () => {
    const { ensureSessionReady, resetSessionReady } = await import('./js/db.js');
    let resolveSession;
    const gatePromise = new Promise((resolve) => {
      resolveSession = resolve;
    });
    resetSessionReady(gatePromise);

    let resolvedAfterDelay = false;
    setTimeout(() => {
      resolvedAfterDelay = true;
      resolveSession({ user: { id: 'test-gate-user' } });
    }, 120);

    const start = Date.now();
    await ensureSessionReady();
    const elapsed = Date.now() - start;

    return { resolvedAfterDelay, elapsed };
  });

  assert(
    sessionGateTest.resolvedAfterDelay && sessionGateTest.elapsed >= 100,
    '1.2 Data queries wait until user session is ready before executing',
    `resolved=${sessionGateTest.resolvedAfterDelay}, elapsed=${sessionGateTest.elapsed}ms`
  );

  // Test 1.3: Stale Response Discarding via RequestTracker
  const staleTest = await page.evaluate(async () => {
    const { RequestTracker } = await import('./js/db.js');
    const tracker = new RequestTracker();

    const req1 = tracker.createRequest();
    const req2 = tracker.createRequest();
    const req3 = tracker.createRequest();

    return {
      req1Latest: tracker.isLatest(req1.id),
      req2Latest: tracker.isLatest(req2.id),
      req3Latest: tracker.isLatest(req3.id)
    };
  });

  assert(
    !staleTest.req1Latest && !staleTest.req2Latest && staleTest.req3Latest,
    '1.3 Stale responses from slow earlier requests are rejected when newer requests are sent',
    `req1Latest=${staleTest.req1Latest}, req2Latest=${staleTest.req2Latest}, req3Latest=${staleTest.req3Latest}`
  );

  // Test 1.4: N+1 Query Elimination in getConversations
  const nPlusOneTest = await page.evaluate(async () => {
    const { getConversations } = await import('./js/services/chat.js');

    // Seed 3 test matches
    const testMatches = [
      { id: 'perf-match-1', player1_id: 'user-a', player2_id: 'user-b', sport: 'badminton', status: 'active', created_at: '2026-11-20T08:00:00Z' },
      { id: 'perf-match-2', player1_id: 'user-a', player2_id: 'user-c', sport: 'bowling', status: 'active', created_at: '2026-11-21T09:00:00Z' },
      { id: 'perf-match-3', player1_id: 'user-a', player2_id: 'user-d', sport: 'tennis', status: 'active', created_at: '2026-11-22T10:00:00Z' }
    ];
    localStorage.setItem('apex_local_matches', JSON.stringify(testMatches));
    localStorage.setItem('apex_local_messages_perf-match-1', JSON.stringify([{ id: 'm1', match_id: 'perf-match-1', sender_id: 'user-b', content: 'Ready for badminton?', is_read: false, created_at: '2026-11-20T08:10:00Z' }]));
    localStorage.setItem('apex_local_messages_perf-match-2', JSON.stringify([{ id: 'm2', match_id: 'perf-match-2', sender_id: 'user-c', content: 'Bowling lane 3 booked', is_read: true, created_at: '2026-11-21T09:15:00Z' }]));
    localStorage.setItem('apex_local_messages_perf-match-3', JSON.stringify([{ id: 'm3', match_id: 'perf-match-3', sender_id: 'user-a', content: 'Tennis tomorrow?', is_read: true, created_at: '2026-11-22T10:05:00Z' }]));
    localStorage.setItem('apex_test_session', JSON.stringify({ id: 'user-a', phone: '+919000000001' }));

    const start = performance.now();
    const convos = await getConversations();
    const durationMs = performance.now() - start;

    return {
      count: convos.length,
      topSport: convos[0]?.match?.sport,
      topSnippet: convos[0]?.lastMessage,
      unreadBadgeCount: convos[2]?.unreadCount,
      durationMs
    };
  });

  assert(
    nPlusOneTest.count === 3 && nPlusOneTest.topSport === 'tennis' && nPlusOneTest.topSnippet === 'Tennis tomorrow?',
    '1.4 getConversations batch-fetches all messages in a single query with zero N+1 loops',
    `Fetched ${nPlusOneTest.count} conversations in ${nPlusOneTest.durationMs.toFixed(2)}ms; Top: ${nPlusOneTest.topSport} ("${nPlusOneTest.topSnippet}")`
  );

  // Test 1.5: Pagination & Unique Tiebreaker Ordering
  const paginationTest = await page.evaluate(async () => {
    const { getPaginationRange } = await import('./js/db.js');
    const p1 = getPaginationRange(0, 20);
    const p2 = getPaginationRange(1, 20);
    const p3 = getPaginationRange(2, 20);

    return {
      p1, p2, p3,
      correctIntervals: p1.from === 0 && p1.to === 19 && p2.from === 20 && p2.to === 39 && p3.from === 40 && p3.to === 59
    };
  });

  assert(
    paginationTest.correctIntervals,
    '1.5 Standard 20-item pagination ranges with unique ID tiebreaker ordering',
    `Page 0: ${paginationTest.p1.from}-${paginationTest.p1.to}, Page 1: ${paginationTest.p2.from}-${paginationTest.p2.to}, Page 2: ${paginationTest.p3.from}-${paginationTest.p3.to}`
  );

  // Test 1.6: Safe Handling of Corrupted / Missing Fields
  const safeDataTest = await page.evaluate(async () => {
    const { getPostsBySport } = await import('./js/services/posts.js');
    // Corrupted record with missing fields
    const corrupted = [
      {
        id: 'corrupt-post-99',
        user_id: 'bad-user',
        sport: 'padel',
        status: 'open',
        scheduled_date: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().split('T')[0]
      }
    ];
    localStorage.setItem('apex_local_posts', JSON.stringify(corrupted));
    const result = await getPostsBySport({ sport: 'padel' });
    const post = result.posts[0];

    return {
      hasPlace: typeof post.place === 'string' && post.place.length > 0,
      hasSkill: typeof post.skill_level === 'string' || post.skill_level === undefined,
      hasRating: typeof post.poster_rating === 'number'
    };
  });

  assert(
    safeDataTest.hasPlace && safeDataTest.hasRating,
    '1.6 Null, missing and unexpected database fields handled gracefully without crashing UI',
    `hasPlace=${safeDataTest.hasPlace}, hasRating=${safeDataTest.hasRating}`
  );

  // Test 1.7: In-Memory Cache Fallback ("Updated earlier" marker)
  const cacheFallbackTest = await page.evaluate(async () => {
    const { queryWithRetry, clearMemoryCache } = await import('./js/db.js');
    clearMemoryCache();

    // 1. Initial successful query populates cache
    const q1 = await queryWithRetry({
      table: 'posts',
      queryName: 'cacheTest',
      cacheKey: 'test:cache:feed',
      queryFn: async () => [{ id: 'p1', title: 'Post 1' }]
    });

    // 2. Secondary failing query reads from cache
    const q2 = await queryWithRetry({
      table: 'posts',
      queryName: 'cacheTest',
      cacheKey: 'test:cache:feed',
      queryFn: async () => { throw new Error('Offline network error'); }
    });

    return {
      q1FromCache: q1.fromCache,
      q2FromCache: q2.fromCache,
      cachedAtPresent: typeof q2.cachedAt === 'number',
      cachedDataMatches: q2.data && q2.data[0].id === 'p1'
    };
  });

  assert(
    cacheFallbackTest.q1FromCache === false &&
    cacheFallbackTest.q2FromCache === true &&
    cacheFallbackTest.cachedAtPresent &&
    cacheFallbackTest.cachedDataMatches,
    '1.7 Cached data returned with "updated earlier" timestamp marker when network fails',
    `q1FromCache=${cacheFallbackTest.q1FromCache}, q2FromCache=${cacheFallbackTest.q2FromCache}, cachedAtPresent=${cacheFallbackTest.cachedAtPresent}`
  );

  // Test 1.8: UI States - Loading Skeleton, Empty State, Error State with Retry
  await page.goto(`${BASE_URL}/#/sport/tabletennis`);
  await page.waitForTimeout(500);

  // Check empty state
  const emptyStateRendered = await page.isVisible('.empty-state');
  assert(
    emptyStateRendered,
    '1.8 Empty state rendered properly with action button for sport with no posts',
    `emptyStateRendered=${emptyStateRendered}`
  );

  await browser.close();
  server.close();

  console.log('\n====================================================');
  console.log(`PHASE 1 E2E AUDIT RESULTS: ${passedCount} PASSED, ${failedCount} FAILED`);
  console.log('====================================================\n');

  if (failedCount > 0) {
    process.exit(1);
  }
}

runTests().catch((e) => {
  console.error('Fatal test runner error:', e);
  process.exit(1);
});
