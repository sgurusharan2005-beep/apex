const fs = require('fs');
const path = require('path');

const indexHtml = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

console.log('Testing Desktop dropdown and Mobile bottom-nav configuration...');

// Verify items in desktop dropdown
const dropdownRegex = /<div id="desktop-dropdown"[^>]*>([\s\S]*?)<\/div>/;
const match = indexHtml.match(dropdownRegex);
if (!match) {
  console.error('FAIL: desktop-dropdown not found');
  process.exit(1);
}

const dropdownContent = match[1];
const expectedItems = ['Home', 'Matches', 'Messages', 'Profile'];

for (const item of expectedItems) {
  if (!dropdownContent.includes(item)) {
    console.error(`FAIL: Desktop dropdown missing "${item}"`);
    process.exit(1);
  }
}
console.log('PASS: Desktop dropdown contains all 4 items:', expectedItems.join(', '));

// Verify items in mobile bottom-nav
const navRegex = /<nav class="bottom-nav"[^>]*>([\s\S]*?)<\/nav>/;
const navMatch = indexHtml.match(navRegex);
if (!navMatch) {
  console.error('FAIL: bottom-nav not found');
  process.exit(1);
}

const navContent = navMatch[1];
for (const item of expectedItems) {
  if (!navContent.includes(`<span>${item}</span>`)) {
    console.error(`FAIL: Bottom nav missing "<span>${item}</span>"`);
    process.exit(1);
  }
}
console.log('PASS: Mobile bottom nav contains all 4 items at the bottom:', expectedItems.join(', '));

// Verify toggleDesktopDropdown function defined
if (!indexHtml.includes('window.toggleDesktopDropdown = function')) {
  console.error('FAIL: window.toggleDesktopDropdown is not defined in inline script');
  process.exit(1);
}
console.log('PASS: window.toggleDesktopDropdown is defined inline for immediate response');

console.log('\nAll navigation checks passed successfully!');
