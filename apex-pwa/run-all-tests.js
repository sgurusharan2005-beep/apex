/**
 * Master QA Test Runner: APEX Application
 * Executes all test suites (Groups A through Z) end-to-end
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ENV_PATH = path.join(__dirname, 'js', 'env.js');
const ORIGINAL_ENV = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : null;
const DEMO_ENV = `window.APEX_CONFIG = window.APEX_CONFIG || {\n  supabaseUrl: '',\n  supabaseAnonKey: ''\n};\n`;

function restoreEnv() {
  if (ORIGINAL_ENV !== null) {
    fs.writeFileSync(ENV_PATH, ORIGINAL_ENV, 'utf8');
  }
}

process.on('SIGINT', () => { restoreEnv(); process.exit(130); });
process.on('SIGTERM', () => { restoreEnv(); process.exit(143); });
process.on('exit', restoreEnv);

const suites = [
  { name: 'Leaderboard and tournament rules', file: 'test-competition.mjs' },
  { name: 'Chat grouping', file: 'test-chat-grouping.mjs' },
  { name: 'Venue areas and artwork', file: 'test-turfs-extras.mjs' },
  { name: 'Locked preferences', file: 'test-profile-locks.mjs' },
  { name: 'Active-now presence', file: 'test-presence.mjs' },
  { name: 'Venue price filter', file: 'test-price-filter.mjs' },
  { name: 'Groups A & B (Setup, Guest & Sheet)', file: 'test-group-a-b.js' },
  { name: 'Groups C & D (OTP Auth & Edge Cases)', file: 'test-group-c-d.js' },
  { name: 'Groups E & F (Returning Users & Profile 100%)', file: 'test-group-e-f.js' },
  { name: 'Groups G & H (Home, 3x2 Grid & Posts Lifecycle)', file: 'test-group-g-h.js' },
  { name: 'Groups I & J (Matching, Double-Booking & Chat)', file: 'test-group-i-j.js' },
  { name: 'Groups K to N (Results, Elo, Notifs, Security, Reliability)', file: 'test-group-k-n.js' },
  { name: 'Groups O to Q (PWA, Responsive Viewports 360-1280px, Cleanup)', file: 'test-group-o-q.js' },
  { name: 'Groups R to Z (Business Rules, Safety, Privacy, CSP & Production)', file: 'test-group-r-z.js' },
  { name: 'Demo OTP flow', file: 'test-demo-otp-flow.js' },
  { name: '10-account workflow', file: 'test-10-accounts-full-workflow.js' },
  { name: 'Phase 1 reliability audit', file: 'test-phase1-fetch-audit.js' },
  { name: 'Phase 2 integrity & concurrency', file: 'test-phase2-integrity.js' },
  { name: 'Phase 3 fault injection', file: 'test-phase3-fault-injection.js' },
  { name: 'Phase 4 parallel 10-account UI', file: 'test-phase4-parallel-ui.js' },
  { name: 'Phase 5 performance & load', file: 'test-phase5-performance.js' },
  { name: 'REAL UI end-to-end (two players, phone/tablet/desktop)', file: 'test-e2e-real-ui.js' },
  { name: 'Partner Portal Phase 1 (Auth, Wizard & Verification)', file: 'test-partner-phase1.js' },
  { name: 'Partner Portal Phase 2 (Venue Management & Player Wiring)', file: 'test-partner-phase2.js' },
  { name: 'Partner Portal Phase 3 (Today, Bookings Check-In & Blocks)', file: 'test-partner-phase3.js' },
  { name: 'Partner Portal Phase 4 (Insights, Account, PWA & Tight Sync)', file: 'test-partner-phase4.js' }
];

console.log('====================================================');
console.log('   🚀 RUNNING FULL APEX REGRESSION TEST SUITE       ');
console.log('====================================================\n');

let allPassed = true;

try {
  fs.writeFileSync(ENV_PATH, DEMO_ENV, 'utf8');
  for (const suite of suites) {
    console.log(`▶ Running ${suite.name} (${suite.file})...`);
    try {
      const fullPath = path.join(__dirname, suite.file);
      execSync(`node "${fullPath}"`, { stdio: 'inherit', env: process.env });
      console.log(`✅ ${suite.name} PASSED\n`);
    } catch (err) {
      console.error(`❌ ${suite.name} FAILED!`);
      allPassed = false;
      process.exit(1);
    }
  }
} finally {
  restoreEnv();
}

if (allPassed) {
  console.log('\n====================================================');
  console.log('🏆 100% OF ALL TESTS (GROUPS A TO Z) PASSED CLEANLY!');
  console.log('====================================================');
}
