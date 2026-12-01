/**
 * Dashboard — command center. Every number is computed from live data
 * (Supabase or this browser's demo data). Nothing is fabricated.
 */

import { snapshot, api, can, playerName } from '../core/store.js';
import { esc, fmtNum, fmtPct, fmtMoney, timeAgo, localDateStr, daysAgo } from '../core/format.js';
import { pageHeader, kpi, notice, badge } from '../ui/components.js';
import { hbars, columns, bindTooltips, dailySeries } from '../ui/charts.js';
import { SPORTS, sportName, needsReview, isPostExpiredButOpen } from '../core/domain.js';
import { icon } from '../ui/icons.js';

const RANGES = [
  { id: '1', label: 'Today' },
  { id: '7', label: '7 days' },
  { id: '30', label: '30 days' },
  { id: 'all', label: 'All time' }
];
let range = '30';

function inRange(ts) {
  if (range === 'all') return true;
  if (!ts) return false;
  const start = range === '1' ? new Date(new Date().setHours(0, 0, 0, 0)) : daysAgo(Number(range));
  return new Date(ts) >= start;
}

export async function render(el, ctx) {
  const snap = await snapshot();
  const today = localDateStr();

  const players = snap.profiles;
  const newPlayers = players.filter((p) => inRange(p.created_at));
  const activeMatches = snap.matches.filter((m) => m.status === 'active');
  const matchesInRange = snap.matches.filter((m) => inRange(m.created_at));
  const completed = matchesInRange.filter((m) => m.status === 'completed');
  const cancelled = matchesInRange.filter((m) => m.status === 'cancelled');
  const closed = completed.length + cancelled.length;
  const pendingReq = snap.requests.filter((r) => r.status === 'pending');
  const postsInRange = snap.posts.filter((p) => inRange(p.created_at));
  const matchedPosts = postsInRange.filter((p) => p.status === 'matched');
  const bookings = snap.bookings.filter((b) => b.status === 'confirmed' && inRange(b.created_at));
  const bookedValue = bookings.reduce((s, b) => s + (Number(b.price) || 0), 0);
  const openReports = snap.reports.filter((r) => ['open', 'investigating'].includes(r.status));
  const review = snap.matches.filter(needsReview);
  const stalePosts = snap.posts.filter((p) => isPostExpiredButOpen(p, today));
  const pendingCorrections = snap.corrections.filter((c) => c.status === 'pending');
  const activePlayerIds = new Set();
  [...snap.posts, ...snap.requests.map((r) => ({ user_id: r.requester_id, created_at: r.created_at })), ...snap.matches.flatMap((m) => [{ user_id: m.player1_id, created_at: m.updated_at || m.created_at }, { user_id: m.player2_id, created_at: m.updated_at || m.created_at }])]
    .filter((x) => inRange(x.created_at))
    .forEach((x) => activePlayerIds.add(x.user_id));

  const sportCounts = SPORTS.map((s) => ({
    label: s.name,
    value: matchesInRange.filter((m) => m.sport === s.id).length,
    sub: `${snap.posts.filter((p) => p.sport === s.id && p.status === 'open').length} open posts`
  })).sort((a, b) => b.value - a.value);

  const areaCounts = {};
  snap.posts.filter((p) => inRange(p.created_at)).forEach((p) => {
    const area = String(p.place || 'Unknown').split(',').pop().trim();
    areaCounts[area] = (areaCounts[area] || 0) + 1;
  });
  const areas = Object.entries(areaCounts).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 6);

  const missingJoinDates = players.filter((p) => !p.created_at).length;

  const attention = [
    { show: can('matches.read'), n: review.length, label: 'Match results need review', hint: 'Disputed or unconfirmed > 48h', href: '#/matches/review' },
    { show: can('safety.read'), n: openReports.length, label: 'Open safety reports', hint: 'Open or investigating', href: '#/safety' },
    { show: can('ratings.read'), n: pendingCorrections.length, label: 'Rating corrections awaiting approval', hint: 'Four-eyes rule', href: '#/ratings/corrections' },
    { show: can('matchmaking.read'), n: stalePosts.length, label: 'Past-date posts still open', hint: 'Run the expiry sweep', href: '#/matchmaking/posts' }
  ].filter((a) => a.show);

  // Live activity feed from real rows
  const feed = [
    ...snap.profiles.filter((p) => p.created_at).map((p) => ({ at: p.created_at, text: `${p.full_name || 'New player'} registered`, tag: 'player' })),
    ...snap.posts.map((p) => ({ at: p.created_at, text: `${playerName(snap, p.user_id, p.poster_name)} posted ${sportName(p.sport)} at ${p.place || '—'}`, tag: 'post' })),
    ...snap.matches.map((m) => ({ at: m.completed_at || m.created_at, text: `${playerName(snap, m.player1_id, m.player1_name)} vs ${playerName(snap, m.player2_id, m.player2_name)} · ${sportName(m.sport)}`, tag: m.status })),
    ...snap.bookings.map((b) => ({ at: b.created_at, text: `Booking ${b.code || ''} at ${b.turf_name}`, tag: b.status })),
    ...snap.reports.map((r) => ({ at: r.created_at, text: `Report filed against ${playerName(snap, r.reported_user_id)}`, tag: r.status }))
  ]
    .filter((x) => x.at)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, 12);

  el.innerHTML = `
    ${pageHeader('Overview', `Data as of ${new Date(snap.fetchedAt).toLocaleTimeString()} · ${api().mode === 'demo' ? 'demo data in this browser' : 'live Supabase data'}`,
      `<div class="seg" role="group" aria-label="Date range">${RANGES.map((r) => `<button class="seg-btn ${r.id === range ? 'is-active' : ''}" data-range="${r.id}" aria-pressed="${r.id === range}">${r.label}</button>`).join('')}</div>`)}
    ${api().mode === 'demo' ? notice('Demo mode: figures reflect players and games created in <strong>this browser</strong> via the player app. Connect Supabase for platform-wide numbers.', 'warn') : ''}
    ${(snap.warnings || []).length ? notice(`Some data could not be loaded: ${esc(snap.warnings.join(' · '))}`, 'warn') : ''}

    <section class="kpis kpis-4" aria-label="Key metrics">
      ${kpi({ label: 'Total players', value: fmtNum(players.length), hint: `+${fmtNum(newPlayers.length)} in range` })}
      ${kpi({ label: 'Active players', value: fmtNum(activePlayerIds.size), hint: 'Posted, requested or played in range' })}
      ${kpi({ label: 'Active matches', value: fmtNum(activeMatches.length), hint: 'Scheduled, not finished' })}
      ${kpi({ label: 'Completed matches', value: fmtNum(completed.length), hint: 'Created in range' })}
      ${kpi({ label: 'Pending requests', value: fmtNum(pendingReq.length), hint: 'Awaiting poster response' })}
      ${kpi({ label: 'Match success rate', value: closed ? fmtPct((completed.length / closed) * 100) : '—', hint: 'Completed ÷ (completed + cancelled)' })}
      ${kpi({ label: 'Post → match', value: postsInRange.length ? fmtPct((matchedPosts.length / postsInRange.length) * 100) : '—', hint: `${fmtNum(matchedPosts.length)} of ${fmtNum(postsInRange.length)} posts matched` })}
      ${kpi({ label: 'Turf bookings', value: fmtNum(bookings.length), hint: `${fmtMoney(bookedValue)} booked value · pay at venue` })}
    </section>

    <section class="grid-2">
      <article class="card">
        <header class="card-head"><h2>Needs attention</h2></header>
        <ul class="attention">${attention
          .map((a) => `<li><a href="${a.href}" class="${a.n ? 'has-items' : ''}"><strong class="att-n">${fmtNum(a.n)}</strong><span><b>${esc(a.label)}</b><small>${esc(a.hint)}</small></span>${icon('arrowRight', 16)}</a></li>`)
          .join('')}</ul>
      </article>
      <article class="card">
        <header class="card-head"><h2>Live activity</h2><span class="muted small">Latest 12 events</span></header>
        ${feed.length
          ? `<ul class="feed">${feed.map((f) => `<li><span class="feed-dot feed-${esc(f.tag)}"></span><span class="feed-text">${esc(f.text)}</span><time class="muted small">${esc(timeAgo(f.at))}</time></li>`).join('')}</ul>`
          : '<p class="chart-empty">No activity yet</p>'}
      </article>
    </section>

    <section class="grid-2">
      <article class="card">
        <header class="card-head"><h2>New registrations · last 30 days</h2></header>
        ${columns(dailySeries(players.map((p) => p.created_at), 30))}
        ${missingJoinDates ? `<p class="muted small">${fmtNum(missingJoinDates)} demo profiles have no join date and are not plotted.</p>` : ''}
      </article>
      <article class="card">
        <header class="card-head"><h2>Matches by sport</h2><span class="muted small">${esc(RANGES.find((r) => r.id === range).label)}</span></header>
        ${hbars(sportCounts)}
      </article>
    </section>

    <section class="grid-2">
      <article class="card">
        <header class="card-head"><h2>Game posts by area</h2><span class="muted small">Top 6 · ${esc(RANGES.find((r) => r.id === range).label)}</span></header>
        ${hbars(areas)}
      </article>
      <article class="card" id="health">
        <header class="card-head"><h2>System health</h2></header>
        <p class="muted small">Checking…</p>
      </article>
    </section>`;

  bindTooltips(el);
  el.querySelectorAll('[data-range]').forEach((b) =>
    b.addEventListener('click', () => {
      range = b.dataset.range;
      ctx.rerender();
    })
  );

  try {
    const checks = await api().health();
    if (!ctx.isCurrent()) return;
    el.querySelector('#health').innerHTML = `<header class="card-head"><h2>System health</h2></header>
      <ul class="health">${checks.map((c) => `<li>${badge(c.status, c.status === 'ok' ? 'OK' : c.status === 'warn' ? 'Check' : 'Down')}<span><b>${esc(c.name)}</b><small>${esc(c.detail)}</small></span></li>`).join('')}</ul>`;
  } catch (e) {
    el.querySelector('#health p').textContent = `Health check failed: ${e.message}`;
  }
}
