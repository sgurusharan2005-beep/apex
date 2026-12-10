/**
 * Venue partner verification. Route: #/partners
 */

import { api, can, mutate } from '../core/store.js';
import { esc, timeAgo } from '../core/format.js';
import { pageHeader, createTable, badge, confirmAction, toast, kpi } from '../ui/components.js';

const STATUSES = ['pending_review', 'approved', 'rejected', 'suspended', 'draft'];
const ACTIONS = {
  approved: { label: 'Approve', cls: 'btn-primary', done: 'Partner approved' },
  rejected: { label: 'Reject', cls: 'btn-danger', done: 'Partner rejected' },
  suspended: { label: 'Suspend', cls: 'btn-warn', done: 'Partner suspended' }
};
const NEXT = { pending_review: ['approved', 'rejected'], approved: ['suspended'], suspended: ['approved'] };

const venueText = (p) => (p.venues || []).map((v) => [v.name, v.area, v.city].filter(Boolean).join(', ')).join('; ');

export async function render(el, ctx) {
  const partners = await api().listPartners();
  if (!ctx.isCurrent()) return;
  const count = (s) => String(partners.filter((p) => p.status === s).length);

  el.innerHTML = `
    ${pageHeader('Partners', 'Check each venue and its proof document before approving')}
    <section class="kpis">
      ${kpi({ label: 'Waiting for review', value: count('pending_review'), tone: count('pending_review') !== '0' ? 'warn' : '' })}
      ${kpi({ label: 'Approved', value: count('approved') })}
      ${kpi({ label: 'Rejected', value: count('rejected') })}
      ${kpi({ label: 'Suspended', value: count('suspended') })}
    </section>
    <section class="card" id="p-body"></section>`;
  const body = el.querySelector('#p-body');

  createTable(body, {
    id: 'partners',
    rows: partners,
    searchKeys: ['business_name', 'contact_name', venueText],
    filters: [{ key: 'status', label: 'Status', options: STATUSES.map((v) => ({ value: v, label: v.replace('_', ' ') })) }],
    columns: [
      { key: 'business_name', label: 'Business', render: (p) => `${esc(p.business_name || '—')}<br><small class="muted">${esc(p.contact_name || '')} ${esc(p.contact_phone || '')}</small>` },
      { key: 'venues', label: 'Venue', sort: venueText, csv: venueText, render: (p) => esc(venueText(p) || '—') },
      { key: 'proof_doc_path', label: 'Proof', nosort: true, noexport: true, render: (p) => `<button class="btn btn-sm" data-doc="${esc(p.id)}">View document</button>` },
      { key: 'status', label: 'Status', render: (p) => badge(p.status) },
      { key: 'submitted_at', label: 'Submitted', render: (p) => esc(p.submitted_at ? timeAgo(p.submitted_at) : '—') },
      {
        key: 'actions', label: 'Actions', nosort: true, noexport: true,
        render: (p) => (can('partners.review') && NEXT[p.status]
          ? `<div class="btn-row">${NEXT[p.status].map((d) => `<button class="btn btn-sm ${ACTIONS[d].cls}" data-decide="${d}" data-id="${esc(p.id)}">${ACTIONS[d].label}</button>`).join('')}</div>`
          : '—')
      }
    ],
    emptyTitle: 'No partners yet',
    emptyHint: 'Venue owners who register in the Partner Portal appear here.'
  });

  body.addEventListener('click', async (e) => {
    const doc = e.target.closest('[data-doc]');
    if (doc) {
      // Open the tab during the click so the popup blocker allows it
      const win = window.open('', '_blank');
      try {
        const url = await api().partnerDocUrl(partners.find((p) => p.id === doc.dataset.doc));
        if (win) {
          win.opener = null;
          win.location = url;
        }
      } catch (err) {
        win?.close();
        toast(err.message, 'bad');
      }
      return;
    }

    const btn = e.target.closest('[data-decide]');
    if (!btn) return;
    const decision = btn.dataset.decide;
    const p = partners.find((x) => x.id === btn.dataset.id);
    const action = ACTIONS[decision];
    const ok = await confirmAction({
      title: `${action.label} ${p.business_name || 'partner'}?`,
      message: decision === 'approved'
        ? `The venue <strong>${esc(venueText(p) || '—')}</strong> becomes visible and bookable to players.`
        : `The venue is hidden from players. The partner sees your reason.`,
      confirmLabel: action.label,
      danger: decision !== 'approved',
      reasonLabel: decision === 'approved' ? 'Review note (stored in the audit log)' : 'Reason (shown to the partner)',
      run: (reason) => mutate((a) => a.reviewPartner(p.id, decision, reason))
    });
    if (ok) {
      toast(action.done);
      ctx.rerender();
    }
  });
}
