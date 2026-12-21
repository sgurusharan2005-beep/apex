/**
 * Match management. Routes: #/matches/<all|active|review|completed|cancelled>[/<matchId>]
 * Admin decisions never overwrite history silently: each one stores the
 * original submitted result in match_resolutions + the audit log.
 */

import { snapshot, can, mutate, playerName, api } from '../core/store.js';
import { esc, fmtNum, fmtDate, fmtDateTime, timeAgo } from '../core/format.js';
import { pageHeader, createTable, badge, tabs, confirmAction, toast, kpi, notice, empty, modal } from '../ui/components.js';
import { sportName, sportOptions, needsReview, isStaleConfirmation, STALE_CONFIRMATION_HOURS } from '../core/domain.js';
import { icon } from '../ui/icons.js';

const TABS = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'review', label: 'Needs review' },
  { id: 'completed', label: 'Completed' },
  { id: 'cancelled', label: 'Cancelled' }
];

export async function render(el, ctx) {
  const [tab = 'all', matchId] = ctx.params;
  const snap = await snapshot();
  if (matchId) return renderDetail(el, ctx, snap, tab, matchId);

  const by = {
    all: snap.matches,
    active: snap.matches.filter((m) => m.status === 'active'),
    review: snap.matches.filter(needsReview),
    completed: snap.matches.filter((m) => m.status === 'completed'),
    cancelled: snap.matches.filter((m) => m.status === 'cancelled')
  };
  const pendingConf = snap.matches.filter((m) => m.status === 'active' && m.result_status === 'pending_confirmation');

  el.innerHTML = `
    ${pageHeader('Matches', 'Monitor games, results and disputes')}
    <section class="kpis">
      ${kpi({ label: 'Active', value: fmtNum(by.active.length) })}
      ${kpi({ label: 'Awaiting confirmation', value: fmtNum(pendingConf.length), hint: 'Result reported, opponent yet to confirm' })}
      ${kpi({ label: 'Needs review', value: fmtNum(by.review.length), hint: `Disputed or pending > ${STALE_CONFIRMATION_HOURS}h`, tone: by.review.length ? 'warn' : '' })}
      ${kpi({ label: 'Completed', value: fmtNum(by.completed.length) })}
    </section>
    ${tab === 'review' ? notice('Shows <b>disputed</b> results and results stuck in <b>pending confirmation</b> for more than 48 hours. Awarding a disputed match moves at most <b>16</b> Elo points; voiding it changes nothing.', 'info') : ''}
    ${tabs('matches', TABS.map((t) => ({ ...t, count: by[t.id].length })), tab)}
    <section class="card" id="m-body"></section>`;

  el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => (location.hash = `#/matches/${b.dataset.tab}`)));

  createTable(el.querySelector('#m-body'), {
    id: 'matches',
    rows: by[tab] || by.all,
    exportName: `apex-matches-${tab}`,
    searchKeys: [(m) => playerName(snap, m.player1_id, m.player1_name), (m) => playerName(snap, m.player2_id, m.player2_name), 'venue', 'id'],
    initialSort: { key: 'created_at', dir: 'desc' },
    onRowClick: (m) => (location.hash = `#/matches/${tab}/${encodeURIComponent(m.id)}`),
    filters: [
      { key: 'sport', label: 'Sport', options: sportOptions() },
      { key: 'result_status', label: 'Result', options: ['none', 'pending_confirmation', 'confirmed', 'disputed'].map((v) => ({ value: v, label: v.replace('_', ' ') })) }
    ],
    columns: [
      { key: 'p1', label: 'Player 1', sort: (m) => playerName(snap, m.player1_id, m.player1_name), render: (m) => esc(playerName(snap, m.player1_id, m.player1_name)) },
      { key: 'p2', label: 'Player 2', sort: (m) => playerName(snap, m.player2_id, m.player2_name), render: (m) => esc(playerName(snap, m.player2_id, m.player2_name)) },
      { key: 'sport', label: 'Sport', render: (m) => esc(sportName(m.sport)) },
      { key: 'venue', label: 'Venue' },
      { key: 'scheduled_date', label: 'Date', render: (m) => `${esc(fmtDate(m.scheduled_date))}<br><small class="muted">${esc(m.time_slot || '')}</small>` },
      { key: 'status', label: 'Status', render: (m) => badge(m.status) },
      { key: 'result_status', label: 'Result', render: (m) => (isStaleConfirmation(m) ? badge('bad', 'Stale') : badge(m.result_status || 'none')) },
      { key: 'rating_delta', label: 'Elo ±', cls: 'num', render: (m) => (m.status === 'completed' ? `±${esc(m.rating_delta ?? 0)}` : '—') }
    ],
    emptyTitle: tab === 'review' ? 'Nothing needs review' : 'No matches here'
  });
}

async function renderDetail(el, ctx, snap, tab, matchId) {
  const m = snap.matches.find((x) => x.id === matchId);
  const back = `<a class="back" href="#/matches/${esc(tab)}">${icon('arrowLeft', 16)} Back to matches</a>`;
  if (!m) {
    el.innerHTML = back + empty('Match not found');
    return;
  }
  const n1 = playerName(snap, m.player1_id, m.player1_name);
  const n2 = playerName(snap, m.player2_id, m.player2_name);
  const resolutions = snap.resolutions.filter((r) => r.match_id === matchId);
  const editable = can('matches.write') && m.status === 'active';

  el.innerHTML = `${back}
    ${pageHeader(`${n1} vs ${n2}`, `${sportName(m.sport)} · ${m.venue || 'Venue TBD'} · ${fmtDate(m.scheduled_date)} ${m.time_slot || ''}`,
      editable ? `<button class="btn btn-sm" data-resolve>Resolve result…</button><button class="btn btn-sm btn-danger" data-cancel>Cancel match</button>` : '')}
    <section class="grid-2">
      <article class="card">
        <h2 class="card-title">Status</h2>
        <dl class="kv">
          <dt>Match status</dt><dd>${badge(m.status)}</dd>
          <dt>Result status</dt><dd>${badge(m.result_status || 'none')} ${isStaleConfirmation(m) ? badge('bad', `Pending > ${STALE_CONFIRMATION_HOURS}h`) : ''}</dd>
          <dt>Reported winner</dt><dd>${m.reported_winner_id ? esc(playerName(snap, m.reported_winner_id)) : '—'}</dd>
          <dt>Reported by</dt><dd>${m.reported_by_id ? esc(playerName(snap, m.reported_by_id)) : '—'}</dd>
          <dt>Confirmed by</dt><dd>${m.confirmed_by_id ? esc(playerName(snap, m.confirmed_by_id)) : m.admin_resolved ? 'APEX admin' : '—'}</dd>
          <dt>Created</dt><dd>${esc(fmtDateTime(m.created_at))}</dd>
          <dt>Completed</dt><dd>${esc(fmtDateTime(m.completed_at))}</dd>
          ${m.cancellation_reason ? `<dt>Cancellation</dt><dd>${esc(m.cancellation_reason)}</dd>` : ''}
          <dt>Chat</dt><dd id="chat-meta" class="muted">Loading…</dd>
        </dl>
      </article>
      <article class="card">
        <h2 class="card-title">Players & rating change</h2>
        <table class="dt"><thead><tr><th>Player</th><th class="num">Before</th><th class="num">After</th><th class="num">Δ</th></tr></thead><tbody>
          ${[[m.player1_id, n1, m.player1_rating_before, m.player1_rating_after], [m.player2_id, n2, m.player2_rating_before, m.player2_rating_after]]
            .map(([id, n, b, a]) => `<tr><td><a href="#/players/${encodeURIComponent(id)}">${esc(n)}</a> ${m.status === 'completed' && m.reported_winner_id === id ? badge('ok', 'Winner') : ''}</td><td class="num">${esc(b ?? '—')}</td><td class="num">${esc(a ?? '—')}</td><td class="num">${b != null && a != null ? `<span class="${a - b >= 0 ? 'pos' : 'neg'}">${a - b > 0 ? '+' : ''}${a - b}</span>` : '—'}</td></tr>`)
            .join('')}
        </tbody></table>
        ${m.status === 'completed' ? '<p class="muted small">Confirmed results are final here. Fix a wrong rating with a correction request (Ratings → Corrections).</p>' : ''}
      </article>
    </section>
    <section class="card">
      <h2 class="card-title">Admin decisions on this match</h2>
      ${resolutions.length
        ? `<table class="dt"><thead><tr><th>When</th><th>Action</th><th>Original result</th><th>Decision</th><th>Reason</th></tr></thead><tbody>${resolutions
            .map((r) => `<tr><td>${esc(fmtDateTime(r.created_at))}</td><td>${badge(r.action === 'award' ? 'ok' : 'muted', r.action)}</td><td>${esc(r.original_result_status || 'none')}${r.original_reported_winner_id ? ` · reported ${esc(playerName(snap, r.original_reported_winner_id))}` : ''}</td><td>${r.awarded_winner_id ? `Winner: ${esc(playerName(snap, r.awarded_winner_id))}` : '—'}</td><td>${esc(r.reason)}</td></tr>`)
            .join('')}</tbody></table>`
        : '<p class="muted">No admin decisions. Results come from the players.</p>'}
    </section>`;

  // The session may have ended while this page was rendering
  if (!api()) return;
  api()
    .matchChatMeta(matchId)
    .then((c) => {
      const node = el.querySelector('#chat-meta');
      if (node) node.textContent = `${c?.message_count ?? 0} messages${c?.last_message_at ? ` · last ${timeAgo(c.last_message_at)}` : ''} (content stays private)`;
    })
    .catch(() => {
      const node = el.querySelector('#chat-meta');
      if (node) node.textContent = 'Unavailable';
    });

  el.querySelector('[data-cancel]')?.addEventListener('click', async () => {
    const ok = await confirmAction({
      title: 'Cancel match',
      message: `Cancel <b>${esc(n1)} vs ${esc(n2)}</b>? No ratings change. Both players are notified with your reason.`,
      confirmLabel: 'Cancel match',
      danger: true,
      run: (reason) => mutate((a) => a.cancelMatch(m.id, reason))
    });
    if (ok) {
      toast('Match cancelled');
      ctx.rerender();
    }
  });

  el.querySelector('[data-resolve]')?.addEventListener('click', async () => {
    const ok = await modal({
      title: 'Resolve match result',
      danger: false,
      submitLabel: 'Apply decision',
      body: `${notice(`Currently: <b>${esc((m.result_status || 'none').replace('_', ' '))}</b>${m.reported_winner_id ? `, ${esc(playerName(snap, m.reported_by_id))} reported <b>${esc(playerName(snap, m.reported_winner_id))}</b> as winner` : ''}. The original report is preserved.`, 'info')}
        <fieldset class="radio-list"><legend>Decision</legend>
          <label><input type="radio" name="decision" value="${esc(m.player1_id)}" ${m.reported_winner_id === m.player1_id ? 'checked' : ''}> Award win to <b>${esc(n1)}</b> (Elo applied, ${m.result_status === 'disputed' ? 'max ±16' : 'K=32'})</label>
          <label><input type="radio" name="decision" value="${esc(m.player2_id)}" ${m.reported_winner_id === m.player2_id ? 'checked' : ''}> Award win to <b>${esc(n2)}</b> (Elo applied, ${m.result_status === 'disputed' ? 'max ±16' : 'K=32'})</label>
          <label><input type="radio" name="decision" value="void"> Void the match (no rating change)</label>
        </fieldset>
        <label class="field"><span>Reason (stored in the audit log)</span><textarea name="reason" rows="3" required></textarea></label>`,
      onSubmit: (f) => {
        const d = f.decision.value;
        if (!d) throw new Error('Choose a decision.');
        if (f.reason.value.trim().length < 5) throw new Error('Please give a reason of at least 5 characters.');
        return mutate((a) => (d === 'void' ? a.resolveMatch(m.id, 'void', null, f.reason.value.trim()) : a.resolveMatch(m.id, 'award', d, f.reason.value.trim())));
      }
    });
    if (ok) {
      toast('Decision applied');
      ctx.rerender();
    }
  });
}
