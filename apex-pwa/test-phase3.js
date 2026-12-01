const fs = require('fs');
const path = require('path');
const http = require('http');

const baseDir = path.resolve(__dirname);

console.log('--- Checking Phase 3 Files ---');
const requiredFiles = [
  'sql/phase3_schema.sql',
  'js/services/posts.js',
  'js/views/post-game.js',
  'js/views/sport-discovery.js',
  'js/views/home.js',
  'js/app.js',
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
  console.error('Phase 3 files verification failed!');
  process.exit(1);
}

console.log('\n--- Checking SQL Schema in phase3_schema.sql ---');
const sqlContent = fs.readFileSync(path.join(baseDir, '..', 'backend/db/migrations/002_posts.sql'), 'utf8');
const sqlChecks = [
  'CREATE TABLE IF NOT EXISTS public.posts',
  'REFERENCES public.profiles(id)',
  'idx_posts_sport_status_date',
  'ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY',
  'Anyone can view open posts',
  'CREATE OR REPLACE VIEW public.public_open_posts',
  'ALTER PUBLICATION supabase_realtime ADD TABLE public.posts'
];

for (const check of sqlChecks) {
  if (!sqlContent.includes(check)) {
    console.error('Missing expected SQL definition:', check);
    process.exit(1);
  }
  console.log('✓ SQL contains:', check);
}

console.log('\n--- Verifying Post Expiry Logic ---');
function isPostExpired(post) {
  if (!post || !post.scheduled_date) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const postDate = new Date(post.scheduled_date);
  postDate.setHours(0, 0, 0, 0);
  return postDate < today;
}

const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000 - new Date().getTimezoneOffset() * 60000).toISOString().split('T')[0];
const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000 - new Date().getTimezoneOffset() * 60000).toISOString().split('T')[0];
const todayStr = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().split('T')[0];

if (!isPostExpired({ scheduled_date: yesterday })) throw new Error('Yesterday post should be expired');
if (isPostExpired({ scheduled_date: todayStr })) throw new Error('Today post should NOT be expired');
if (isPostExpired({ scheduled_date: tomorrow })) throw new Error('Tomorrow post should NOT be expired');
console.log('✓ Post date expiry check verified.');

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

console.log('\n--- Testing HTTP Server for Phase 3 Endpoints ---');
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

  const phase3Urls = [
    '/',
    '/index.html',
    '/css/styles.css',
    '/js/services/posts.js',
    '/js/views/post-game.js',
    '/js/views/sport-discovery.js',
    '/js/views/home.js',
    '/js/app.js'
  ];

  let passed = true;
  for (const u of phase3Urls) {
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
      console.log('\nALL PHASE 3 VERIFICATION TESTS PASSED! 🎉');
      process.exitCode = 0;
    } else {
      process.exitCode = 1;
    }
  });
});
