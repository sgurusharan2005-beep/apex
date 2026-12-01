/**
 * Analytics & BI: acquisition, engagement, conversion funnel, retention,
 * sport popularity, match quality and safety — all computed from real rows.
 */

import { snapshot } from '../core/store.js';
import { esc, fmtNum, fmtPct, daysAgo } from '../core/format.js';
import { pageHeader, kpi, notice } from '../ui/components.js';
import { SPORTS, playerSports } from '../core/domain.js';
import { hbars, line, columns, bindTooltips, dailySeries } from '../ui/charts.js';

export async function render(el) {
  const snap = await snapshot();
  const posts = snap.posts;
  const reqd = new Set(snap.requests.map((r) => r.post_id));
  const matchedPosts = posts.filter((p) => p.status === 'matched');
  const matchByPost = Object.fromEntries(snap.matches.filter((m) => m.post_id).map((m) => [m.post_id, m]));
  const completedFromPosts = matchedPosts.filter((p) => matchByPost[p.id]?.status === 'completed');
  const funnel = [
    { label: 'Game posts', value: posts.length },
    { label: 'Received a request', value: posts.filter((p) => reqd.has(p.id)).length },
    { label: 'Matched', value: matchedPosts.length },
    { label: 'Played & confirmed', value: completedFromPosts.length }
  ];

  // Retention: players active (post/request/match) in 2+ distinct weeks
  const weeks = {};
  const touch = (uid, ts) => {
    if (!uid || !ts) return;
    const w = Math.floor(new Date(ts).getTime() / (7 * 86400000));
    (weeks[uid] = weeks[uid] || new Set()).add(w);
  };
  posts.forEach((p) => touch(p.user_id, p.created_at));
  snap.requests.forEach((r) => touch(r.requester_id, r.created_at));
  snap.matches.forEach((m) => {
    touch(m.player1_id, m.created_at);
    touch(m.player2_id, m.created_at);
  });
  const engaged = Object.keys(weeks).length;
  const returning = Object.values(weeks).filter((s) => s.size >= 2).length;
  const active7 = new Set();
  const cutoff = daysAgo(7);
  posts.filter((p) => new Date(p.created_at) >= cutoff).forEach((p) => active7.add(p.user_id));
  snap.requests.filter((r) => new Date(r.created_at) >= cutoff).forEach((r) => active7.add(r.requester_id));

  // Match quality: rating gap between opponents at confirmation
  const gaps = snap.matches
    .filter((m) => m.status === 'completed' && m.player1_rating_before != null)
    .map((m) => Math.abs(m.player1_rating_before - m.player2_rating_before));
  const avgGap = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : null;
  const closeGames = gaps.filter((g) => g <= 200).length;

  // Growth: cumulative players over 60 days
  const daily = dailySeries(snap.profiles.map((p) => p.created_at), 60);
  const before = snap.profiles.filter((p) => p.created_at && new Date(p.created_at) < daysAgo(60)).length;
  let run = before;
  const cumulative = daily.map((d) => ({ ...d, value: (run += d.value) }));

  const sportPop = SPORTS.map((s) => ({
    label: s.name,
    value: snap.profiles.filter((p) => playerSports(p).includes(s.id)).length,
    sub: `${snap.matches.filter((m) => m.sport === s.id && m.status === 'completed').length} completed matches`
  })).sort((a, b) => b.value - a.value);

  const reasons = {};
  snap.reports.forEach((r) => (reasons[r.reason] = (reasons[r.reason] || 0) + 1));
  const ages = [['18–24', 18, 25], ['25–34', 25, 35], ['35–44', 35, 45], ['45+', 45, 200]].map(([label, lo, hi]) => ({
    label,
    value: snap.profiles.filter((p) => p.age >= lo && p.age < hi).length
  }));

  el.innerHTML = `
    ${pageHeader('Analytics', 'Acquisition, engagement, conversion and match quality')}
    ${snap.profiles.length < 20 ? notice('Small sample: percentages will swing a lot until there are more players.', 'info') : ''}
    <section class="kpis">
      ${kpi({ label: 'Players active in last 7 days', value: fmtNum(active7.size), hint: 'Posted or requested a game' })}
      ${kpi({ label: 'Returning players', value: engaged ? fmtPct((returning / engaged) * 100) : '—', hint: `${fmtNum(returning)} of ${fmtNum(engaged)} active in 2+ weeks` })}
      ${kpi({ label: 'Post → played', value: posts.length ? fmtPct((completedFromPosts.length / posts.length) * 100, 1) : '—', hint: 'Posts that became a confirmed game' })}
      ${kpi({ label: 'Avg. rating gap', value: avgGap === null ? '—' : `${Math.round(avgGap)} pts`, hint: gaps.length ? `${fmtPct((closeGames / gaps.length) * 100)} of games within 200 pts` : 'Lower = fairer matches' })}
    </section>
    <section class="grid-2">
      <article class="card"><h2 class="card-title">Matchmaking funnel</h2>${hbars(funnel, { max: Math.max(funnel[0].value, 1) })}
        <p class="muted small">Each step as a share of all posts: ${funnel.slice(1).map((f) => `${esc(f.label)} ${posts.length ? fmtPct((f.value / posts.length) * 100) : '—'}`).join(' · ')}</p></article>
      <article class="card"><h2 class="card-title">Total players · last 60 days</h2>${line(cumulative)}</article>
    </section>
    <section class="grid-2">
      <article class="card"><h2 class="card-title">Players per sport</h2>${hbars(sportPop)}</article>
      <article class="card"><h2 class="card-title">Players by age</h2>${hbars(ages)}</article>
    </section>
    <section class="grid-2">
      <article class="card"><h2 class="card-title">Game posts per day · last 30 days</h2>${columns(dailySeries(posts.map((p) => p.created_at), 30))}</article>
      <article class="card"><h2 class="card-title">Safety reports by reason</h2>${hbars(Object.entries(reasons).map(([label, value]) => ({ label: label.replace(/_/g, ' '), value })).sort((a, b) => b.value - a.value))}</article>
    </section>
    <p class="muted small">Revenue analytics will appear once payments are integrated (see Payments).</p>`;
  bindTooltips(el);
}
