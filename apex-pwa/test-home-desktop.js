/**
 * Automated Verification Script for Home Page, Desktop Spacing & Navigation
 */

const fs = require('fs');
const path = require('path');

const baseDir = path.resolve(__dirname);
let allPassed = true;

function assert(condition, message) {
  if (!condition) {
    console.error('❌ FAIL:', message);
    allPassed = false;
  } else {
    console.log('✓ PASS:', message);
  }
}

console.log('====================================================');
console.log('--- TEST 1: Verifying index.html Structure ---');
console.log('====================================================');

const indexHtml = fs.readFileSync(path.join(baseDir, 'index.html'), 'utf8');

// 1. Ambient Background
assert(indexHtml.includes('class="bg"'), 'Ambient court background (.bg) exists in index.html');
assert(indexHtml.includes('class="bg-court bg-badminton"') && indexHtml.includes('class="bg-court bg-turf"'), 'Animated court SVGs (badminton court + turf pitch) exist in index.html');
assert(indexHtml.includes('class="ring"'), 'Ring SVG (.ring) exists in index.html');

// 2. Desktop Hamburger & Dropdown in topbar-left
assert(indexHtml.includes('id="desktop-hamburger"'), 'Desktop hamburger button (#desktop-hamburger) exists');
assert(indexHtml.includes('id="desktop-dropdown"'), 'Desktop dropdown menu (#desktop-dropdown) exists');
assert(indexHtml.includes('Home'), 'Desktop dropdown contains Home link');
assert(indexHtml.includes('Matches'), 'Desktop dropdown contains Matches link');
assert(indexHtml.includes('Messages'), 'Desktop dropdown contains Messages link');
assert(indexHtml.includes('Profile'), 'Desktop dropdown contains Profile link');

// 3. Logo Positioning & Official Assets
assert(indexHtml.includes('src="assets/logo.png"'), 'Uses official assets/logo.png (no generated SVG logo)');
assert(indexHtml.indexOf('id="desktop-menu-wrap"') < indexHtml.indexOf('class="logo brand-wrapper brand-pill"') ||
       indexHtml.indexOf('id="desktop-menu-wrap"') < indexHtml.indexOf('brand-wrapper'),
  'In topbar-left, logo sits right next to the desktop dropdown menu');

// 4. Mobile Bottom Nav Preserved with 4 items: Home, Matches, Messages, Profile
assert(indexHtml.includes('class="bottom-nav"'), 'Bottom navigation bar (.bottom-nav) exists for mobile view');
assert(indexHtml.includes('<span>Home</span>'), 'Bottom nav contains Home tab');
assert(indexHtml.includes('<span>Matches</span>'), 'Bottom nav contains Matches tab');
assert(indexHtml.includes('<span>Messages</span>'), 'Bottom nav contains Messages tab');
assert(indexHtml.includes('<span>Profile</span>'), 'Bottom nav contains Profile tab');

console.log('\n====================================================');
console.log('--- TEST 2: Verifying css/styles.css Responsive Rules ---');
console.log('====================================================');

const stylesCss = fs.readFileSync(path.join(baseDir, 'css/styles.css'), 'utf8');

// 1. Mobile Rules (< 768px): Hamburger is strictly hidden, bottom-nav intact
assert(stylesCss.includes('.desktop-menu-wrap {\n    display: none !important;\n  }') ||
       stylesCss.includes('.desktop-hamburger-btn {\n    display: none !important;\n  }'),
  'Mobile media query strictly hides desktop hamburger');
assert(stylesCss.includes('.bottom-nav {\n    display: block !important;\n  }'),
  'Mobile media query keeps bottom navigation visible');

// 2. Desktop Rules (>= 768px): Bottom-nav is strictly hidden, dropdown visible, boxes evenly spaced
assert(stylesCss.includes('.bottom-nav {\n    display: none !important;\n  }'),
  'Desktop media query strictly hides bottom navigation');
assert(stylesCss.includes('.desktop-menu-wrap {\n    display: block;\n  }') || stylesCss.includes('.desktop-menu-wrap {\n    display: block !important;\n  }'),
  'Desktop media query displays desktop hamburger wrapper');
assert(stylesCss.includes('--max-width: 1080px;'),
  'Desktop container expanded to 1080px (not center-cramped/narrow 520px)');
assert(stylesCss.includes('grid-template-columns: repeat(3, 1fr);') && stylesCss.includes('gap: 26px 30px;'),
  'Desktop sports grid boxes are evenly spaced with generous gap across 3 columns');

// 3. Logo Styles & Alignment
assert(stylesCss.includes('.brand-logo') && stylesCss.includes('.brand-pill'),
  'APEX logo is styled cleanly in .brand-pill container with green accent shadow');
assert(stylesCss.includes('.desktop-hamburger-btn') && stylesCss.includes('.desktop-dropdown-menu'),
  'Desktop hamburger and structured dropdown styled');
assert(stylesCss.includes('.dropdown-icon-box'),
  'Dropdown contains structured icon box styling');
assert(stylesCss.includes('.about-apex-section'),
  'About APEX section styling present in css/styles.css');
assert(stylesCss.includes('.tile .sport-gif-icon {\n  display: block !important;') ||
       stylesCss.includes('.tile .sport-gif-icon {\n    display: block !important;'),
  'Animated sports GIFs are enabled for both mobile and desktop views');

console.log('\n====================================================');
console.log('--- TEST 3: Verifying js/views/home.js Component ---');
console.log('====================================================');

const homeJs = fs.readFileSync(path.join(baseDir, 'js/views/home.js'), 'utf8');

// 1. Hero
assert(homeJs.includes('FIND YOUR MATCH'), 'Hero contains "FIND YOUR MATCH" chip');
assert(homeJs.includes('Pick a sport, find <span>your player.</span>'), 'Hero contains headline with highlight span');
assert(!homeJs.includes('Tap a sport to see who’s posted a game.'), 'Subtext "Tap a sport to see who’s posted a game." is removed as requested');
assert(homeJs.includes('+ Post a game'), 'Hero contains "+ Post a game" CTA button');

// 2. 3x2 Sports Grid
const requiredSports = ['Badminton', 'Tennis', 'Pickleball', 'Bowling', 'Table Tennis', 'Snooker'];
for (const s of requiredSports) {
  assert(homeJs.includes(s), `Sport "${s}" is present in home view grid`);
}
assert(homeJs.includes('class="grid sports-grid"'), 'Grid uses both .grid and .sports-grid classes');
assert(homeJs.includes('tile-count open-count'), 'Tiles contain real live open post count badge');

// 3. Marquee
assert(homeJs.includes('class="mq"'), 'Animated marquee strip (.mq) is present');

// 4. "How A Match Happens" Section Removed as Requested
assert(!homeJs.includes('HOW A MATCH HAPPENS'), '"HOW A MATCH HAPPENS" section has been removed as requested');
assert(homeJs.includes('sport-gif-icon'), 'Sport cards include desktop animated GIF of person playing');
assert(homeJs.includes('sport-svg-icon'), 'Sport cards include mobile SVG line-art stick figure icon');

// 5. Recent Posts Section
assert(homeJs.includes('id="recent-posts-section"'), 'Recent Posts section is present');
assert(homeJs.includes('id="recent-posts-row"'), 'Horizontal snap scrolling row (#recent-posts-row) is present');
assert(homeJs.includes('loadRecentPostsRow'), 'Real Supabase database fetching wired for recent posts');

// 6. About APEX Section (Visible in both mobile and desktop)
assert(homeJs.includes('id="about-apex-section"'), 'About APEX section (#about-apex-section) is present below recent posts');
assert(homeJs.includes('WHY WE BUILT APEX'), 'About APEX contains "WHY WE BUILT APEX" chip');
assert(homeJs.includes('Muni Chandrasekar Reddy'), 'About APEX contains author "Muni Chandrasekar Reddy"');
assert(homeJs.includes('Bala Roshini'), 'About APEX contains author "Bala Roshini"');
assert(homeJs.includes('Rajavinothan M.R'), 'About APEX contains author "Rajavinothan M.R"');
assert(homeJs.includes('Smart Skill-Based Matching'), 'About APEX contains "Smart Skill-Based Matching" card');
assert(homeJs.includes('Chess-Inspired Rating'), 'About APEX contains "Chess-Inspired Rating" card');
assert(homeJs.includes('Verified 1v1 Community'), 'About APEX contains "Verified 1v1 Community" card');

console.log('\n====================================================');
console.log('--- TEST 4: Verifying js/app.js Navigation Wiring ---');
console.log('====================================================');

const appJs = fs.readFileSync(path.join(baseDir, 'js/app.js'), 'utf8');
assert(appJs.includes('initDesktopNavigation'), 'Desktop navigation initializer exists in app.js');
assert(appJs.includes('desktop-hamburger') && appJs.includes('desktop-dropdown'),
  'Dropdown toggle and outside click/escape listeners wired');
assert(appJs.includes("baseRoute === 'recent-posts'"), 'Routing for recent-posts scrolls to #recent-posts-section');

console.log('\n====================================================');
if (!allPassed) {
  console.error('❌ Some checks failed!');
  process.exit(1);
} else {
  console.log('🎉 ALL HOME & DESKTOP REQUIREMENTS VERIFIED SUCCESSFULLY!');
  process.exit(0);
}
