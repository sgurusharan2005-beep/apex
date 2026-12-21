/**
 * Player management: searchable list + detail page with tabs and actions.
 * Routes: #/players  ·  #/players/<id>  ·  #/players/<id>/<tab>
 */

import { snapshot, api, can, mutate, playerName } from '../core/store.js';
import { esc, fmtNum, fmtDate, fmtDateTime, timeAgo, shortId } from '../core/format.js';
import { pageHeader, createTable, badge, avatar, kpi, tabs, confirmAction, modal, toast, empty, notice } from '../ui/components.js';
import { SPORTS, sportName, sportOptions, playerSports, bestRating, matchesFor, REPORT_REASONS, MIN_RATING_FLOOR } from '../core/domain.js';
import { icon } from '../ui/icons.js';

export async function render(el, ctx) {
  const [id, tab] = ctx.params;
  if (id) return renderDetail(el, ctx, id, tab || 'overview');
  return renderList(el, ctx);
}

// ------------------------------------------------------------------ list
async function renderList(el) {
  const snap = await snapshot();
  const rows = snap.profiles.map((p) => ({
    ...p,
    _sports: playerSports(p),
    _best: bestRating(p),
    _matches: matchesFor(snap, p.id).length,
    _reports: snap.reports.filter((r) => r.reported_user_id === p.id).length
  }));

  el.innerHTML = `
    ${pageHeader('Players', `${fmtNum(rows.length)} registered players`)}
    <section class="kpis kpis-4">
      ${kpi({ label: 'Active', value: fmtNum(rows.filter((r) => r.account_status === 'active').length) })}
      ${kpi({ label: 'Verified', value: fmtNum(rows.filter((r) => r.is_verified).length) })}
      ${kpi({ label: 'Suspended / banned', value: fmtNum(rows.filter((r) => r.account_status !== 'active').length), tone: 'warn' })}
      ${kpi({ label: 'Profiles < 100% complete', value: fmtNum(rows.filter((r) => (r.completion_percentage || 0) < 100).length) })}
    </section>
    <div class="card" id="players-table"></div>`;

  createTable(el.querySelector('#players-table'), {
    id: 'players',
    rows,
    exportName: 'apex-players',
    searchKeys: ['full_name', 'phone', 'id'],
    initialSort: { key: 'created_at', dir: 'desc' },
    onRowClick: (r) => (location.hash = `#/players/${encodeURIComponent(r.id)}`),
    filters: [
      { key: 'account_status', label: 'Status', options: ['active', 'suspended', 'banned'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) })) },
      { key: 'sport', label: 'Sport', options: sportOptions(), match: (r, v) => r._sports.includes(v) },
      { key: 'verified', label: 'Verified', options: [{ value: 'yes', label: 'Verified' }, { value: 'no', label: 'Not verified' }], match: (r, v) => (v === 'yes') === Boolean(r.is_verified) }
    ],
    emptyTitle: 'No players yet',
    emptyHint: 'Players appear here after they sign up in the APEX app.',
    columns: [
      { key: 'full_name', label: 'Player', render: (r) => `<span class="cell-player">${avatar(r.full_name, r.photo_url)}<span><b>${esc(r.full_name || 'Unnamed')}</b><small>${esc(shortId(r.id))}</small></span></span>` },
      { key: 'phone', label: 'Phone', render: (r) => `<span class="mono">${esc(r.phone || '—')}</span>` },
      { key: 'age', label: 'Age', cls: 'num' },
      { key: '_sports', label: 'Sports', sort: (r) => r._sports.length, csv: (r) => r._sports.join(' '), render: (r) => (r._sports.length ? r._sports.map((s) => `<span class="chip">${esc(sportName(s))}</span>`).join('') : '—') },
      { key: '_best', label: 'Top rating', cls: 'num', render: (r) => (r._best ? fmtNum(r._best) : '—') },
      { key: '_matches', label: 'Matches', cls: 'num' },
      { key: 'completion_percentage', label: 'Profile', cls: 'num', render: (r) => `${esc(r.completion_percentage ?? 0)}%` },
      { key: 'account_status', label: 'Status', render: (r) => `${badge(r.account_status)}${r.is_verified ? ` ${badge('ok', 'Verified')}` : ''}${r._reports ? ` <span class="badge badge-bad" title="Reports against player">${r._reports} rpt</span>` : ''}` },
      { key: 'created_at', label: 'Joined', render: (r) => esc(fmtDate(r.created_at)) }
    ]
  });
}

// ------------------------------------------------------------------ detail
const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'sports', label: 'Sports & ratings' },
  { id: 'matches', label: 'Matches' },
  { id: 'ratings', label: 'Rating history' },
  { id: 'bookings', label: 'Bookings' },
  { id: 'reports', label: 'Reports' },
  { id: 'notes', label: 'Admin notes' }
];

async function renderDetail(el, ctx, id, tab) {
  const snap = await snapshot();
  const p = snap.profileById[id];
  if (!p) {
    el.innerHTML = `${backLink()}${empty('Player not found', 'They may have deleted their account.')}`;
    return;
  }
  const matches = matchesFor(snap, id);
  const reportsAgainst = snap.reports.filter((r) => r.reported_user_id === id);
  const reportsFiled = snap.reports.filter((r) => r.reporter_id === id);
  const bookings = snap.bookings.filter((b) => b.user_id === id);
  const history = snap.ratingHistory.filter((h) => h.user_id === id);
  const wins = matches.filter((m) => m.status === 'completed' && m.reported_winner_id === id).length;
  const completed = matches.filter((m) => m.status === 'completed').length;

  const actions = [];
  if (can('players.write')) {
    actions.push(`<button class="btn btn-sm" data-act="verify">${icon('check', 15)} ${p.is_verified ? 'Remove verification' : 'Verify'}</button>`);
    actions.push(`<button class="btn btn-sm" data-act="note">Add note</button>`);
    if (!p.deleted_at) actions.push(`<button class="btn btn-sm" data-act="correct">Correct name / age</button>`);
    if (p.account_status === 'active') actions.push(`<button class="btn btn-sm btn-warn" data-act="suspend">Suspend</button>`);
    if (p.account_status === 'suspended') actions.push(`<button class="btn btn-sm" data-act="reactivate">Reactivate</button>`);
  }
  if (can('safety.write')) actions.push(`<button class="btn btn-sm" data-act="warn">Send warning</button>`);
  if (can('players.ban')) {
    if (p.account_status !== 'banned') actions.push(`<button class="btn btn-sm btn-danger" data-act="ban">Ban</button>`);
    else actions.push(`<button class="btn btn-sm" data-act="unban">Lift ban</button>`);
  }
  if (can('ratings.adjust')) actions.push(`<button class="btn btn-sm btn-primary" data-act="adjust">Add / subtract Elo</button>`);
  if (can('ratings.request')) actions.push(`<button class="btn btn-sm" data-act="rating">Request rating correction</button>`);

  el.innerHTML = `
    ${backLink()}
    <section class="profile-head card">
      ${avatar(p.full_name, p.photo_url, 64)}
      <div class="profile-id">
        <h1>${esc(p.full_name || 'Unnamed player')} ${p.is_verified ? badge('ok', 'Verified') : ''} ${badge(p.account_status)}</h1>
        <p class="muted"><span class="mono">${esc(p.phone || 'No phone')}</span> · Age ${esc(p.age ?? '—')} · Joined ${esc(fmtDate(p.created_at))} · ID <span class="mono">${esc(p.id)}</span></p>
        ${p.status_reason && p.account_status !== 'active' ? `<p class="notice notice-warn">${icon('alert', 16)}<span>Status reason: ${esc(p.status_reason)}</span></p>` : ''}
      </div>
      <div class="profile-actions">${actions.join('')}</div>
    </section>
    <section class="kpis kpis-4">
      ${kpi({ label: 'Matches', value: fmtNum(matches.length), hint: `${completed} completed` })}
      ${kpi({ label: 'Win rate', value: completed ? `${Math.round((wins / completed) * 100)}%` : '—', hint: `${wins} wins` })}
      ${kpi({ label: 'Reports against', value: fmtNum(reportsAgainst.length), tone: reportsAgainst.length ? 'warn' : '' })}
      ${kpi({ label: 'Profile complete', value: `${p.completion_percentage ?? 0}%` })}
    </section>
    ${tabs('player', TABS.map((t) => ({ ...t, count: { matches: matches.length, ratings: history.length, bookings: bookings.length, reports: reportsAgainst.length + reportsFiled.length }[t.id] })), tab)}
    <section class="card" id="tab-body"></section>`;

  el.querySelectorAll('[data-tab]').forEach((b) =>
    b.addEventListener('click', () => (location.hash = `#/players/${encodeURIComponent(id)}/${b.dataset.tab}`))
  );
  el.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => runAction(b.dataset.act, p, ctx)));

  const body = el.querySelector('#tab-body');
  const T = {
    overview: () => overviewTab(snap, p, matches),
    sports: () => sportsTab(p),
    matches: () => matchesTable(snap, id, matches),
    ratings: () => ratingTable(history),
    bookings: () => bookingTable(bookings),
    reports: () => reportsTab(snap, reportsAgainst, reportsFiled),
    notes: () => notesTab(id)
  };
  const out = await (T[tab] || T.overview)();
  if (typeof out === 'string') body.innerHTML = out;
  else out(body);
}

function backLink() {
  return `<a class="back" href="#/players">${icon('arrowLeft', 16)} All players</a>`;
}

function overviewTab(snap, p, matches) {
  const timeline = [
    ...snap.posts.filter((x) => x.user_id === p.id).map((x) => ({ at: x.created_at, text: `Posted ${sportName(x.sport)} at ${x.place}`, s: x.status })),
    ...snap.requests.filter((x) => x.requester_id === p.id).map((x) => ({ at: x.created_at, text: `Requested a ${sportName(x.sport)} game`, s: x.status })),
    ...matches.map((m) => ({ at: m.completed_at || m.created_at, text: `${sportName(m.sport)} vs ${playerName(snap, m.player1_id === p.id ? m.player2_id : m.player1_id, m.player1_id === p.id ? m.player2_name : m.player1_name)}`, s: m.status })),
    ...snap.bookings.filter((b) => b.user_id === p.id).map((b) => ({ at: b.created_at, text: `Booked ${b.turf_name}`, s: b.status }))
  ]
    .filter((x) => x.at)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, 25);
  return `<h2 class="card-title">Activity timeline</h2>${
    timeline.length
      ? `<ul class="feed">${timeline.map((t) => `<li><span class="feed-dot feed-${esc(t.s)}"></span><span class="feed-text">${esc(t.text)} ${badge(t.s)}</span><time class="muted small">${esc(fmtDateTime(t.at))}</time></li>`).join('')}</ul>`
      : empty('No activity yet')
  }`;
}

function sportsTab(p) {
  const exp = Object.fromEntries((p.sports_experience || []).map((e) => [e.sport, e]));
  return `<table class="dt"><thead><tr><th>Sport</th><th>Plays?</th><th>Self-declared level</th><th>Experience</th><th class="num">Elo rating</th></tr></thead><tbody>${SPORTS.map(
    (s) => `<tr><td>${esc(s.name)}</td><td>${exp[s.id] ? badge('active', 'Yes') : badge('none', 'No')}</td><td>${esc(exp[s.id]?.level || '—')}</td><td>${esc(exp[s.id]?.years || '—')}</td><td class="num"><b>${esc(p.sports_ratings?.[s.id] ?? s.defaultRating)}</b></td></tr>`
  ).join('')}</tbody></table><p class="muted small">Ratings are per sport and never mixed across sports.</p>`;
}

function matchesTable(snap, id, matches) {
  return (host) =>
    createTable(host, {
      id: 'player-matches',
      rows: matches,
      exportName: `apex-player-${id}-matches`,
      initialSort: { key: 'created_at', dir: 'desc' },
      onRowClick: (m) => (location.hash = `#/matches/all/${encodeURIComponent(m.id)}`),
      columns: [
        { key: 'sport', label: 'Sport', render: (m) => esc(sportName(m.sport)) },
        { key: 'opp', label: 'Opponent', sort: (m) => (m.player1_id === id ? m.player2_id : m.player1_id), render: (m) => esc(playerName(snap, m.player1_id === id ? m.player2_id : m.player1_id, m.player1_id === id ? m.player2_name : m.player1_name)) },
        { key: 'scheduled_date', label: 'Date', render: (m) => esc(fmtDate(m.scheduled_date)) },
        { key: 'status', label: 'Status', render: (m) => badge(m.status) },
        { key: 'result', label: 'Result', sort: (m) => m.reported_winner_id === id, render: (m) => (m.status === 'completed' ? (m.reported_winner_id === id ? badge('ok', 'Won') : badge('muted', 'Lost')) : badge(m.result_status)) },
        { key: 'created_at', label: 'Created', render: (m) => esc(timeAgo(m.created_at)) }
      ],
      emptyTitle: 'No matches yet'
    });
}

export function ratingTable(history, snap = null) {
  return (host) =>
    createTable(host, {
      id: 'rating-history',
      rows: history,
      exportName: 'apex-rating-history',
      initialSort: { key: 'recorded_at', dir: 'desc' },
      filters: [{ key: 'sport', label: 'Sport', options: sportOptions() }],
      columns: [
        ...(snap ? [{ key: 'user_id', label: 'Player', sort: (h) => playerName(snap, h.user_id), render: (h) => `<a href="#/players/${encodeURIComponent(h.user_id)}">${esc(playerName(snap, h.user_id))}</a>` }] : []),
        { key: 'sport', label: 'Sport', render: (h) => esc(sportName(h.sport)) },
        { key: 'rating_before', label: 'Before', cls: 'num' },
        { key: 'rating_after', label: 'After', cls: 'num' },
        { key: 'delta', label: 'Change', cls: 'num', render: (h) => `<span class="${h.delta >= 0 ? 'pos' : 'neg'}">${h.delta > 0 ? '+' : ''}${esc(h.delta)}</span>` },
        { key: 'source', label: 'Source', render: (h) => badge(h.source === 'match' ? 'none' : 'warn', h.source === 'match' ? 'Match' : h.source === 'admin_correction' ? 'Admin correction' : 'Admin resolution') },
        { key: 'recorded_at', label: 'When', render: (h) => esc(fmtDateTime(h.recorded_at)) }
      ],
      emptyTitle: 'No rating changes yet'
    });
}

function bookingTable(bookings) {
  return (host) =>
    createTable(host, {
      id: 'player-bookings',
      rows: bookings,
      initialSort: { key: 'booking_date', dir: 'desc' },
      columns: [
        { key: 'code', label: 'Code', render: (b) => `<span class="mono">${esc(b.code)}</span>` },
        { key: 'turf_name', label: 'Venue' },
        { key: 'sport', label: 'Sport', render: (b) => esc(sportName(b.sport)) },
        { key: 'booking_date', label: 'Date', render: (b) => `${esc(fmtDate(b.booking_date))} · ${esc(String(b.slot_hour).padStart(2, '0'))}:00` },
        { key: 'price', label: 'Amount', cls: 'num', render: (b) => `₹${esc(b.price)}` },
        { key: 'status', label: 'Status', render: (b) => badge(b.status) }
      ],
      emptyTitle: 'No bookings'
    });
}

function reportsTab(snap, against, filed) {
  const row = (r, who) => `<tr><td>${esc(REPORT_REASONS[r.reason] || r.reason)}</td><td>${esc(playerName(snap, who))}</td><td>${esc(r.details || '—')}</td><td>${badge(r.status)}</td><td>${esc(fmtDate(r.created_at))}</td><td><a href="#/safety/case/${encodeURIComponent(r.id)}">Open case</a></td></tr>`;
  const table = (list, whoKey, title) =>
    `<h2 class="card-title">${title} (${list.length})</h2>${
      list.length
        ? `<table class="dt"><thead><tr><th>Reason</th><th>${whoKey === 'reporter_id' ? 'Reported by' : 'Against'}</th><th>Details</th><th>Status</th><th>Filed</th><th></th></tr></thead><tbody>${list.map((r) => row(r, r[whoKey])).join('')}</tbody></table>`
        : '<p class="muted">None</p>'
    }`;
  return table(against, 'reporter_id', 'Reports against this player') + table(filed, 'reported_user_id', 'Reports filed by this player');
}

function notesTab(id) {
  return async (host) => {
    host.innerHTML = '<p class="muted">Loading notes…</p>';
    try {
      const notes = await api().listPlayerNotes(id);
      host.innerHTML = `<h2 class="card-title">Internal admin notes</h2><p class="muted small">Visible to admins only. Notes are append-only.</p>${
        notes.length
          ? `<ul class="notes">${notes.map((n) => `<li><p>${esc(n.note)}</p><small class="muted">${esc(n.admin_email || 'admin')} · ${esc(fmtDateTime(n.created_at))}</small></li>`).join('')}</ul>`
          : empty('No notes yet')
      }`;
    } catch (e) {
      host.innerHTML = notice(`Couldn't load notes: ${esc(e.message)}`, 'warn');
    }
  };
}

// ------------------------------------------------------------------ actions
async function runAction(act, p, ctx) {
  const name = esc(p.full_name || 'this player');
  const done = (msg) => {
    toast(msg);
    ctx.rerender();
  };
  if (act === 'verify') {
    const to = !p.is_verified;
    const ok = await confirmAction({
      title: to ? 'Verify player' : 'Remove verification',
      message: to ? `Mark <b>${name}</b> as a verified player? Verified players get a trust badge.` : `Remove the verified badge from <b>${name}</b>?`,
      confirmLabel: to ? 'Verify' : 'Remove',
      run: (reason) => mutate((a) => a.setPlayerVerified(p.id, to, reason))
    });
    if (ok) done(to ? 'Player verified' : 'Verification removed');
  }
  if (act === 'suspend') {
    const ok = await confirmAction({
      title: 'Suspend player',
      message: `Suspend <b>${name}</b>? Their open posts and pending requests are cancelled and they cannot post or request until reactivated.`,
      confirmLabel: 'Suspend',
      danger: true,
      run: (reason) => mutate((a) => a.setPlayerStatus(p.id, 'suspended', reason))
    });
    if (ok) done('Player suspended');
  }
  if (act === 'reactivate' || act === 'unban') {
    const ok = await confirmAction({
      title: act === 'unban' ? 'Lift ban' : 'Reactivate player',
      message: `Restore full access for <b>${name}</b>?`,
      confirmLabel: 'Reactivate',
      run: (reason) => mutate((a) => a.setPlayerStatus(p.id, 'active', reason))
    });
    if (ok) done('Player reactivated');
  }
  if (act === 'ban') {
    const ok = await confirmAction({
      title: 'Ban player permanently',
      message: `Ban <b>${name}</b>? This is a permanent enforcement action. Only an admin with ban permission can lift it.`,
      confirmLabel: 'Ban player',
      danger: true,
      typeToConfirm: 'BAN',
      run: (reason) => mutate((a) => a.setPlayerStatus(p.id, 'banned', reason))
    });
    if (ok) done('Player banned');
  }
  if (act === 'warn') {
    const ok = await confirmAction({
      title: 'Send a warning',
      message: `This sends an in-app notice to <b>${name}</b> and is logged.`,
      reasonLabel: 'Message to the player',
      confirmLabel: 'Send warning',
      run: (msg) => mutate((a) => a.warnPlayer(p.id, msg))
    });
    if (ok) done('Warning sent');
  }
  if (act === 'note') {
    const ok = await modal({
      title: 'Add internal note',
      body: `<label class="field"><span>Note (admins only)</span><textarea name="note" rows="4" maxlength="2000" required></textarea></label>`,
      submitLabel: 'Add note',
      onSubmit: (f) => {
        if (!f.note.value.trim()) throw new Error('Note cannot be empty.');
        return mutate((a) => a.addPlayerNote(p.id, f.note.value));
      }
    });
    if (ok) {
      toast('Note added');
      location.hash = `#/players/${encodeURIComponent(p.id)}/notes`;
    }
  }
  if (act === 'correct') {
    const ok = await modal({
      title: 'Correct name or age',
      submitLabel: 'Save correction',
      body: `${notice('Players cannot change their name or age after setup. Change only what the player asked to fix; the old and new values are kept in the audit log.', 'info')}
        <label class="field"><span>Full name</span><input name="full_name" type="text" minlength="2" maxlength="60" value="${esc(p.full_name || '')}"></label>
        <label class="field"><span>Age <small class="muted">(18 to 120)</small></span><input name="age" type="number" min="18" max="120" step="1" value="${esc(p.age ?? '')}"></label>
        <label class="field"><span>Reason (stored in the audit log)</span><textarea name="reason" rows="3" required></textarea></label>`,
      onSubmit: (f) => {
        const name = f.full_name.value.trim();
        const ageText = f.age.value.trim();
        const age = ageText === '' ? null : Number(ageText);
        const newName = name && name !== (p.full_name || '') ? name : null;
        const newAge = age !== null && age !== p.age ? age : null;
        if (newName === null && newAge === null) throw new Error('Change the name, the age, or both.');
        if (newName !== null && (newName.length < 2 || newName.length > 60)) throw new Error('The name must be 2 to 60 characters.');
        if (newAge !== null && (!Number.isInteger(newAge) || newAge < 18 || newAge > 120)) throw new Error('The age must be a whole number from 18 to 120.');
        if (f.reason.value.trim().length < 5) throw new Error('Please give a reason of at least 5 characters.');
        return mutate((a) => a.correctPlayerProfile(p.id, newName, newAge, f.reason.value.trim()));
      }
    });
    if (ok) {
      toast('Profile corrected');
      ctx.rerender();
    }
    return;
  }

  if (act === 'adjust') {
    const ok = await modal({
      title: 'Add or subtract Elo',
      submitLabel: 'Apply now',
      body: `${notice('Applies immediately, without a second approval. The player is notified and the change is recorded in the audit log.', 'warn')}
        <label class="field"><span>Sport</span><select name="sport">${sportOptions().map((o) => `<option value="${esc(o.value)}">${esc(o.label)} (now ${esc(p.sports_ratings?.[o.value] ?? 1000)})</option>`).join('')}</select></label>
        <label class="field"><span>Change <small class="muted">(use a minus sign to subtract, e.g. -16)</small></span><input name="delta" type="number" step="1" min="-1000" max="1000" required></label>
        <label class="field"><span>Reason (stored in the audit log)</span><textarea name="reason" rows="3" required></textarea></label>`,
      onSubmit: (f) => {
        const delta = Number(f.delta.value);
        if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 1000) throw new Error('Enter a whole number between -1000 and 1000, not 0.');
        if (f.reason.value.trim().length < 5) throw new Error('Please give a reason of at least 5 characters.');
        return mutate((a) => a.adjustRating(p.id, f.sport.value, delta, f.reason.value.trim()));
      }
    });
    if (ok) {
      toast('Rating updated');
      ctx.rerender();
    }
    return;
  }

  if (act === 'rating') {
    const sports = playerSports(p).length ? playerSports(p) : SPORTS.map((s) => s.id);
    const ok = await modal({
      title: 'Request rating correction',
      body: `${notice('Corrections need approval from a <b>different</b> admin (four-eyes rule). The current rating is captured now; if it changes before approval the request must be redone.', 'info')}
        <label class="field"><span>Sport</span><select name="sport">${sports.map((s) => `<option value="${esc(s)}">${esc(sportName(s))} — current ${esc(p.sports_ratings?.[s] ?? 1000)}</option>`).join('')}</select></label>
        <label class="field"><span>New rating</span><input name="rating" type="number" min="${MIN_RATING_FLOOR}" max="3500" step="1" required></label>
        <label class="field"><span>Reason (stored in the audit log)</span><textarea name="reason" rows="3" required></textarea></label>`,
      submitLabel: 'Submit for approval',
      onSubmit: (f) => {
        const v = Number(f.rating.value);
        if (!Number.isInteger(v) || v < MIN_RATING_FLOOR || v > 3500) throw new Error(`Rating must be a whole number between ${MIN_RATING_FLOOR} and 3500.`);
        if (f.reason.value.trim().length < 5) throw new Error('Please give a reason of at least 5 characters.');
        return mutate((a) => a.requestRatingCorrection(p.id, f.sport.value, v, f.reason.value.trim()));
      }
    });
    if (ok) done('Correction submitted for approval');
  }
}
