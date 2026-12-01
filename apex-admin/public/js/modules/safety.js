/**
 * Reports & safety. Routes: #/safety  ·  #/safety/case/<reportId>  ·  #/safety/blocks
 */

import { snapshot, can, mutate, playerName, api } from '../core/store.js';
import { esc, fmtNum, fmtDateTime, timeAgo } from '../core/format.js';
import { pageHeader, createTable, badge, tabs, confirmAction, toast, kpi, empty, notice } from '../ui/components.js';
import { REPORT_REASONS } from '../core/domain.js';
import { icon } from '../ui/icons.js';

const STATUSES = ['open', 'investigating', 'resolved', 'dismissed'];
const PRIORITIES = ['low', 'medium', 'high', 'critical'];

export async function render(el, ctx) {
  const [section, id] = ctx.params;
  const snap = await snapshot();
  if (section === 'case' && id) return renderCase(el, ctx, snap, id);

  const open = snap.reports.filter((r) => ['open', 'investigating'].includes(r.status));
  const closed = snap.reports.filter((r) => r.resolved_at);
  const avgHrs = closed.length ? closed.reduce((s, r) => s + (new Date(r.resolved_at) - new Date(r.created_at)) / 3600000, 0) / closed.length : null;
  const tab = section === 'blocks' ? 'blocks' : 'cases';

  // Repeat offenders: 2+ distinct reporters
  const reporters = {};
  snap.reports.forEach((r) => {
    (reporters[r.reported_user_id] = reporters[r.reported_user_id] || new Set()).add(r.reporter_id);
  });
  const repeat = Object.entries(reporters).filter(([, s]) => s.size >= 2);

  el.innerHTML = `
    ${pageHeader('Reports & safety', 'Moderation cases, no-shows and blocks')}
    <section class="kpis">
      ${kpi({ label: 'Open cases', value: fmtNum(open.length), tone: open.length ? 'warn' : '' })}
      ${kpi({ label: 'High / critical open', value: fmtNum(open.filter((r) => ['high', 'critical'].includes(r.priority)).length), tone: open.some((r) => ['high', 'critical'].includes(r.priority)) ? 'warn' : '' })}
      ${kpi({ label: 'Avg. time to resolve', value: avgHrs === null ? '—' : avgHrs < 48 ? `${avgHrs.toFixed(1)} h` : `${(avgHrs / 24).toFixed(1)} d` })}
      ${kpi({ label: 'Players blocked', value: fmtNum(snap.blocks.length), hint: 'Player-to-player blocks' })}
    </section>
    ${repeat.length ? notice(`Reported by 2+ different players: ${repeat.map(([uid, s]) => `<a href="#/players/${encodeURIComponent(uid)}">${esc(playerName(snap, uid))}</a> (${s.size})`).join(', ')}`, 'warn') : ''}
    ${tabs('safety', [{ id: 'cases', label: 'Cases', count: snap.reports.length }, { id: 'blocks', label: 'Blocks', count: snap.blocks.length }], tab)}
    <section class="card" id="s-body"></section>`;
  el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => (location.hash = b.dataset.tab === 'blocks' ? '#/safety/blocks' : '#/safety')));
  const body = el.querySelector('#s-body');

  if (tab === 'blocks') {
    createTable(body, {
      id: 'blocks',
      rows: snap.blocks,
      exportName: 'apex-blocks',
      initialSort: { key: 'created_at', dir: 'desc' },
      columns: [
        { key: 'user_id', label: 'Blocked by', sort: (b) => playerName(snap, b.user_id), render: (b) => `<a href="#/players/${encodeURIComponent(b.user_id)}">${esc(playerName(snap, b.user_id))}</a>` },
        { key: 'blocked_user_id', label: 'Blocked player', sort: (b) => playerName(snap, b.blocked_user_id), render: (b) => `<a href="#/players/${encodeURIComponent(b.blocked_user_id)}">${esc(playerName(snap, b.blocked_user_id))}</a>` },
        { key: 'created_at', label: 'When', render: (b) => esc(fmtDateTime(b.created_at)) }
      ],
      emptyTitle: 'No blocks'
    });
    return;
  }

  createTable(body, {
    id: 'reports',
    rows: snap.reports,
    exportName: 'apex-safety-reports',
    searchKeys: ['details', (r) => playerName(snap, r.reported_user_id), (r) => playerName(snap, r.reporter_id)],
    initialSort: { key: 'created_at', dir: 'desc' },
    onRowClick: (r) => (location.hash = `#/safety/case/${encodeURIComponent(r.id)}`),
    filters: [
      { key: 'status', label: 'Status', options: STATUSES.map((v) => ({ value: v, label: v })) },
      { key: 'reason', label: 'Reason', options: Object.entries(REPORT_REASONS).map(([value, label]) => ({ value, label })) },
      { key: 'priority', label: 'Priority', options: PRIORITIES.map((v) => ({ value: v, label: v })) }
    ],
    columns: [
      { key: 'priority', label: 'Priority', sort: (r) => PRIORITIES.indexOf(r.priority), render: (r) => badge(r.priority) },
      { key: 'reason', label: 'Reason', render: (r) => esc(REPORT_REASONS[r.reason] || r.reason) },
      { key: 'reported_user_id', label: 'Reported player', sort: (r) => playerName(snap, r.reported_user_id), render: (r) => esc(playerName(snap, r.reported_user_id)) },
      { key: 'reporter_id', label: 'Reporter', sort: (r) => playerName(snap, r.reporter_id), render: (r) => esc(playerName(snap, r.reporter_id)) },
      { key: 'details', label: 'Details', render: (r) => `<span class="clamp">${esc(r.details || '—')}</span>` },
      { key: 'status', label: 'Status', render: (r) => badge(r.status) },
      { key: 'created_at', label: 'Filed', render: (r) => esc(timeAgo(r.created_at)) }
    ],
    emptyTitle: 'No reports',
    emptyHint: 'Reports filed from the player app appear here.'
  });
}

async function renderCase(el, ctx, snap, id) {
  const r = snap.reports.find((x) => x.id === id);
  const back = `<a class="back" href="#/safety">${icon('arrowLeft', 16)} All cases</a>`;
  if (!r) {
    el.innerHTML = back + empty('Case not found');
    return;
  }
  const target = snap.profileById[r.reported_user_id];
  const prior = snap.reports.filter((x) => x.reported_user_id === r.reported_user_id && x.id !== r.id);
  const shared = snap.matches.filter((m) => [m.player1_id, m.player2_id].includes(r.reporter_id) && [m.player1_id, m.player2_id].includes(r.reported_user_id));
  const editable = can('safety.write');

  el.innerHTML = `${back}
    ${pageHeader(`${REPORT_REASONS[r.reason] || r.reason} report`, `Case ${String(r.id).slice(0, 8)} · filed ${fmtDateTime(r.created_at)}`)}
    <section class="grid-2">
      <article class="card">
        <h2 class="card-title">Case</h2>
        <dl class="kv">
          <dt>Status</dt><dd>${badge(r.status)}</dd>
          <dt>Priority</dt><dd>${badge(r.priority)}</dd>
          <dt>Reported player</dt><dd><a href="#/players/${encodeURIComponent(r.reported_user_id)}">${esc(playerName(snap, r.reported_user_id))}</a> ${target ? badge(target.account_status) : ''}</dd>
          <dt>Reporter</dt><dd><a href="#/players/${encodeURIComponent(r.reporter_id)}">${esc(playerName(snap, r.reporter_id))}</a></dd>
          <dt>Details</dt><dd>${esc(r.details || '—')}</dd>
          <dt>Prior reports</dt><dd>${prior.length ? `${prior.length} other report(s) against this player` : 'None'}</dd>
          <dt>Matches between them</dt><dd>${shared.length ? shared.map((m) => `<a href="#/matches/all/${encodeURIComponent(m.id)}">${esc(m.sport)} · ${esc(m.status)}</a>`).join(', ') : 'None'}</dd>
          ${r.resolution ? `<dt>Resolution</dt><dd>${esc(r.resolution)}</dd>` : ''}
        </dl>
      </article>
      <article class="card">
        <h2 class="card-title">Actions</h2>
        ${editable
          ? `<form id="case-form" class="stack">
              <div class="form-row">
                <label class="field"><span>Status</span><select name="status">${STATUSES.map((s) => `<option ${s === r.status ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
                <label class="field"><span>Priority</span><select name="priority">${PRIORITIES.map((s) => `<option ${s === r.priority ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
              </div>
              <label class="field"><span>Investigation note <small class="muted">(required to resolve or dismiss)</small></span><textarea name="note" rows="3" maxlength="2000"></textarea></label>
              <button class="btn btn-primary" type="submit">Update case</button>
            </form>
            <hr>
            <p class="small muted">Enforcement on ${esc(playerName(snap, r.reported_user_id))}:</p>
            <div class="btn-row">
              <button class="btn btn-sm" data-warn>Send warning</button>
              ${can('players.write') && target?.account_status === 'active' ? '<button class="btn btn-sm btn-warn" data-suspend>Suspend</button>' : ''}
              ${can('players.ban') && target?.account_status !== 'banned' ? '<button class="btn btn-sm btn-danger" data-ban>Ban</button>' : ''}
            </div>`
          : '<p class="muted">Read-only for your role.</p>'}
      </article>
    </section>
    <section class="card"><h2 class="card-title">Case notes</h2><div id="case-notes"><p class="muted">Loading…</p></div></section>`;

  api()
    .listReportNotes(id)
    .then((notes) => {
      const host = el.querySelector('#case-notes');
      if (!host) return;
      host.innerHTML = notes.length
        ? `<ul class="notes">${notes.map((n) => `<li><p>${esc(n.note)}</p><small class="muted">${esc(n.admin_email || 'admin')} · ${esc(fmtDateTime(n.created_at))}</small></li>`).join('')}</ul>`
        : '<p class="muted">No notes yet.</p>';
    })
    .catch((e) => {
      const host = el.querySelector('#case-notes');
      if (host) host.innerHTML = notice(`Couldn't load notes: ${esc(e.message)}`, 'warn');
    });

  el.querySelector('#case-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const patch = {};
    if (f.status.value !== r.status) patch.status = f.status.value;
    if (f.priority.value !== r.priority) patch.priority = f.priority.value;
    const note = f.note.value.trim();
    if (!Object.keys(patch).length && !note) return toast('Nothing to update', 'bad');
    const closing = ['resolved', 'dismissed'].includes(patch.status);
    if (closing && note.length < 5) return toast('Add a note (5+ characters) explaining the resolution', 'bad');
    try {
      await mutate((a) => a.updateReport(r.id, patch, note || null));
      toast('Case updated');
      ctx.rerender();
    } catch (err) {
      toast(err.message, 'bad');
    }
  });

  const enforce = async (status, label, extra = {}) => {
    const ok = await confirmAction({
      title: `${label} player`,
      message: `${label} <b>${esc(playerName(snap, r.reported_user_id))}</b> in connection with this case?`,
      confirmLabel: label,
      danger: true,
      ...extra,
      run: async (reason) => {
        await mutate((a) => a.setPlayerStatus(r.reported_user_id, status, reason));
        await mutate((a) => a.updateReport(r.id, { status: 'resolved' }, `${label}: ${reason}`));
      }
    });
    if (ok) {
      toast(`Player ${status} and case resolved`);
      ctx.rerender();
    }
  };
  el.querySelector('[data-suspend]')?.addEventListener('click', () => enforce('suspended', 'Suspend'));
  el.querySelector('[data-ban]')?.addEventListener('click', () => enforce('banned', 'Ban', { typeToConfirm: 'BAN' }));
  el.querySelector('[data-warn]')?.addEventListener('click', async () => {
    const ok = await confirmAction({
      title: 'Send warning',
      message: 'Sends an in-app safety notice to the reported player.',
      reasonLabel: 'Message to the player',
      confirmLabel: 'Send',
      run: async (msg) => {
        await mutate((a) => a.warnPlayer(r.reported_user_id, msg));
        if (r.status === 'open') await mutate((a) => a.updateReport(r.id, { status: 'investigating' }, `Warning sent: ${msg}`));
      }
    });
    if (ok) {
      toast('Warning sent');
      ctx.rerender();
    }
  });
}
