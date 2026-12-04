/**
 * Venue partners: verification queue and partner detail.
 * Routes: #/partners/<status>  ·  #/partners/view/<partnerId>
 *
 * Data comes from admin_list_partners / admin_get_partner (partners.read).
 * Decisions go through admin_review_partner (partners.review), which notifies
 * the partner, toggles the venue and writes the audit row server-side.
 */

import { api, can, mutate } from '../core/store.js';
import { esc, fmtNum, fmtDate, fmtDateTime, fmtMoney, timeAgo } from '../core/format.js';
import { pageHeader, createTable, badge, tabs, confirmAction, toast, kpi, notice, empty } from '../ui/components.js';
import { sportName } from '../core/domain.js';
import { icon } from '../ui/icons.js';

const STATUS_TABS = [
  { id: 'pending_review', label: 'Awaiting review' },
  { id: 'approved', label: 'Approved' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'suspended', label: 'Suspended' },
  { id: 'draft', label: 'In progress' },
  { id: 'all', label: 'All' }
];

const hourLabel = (h) => `${String(h).padStart(2, '0')}:00`;

export async function render(el, ctx) {
  const [first, id] = ctx.params;
  if (first === 'view' && id) return renderDetail(el, ctx, id);
  return renderList(el, ctx, STATUS_TABS.some((t) => t.id === first) ? first : 'pending_review');
}

// ------------------------------------------------------------------ list
async function renderList(el, ctx, status) {
  const res = await api().listPartners({ status, limit: 200 });
  const counts = res?.counts || {};
  const rows = res?.rows || [];
  const total = Object.values(counts).reduce((s, n) => s + Number(n || 0), 0);

  el.innerHTML = `
    ${pageHeader('Venue partners', `${fmtNum(total)} registered partners`)}
    <section class="kpis kpis-4">
      ${kpi({ label: 'Awaiting review', value: fmtNum(counts.pending_review || 0), tone: counts.pending_review ? 'warn' : '' })}
      ${kpi({ label: 'Live venues', value: fmtNum(counts.approved || 0) })}
      ${kpi({ label: 'Rejected', value: fmtNum(counts.rejected || 0) })}
      ${kpi({ label: 'Suspended', value: fmtNum(counts.suspended || 0) })}
    </section>
    ${tabs('partners', STATUS_TABS.map((t) => ({ ...t, count: t.id === 'all' ? total : counts[t.id] || 0 })), status)}
    ${res?.total > rows.length ? notice(`Showing the first ${rows.length} of ${fmtNum(res.total)}. Use search to narrow down.`, 'info') : ''}
    <section class="card" id="p-body"></section>`;

  el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => (location.hash = `#/partners/${b.dataset.tab}`)));

  createTable(el.querySelector('#p-body'), {
    id: `partners-${status}`,
    rows,
    exportName: `apex-partners-${status}`,
    searchKeys: ['business_name', 'contact_name', 'contact_phone', 'venue_name', 'area'],
    initialSort: status === 'pending_review' ? { key: 'submitted_at', dir: 'asc' } : null,
    onRowClick: (r) => (location.hash = `#/partners/view/${encodeURIComponent(r.id)}`),
    columns: [
      { key: 'business_name', label: 'Business', render: (r) => `<b>${esc(r.business_name || 'Unnamed business')}</b><br><small class="muted">${esc(r.contact_name || '')}</small>` },
      { key: 'contact_phone', label: 'Phone', render: (r) => `<span class="mono">${esc(r.contact_phone || '—')}</span>` },
      { key: 'venue_name', label: 'Venue', render: (r) => (r.venue_name ? `${esc(r.venue_name)}<br><small class="muted">${esc([r.area, r.city].filter(Boolean).join(', '))}</small>` : '<span class="muted">Not added</span>') },
      { key: 'sports', label: 'Sports', csv: (r) => (r.sports || []).join(' '), render: (r) => (r.sports || []).map((s) => `<span class="chip">${esc(sportName(s))}</span>`).join('') || '—' },
      { key: 'photo_count', label: 'Photos', cls: 'num' },
      { key: 'completion_percentage', label: 'Complete', cls: 'num', render: (r) => `${esc(r.completion_percentage ?? 0)}%` },
      { key: 'status', label: 'Status', render: (r) => badge(r.status) },
      { key: 'submitted_at', label: 'Submitted', sort: (r) => r.submitted_at || '', render: (r) => (r.submitted_at ? esc(timeAgo(r.submitted_at)) : '—') }
    ],
    emptyTitle: status === 'pending_review' ? 'No venues waiting for review' : 'No partners here',
    emptyHint: status === 'pending_review' ? 'Partners appear here when they submit their registration from the Partner portal.' : ''
  });
}

// ------------------------------------------------------------------ detail
async function renderDetail(el, ctx, id) {
  let d;
  try {
    d = await api().getPartner(id);
  } catch (e) {
    if (/not found/i.test(e.message)) {
      el.innerHTML = `${backLink()}${empty('Partner not found', 'They may have deleted their account.')}`;
      return;
    }
    throw e;
  }
  const p = d.partner;
  const t = d.turf;
  const s = d.stats || {};
  const sports = d.sports || [];

  const actions = [];
  if (can('partners.review')) {
    if (p.status === 'pending_review' || p.status === 'suspended') {
      actions.push(`<button class="btn btn-sm btn-primary" data-act="approved">${icon('check', 15)} ${p.status === 'suspended' ? 'Reinstate' : 'Approve'}</button>`);
    }
    if (p.status === 'pending_review') actions.push('<button class="btn btn-sm btn-danger" data-act="rejected">Reject</button>');
    if (p.status === 'approved') actions.push('<button class="btn btn-sm btn-warn" data-act="suspended">Suspend</button>');
  }

  const photos = (t?.photos || []).filter((u) => /^https?:\/\//.test(u));

  el.innerHTML = `
    ${backLink()}
    <section class="profile-head card">
      <div class="profile-id">
        <h1>${esc(p.business_name || 'Unnamed business')} ${badge(p.status)}</h1>
        <p class="muted">${esc(p.contact_name || '—')} · <span class="mono">${esc(p.contact_phone || 'No phone')}</span>${p.business_email ? ` · ${esc(p.business_email)}` : ''} · Joined ${esc(fmtDate(p.created_at))}</p>
        ${p.rejection_reason && p.status !== 'approved' ? `<p class="notice notice-warn">${icon('alert', 16)}<span>Last decision: ${esc(p.rejection_reason)}</span></p>` : ''}
        ${p.status === 'pending_review' && p.completion_percentage < 100 ? notice('Registration is incomplete, so it can only be rejected for now.', 'warn') : ''}
      </div>
      <div class="profile-actions">${actions.join('')}</div>
    </section>
    <section class="kpis kpis-4">
      ${kpi({ label: 'Registration', value: `${p.completion_percentage ?? 0}%`, hint: p.submitted_at ? `Submitted ${timeAgo(p.submitted_at)}` : 'Not submitted' })}
      ${kpi({ label: 'Bookings', value: fmtNum(s.total || 0), hint: `${fmtNum(s.upcoming || 0)} upcoming` })}
      ${kpi({ label: 'Completed', value: fmtNum(s.completed || 0) })}
      ${kpi({ label: 'No-shows / cancelled', value: `${fmtNum(s.no_show || 0)} / ${fmtNum(s.cancelled || 0)}` })}
    </section>

    <section class="grid-2">
      <div class="card">
        <h2 class="card-title">Business & verification</h2>
        <table class="dt dt-kv"><tbody>
          <tr><th>Business name</th><td>${esc(p.business_name || '—')}</td></tr>
          <tr><th>Contact</th><td>${esc(p.contact_name || '—')}</td></tr>
          <tr><th>Phone</th><td class="mono">${esc(p.contact_phone || '—')}</td></tr>
          <tr><th>Email</th><td>${esc(p.business_email || '—')}</td></tr>
          <tr><th>GSTIN</th><td class="mono">${esc(p.gstin || 'Not provided')}</td></tr>
          <tr><th>Agreement</th><td>${p.agreement_accepted ? badge('ok', 'Accepted') : badge('none', 'Not accepted')}</td></tr>
          <tr><th>Proof document</th><td>${p.proof_doc_path
            ? `${esc(p.proof_doc_name || 'Document')} <small class="muted">(${esc(p.proof_doc_type || '')}${p.proof_doc_size ? `, ${Math.round(p.proof_doc_size / 1024)} KB` : ''})</small> <button class="btn btn-sm btn-ghost" data-doc>Open</button>`
            : '<span class="muted">Not uploaded</span>'}</td></tr>
          <tr><th>Partner ID</th><td class="mono">${esc(p.id)}</td></tr>
        </tbody></table>
      </div>
      <div class="card">
        <h2 class="card-title">Venue</h2>
        ${t ? `
          <table class="dt dt-kv"><tbody>
            <tr><th>Name</th><td><b>${esc(t.name)}</b> ${badge(t.is_active ? 'active' : 'cancelled', t.is_active ? 'Live' : 'Hidden')}</td></tr>
            <tr><th>Address</th><td>${esc([t.address, t.area, t.city, t.pin_code].filter(Boolean).join(', ') || '—')}</td></tr>
            <tr><th>Map</th><td>${t.maps_url && /^https?:\/\//.test(t.maps_url) ? `<a href="${esc(t.maps_url)}" target="_blank" rel="noopener noreferrer">Open in Maps</a>` : '—'}</td></tr>
            <tr><th>Hours</th><td>${hourLabel(t.open_hour)}–${hourLabel(t.close_hour)}</td></tr>
            <tr><th>Amenities</th><td>${(t.amenities || []).map((a) => `<span class="chip">${esc(a)}</span>`).join('') || '—'}</td></tr>
            <tr><th>Description</th><td>${esc(t.description || '—')}</td></tr>
          </tbody></table>` : empty('No venue added yet')}
      </div>
    </section>

    <section class="card">
      <h2 class="card-title">Sports & pricing</h2>
      ${sports.length ? `<table class="dt"><thead><tr><th>Sport</th><th class="num">Courts</th><th>Surface</th><th class="num">₹ / hour</th></tr></thead><tbody>${sports
        .map((x) => `<tr><td>${esc(sportName(x.sport))}</td><td class="num">${esc(x.courts)}</td><td>${esc(x.surface || '—')}</td><td class="num">${fmtMoney(x.price_per_hour)}</td></tr>`)
        .join('')}</tbody></table>` : empty('No sports configured')}
    </section>

    <section class="card">
      <h2 class="card-title">Photos (${photos.length})</h2>
      ${photos.length ? `<div class="photo-grid">${photos.map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer"><img src="${esc(u)}" alt="Venue photo" loading="lazy"></a>`).join('')}</div>` : empty('No photos uploaded')}
    </section>

    <section class="card">
      <h2 class="card-title">Review history</h2>
      ${(d.history || []).length
        ? `<ul class="feed">${d.history.map((h) => `<li><span class="feed-dot"></span><span class="feed-text"><b>${esc(String(h.action).replace('partner.', ''))}</b> — ${esc(h.reason || '')} <small class="muted">${esc(h.by || '')}</small></span><time class="muted small">${esc(fmtDateTime(h.at))}</time></li>`).join('')}</ul>`
        : empty('No decisions yet')}
    </section>`;

  el.querySelector('[data-doc]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const url = await api().partnerDocUrl(p.proof_doc_path);
      if (!url) throw new Error('No link returned');
      window.open(url, '_blank', 'noopener');
    } catch (err) {
      toast(`Couldn't open document: ${err.message}`, 'bad');
    } finally {
      btn.disabled = false;
    }
  });

  el.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => decide(b.dataset.act, p, ctx)));
}

async function decide(decision, p, ctx) {
  const name = esc(p.business_name || 'this partner');
  const copy = {
    approved: {
      title: p.status === 'suspended' ? 'Reinstate partner' : 'Approve partner',
      message: `<b>${name}</b>'s venue goes live for players right away, and the partner is notified.`,
      label: p.status === 'suspended' ? 'Reinstate' : 'Approve',
      done: p.status === 'suspended' ? 'Partner reinstated' : 'Partner approved — venue is live',
      reasonLabel: 'Review note (stored in the audit log)'
    },
    rejected: {
      title: 'Reject registration',
      message: `The partner sees this feedback in their portal and can fix and resubmit.`,
      label: 'Reject',
      done: 'Registration rejected — partner notified',
      reasonLabel: 'What needs to change (shown to the partner)',
      danger: true
    },
    suspended: {
      title: 'Suspend partner',
      message: `<b>${name}</b>'s venue is hidden from players. Upcoming bookings stay in place; cancel them from Turfs & Bookings if needed.`,
      label: 'Suspend',
      done: 'Partner suspended — venue hidden',
      reasonLabel: 'Reason (shown to the partner)',
      danger: true
    }
  }[decision];
  const ok = await confirmAction({
    title: copy.title,
    message: copy.message,
    confirmLabel: copy.label,
    reasonLabel: copy.reasonLabel,
    danger: Boolean(copy.danger),
    run: (reason) => mutate((a) => a.reviewPartner(p.id, decision, reason))
  });
  if (ok) {
    toast(copy.done);
    ctx.rerender();
  }
}

function backLink() {
  return `<a class="back" href="#/partners">${icon('arrowLeft', 16)} All partners</a>`;
}
