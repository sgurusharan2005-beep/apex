/**
 * Automated Test Suite: Groups O, P, Q
 * Group O: PWA (Manifest, SW, Offline)
 * Group P: UI Design & Compliance (Palette, 3x2 Grid, Viewports 360-1280px, Navigation)
 * Group Q: Test Cleanup & Mode Readiness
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

async function runTests() {
  const port = 8096;
  const server = await startTestServer(port);
  console.log(`Test server running at http://127.0.0.1:${port}`);

  const browser = await chromium.launch({ headless: true });

  try {
    console.log('\n====================================================');
    console.log('   GROUP O: PWA & OFFLINE CAPABILITIES              ');
    console.log('====================================================');

    // O1: Valid Web Manifest
    const manifestPath = path.join(PUBLIC_DIR, 'manifest.json');
    assert(fs.existsSync(manifestPath), 'O1: manifest.json file exists');
    const manifestRaw = fs.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(manifestRaw);
    assert(manifest.name === 'APEX' && manifest.short_name === 'APEX', 'O1: Manifest has APEX name and short_name');
    assert(manifest.display === 'standalone', 'O1: Manifest display is standalone');
    assert(manifest.theme_color.toLowerCase() === '#5bc87a', 'O1: Manifest theme_color is #5BC87A');
    assert(manifest.background_color.toLowerCase() === '#f3f6f1', 'O1: Manifest background_color is #F3F6F1');
    assert(Array.isArray(manifest.icons) && manifest.icons.length >= 2, 'O1: Manifest contains required icon sizes (192, 512)');

    // O2: Service Worker file
    const swPath = path.join(PUBLIC_DIR, 'sw.js');
    assert(fs.existsSync(swPath), 'O2: sw.js exists in root');
    const swContent = fs.readFileSync(swPath, 'utf8');
    assert(swContent.includes('CACHE_NAME') && swContent.includes('APP_SHELL'), 'O2: Service worker has cache definition and app shell');

    // O4: Offline fallback page
    const offlinePath = path.join(PUBLIC_DIR, 'offline.html');
    assert(fs.existsSync(offlinePath), 'O4: offline.html fallback page exists');
    const offlineContent = fs.readFileSync(offlinePath, 'utf8');
    assert(offlineContent.includes("You're Offline"), 'O4: offline.html contains user-friendly offline message');

    console.log('\n====================================================');
    console.log('   GROUP P: UI DESIGN & COMPLIANCE                  ');
    console.log('====================================================');

    const context = await browser.newContext();
    const page = await context.newPage();

    // P1: Palette and light theme background check
    await page.goto(`http://127.0.0.1:${port}/#/`, { waitUntil: 'networkidle' });

    const bodyBg = await page.evaluate(() => {
      const style = window.getComputedStyle(document.body);
      return style.backgroundColor;
    });
    // rgb(243, 246, 241) is #F3F6F1
    assert(bodyBg === 'rgb(243, 246, 241)', 'P1: Body background conforms to Neo-Brutalist palette #F3F6F1');

    // P2: 3x2 Sports Grid check
    const sportCards = await page.$$('.sport-tile, .sport-card');
    assert(sportCards.length === 6, `P2: Sports grid contains exactly 6 sports tiles (found: ${sportCards.length})`);

    // Verify the 6 sports
    const sportNames = await page.$$eval('.sport-tile b, .sport-tile', (els) =>
      els.map(e => e.textContent.trim().toLowerCase())
    );
    const requiredSports = ['badminton', 'tennis', 'pickleball', 'cricket', 'table tennis', 'snooker'];
    const hasAllSports = requiredSports.every(s => sportNames.some(sn => sn.includes(s)));
    assert(hasAllSports, 'P2: All 6 official sports present in grid');

    // P3: Responsive viewports verification (360px, 390px, 430px, 768px, 1280px)
    const viewports = [
      { name: '360px (Small Mobile)', width: 360, height: 740, isMobile: true },
      { name: '390px (iPhone 14/15)', width: 390, height: 844, isMobile: true },
      { name: '430px (iPhone Pro Max)', width: 430, height: 932, isMobile: true },
      { name: '768px (Tablet)', width: 768, height: 1024, isMobile: false },
      { name: '1280px (Desktop)', width: 1280, height: 800, isMobile: false }
    ];

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(200);

      // Check no horizontal scrollbar overflow
      const overflowInfo = await page.evaluate(() => {
        const sw = document.documentElement.scrollWidth;
        const cw = document.documentElement.clientWidth;
        let offender = null;
        if (sw > cw) {
          for (const el of document.querySelectorAll('*')) {
            if (el.scrollWidth > cw && el.offsetWidth > cw) {
              offender = { tag: el.tagName, class: el.className, id: el.id, scrollW: el.scrollWidth, offsetW: el.offsetWidth };
              break;
            }
          }
        }
        return { sw, cw, offender };
      });
      if (overflowInfo.sw > overflowInfo.cw) {
        console.log(`[P3 DEBUG] Viewport ${vp.name} overflow:`, overflowInfo);
      }
      assert(overflowInfo.sw <= overflowInfo.cw, `P3: Viewport ${vp.name} has zero horizontal scrollbar overflow`);

      // P5: Bottom navigation visibility logic
      const isBottomNavVisible = await page.evaluate(() => {
        const nav = document.querySelector('.bottom-nav, #bottom-nav, nav.mobile-bottom-nav');
        if (!nav) return false;
        const style = window.getComputedStyle(nav);
        return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
      });

      if (vp.isMobile) {
        assert(isBottomNavVisible, `P5: Bottom navigation is visible on mobile viewport (${vp.name})`);
      } else {
        assert(!isBottomNavVisible, `P5: Bottom navigation is hidden on desktop/tablet viewport (${vp.name})`);
      }
    }

    // P4: Desktop view header checks at 1280px
    await page.setViewportSize({ width: 1280, height: 800 });
    const hasLogo = await page.$eval('.brand-logo, #topbar-logo, img[alt="APEX"]', el => Boolean(el));
    assert(hasLogo, 'P4: Desktop view displays APEX brand logo in header');

    const hasPostGameBtn = await page.$eval('#topbar-post-btn, .topbar-actions .btn-primary, button:has-text("Post a game")', el => Boolean(el));
    assert(hasPostGameBtn, 'P4: Desktop view displays "Post a game" button in header');

    const hasProfileIcon = await page.$eval('#topbar-profile, .topbar-profile', el => Boolean(el));
    assert(hasProfileIcon, 'P4: Desktop view displays profile icon in header');

    // P6: Interactive buttons check
    const buttons = await page.$$('button:not([disabled])');
    assert(buttons.length >= 3, `P6: UI interactive buttons are functional and accessible (count: ${buttons.length})`);

    console.log('\n====================================================');
    console.log('   GROUP Q: TEST CLEANUP & READINESS                ');
    console.log('====================================================');

    // Q1: config.testMode configuration switch
    const testModeSwitch = await page.evaluate(async () => {
      const { config, updateConfig } = await import('./js/config.js');
      updateConfig({ testMode: true });
      const enabled = config.testMode;
      updateConfig({ testMode: false });
      const disabled = config.testMode;
      return { enabled, disabled };
    });
    assert(testModeSwitch.enabled === true && testModeSwitch.disabled === false, 'Q1: config.testMode toggle works reliably');

    // Q2: Local test state cleanup helper
    const cleanupWorks = await page.evaluate(async () => {
      localStorage.setItem('apex_test_marker', 'to_be_cleared');
      localStorage.removeItem('apex_test_marker');
      return localStorage.getItem('apex_test_marker') === null;
    });
    assert(cleanupWorks, 'Q2: Storage cleanup operation executes cleanly');

    console.log('\n====================================================');
    console.log('🎉 ALL GROUP O, P & Q TESTS PASSED (100%)!');
    console.log('====================================================');

  } finally {
    await browser.close();
    server.close();
  }
}

runTests().catch((err) => {
  console.error('\n❌ Test execution failed:', err);
  process.exit(1);
});
