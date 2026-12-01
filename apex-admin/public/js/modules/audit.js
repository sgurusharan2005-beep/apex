/**
 * Audit log viewer (append-only). Every admin mutation writes one row.
 */

import { api } from '../core/store.js';
import { esc, fmtDateTime, humanize } from '../core/format.js';
import { pageHeader, createTable, modal } from '../ui/components.js';

export async function render(el) {
  const rows = await api().listAudit();
  const actions = [...new Set(rows.map((r) => r.action))].sort();
  const admins = [...new Set(rows.map((r) => r.admin_email).filter(Boolean))].sort();

  el.innerHTML = `${pageHeader('Audit log', 'Every admin action, who did it, why, and what changed. Entries cannot be edited or deleted.')}<div class="card" id="audit"></div>`;
  createTable(el.querySelector('#audit'), {
    id: 'audit',
    rows,
    exportName: 'apex-admin-audit',
    pageSize: 25,
    searchKeys: ['action', 'entity_id', 'reason', 'admin_email'],
    initialSort: { key: 'created_at', dir: 'desc' },
    filters: [
      { key: 'action', label: 'Action', options: actions.map((a) => ({ value: a, label: humanize(a) })) },
      { key: 'admin_email', label: 'Admin', options: admins.map((a) => ({ value: a, label: a })) }
    ],
    onRowClick: (r) =>
      modal({
        title: humanize(r.action),
        hideSubmit: true,
        wide: true,
        body: `<dl class="kv"><dt>When</dt><dd>${esc(fmtDateTime(r.created_at))}</dd><dt>Admin</dt><dd>${esc(r.admin_email || r.admin_id)} (${esc(r.admin_role || '—')})</dd>
          <dt>Entity</dt><dd>${esc(r.entity_type || '—')} <span class="mono">${esc(r.entity_id || '')}</span></dd><dt>Reason</dt><dd>${esc(r.reason || '—')}</dd></dl>
          <div class="grid-2"><div><h3>Before</h3><pre class="json">${esc(JSON.stringify(r.before_data, null, 2) || '—')}</pre></div>
          <div><h3>After</h3><pre class="json">${esc(JSON.stringify(r.after_data, null, 2) || '—')}</pre></div></div>`
      }),
    columns: [
      { key: 'created_at', label: 'When', render: (r) => esc(fmtDateTime(r.created_at)) },
      { key: 'admin_email', label: 'Admin', render: (r) => `${esc(r.admin_email || '—')}<br><small class="muted">${esc(humanize(r.admin_role || ''))}</small>` },
      { key: 'action', label: 'Action', render: (r) => `<span class="mono">${esc(r.action)}</span>` },
      { key: 'entity_type', label: 'Entity', render: (r) => `${esc(r.entity_type || '—')} <small class="muted mono">${esc(String(r.entity_id || '').slice(0, 12))}</small>` },
      { key: 'reason', label: 'Reason', render: (r) => `<span class="clamp">${esc(r.reason || '—')}</span>` },
      { key: 'before_data', label: 'Before', csv: (r) => JSON.stringify(r.before_data), nosort: true, cls: 'hide-sm', render: () => '<small class="muted">details</small>' },
      { key: 'after_data', label: 'After', csv: (r) => JSON.stringify(r.after_data), nosort: true, cls: 'hide-sm', render: () => '<small class="muted">details</small>' }
    ],
    emptyTitle: 'No admin actions yet'
  });
}
