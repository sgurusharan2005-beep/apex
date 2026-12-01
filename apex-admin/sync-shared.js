/**
 * The admin console is a separate app, but a few modules must match the
 * player app exactly (Elo maths, sports list, turf catalog, Supabase client,
 * brand fonts). They are copied - never edited - into public/.
 *
 *   node sync-shared.js          copy from ../apex-pwa
 *   node sync-shared.js --check  exit 1 if any copy has drifted (run by the test)
 *
 * Change these files in apex-pwa, then run the sync.
 */
const fs = require('fs');
const path = require('path');

const PLAYER_APP = path.resolve(__dirname, '../apex-pwa');
const PUBLIC = path.resolve(__dirname, 'public');

// player-app path -> admin public path
const SHARED = {
  'js/services/elo.js': 'js/shared/elo.js',
  'js/sports.js': 'js/shared/sports.js',
  'js/icons.js': 'js/shared/icons.js', // imported by sports.js
  'js/turf-catalog.js': 'js/shared/turf-catalog.js',
  'js/vendor/supabase.js': 'js/vendor/supabase.js',
  'fonts/space-grotesk-400.woff2': 'fonts/space-grotesk-400.woff2',
  'fonts/space-grotesk-600.woff2': 'fonts/space-grotesk-600.woff2',
  'fonts/space-grotesk-700.woff2': 'fonts/space-grotesk-700.woff2',
  'icons/favicon-32.png': 'favicon-32.png'
};

function sync({ check = false } = {}) {
  const drift = [];
  for (const [from, to] of Object.entries(SHARED)) {
    const src = path.join(PLAYER_APP, from);
    const dest = path.join(PUBLIC, to);
    if (!fs.existsSync(src)) throw new Error(`Missing in player app: ${from}`);
    const same = fs.existsSync(dest) && fs.readFileSync(src).equals(fs.readFileSync(dest));
    if (same) continue;
    if (check) drift.push(to);
    else {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
      console.log(`synced ${from} -> public/${to}`);
    }
  }
  return drift;
}

module.exports = { sync, SHARED };

if (require.main === module) {
  const check = process.argv.includes('--check');
  const drift = sync({ check });
  if (check && drift.length) {
    console.error(`Shared files out of date: ${drift.join(', ')}\nRun: node apex-admin/sync-shared.js`);
    process.exit(1);
  }
  console.log(check ? 'Shared files are in sync with apex-pwa' : 'Sync complete');
}
