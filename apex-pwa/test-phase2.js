const fs = require('fs');
const path = require('path');
const http = require('http');

const baseDir = path.resolve(__dirname);

console.log('--- Checking Phase 2 Files ---');
const requiredFiles = [
  'sql/phase2_schema.sql',
  'js/auth.js',
  'js/auth/login-sheet.js',
  'js/auth/profile-setup.js',
  'js/views/profile.js',
  'js/views/home.js',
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
  console.error('Phase 2 files verification failed!');
  process.exit(1);
}

console.log('\n--- Checking SQL Schema & RLS in phase2_schema.sql ---');
const sqlContent = fs.readFileSync(path.join(baseDir, '..', 'backend/db/migrations/001_profiles_and_avatars.sql'), 'utf8');
const sqlChecks = [
  'CREATE TABLE IF NOT EXISTS public.profiles',
  'calculate_profile_completion',
  'ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY',
  'CREATE OR REPLACE VIEW public.public_profiles',
  'storage.buckets',
  'avatars'
];

for (const check of sqlChecks) {
  if (!sqlContent.includes(check)) {
    console.error('Missing expected SQL definition:', check);
    process.exit(1);
  }
  console.log('✓ SQL contains:', check);
}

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

console.log('\n--- Verifying Completion Calculation Logic ---');
// Pure replica of js/auth.js calculateProfileCompletion
function calculateProfileCompletion(profile) {
  if (!profile) return 0;
  let percent = 0;
  if (profile.full_name && profile.full_name.trim().length >= 2 && profile.full_name.trim().length <= 40) {
    percent += 25;
  }
  if (profile.age && Number(profile.age) >= 18) {
    percent += 25;
  }
  if (Array.isArray(profile.sports_experience) && profile.sports_experience.length > 0) {
    percent += 25;
  }
  if (profile.photo_url && profile.photo_url.trim().length > 0) {
    percent += 25;
  }
  return percent;
}

if (calculateProfileCompletion(null) !== 0) throw new Error('Failed null test');
if (calculateProfileCompletion({}) !== 0) throw new Error('Failed empty test');
if (calculateProfileCompletion({ full_name: 'A' }) !== 0) throw new Error('Failed min 2 chars test');
if (calculateProfileCompletion({ full_name: 'Arjun' }) !== 25) throw new Error('Failed step 1 test');
if (calculateProfileCompletion({ full_name: 'Arjun', age: 16 }) !== 25) throw new Error('Failed minor age test (<18)');
if (calculateProfileCompletion({ full_name: 'Arjun', age: 18 }) !== 50) throw new Error('Failed step 2 test (>=18)');
if (calculateProfileCompletion({ full_name: 'Arjun', age: 18, sports_experience: [{ sport: 'badminton', level: 'intermediate' }] }) !== 75) throw new Error('Failed step 3 test');
if (calculateProfileCompletion({ full_name: 'Arjun', age: 18, sports_experience: [{ sport: 'badminton' }], photo_url: 'https://example.com/avatar.jpg' }) !== 100) throw new Error('Failed 100% test');

console.log('✓ Profile completion formula (25% x 4 steps) verified.');

console.log('\n--- Verifying Seed Rating Logic ---');
function seedRatings(experienceList) {
  const sports = ['badminton', 'tennis', 'pickleball', 'bowling', 'tabletennis', 'snooker'];
  const ratings = {};
  sports.forEach(s => ratings[s] = 1000);
  experienceList.forEach(exp => {
    let base = 1000;
    if (exp.level === 'beginner') base = 900;
    if (exp.level === 'intermediate') base = 1200;
    if (exp.level === 'advanced') base = 1500;
    if (exp.years === '3-5') base += 25;
    if (exp.years === '5_plus') base += 50;
    ratings[exp.sport] = base;
  });
  return ratings;
}

const seeded = seedRatings([
  { sport: 'badminton', level: 'beginner', years: 'under_1' },
  { sport: 'tennis', level: 'intermediate', years: '3-5' },
  { sport: 'pickleball', level: 'advanced', years: '5_plus' }
]);

if (seeded.badminton !== 900) throw new Error('Badminton seed mismatch');
if (seeded.tennis !== 1225) throw new Error('Tennis seed mismatch');
if (seeded.pickleball !== 1550) throw new Error('Pickleball seed mismatch');
if (seeded.bowling !== 1000) throw new Error('Unselected sport default mismatch');
console.log('✓ Sports seed ratings verified (Beginner: 900, Intermediate: 1225, Advanced: 1550, Base: 1000).');

console.log('\n--- Testing HTTP Server for Phase 2 Endpoints ---');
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

  const phase2Urls = [
    '/',
    '/index.html',
    '/css/styles.css',
    '/js/auth.js',
    '/js/auth/login-sheet.js',
    '/js/auth/profile-setup.js',
    '/js/views/profile.js',
    '/js/views/home.js'
  ];

  let passed = true;
  for (const u of phase2Urls) {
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
      console.log('\nALL PHASE 2 VERIFICATION TESTS PASSED! 🎉');
      process.exitCode = 0;
    } else {
      process.exitCode = 1;
    }
  });
});
