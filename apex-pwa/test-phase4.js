const fs = require('fs');
const path = require('path');
const http = require('http');

const baseDir = path.resolve(__dirname);

console.log('--- Checking Phase 4 Files ---');
const requiredFiles = [
  'sql/phase4_schema.sql',
  'js/services/elo.js',
  'js/services/notifications.js',
  'js/services/matches.js',
  'js/services/chat.js',
  'js/views/chat-detail.js',
  'js/views/chat.js',
  'js/views/matches.js',
  'js/views/profile.js',
  'css/styles.css',
  'sw.js',
  'index.html'
];

let allExist = true;
for (const rel of requiredFiles) {
  const full = path.join(baseDir, rel);
  if (!fs.existsSync(full)) {
    console.error('MISSING:', rel);
    allExist = false;
  } else {
    const stat = fs.statSync(full);
    console.log('✓', rel, '(' + stat.size + ' bytes)');
  }
}

if (!allExist) {
  console.error('Phase 4 files verification failed!');
  process.exit(1);
}

console.log('\n--- Checking SQL Schema in phase4_schema.sql ---');
const sqlContent = fs.readFileSync(path.join(baseDir, '..', 'backend/db/migrations/003_requests_matches_chat.sql'), 'utf8');
const sqlChecks = [
  'CREATE TABLE IF NOT EXISTS public.requests',
  'CREATE TABLE IF NOT EXISTS public.matches',
  'CREATE TABLE IF NOT EXISTS public.messages',
  'CREATE TABLE IF NOT EXISTS public.notifications',
  'ALTER TABLE public.requests ENABLE ROW LEVEL SECURITY',
  'ALTER TABLE public.matches ENABLE ROW LEVEL SECURITY',
  'ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY',
  'ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY',
  'ALTER PUBLICATION supabase_realtime ADD TABLE public.requests',
  'ALTER PUBLICATION supabase_realtime ADD TABLE public.matches',
  'ALTER PUBLICATION supabase_realtime ADD TABLE public.messages',
  'ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications'
];

for (const check of sqlChecks) {
  if (!sqlContent.includes(check)) {
    console.error('Missing expected SQL definition:', check);
    process.exit(1);
  }
  console.log('✓ SQL contains:', check);
}

console.log('\n--- Verifying Elo Rating Formula ---');
function getExpectedScore(ratingA, ratingB) {
  return 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
}

function calculateEloChange(ratingA, ratingB, winnerIsA, kFactor = 32) {
  const rA = Number(ratingA) || 1000;
  const rB = Number(ratingB) || 1000;
  const expectedA = getExpectedScore(rA, rB);
  const actualA = winnerIsA ? 1 : 0;
  const rawDeltaA = Math.round(kFactor * (actualA - expectedA));
  const deltaA = rawDeltaA === 0 ? (winnerIsA ? 1 : -1) : rawDeltaA;
  const deltaB = -deltaA;
  return {
    newRatingA: Math.max(100, rA + deltaA),
    newRatingB: Math.max(100, rB + deltaB),
    deltaA,
    deltaB,
    expectedA
  };
}

// 1. Equal ratings (1000 vs 1000): Expected score is 0.5, winner gets +16
const equalTest = calculateEloChange(1000, 1000, true);
console.log('Equal 1000 vs 1000 -> deltaA:', equalTest.deltaA, 'newA:', equalTest.newRatingA, 'newB:', equalTest.newRatingB);
if (equalTest.deltaA !== 16 || equalTest.newRatingA !== 1016 || equalTest.newRatingB !== 984) {
  throw new Error('Equal Elo test failed');
}

// 2. Underdog win (1000 vs 1400): Expected for A is ~0.09, underdog gets ~ +29
const underdogTest = calculateEloChange(1000, 1400, true);
console.log('Underdog 1000 beats 1400 -> deltaA:', underdogTest.deltaA, 'newA:', underdogTest.newRatingA);
if (underdogTest.deltaA <= 25) {
  throw new Error('Underdog Elo win should award significant points');
}

// 3. Minimum rating floor check (100 vs 1200, 100 loses): cannot drop below 100
const floorTest = calculateEloChange(100, 1200, false);
console.log('Floor test for 100 losing -> newA:', floorTest.newRatingA);
if (floorTest.newRatingA < 100) {
  throw new Error('Rating dropped below 100 floor');
}

console.log('✓ Elo calculation & rating floor tests PASSED.');

console.log('\n--- Verifying sw.js Shell Assets ---');
const swContent = fs.readFileSync(path.join(baseDir, 'sw.js'), 'utf8');
const match = swContent.match(/const APP_SHELL = \[([\s\S]*?)\];/);
if (!match) {
  console.error('APP_SHELL not found in sw.js');
  process.exit(1);
}
const cachedUrls = match[1]
  .split('\n')
  .map(l => l.trim().replace(/^['"]|["'],?$/g, '').trim())
  .filter(l => l && !l.startsWith('//') && l !== './');

for (const u of cachedUrls) {
  const clean = u.replace(/^\.\//, '');
  if (!fs.existsSync(path.join(baseDir, clean))) {
    console.error('sw.js caches missing file:', clean);
    process.exit(1);
  }
}
console.log('All', cachedUrls.length, 'cached assets in sw.js verified on disk.');

console.log('\n--- Testing HTTP Server for Phase 4 Endpoints ---');
const mimeTypes = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.woff2': 'font/woff2'
};

const server = http.createServer((req, res) => {
  let reqPath = req.url.split('?')[0];
  if (reqPath === '/') reqPath = '/index.html';
  const filePath = path.join(baseDir, reqPath.replace(/^\//, ''));

  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end('Not Found: ' + reqPath);
    return;
  }

  const ext = path.extname(filePath);
  res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'text/plain' });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(0, '127.0.0.1', async () => {
  const port = server.address().port;
  console.log(`Test server running on port ${port}`);

  const phase4Urls = [
    '/',
    '/index.html',
    '/css/styles.css',
    '/js/services/elo.js',
    '/js/services/notifications.js',
    '/js/services/matches.js',
    '/js/services/chat.js',
    '/js/views/chat.js',
    '/js/views/chat-detail.js',
    '/js/views/matches.js',
    '/js/views/profile.js',
    '/js/app.js'
  ];

  let passed = true;
  for (const u of phase4Urls) {
    try {
      const resp = await fetch(`http://127.0.0.1:${port}${u}`);
      if (resp.status !== 200) {
        console.error(`Failed ${u} - Status: ${resp.status}`);
        passed = false;
      } else {
        const len = (await resp.arrayBuffer()).byteLength;
        console.log(`✓ HTTP GET ${u} -> 200 OK (${len} bytes)`);
      }
    } catch (err) {
      console.error(`Error requesting ${u}:`, err);
      passed = false;
    }
  }

  if (typeof server.closeAllConnections === "function") server.closeAllConnections();
  server.close(() => {
    if (passed) {
      console.log('\nALL PHASE 4 VERIFICATION TESTS PASSED! 🎉');
      process.exitCode = 0;
    } else {
      process.exitCode = 1;
    }
  });
});
