/**
 * Matchmaking: game posts, requests, integrity queue and engine settings.
 * Routes: #/matchmaking/<posts|requests|queue|settings>
 */

import { snapshot, can, mutate, playerName } from '../core/store.js';
import { esc, fmtNum, fmtDate, fmtPct, timeAgo, localDateStr } from '../core/format.js';
import { summarizeMatchmaking } from '../core/matchmaking-insights.js';
import { pageHeader, createTable, badge, tabs, confirmAction, toast, kpi, notice } from '../ui/components.js';
import { sportName, sportOptions, isPostExpiredButOpen, findDoubleBookings, findDuplicateRequests } from '../core/domain.js';

const TABS = [
  { id: 'posts', label: 'Game posts' },
  { id: 'requests', label: 'Requests' },
  { id: 'queue', label: 'Integrity queue' },
  { id: 'insights', label: 'Insights' },
  { id: 'settings', label: 'Engine settings' }
];

let insightDays = 30;

export async function render(el, ctx) {
  const tab = ctx.params[0] || 'posts';
  const snap = await snapshot();
  const today = localDateStr();
  const insight = tab === 'insights'
    ? summarizeMatchmaking(snap.posts, snap.requests, { days: insightDays, today })
    : null;

  const open = snap.posts.filter((p) => p.status === 'open' && !isPostExpiredButOpen(p, today));
  const stale = snap.posts.filter((p) => isPostExpiredButOpen(p, today));
  const pending = snap.requests.filter((r) => r.status === 'pending');
  const conflicts = findDoubleBookings(snap.matches);
  const dupes = findDuplicateRequests(snap.requests);
  const decided = snap.requests.filter((r) => ['accepted', 'declined'].includes(r.status));
  const acceptRate = decided.length ? Math.round((decided.filter((r) => r.status === 'accepted').length / decided.length) * 100) : null;

  el.innerHTML = `
    ${pageHeader('Matchmaking', 'Open game posts, requests and matching engine health',
      can('matchmaking.write') ? `<button class="btn btn-sm" data-sweep>Expire past-date posts${stale.length ? ` (${stale.length})` : ''}</button>` : '')}
    <section class="kpis">
      ${kpi({ label: 'Open posts', value: fmtNum(open.length), hint: 'Upcoming, still looking' })}
      ${kpi({ label: 'Pending requests', value: fmtNum(pending.length) })}
      ${kpi({ label: 'Request acceptance', value: acceptRate === null ? '—' : `${acceptRate}%`, hint: 'Accepted ÷ (accepted + declined)' })}
      ${kpi({ label: 'Integrity flags', value: fmtNum(conflicts.length + dupes.length + stale.length), tone: conflicts.length + dupes.length + stale.length ? 'warn' : '' })}
    </section>
    ${tabs('mm', TABS.map((t) => ({ ...t, count: { posts: snap.posts.length, requests: snap.requests.length, queue: conflicts.length + dupes.length + stale.length }[t.id] })), tab)}
    <section class="card" id="mm-body"></section>`;

  el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => (location.hash = `#/matchmaking/${b.dataset.tab}`)));
  el.querySelector('[data-sweep]')?.addEventListener('click', async () => {
    const ok = await confirmAction({
      title: 'Expire past-date posts',
      message: 'Marks every open post whose date has passed as <b>expired</b>. Same as the scheduled <code>expire_outdated_posts()</code> job.',
      requireReason: false,
      confirmLabel: 'Run sweep',
      run: () => mutate((a) => a.expirePosts())
    });
    if (ok !== null) {
      toast(`${ok === true ? 0 : ok} post(s) expired`);
      ctx.rerender();
    }
  });

  const body = el.querySelector('#mm-body');
  if (tab === 'posts') postsTab(body, snap, today, ctx);
  else if (tab === 'requests') requestsTab(body, snap);
  else if (tab === 'queue') queueTab(body, snap, stale, conflicts, dupes);
  else if (tab === 'insights') insightsTab(body, insight, insightDays, ctx);
  else settingsTab(body, snap, ctx);
}

function formatDuration(ms) {
  if (ms === null) return '—';
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder ? `${hours}h ${remainder}m` : `${hours}h`;
}

function insightsTab(host, insight, days, ctx) {
  host.innerHTML = `
    ${notice('Observed outcomes for posts created in the selected period. This is historical funnel analytics; it does not rank or change player-facing matches. The admin snapshot is capped at 5,000 posts and requests.', 'info')}
    <div class="seg" role="group" aria-label="Post cohort period" style="margin: 16px 0;">
      ${[7, 30, 90].map((n) => `<button type="button" class="seg-btn ${n === days ? 'is-active' : ''}" data-insight-days="${n}" aria-pressed="${n === days}">Last ${n} days</button>`).join('')}
    </div>
    <section class="kpis kpis-4">
      ${kpi({ label: 'Posts created', value: fmtNum(insight.postCount), hint: `Last ${days} days` })}
      ${kpi({ label: 'Posts with requests', value: fmtPct(insight.requestRate), hint: `${fmtNum(insight.postsWithRequests)} of ${fmtNum(insight.postCount)}` })}
      ${kpi({ label: 'Matched posts', value: fmtPct(insight.matchRate), hint: `${fmtNum(insight.matchedPosts)} of ${fmtNum(insight.postCount)}` })}
      ${kpi({ label: 'Request acceptance', value: fmtPct(insight.acceptanceRate), hint: `${fmtNum(insight.acceptedRequestCount)} accepted of ${fmtNum(insight.decidedRequestCount)} decided` })}
      ${kpi({ label: 'Median response time', value: formatDuration(insight.medianResponseMs), hint: 'Accepted or declined requests' })}
      ${kpi({ label: 'Pending >24 hours', value: fmtNum(insight.pendingOver24h.length), tone: insight.pendingOver24h.length ? 'warn' : '' })}
      ${kpi({ label: 'Open posts, no requests >48h', value: fmtNum(insight.unrequestedOpenPosts.length), tone: insight.unrequestedOpenPosts.length ? 'warn' : '' })}
    </section>
    <section class="card" style="margin-top: 16px;">
      <header class="card-head"><h2>Funnel by sport</h2><span class="muted small">Post cohort outcomes</span></header>
      <div id="mm-insights-sports"></div>
    </section>
    <section class="grid-2" style="margin-top: 16px;">
      <article class="card">
        <header class="card-head"><h2>Requests waiting over 24 hours</h2></header>
        ${insight.pendingOver24h.length ? `<ul class="plain">${insight.pendingOver24h.slice(0, 8).map(({ post, ageHours }) => `
          <li><b>${esc(sportName(post?.sport))}</b> · ${esc(post?.place || 'Location not set')}<br>
            <small class="muted">Waiting ${fmtNum(ageHours)}h · game ${esc(fmtDate(post?.scheduled_date))}</small>
          </li>`).join('')}</ul>` : '<p class="muted small">No requests have been waiting longer than 24 hours.</p>'}
        ${insight.pendingOver24h.length > 8 ? `<a class="btn btn-sm" href="#/matchmaking/requests">Review all ${fmtNum(insight.pendingOver24h.length)} pending requests</a>` : ''}
      </article>
      <article class="card">
        <header class="card-head"><h2>Open posts without requests</h2></header>
        ${insight.unrequestedOpenPosts.length ? `<ul class="plain">${insight.unrequestedOpenPosts.slice(0, 8).map((post) => `
          <li><b>${esc(sportName(post.sport))}</b> · ${esc(post.place || 'Location not set')}<br>
            <small class="muted">Posted ${esc(timeAgo(post.created_at))} · game ${esc(fmtDate(post.scheduled_date))}</small>
          </li>`).join('')}</ul>` : '<p class="muted small">No open posts are both older than 48 hours and without a request.</p>'}
        ${insight.unrequestedOpenPosts.length > 8 ? `<a class="btn btn-sm" href="#/matchmaking/posts">Review all ${fmtNum(insight.unrequestedOpenPosts.length)} posts</a>` : ''}
      </article>
    </section>`;

  createTable(host.querySelector('#mm-insights-sports'), {
    id: 'matchmaking-insights',
    rows: insight.bySport,
    exportName: `apex-matchmaking-insights-${days}d`,
    initialSort: { key: 'posts', dir: 'desc' },
    emptyTitle: 'No posts in this period',
    columns: [
      { key: 'sport', label: 'Sport', render: (row) => esc(sportName(row.sport)) },
      { key: 'posts', label: 'Posts', cls: 'num' },
      { key: 'requestedPosts', label: 'With requests', cls: 'num' },
      { key: 'matchedPosts', label: 'Matched', cls: 'num' },
      { key: 'requests', label: 'Requests', cls: 'num' },
      { key: 'acceptanceRate', label: 'Acceptance', cls: 'num', render: (row) => fmtPct(row.acceptanceRate) }
    ]
  });

  host.querySelectorAll('[data-insight-days]').forEach((button) => {
    button.addEventListener('click', () => {
      insightDays = Number(button.dataset.insightDays);
      ctx.rerender();
    });
  });
}

function postsTab(host, snap, today, ctx) {
  createTable(host, {
    id: 'posts',
    rows: snap.posts.map((p) => ({ ...p, _state: isPostExpiredButOpen(p, today) ? 'expired_open' : p.status, _req: snap.requests.filter((r) => r.post_id === p.id).length })),
    exportName: 'apex-game-posts',
    searchKeys: ['place', 'note', (p) => playerName(snap, p.user_id, p.poster_name)],
    initialSort: { key: 'created_at', dir: 'desc' },
    filters: [
      { key: 'sport', label: 'Sport', options: sportOptions() },
      { key: 'skill_level', label: 'Skill', options: ['beginner', 'intermediate', 'advanced'].map((v) => ({ value: v, label: v })) },
      { key: '_state', label: 'Status', value: '', options: [['open', 'Open'], ['expired_open', 'Past date, still open'], ['matched', 'Matched'], ['expired', 'Expired'], ['cancelled', 'Cancelled']].map(([value, label]) => ({ value, label })) }
    ],
    columns: [
      { key: 'poster', label: 'Posted by', sort: (p) => playerName(snap, p.user_id, p.poster_name), render: (p) => `<a href="#/players/${encodeURIComponent(p.user_id)}">${esc(playerName(snap, p.user_id, p.poster_name))}</a>` },
      { key: 'sport', label: 'Sport', render: (p) => esc(sportName(p.sport)) },
      { key: 'skill_level', label: 'Skill' },
      { key: 'place', label: 'Place' },
      { key: 'scheduled_date', label: 'When', render: (p) => `${esc(fmtDate(p.scheduled_date))}<br><small class="muted">${esc(p.time_slot)}</small>` },
      { key: '_req', label: 'Requests', cls: 'num' },
      { key: '_state', label: 'Status', render: (p) => (p._state === 'expired_open' ? badge('warn', 'Past date') : badge(p.status)) },
      { key: 'created_at', label: 'Posted', render: (p) => esc(timeAgo(p.created_at)) },
      ...(can('matchmaking.write')
        ? [{ key: 'act', label: '', nosort: true, noexport: true, render: (p) => (p.status === 'open' ? `<button class="btn btn-sm btn-ghost" data-cancel-post="${esc(p.id)}">Remove</button>` : '') }]
        : [])
    ],
    emptyTitle: 'No game posts yet'
  });
  host.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-cancel-post]');
    if (!b) return;
    const ok = await confirmAction({
      title: 'Remove game post',
      message: 'Cancels the post and all its pending requests. The poster is notified with your reason.',
      confirmLabel: 'Remove post',
      danger: true,
      run: (reason) => mutate((a) => a.cancelPost(b.dataset.cancelPost, reason))
    });
    if (ok) {
      toast('Post removed');
      ctx.rerender();
    }
  });
}

function requestsTab(host, snap) {
  const postById = Object.fromEntries(snap.posts.map((p) => [p.id, p]));
  createTable(host, {
    id: 'requests',
    rows: snap.requests,
    exportName: 'apex-match-requests',
    searchKeys: [(r) => playerName(snap, r.requester_id, r.requester_name), (r) => playerName(snap, r.poster_id, r.poster_name)],
    initialSort: { key: 'created_at', dir: 'desc' },
    filters: [
      { key: 'status', label: 'Status', options: ['pending', 'accepted', 'declined', 'cancelled'].map((v) => ({ value: v, label: v })) },
      { key: 'sport', label: 'Sport', options: sportOptions() }
    ],
    columns: [
      { key: 'requester', label: 'Requester', sort: (r) => playerName(snap, r.requester_id, r.requester_name), render: (r) => `<a href="#/players/${encodeURIComponent(r.requester_id)}">${esc(playerName(snap, r.requester_id, r.requester_name))}</a>` },
      { key: 'poster', label: 'Poster', sort: (r) => playerName(snap, r.poster_id, r.poster_name), render: (r) => `<a href="#/players/${encodeURIComponent(r.poster_id)}">${esc(playerName(snap, r.poster_id, r.poster_name))}</a>` },
      { key: 'sport', label: 'Sport', render: (r) => esc(sportName(r.sport)) },
      { key: 'when', label: 'Game date', sort: (r) => postById[r.post_id]?.scheduled_date || r.scheduled_date, render: (r) => esc(fmtDate(postById[r.post_id]?.scheduled_date || r.scheduled_date)) },
      { key: 'status', label: 'Status', render: (r) => badge(r.status) },
      { key: 'created_at', label: 'Sent', render: (r) => esc(timeAgo(r.created_at)) }
    ],
    emptyTitle: 'No requests yet'
  });
}

function queueTab(host, snap, stale, conflicts, dupes) {
  const item = (title, n, body) => `<section class="queue-block"><h3>${esc(title)} ${n ? badge('warn', String(n)) : badge('ok', 'Clear')}</h3>${body}</section>`;
  host.innerHTML = `
    <p class="muted">Automatic checks for data that should never happen or needs housekeeping.</p>
    ${item('Double-booked players', conflicts.length, conflicts.length
      ? `<ul class="plain">${conflicts.map((c) => `<li><a href="#/players/${encodeURIComponent(c.player_id)}">${esc(playerName(snap, c.player_id))}</a> has two active matches on ${esc(fmtDate(c.a.scheduled_date))} · ${esc(c.a.time_slot)} — <a href="#/matches/all/${encodeURIComponent(c.a.id)}">match A</a>, <a href="#/matches/all/${encodeURIComponent(c.b.id)}">match B</a></li>`).join('')}</ul>`
      : '<p class="muted small">No player holds two active matches in the same slot.</p>')}
    ${item('Duplicate pending requests', dupes.length, dupes.length
      ? `<ul class="plain">${dupes.map((g) => `<li>${esc(playerName(snap, g[0].requester_id, g[0].requester_name))} sent ${g.length} pending ${esc(sportName(g[0].sport))} requests for ${esc(fmtDate(g[0].scheduled_date))} · ${esc(g[0].time_slot || '')}</li>`).join('')}</ul>`
      : '<p class="muted small">No player has overlapping pending requests.</p>')}
    ${item('Open posts with a past date', stale.length, stale.length
      ? `<p class="small">${stale.length} post(s) should be expired. Use <b>Expire past-date posts</b> above.</p>`
      : '<p class="muted small">All open posts are in the future.</p>')}`;
}

function settingsTab(host, snap, ctx) {
  const s = snap.settings;
  const editable = can('matchmaking.write');
  const field = (name, label, min, max, unit = '') =>
    `<label class="field"><span>${esc(label)}</span><span class="input-unit"><input type="number" name="${name}" value="${esc(s[name])}" min="${min}" max="${max}" step="1" ${editable ? '' : 'disabled'} required>${unit ? `<em>${esc(unit)}</em>` : ''}</span></label>`;
  host.innerHTML = `
    ${notice('<b>Enforced in the player app now:</b> max open requests per player and the request expiry window (a request stops counting toward the limit after it expires). The database enforces them too. <b>Stored for later:</b> score weights, distance, rating tolerance and minimum score. Insights reports observed post/request outcomes but does not apply ranking; location coordinates and a player-facing ranking engine are still needed.', 'info')}
    <form id="mm-settings" class="settings-form" novalidate>
      <fieldset><legend>Score weights <span class="muted small">(must total 100)</span></legend>
        <div class="form-row">${field('skill_weight', 'Skill', 0, 100, '%')}${field('distance_weight', 'Distance', 0, 100, '%')}${field('schedule_weight', 'Schedule', 0, 100, '%')}</div>
        <p class="weight-total" aria-live="polite"></p>
      </fieldset>
      <fieldset><legend>Limits</legend>
        <div class="form-row">
          ${field('max_distance_km', 'Max matching distance', 1, 100, 'km')}
          ${field('rating_tolerance', 'Rating tolerance', 50, 2000, 'pts')}
          ${field('min_match_score', 'Minimum match score', 0, 100, '/100')}
        </div>
        <div class="form-row">
          ${field('request_expiry_hours', 'Request expiry', 1, 720, 'hours')}
          ${field('max_pending_requests', 'Max requests per hour', 1, 500, '')}
        </div>
      </fieldset>
      <p class="form-error" role="alert" hidden></p>
      ${editable ? '<button class="btn btn-primary" type="submit">Save settings…</button>' : '<p class="muted small">Read-only for your role.</p>'}
    </form>`;

  const form = host.querySelector('#mm-settings');
  const totalEl = form.querySelector('.weight-total');
  const updateTotal = () => {
    const t = ['skill_weight', 'distance_weight', 'schedule_weight'].reduce((a, k) => a + (Number(form[k].value) || 0), 0);
    totalEl.textContent = `Total: ${t}%`;
    totalEl.className = `weight-total ${t === 100 ? 'pos' : 'neg'}`;
    return t;
  };
  form.addEventListener('input', updateTotal);
  updateTotal();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = form.querySelector('.form-error');
    err.hidden = true;
    const next = {};
    for (const k of Object.keys(s).filter((k) => /weight|max_|rating_tol|request_exp|min_match/.test(k))) {
      const input = form[k];
      if (!input) continue;
      const v = Number(input.value);
      if (!Number.isInteger(v) || v < Number(input.min) || v > Number(input.max)) {
        err.textContent = `${input.closest('label').querySelector('span').textContent} must be a whole number between ${input.min} and ${input.max}.`;
        err.hidden = false;
        return;
      }
      next[k] = v;
    }
    if (updateTotal() !== 100) {
      err.textContent = 'Score weights must add up to exactly 100%.';
      err.hidden = false;
      return;
    }
    const changed = Object.keys(next).filter((k) => next[k] !== s[k]);
    if (!changed.length) return toast('No changes to save');
    const ok = await confirmAction({
      title: 'Save matching settings',
      message: `Changing: ${changed.map((k) => `<b>${esc(k)}</b> ${esc(s[k])} → ${esc(next[k])}`).join(', ')}`,
      confirmLabel: 'Save',
      run: (reason) => mutate((a) => a.saveMatchingSettings(next, reason))
    });
    if (ok) {
      toast('Matching settings saved');
      ctx.rerender();
    }
  });
}
