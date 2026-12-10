/**
 * APEX Admin Console — end-to-end test (demo mode, real browser)
 *
 *  0. Fails if files shared with apex-pwa have drifted (sync-shared.js)
 *  1. Seeds player-app-shaped demo data into this origin's localStorage
 *  2. Signs in as each role and checks permission-based navigation
 *  3. Visits every admin route and fails on any page error / console error
 *  4. Runs real mutations: suspend, remove post, resolve match (Elo),
 *     four-eyes rating correction, case resolution, booking cancel, broadcast
 *  5. Verifies every mutation landed in the audit log
 *
 *   node test-admin-console.js
 */

const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const { sync } = require('./sync-shared.js');

const PORT = 8000 + Math.floor(Math.random() * 900);
const BASE = `http://localhost:${PORT}`;
let failures = 0;

function check(cond, label) {
  if (cond) console.log(`  PASS: ${label}`);
  else {
    failures++;
    console.error(`  FAIL: ${label}`);
  }
}

/** Everything in public/ is downloadable: it must never hold a service_role JWT or sb_secret_ key. */
function findSecretLeaks() {
  const fs = require('fs');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  return walk(path.join(__dirname, 'public'))
    .filter((f) => /\.(js|html|css|json)$/.test(f))
    .filter((f) => {
      const src = fs.readFileSync(f, 'utf8');
      if (/sb_secret_[A-Za-z0-9_-]{10,}/.test(src)) return true;
      return (src.match(/eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/g) || []).some((jwt) => {
        try {
          return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()).role === 'service_role';
        } catch (e) {
          return false;
        }
      });
    })
    .map((f) => path.relative(__dirname, f));
}

function seed() {
  const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
  const day = 86400000;
  const d = (offsetDays) => {
    const x = new Date(Date.now() + offsetDays * day);
    const p = (n) => String(n).padStart(2, '0');
    return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`;
  };
  const profiles = [
    { id: 'u-asha', full_name: 'Asha Kumar', phone: '+910000000101', age: 27, sports_experience: [{ sport: 'badminton', level: 'advanced', years: '5_plus' }, { sport: 'tennis', level: 'beginner', years: 'under_1' }], sports_ratings: { badminton: 1550, tennis: 900 }, completion_percentage: 100, created_at: iso(2 * day) },
    { id: 'u-ravi', full_name: 'Ravi Menon', phone: '+910000000102', age: 31, sports_experience: [{ sport: 'badminton', level: 'intermediate', years: '3-5' }], sports_ratings: { badminton: 1225 }, completion_percentage: 75, created_at: iso(5 * day) },
    { id: 'u-zoya', full_name: 'Zoya Ali', phone: '+910000000103', age: 22, sports_experience: [{ sport: 'tennis', level: 'intermediate', years: '1-3' }], sports_ratings: { tennis: 1200 }, completion_percentage: 100, created_at: iso(1 * day) }
  ];
  profiles.forEach((p) => localStorage.setItem(`apex_profile_${p.id}`, JSON.stringify(p)));
  localStorage.setItem('apex_local_posts', JSON.stringify([
    { id: 'post-1', user_id: 'u-asha', sport: 'badminton', skill_level: 'advanced', place: 'Smash Arena, Adyar', scheduled_date: d(1), time_slot: 'Evening (5:00 – 8:00 PM)', status: 'open', created_at: iso(3600000) },
    { id: 'post-2', user_id: 'u-zoya', sport: 'tennis', skill_level: 'intermediate', place: 'Ace Tennis, Guindy', scheduled_date: d(-2), time_slot: 'Morning (6:00 – 9:00 AM)', status: 'open', created_at: iso(4 * day) },
    { id: 'post-3', user_id: 'u-ravi', sport: 'badminton', skill_level: 'intermediate', place: 'Shuttle Republic, Guindy', scheduled_date: d(-1), time_slot: 'Night (8:00 – 10:00 PM)', status: 'matched', created_at: iso(3 * day) }
  ]));
  localStorage.setItem('apex_local_requests', JSON.stringify([
    { id: 'req-1', post_id: 'post-1', requester_id: 'u-ravi', poster_id: 'u-asha', sport: 'badminton', status: 'pending', created_at: iso(1800000) },
    { id: 'req-2', post_id: 'post-3', requester_id: 'u-asha', poster_id: 'u-ravi', sport: 'badminton', status: 'accepted', created_at: iso(3 * day) }
  ]));
  localStorage.setItem('apex_local_matches', JSON.stringify([
    { id: 'match-stale', post_id: 'post-3', player1_id: 'u-ravi', player2_id: 'u-asha', sport: 'badminton', venue: 'Shuttle Republic', scheduled_date: d(-1), time_slot: 'Night (8:00 – 10:00 PM)', status: 'active', result_status: 'pending_confirmation', reported_winner_id: 'u-ravi', reported_by_id: 'u-ravi', created_at: iso(3 * day), updated_at: iso(3 * day) },
    { id: 'match-done', post_id: null, player1_id: 'u-asha', player2_id: 'u-zoya', sport: 'tennis', venue: 'Ace', scheduled_date: d(-3), time_slot: 'Morning', status: 'completed', result_status: 'confirmed', reported_winner_id: 'u-zoya', player1_rating_before: 916, player1_rating_after: 900, player2_rating_before: 1184, player2_rating_after: 1200, rating_delta: 16, completed_at: iso(3 * day), created_at: iso(4 * day) }
  ]));
  localStorage.setItem('apex_local_reports', JSON.stringify([
    { id: 'rep-1', reporter_id: 'u-zoya', reported_user_id: 'u-ravi', reason: 'no_show', details: 'Did not turn up', created_at: iso(day) }
  ]));
  localStorage.setItem('apex_partner_record_u-owner', JSON.stringify({
    partner: { id: 'u-owner', business_name: 'Net Zone', contact_name: 'Meera', status: 'pending_review', submitted_at: iso(day) },
    turf: { id: 'turf-netzone', name: 'Net Zone Courts', area: 'Adyar', city: 'Chennai', is_active: false }
  }));
  localStorage.setItem('apex_local_turf_bookings', JSON.stringify([
    { id: 'bk-1', code: 'APX-TEST1', user_id: 'u-asha', turf_id: 'turf-adyar-smash', turf_name: 'Smash Arena', sport: 'badminton', date: d(2), slot: '18:00', price: 350, payment: 'pay_at_venue', status: 'confirmed', created_at: iso(7200000) }
  ]));
}

async function signIn(page, role) {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => sessionStorage.clear());
  await page.goto(`${BASE}/`);
  await page.selectOption('select[name=role]', role);
  await page.click('#demo-form button[type=submit]');
  await page.waitForSelector('.sidebar');
}

async function go(page, hash) {
  await page.evaluate((h) => (location.hash = h), hash);
  await page.waitForFunction(() => !document.querySelector('#main .spinner'));
  await page.waitForTimeout(120);
}

async function confirmWithReason(page, reason = 'Automated admin test action', typed = null) {
  await page.waitForSelector('.modal');
  if (await page.$('.modal textarea[name=reason]')) await page.fill('.modal textarea[name=reason]', reason);
  if (typed) await page.fill('.modal input[name=typed]', typed);
  await page.click('.modal button[type=submit]');
  await page.waitForSelector('.modal', { state: 'detached' });
  await page.waitForFunction(() => !document.querySelector('#main .spinner'));
}

(async () => {
  const server = spawn(process.execPath, [path.join(__dirname, 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'pipe' });
  await new Promise((r) => server.stdout.once('data', r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  // Always test in demo mode, whatever keys env.js ships with: never touch live data
  await page.route('**/js/env.js', (route) => route.fulfill({ contentType: 'application/javascript', body: "window.APEX_CONFIG = { supabaseUrl: '', supabaseAnonKey: '' };" }));
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));

  try {
    console.log('\n[0] Separate app: shared files match apex-pwa');
    const drift = sync({ check: true });
    check(drift.length === 0, drift.length ? `shared files in sync (drifted: ${drift.join(', ')}; run node apex-admin/sync-shared.js)` : 'shared files in sync with apex-pwa');
    check(findSecretLeaks().length === 0, `no service_role / secret key anywhere in public/ ${findSecretLeaks().join(', ')}`);

    console.log('\n[1] Serving & demo sign-in');
    const res = await page.goto(`${BASE}/`);
    check(res.headers()['x-frame-options'] === 'DENY', 'served with X-Frame-Options: DENY');
    for (const p of ['/server.js', '/test-admin-console.js', '/README.md', '/sync-shared.js', '/../apex-pwa/index.html', '/%2e%2e/server.js']) {
      check((await page.request.get(BASE + p)).status() >= 400, `not served: ${p}`);
    }
    await page.evaluate(seed);
    await signIn(page, 'super_admin');
    check(await page.isVisible('text=Demo · this browser'), 'demo mode is clearly labelled');

    console.log('\n[2] Every route renders without errors');
    const routes = ['dashboard', 'analytics', 'players', 'players/u-asha', 'players/u-asha/sports', 'players/u-asha/matches', 'players/u-asha/notes',
      'sports', 'matchmaking/posts', 'matchmaking/requests', 'matchmaking/queue', 'matchmaking/settings', 'matches/all', 'matches/review',
      'matches/all/match-done', 'ratings/leaderboard/badminton', 'ratings/history', 'ratings/corrections', 'ratings/integrity',
      'turfs/venues', 'turfs/bookings', 'turfs/utilisation', 'safety', 'safety/blocks', 'safety/case/rep-1', 'partners', 'communication',
      'payments', 'subscriptions', 'tournaments', 'marketing', 'support', 'audit', 'settings'];
    for (const r of routes) {
      const before = errors.length;
      await go(page, `#/${r}`);
      const failed = await page.$('#main .state-error');
      check(!failed && errors.length === before, `#/${r}`);
    }
    await go(page, '#/dashboard');
    const total = await page.textContent('.kpi:first-child .kpi-value');
    check(total.trim() === '3', `dashboard counts 3 seeded players (got ${total.trim()})`);
    check((await page.textContent('.attention')).includes('Match results need review'), 'stale confirmation surfaces in Needs attention');

    console.log('\n[3] Mutations');
    // Suspend a player (reason required)
    await go(page, '#/players/u-zoya');
    await page.click('[data-act=suspend]');
    await page.click('.modal button[type=submit]');
    check(await page.isVisible('.modal .form-error'), 'empty reason is rejected');
    await confirmWithReason(page, 'Repeated no-shows reported');
    const zoya = await page.evaluate(() => JSON.parse(localStorage.getItem('apex_admin_profile_meta'))['u-zoya']);
    check(zoya.account_status === 'suspended', 'player suspended');
    const post2 = await page.evaluate(() => JSON.parse(localStorage.getItem('apex_local_posts')).find((p) => p.id === 'post-2'));
    check(post2.status === 'cancelled', "suspended player's open post was closed");

    // Remove a post
    await go(page, '#/matchmaking/posts');
    await page.click('[data-cancel-post="post-1"]');
    await confirmWithReason(page, 'Duplicate listing');
    const post1 = await page.evaluate(() => JSON.parse(localStorage.getItem('apex_local_posts')).find((p) => p.id === 'post-1'));
    check(post1.status === 'cancelled', 'post removed');

    // Resolve the stale match: award to Asha (Elo applied, original report kept)
    await go(page, '#/matches/review/match-stale');
    await page.click('[data-resolve]');
    await page.check('.modal input[name=decision][value="u-asha"]');
    await confirmWithReason(page, 'Both players confirmed by phone that Asha won');
    const m = await page.evaluate(() => JSON.parse(localStorage.getItem('apex_local_matches')).find((x) => x.id === 'match-stale'));
    const asha = await page.evaluate(() => JSON.parse(localStorage.getItem('apex_profile_u-asha')));
    const ravi = await page.evaluate(() => JSON.parse(localStorage.getItem('apex_profile_u-ravi')));
    check(m.status === 'completed' && m.reported_winner_id === 'u-asha', 'match resolved for awarded winner');
    check(asha.sports_ratings.badminton > 1550 && ravi.sports_ratings.badminton < 1225, `Elo applied (Asha ${asha.sports_ratings.badminton}, Ravi ${ravi.sports_ratings.badminton})`);
    check(asha.sports_ratings.badminton - 1550 === 1225 - ravi.sports_ratings.badminton, 'Elo deltas are equal and opposite');
    const res1 = await page.evaluate(() => JSON.parse(localStorage.getItem('apex_admin_match_resolutions'))[0]);
    check(res1.original_reported_winner_id === 'u-ravi', 'original submitted result preserved');

    // Four-eyes: operations admin requests, same admin cannot approve, super admin approves
    await signIn(page, 'operations_admin');
    check(!(await page.isVisible('a[data-route=audit]')), 'operations admin cannot see Audit Log');
    await go(page, '#/players/u-zoya');
    await page.click('[data-act=rating]');
    await page.fill('.modal input[name=rating]', '1300');
    await confirmWithReason(page, 'Rating seeded from wrong level at signup');
    await go(page, '#/ratings/corrections');
    check(!(await page.$('[data-approve]')), 'requester cannot approve own correction');
    await signIn(page, 'super_admin');
    await go(page, '#/ratings/corrections');
    await page.click('[data-approve]');
    await confirmWithReason(page, 'Verified against signup form');
    const zoyaProf = await page.evaluate(() => JSON.parse(localStorage.getItem('apex_profile_u-zoya')));
    check(zoyaProf.sports_ratings.tennis === 1300, 'approved correction applied');

    // Resolve the safety case
    await go(page, '#/safety/case/rep-1');
    await page.selectOption('#case-form select[name=status]', 'resolved');
    await page.fill('#case-form textarea[name=note]', 'Warned player; first offence');
    await page.click('#case-form button[type=submit]');
    await page.waitForFunction(() => document.querySelector('#main')?.textContent.includes('Resolution'));
    check(true, 'safety case resolved with note');

    // Cancel a booking
    await go(page, '#/turfs/bookings');
    await page.click('[data-cancel-booking="bk-1"]');
    await confirmWithReason(page, 'Venue closed for maintenance');
    const bk = await page.evaluate(() => JSON.parse(localStorage.getItem('apex_local_turf_bookings'))[0]);
    check(bk.status === 'cancelled', 'booking cancelled');

    // Broadcast (suspended Zoya excluded)
    await go(page, '#/communication');
    await page.fill('#bc input[name=title]', 'Courts reopened');
    await page.fill('#bc textarea[name=body]', 'Smash Arena is open again from Monday.');
    await page.click('#bc button[type=submit]');
    await confirmWithReason(page);
    const notifs = await page.evaluate(() => JSON.parse(localStorage.getItem('apex_local_notifications')).filter((n) => n.type === 'announcement'));
    check(notifs.length === 2 && !notifs.some((n) => n.user_id === 'u-zoya'), 'announcement sent to 2 active players only');

    // Matching settings must total 100
    await go(page, '#/matchmaking/settings');
    await page.fill('input[name=skill_weight]', '60');
    await page.click('#mm-settings button[type=submit]');
    check((await page.textContent('#mm-settings .form-error')).includes('100'), 'weights not totalling 100 are rejected');

    // Approve a venue partner
    await go(page, '#/partners');
    await page.click('[data-decide=approved][data-id=u-owner]');
    await confirmWithReason(page);
    const owner = await page.evaluate(() => JSON.parse(localStorage.getItem('apex_partner_record_u-owner')));
    check(owner.partner.status === 'approved' && owner.turf.is_active === true, 'partner approved and venue live');
    // Every decision needs a reason
    await page.click('[data-decide=suspended][data-id=u-owner]');
    await page.click('.modal button[type=submit]');
    check(await page.isVisible('.modal .form-error'), 'suspending without a reason is rejected');
    await confirmWithReason(page, 'Venue closed for inspection');

    console.log('\n[4] Audit trail');
    const audit = await page.evaluate(() => JSON.parse(localStorage.getItem('apex_admin_audit')).map((a) => a.action));
    ['player.status', 'post.cancel', 'match.award', 'rating.correction_requested', 'rating.correction_approved', 'report.update', 'booking.cancel', 'comms.broadcast', 'partner.approved', 'partner.suspended'].forEach((a) =>
      check(audit.includes(a), `audit has ${a}`)
    );
    await go(page, '#/audit');
    check((await page.$$('#audit tbody tr')).length > 0, 'audit log page lists entries');

    console.log('\n[5] RBAC');
    await signIn(page, 'moderator');
    check(!(await page.isVisible('a[data-route=turfs]')), 'moderator has no Turfs menu');
    await go(page, '#/turfs');
    check(await page.isVisible('text=No access'), 'moderator blocked from #/turfs by URL');
    check(!(await page.isVisible('a[data-route=partners]')), 'moderator has no Partners menu');
    await signIn(page, 'finance_admin');
    await go(page, '#/payments');
    check(await page.isVisible('text=Needed before it can go live'), 'planned module is explicit, not mocked');

    console.log('\n[6] Mobile layout');
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, 'super_admin');
    await go(page, '#/players');
    check(await page.isVisible('.nav-toggle'), 'mobile nav toggle visible');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(overflow <= 1, `no horizontal overflow on 390px (${overflow}px)`);

    check(errors.length === 0, `no console/page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  } catch (e) {
    failures++;
    console.error('  FAIL: unexpected error', e);
  } finally {
    await browser.close();
    server.kill();
  }
  console.log(failures ? `\n❌ Admin console: ${failures} failure(s)` : '\n✅ Admin console: all checks passed');
  process.exit(failures ? 1 : 0);
})();
