/**
 * Master QA Test Runner: APEX Application
 * Executes all test suites (Groups A through Z) end-to-end
 */

const { execSync } = require('child_process');
const path = require('path');

const suites = [
  { name: 'Groups A & B (Setup, Guest & Sheet)', file: 'test-group-a-b.js' },
  { name: 'Groups C & D (OTP Auth & Edge Cases)', file: 'test-group-c-d.js' },
  { name: 'Groups E & F (Returning Users & Profile 100%)', file: 'test-group-e-f.js' },
  { name: 'Groups G & H (Home, 3x2 Grid & Posts Lifecycle)', file: 'test-group-g-h.js' },
  { name: 'Groups I & J (Matching, Double-Booking & Chat)', file: 'test-group-i-j.js' },
  { name: 'Groups K to N (Results, Elo, Notifs, Security, Reliability)', file: 'test-group-k-n.js' },
  { name: 'Groups O to Q (PWA, Responsive Viewports 360-1280px, Cleanup)', file: 'test-group-o-q.js' },
  { name: 'Groups R to Z (Business Rules, Safety, Privacy, CSP & Production)', file: 'test-group-r-z.js' }
];

console.log('====================================================');
console.log('   🚀 RUNNING FULL APEX REGRESSION TEST SUITE       ');
console.log('====================================================\n');

let allPassed = true;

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

if (allPassed) {
  console.log('\n====================================================');
  console.log('🏆 100% OF ALL TESTS (GROUPS A TO Z) PASSED CLEANLY!');
  console.log('====================================================');
}
