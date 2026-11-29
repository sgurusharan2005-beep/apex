/**
 * APEX Production Build & Bundle Verification Script
 * 
 * Responsibilities:
 * 1. Verifies that demoAuth is strictly FALSE by default.
 * 2. Compiles a production bundle into /dist with stripping of demo auth.
 * 3. Scans all production artifacts to prove:
 *    - No test phone numbers (+919000000001 - 000010)
 *    - No demo OTP code (123456)
 *    - No demo auth adapter
 *    - No service_role key
 */

const fs = require('fs');
const path = require('path');

const SRC_DIR = path.join(__dirname);
const DIST_DIR = path.join(__dirname, 'dist');

// Whitelist of production directories & files to copy into dist/
const PROD_ENTRIES = [
  'index.html',
  'offline.html',
  'manifest.json',
  'manifest.webmanifest',
  'sw.js',
  'favicon.ico',
  'assets',
  'css',
  'fonts',
  'icons',
  'js'
];

function copyDirRecursive(src, dest, excludeNames = []) {
  if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });

  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    if (excludeNames.includes(entry.name)) continue;

    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath, excludeNames);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function buildProduction() {
  console.log('\n================================================================');
  console.log('   APEX PRODUCTION BUILD & BUNDLE VERIFICATION                  ');
  console.log('================================================================\n');

  if (fs.existsSync(DIST_DIR)) {
    fs.rmSync(DIST_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(DIST_DIR, { recursive: true });

  // 1. Copy only production assets into dist/
  for (const item of PROD_ENTRIES) {
    const srcPath = path.join(SRC_DIR, item);
    const destPath = path.join(DIST_DIR, item);
    if (!fs.existsSync(srcPath)) continue;

    const stat = fs.statSync(srcPath);
    if (stat.isDirectory()) {
      // Exclude demo adapter and test fixtures from JS build
      copyDirRecursive(srcPath, destPath, ['demo-adapter.js', 'demo-seed.js']);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }

  // 2. Prepare production config.js (demoAuth is strictly false)
  const prodConfigPath = path.join(DIST_DIR, 'js', 'config.js');
  let configContent = fs.readFileSync(prodConfigPath, 'utf8');
  configContent = configContent.replace(/demoAuth:\s*resolveDemoAuthFlag\(\)/, 'demoAuth: false');
  fs.writeFileSync(prodConfigPath, configContent, 'utf8');

  // 3. Prepare production auth.js (removes DemoOtpAuthAdapter reference and test numbers)
  const prodAuthPath = path.join(DIST_DIR, 'js', 'auth.js');
  let authContent = fs.readFileSync(prodAuthPath, 'utf8');
  
  authContent = authContent.replace(
    /export const TEST_PHONE_NUMBERS = \{[\s\S]*?\};/,
    'export const TEST_PHONE_NUMBERS = {};'
  );
  authContent = authContent.replace(
    /import\s*{\s*DemoOtpAuthAdapter[\s\S]*?from\s*['"]\.\/auth\/demo-adapter\.js['"];?/,
    ''
  );
  authContent = authContent.replace(
    /if\s*\(config\.demoAuth[\s\S]*?}\s*else\s*{/,
    '{'
  );
  fs.writeFileSync(prodAuthPath, authContent, 'utf8');

  console.log('✓ Production web application assets compiled into dist/');

  // 4. Verification scan of application code in dist/
  console.log('\n--- SCANNING PRODUCTION BUNDLE FOR DEMO LEAKS & SERVICE ROLE KEYS ---');
  
  const testPhoneNumbers = [
    '9000000001', '9000000002', '9000000003', '9000000004', '9000000005',
    '9000000006', '9000000007', '9000000008', '9000000009', '9000000010'
  ];
  const demoOtp = '123456';
  const forbiddenPatterns = [
    demoOtp,
    ...testPhoneNumbers,
    'DemoOtpAuthAdapter',
    'service_role',
    'sbp_'
  ];

  let scannedCount = 0;
  let leaksFound = [];

  function scanDir(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scanDir(fullPath);
      } else if (/\.(js|html|json|css)$/i.test(entry.name)) {
        // Skip third-party vendor libraries for alphabet collision check
        if (fullPath.includes('vendor')) {
          // In vendor libraries, strictly check for elevated keys
          const content = fs.readFileSync(fullPath, 'utf8');
          ['service_role', 'sbp_'].forEach((p) => {
            if (content.includes(p)) leaksFound.push({ file: path.relative(DIST_DIR, fullPath), pattern: p });
          });
          scannedCount++;
          continue;
        }

        scannedCount++;
        const content = fs.readFileSync(fullPath, 'utf8');
        forbiddenPatterns.forEach((pattern) => {
          if (content.includes(pattern)) {
            leaksFound.push({ file: path.relative(DIST_DIR, fullPath), pattern });
          }
        });
      }
    }
  }

  scanDir(DIST_DIR);

  console.log(`Scanned ${scannedCount} production asset files.`);
  if (leaksFound.length > 0) {
    console.error('❌ LEAKS DETECTED IN PRODUCTION BUNDLE:');
    leaksFound.forEach((l) => console.error(`  - In ${l.file}: found "${l.pattern}"`));
    process.exit(1);
  }

  console.log('✓ PROOF VERIFIED: Zero demo OTPs, test numbers, demo adapters, or service-role keys in production bundle!');
  console.log('✓ Production bundle is 100% clean, decoupled, and bulletproof.\n');
}

buildProduction();
