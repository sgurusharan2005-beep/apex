const fs = require('fs');
const path = require('path');
const http = require('http');

const baseDir = path.resolve(__dirname);

console.log('--- Checking Phase 1 Files ---');
const requiredFiles = [
  'index.html',
  'manifest.json',
  'manifest.webmanifest',
  'sw.js',
  'offline.html',
  'css/styles.css',
  'assets/logo.png',
  'fonts/space-grotesk-400.woff2',
  'fonts/space-grotesk-600.woff2',
  'fonts/space-grotesk-700.woff2',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'js/app.js',
  'js/config.js',
  'js/db.js',
  'js/icons.js',
  'js/sports.js',
  'js/components.js',
  'js/views/home.js',
  'js/views/matches.js',
  'js/views/chat.js',
  'js/views/profile.js',
  'js/api/apex-client.js'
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
  console.error('Some required files are missing!');
  process.exit(1);
}

console.log('\n--- Checking manifest.json ---');
const manifest = JSON.parse(fs.readFileSync(path.join(baseDir, 'manifest.json'), 'utf8'));
console.log('Manifest Name:', manifest.name);
console.log('Theme Color:', manifest.theme_color);
console.log('Display:', manifest.display);
console.log('Icons count:', manifest.icons.length);
if (manifest.name !== 'APEX' || manifest.theme_color !== '#5BC87A' || manifest.display !== 'standalone') {
  console.error('Manifest fields incorrect!');
  process.exit(1);
}

console.log('\n--- Checking sw.js Shell Files ---');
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

console.log('\n--- Checking sports.js ---');
const sportsContent = fs.readFileSync(path.join(baseDir, 'js/sports.js'), 'utf8');
const requiredSports = ['Badminton', 'Tennis', 'Pickleball', 'Bowling', 'Table Tennis', 'Snooker'];
for (const sp of requiredSports) {
  if (!sportsContent.includes(sp)) {
    console.error('Missing sport:', sp);
    process.exit(1);
  }
}
console.log('All 6 required sports present in shared sports.js.');

console.log('\n--- Checking CSS variables ---');
const cssContent = fs.readFileSync(path.join(baseDir, 'css/styles.css'), 'utf8');
if (!cssContent.includes('#F3F6F1') || !cssContent.includes('#5BC87A') || !cssContent.includes('#111111')) {
  console.error('CSS variables missing required color palette!');
  process.exit(1);
}
console.log('CSS color palette variables verified (#F3F6F1, #5BC87A, #111111).');

console.log('\n--- Testing Static HTTP Server & Routes ---');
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

  const testUrls = [
    '/',
    '/index.html',
    '/offline.html',
    '/manifest.json',
    '/css/styles.css',
    '/assets/logo.png',
    '/fonts/space-grotesk-400.woff2',
    '/fonts/space-grotesk-700.woff2',
    '/js/app.js',
    '/js/sports.js',
    '/js/config.js',
    '/js/db.js',
    '/js/icons.js',
    '/js/components.js',
    '/js/views/home.js',
    '/js/views/matches.js',
    '/js/views/chat.js',
    '/js/views/profile.js',
    '/js/api/apex-client.js'
  ];

  let passed = true;
  for (const u of testUrls) {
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
      console.log('\nALL PHASE 1 VERIFICATION TESTS PASSED SUCCESSFULLY! 🎉');
      process.exitCode = 0;
    } else {
      console.error('\nHTTP verification failed.');
      process.exitCode = 1;
    }
  });
});
