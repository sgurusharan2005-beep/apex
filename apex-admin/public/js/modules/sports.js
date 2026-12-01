/**
 * Sports management: per-sport statistics, skill levels and Elo settings.
 * The sport catalogue is defined in js/sports.js (shared with the player
 * app), so this page is read-only until a `sports` table exists.
 */

import { snapshot } from '../core/store.js';
import { esc, fmtNum } from '../core/format.js';
import { pageHeader, notice, badge } from '../ui/components.js';
import { SPORTS, SKILL_LEVELS, DEFAULT_K_FACTOR, MIN_RATING_FLOOR, playerSports } from '../core/domain.js';

export async function render(el) {
  const snap = await snapshot();

  const stats = SPORTS.map((s) => {
    const players = snap.profiles.filter((p) => playerSports(p).includes(s.id));
    const ratings = players.map((p) => Number(p.sports_ratings?.[s.id])).filter(Number.isFinite);
    const top = players.slice().sort((a, b) => (b.sports_ratings?.[s.id] || 0) - (a.sports_ratings?.[s.id] || 0))[0];
    const levels = Object.fromEntries(SKILL_LEVELS.map((l) => [l.id, 0]));
    players.forEach((p) => {
      const lvl = (p.sports_experience || []).find((e) => e.sport === s.id)?.level;
      if (lvl in levels) levels[lvl]++;
    });
    return {
      s,
      players: players.length,
      openPosts: snap.posts.filter((p) => p.sport === s.id && p.status === 'open').length,
      matches: snap.matches.filter((m) => m.sport === s.id).length,
      completed: snap.matches.filter((m) => m.sport === s.id && m.status === 'completed').length,
      avg: ratings.length ? Math.round(ratings.reduce((a, b) => a + b, 0) / ratings.length) : null,
      top,
      levels
    };
  });

  el.innerHTML = `
    ${pageHeader('Sports', `${SPORTS.length} sports live in the app`)}
    ${notice('Sports are defined in <code>js/sports.js</code>, shared by the player app and this console. Adding, disabling or re-ordering sports needs a <code>sports</code> table (planned) so it can change without a deploy.', 'info')}
    <section class="sport-grid">
      ${stats
        .map(
          (x) => `<article class="card sport-card">
        <header class="card-head"><h2>${esc(x.s.name)}</h2>${badge('active', 'Enabled')}</header>
        <p class="muted small">${esc(x.s.format)} · ${esc(x.s.description)}</p>
        <dl class="stats">
          <div><dt>Players</dt><dd>${fmtNum(x.players)}</dd></div>
          <div><dt>Open posts</dt><dd>${fmtNum(x.openPosts)}</dd></div>
          <div><dt>Matches</dt><dd>${fmtNum(x.matches)}</dd></div>
          <div><dt>Completed</dt><dd>${fmtNum(x.completed)}</dd></div>
          <div><dt>Avg rating</dt><dd>${x.avg ? fmtNum(x.avg) : '—'}</dd></div>
          <div><dt>Default rating</dt><dd>${fmtNum(x.s.defaultRating)}</dd></div>
        </dl>
        <p class="small">Skill mix: ${SKILL_LEVELS.map((l) => `${esc(l.label)} <b>${x.levels[l.id]}</b>`).join(' · ')}</p>
        <p class="small">Top player: ${x.top ? `<a href="#/players/${encodeURIComponent(x.top.id)}">${esc(x.top.full_name)}</a> (${esc(x.top.sports_ratings?.[x.s.id])})` : '—'}</p>
        <a class="btn btn-sm" href="#/ratings/leaderboard/${x.s.id}">Leaderboard</a>
      </article>`
        )
        .join('')}
    </section>

    <section class="grid-2">
      <article class="card">
        <header class="card-head"><h2>Skill levels</h2></header>
        <table class="dt"><thead><tr><th>Level</th><th>ID</th><th class="num">Starting rating</th></tr></thead><tbody>
          ${SKILL_LEVELS.map((l) => `<tr><td>${esc(l.label)}</td><td class="mono">${esc(l.id)}</td><td class="num">${{ beginner: 900, intermediate: 1200, advanced: 1500 }[l.id]}</td></tr>`).join('')}
        </tbody></table>
        <p class="muted small">Starting ratings come from the self-declared level (+25 for 3–5 years, +50 for 5+ years of experience). Custom tiers are planned.</p>
      </article>
      <article class="card">
        <header class="card-head"><h2>Elo configuration</h2>${badge('none', 'Read-only')}</header>
        <dl class="stats stats-2">
          <div><dt>K-factor</dt><dd>${DEFAULT_K_FACTOR}</dd></div>
          <div><dt>Rating floor</dt><dd>${MIN_RATING_FLOOR}</dd></div>
          <div><dt>Scope</dt><dd>Per sport</dd></div>
          <div><dt>Deltas</dt><dd>Equal & opposite</dd></div>
        </dl>
        <p class="muted small">These values live in both <code>js/services/elo.js</code> and the <code>rpc_confirm_match_result</code> database function. Changing them is a migration, not a toggle, so past and future matches stay comparable.</p>
      </article>
    </section>`;
}
