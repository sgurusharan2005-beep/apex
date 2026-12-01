/**
 * Ratings & leaderboards. Routes: #/ratings/<leaderboard|history|corrections|integrity>[/<sport>]
 * Leaderboards are always per sport: ratings from different sports are never mixed.
 */

import { snapshot, can, mutate, playerName, getAdmin } from '../core/store.js';
import { esc, fmtNum, fmtDateTime } from '../core/format.js';
import { pageHeader, createTable, badge, tabs, confirmAction, toast, notice, avatar } from '../ui/components.js';
import { SPORTS, sportName, playerSports, DEFAULT_K_FACTOR } from '../core/domain.js';
import { ratingTable } from './players.js';
import { hbars, bindTooltips } from '../ui/charts.js';

const TABS = [
  { id: 'leaderboard', label: 'Leaderboards' },
  { id: 'history', label: 'Rating history' },
  { id: 'corrections', label: 'Corrections' },
  { id: 'integrity', label: 'Suspicious activity' }
];

export async function render(el, ctx) {
  const [tab = 'leaderboard', sportParam] = ctx.params;
  const snap = await snapshot();
  const pending = snap.corrections.filter((c) => c.status === 'pending');
  const flags = suspicious(snap);

  el.innerHTML = `
    ${pageHeader('Ratings & leaderboards', `Elo per sport · K-factor ${DEFAULT_K_FACTOR} · floor 100`)}
    ${tabs('ratings', TABS.map((t) => ({ ...t, count: { corrections: pending.length || undefined, integrity: flags.length || undefined }[t.id] })), tab)}
    <section id="r-body"></section>`;
  el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => (location.hash = `#/ratings/${b.dataset.tab}`)));
  const body = el.querySelector('#r-body');

  if (tab === 'leaderboard') leaderboard(body, snap, sportParam || SPORTS[0].id);
  else if (tab === 'history') {
    body.className = 'card';
    ratingTable(snap.ratingHistory, snap)(body);
  } else if (tab === 'corrections') corrections(body, snap, ctx);
  else integrity(body, snap, flags);
}

function leaderboard(host, snap, sport) {
  const rows = snap.profiles
    .filter((p) => playerSports(p).includes(sport) && p.account_status !== 'banned')
    .map((p) => ({
      ...p,
      _rating: Number(p.sports_ratings?.[sport]) || 1000,
      _games: snap.matches.filter((m) => m.sport === sport && m.status === 'completed' && (m.player1_id === p.id || m.player2_id === p.id)).length,
      _wins: snap.matches.filter((m) => m.sport === sport && m.status === 'completed' && m.reported_winner_id === p.id).length
    }))
    .sort((a, b) => b._rating - a._rating)
    .map((p, i) => ({ ...p, _rank: i + 1 }));

  const bands = [['< 900', 0, 900], ['900–1099', 900, 1100], ['1100–1299', 1100, 1300], ['1300–1499', 1300, 1500], ['1500+', 1500, 99999]].map(([label, lo, hi]) => ({
    label,
    value: rows.filter((r) => r._rating >= lo && r._rating < hi).length
  }));

  host.innerHTML = `
    <div class="seg seg-wrap" role="group" aria-label="Sport">${SPORTS.map((s) => `<a class="seg-btn ${s.id === sport ? 'is-active' : ''}" href="#/ratings/leaderboard/${s.id}" aria-current="${s.id === sport}">${esc(s.name)}</a>`).join('')}</div>
    <section class="grid-2 grid-2-wide">
      <article class="card" id="lb-table"></article>
      <article class="card"><h2 class="card-title">Rating distribution · ${esc(sportName(sport))}</h2>${hbars(bands)}
        <p class="muted small">Banned players are excluded from leaderboards.</p></article>
    </section>`;
  bindTooltips(host);
  createTable(host.querySelector('#lb-table'), {
    id: 'leaderboard',
    rows,
    exportName: `apex-leaderboard-${sport}`,
    searchKeys: ['full_name'],
    onRowClick: (r) => (location.hash = `#/players/${encodeURIComponent(r.id)}`),
    columns: [
      { key: '_rank', label: '#', cls: 'num' },
      { key: 'full_name', label: 'Player', render: (r) => `<span class="cell-player">${avatar(r.full_name, r.photo_url, 28)}<b>${esc(r.full_name || 'Unnamed')}</b>${r.is_verified ? badge('ok', '✓') : ''}</span>` },
      { key: '_rating', label: 'Rating', cls: 'num', render: (r) => `<b>${fmtNum(r._rating)}</b>` },
      { key: '_games', label: 'Games', cls: 'num' },
      { key: '_wins', label: 'Wins', cls: 'num' }
    ],
    emptyTitle: `No ${sportName(sport)} players yet`
  });
}

function corrections(host, snap, ctx) {
  const me = getAdmin();
  host.innerHTML = `${notice('Rating changes outside matches need two admins: one requests (from the player page), a different one approves. Both steps are audited.', 'info')}<div class="card" id="corr"></div>`;
  createTable(host.querySelector('#corr'), {
    id: 'corrections',
    rows: snap.corrections,
    exportName: 'apex-rating-corrections',
    initialSort: { key: 'created_at', dir: 'desc' },
    filters: [{ key: 'status', label: 'Status', value: 'pending', options: ['pending', 'approved', 'rejected'].map((v) => ({ value: v, label: v })) }],
    columns: [
      { key: 'user_id', label: 'Player', sort: (c) => playerName(snap, c.user_id), render: (c) => `<a href="#/players/${encodeURIComponent(c.user_id)}">${esc(playerName(snap, c.user_id))}</a>` },
      { key: 'sport', label: 'Sport', render: (c) => esc(sportName(c.sport)) },
      { key: 'change', label: 'Change', sort: (c) => c.requested_rating - c.current_rating, render: (c) => `${esc(c.current_rating)} → <b>${esc(c.requested_rating)}</b>` },
      { key: 'reason', label: 'Reason' },
      { key: 'requested_by', label: 'Requested by', render: (c) => esc(c.requested_by_email || String(c.requested_by).slice(0, 8)) },
      { key: 'status', label: 'Status', render: (c) => `${badge(c.status)}${c.decision_note ? `<br><small class="muted">${esc(c.decision_note)}</small>` : ''}` },
      { key: 'created_at', label: 'Requested', render: (c) => esc(fmtDateTime(c.created_at)) },
      ...(can('ratings.approve')
        ? [{
            key: 'act', label: '', nosort: true, noexport: true,
            render: (c) => c.status !== 'pending' ? '' : c.requested_by === me.user_id
              ? '<small class="muted">Needs another admin</small>'
              : `<button class="btn btn-sm" data-approve="${esc(c.id)}">Approve</button> <button class="btn btn-sm btn-ghost" data-reject="${esc(c.id)}">Reject</button>`
          }]
        : [])
    ],
    emptyTitle: 'No corrections'
  });
  host.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-approve],[data-reject]');
    if (!b) return;
    const approve = Boolean(b.dataset.approve);
    const id = b.dataset.approve || b.dataset.reject;
    const c = snap.corrections.find((x) => x.id === id);
    const ok = await confirmAction({
      title: approve ? 'Approve rating correction' : 'Reject rating correction',
      message: `${esc(playerName(snap, c.user_id))} · ${esc(sportName(c.sport))}: ${esc(c.current_rating)} → <b>${esc(c.requested_rating)}</b><br><small>Requested because: ${esc(c.reason)}</small>`,
      reasonLabel: 'Decision note (stored in the audit log)',
      confirmLabel: approve ? 'Approve & apply' : 'Reject',
      danger: !approve,
      run: (note) => mutate((a) => a.decideRatingCorrection(id, approve, note))
    });
    if (ok) {
      toast(approve ? 'Rating updated' : 'Correction rejected');
      ctx.rerender();
    }
  });
}

/**
 * Heuristics for rating abuse (win-trading / farming):
 *  - the same pair played 3+ completed matches in 7 days
 *  - a player gained 150+ points in 7 days
 */
function suspicious(snap) {
  const weekAgo = Date.now() - 7 * 86400000;
  const recent = snap.matches.filter((m) => m.status === 'completed' && new Date(m.completed_at || m.created_at).getTime() > weekAgo);
  const pairs = {};
  recent.forEach((m) => {
    const key = [m.player1_id, m.player2_id].sort().join('|') + '|' + m.sport;
    (pairs[key] = pairs[key] || []).push(m);
  });
  const flags = Object.values(pairs)
    .filter((g) => g.length >= 3)
    .map((g) => ({ kind: 'Repeated pairing', detail: `${playerName(snap, g[0].player1_id, g[0].player1_name)} & ${playerName(snap, g[0].player2_id, g[0].player2_name)} played ${g.length} ${sportName(g[0].sport)} matches in 7 days`, player: g[0].player1_id }));
  const gains = {};
  snap.ratingHistory
    .filter((h) => new Date(h.recorded_at).getTime() > weekAgo)
    .forEach((h) => {
      const k = `${h.user_id}|${h.sport}`;
      gains[k] = (gains[k] || 0) + (Number(h.delta) || 0);
    });
  Object.entries(gains)
    .filter(([, v]) => v >= 150)
    .forEach(([k, v]) => {
      const [uid, sport] = k.split('|');
      flags.push({ kind: 'Rapid rating gain', detail: `${playerName(snap, uid)} gained +${v} in ${sportName(sport)} in 7 days`, player: uid });
    });
  return flags;
}

function integrity(host, snap, flags) {
  host.className = 'card';
  host.innerHTML = `
    <h2 class="card-title">Suspicious rating activity · last 7 days</h2>
    <p class="muted small">Flags: the same pair finishing 3+ matches in a week, or a player gaining 150+ points in a week. Flags are leads, not proof.</p>
    ${flags.length
      ? `<ul class="plain">${flags.map((f) => `<li>${badge('warn', f.kind)} ${esc(f.detail)} — <a href="#/players/${encodeURIComponent(f.player)}">review player</a></li>`).join('')}</ul>`
      : `<div class="state state-empty"><strong>No suspicious patterns</strong></div>`}`;
}
