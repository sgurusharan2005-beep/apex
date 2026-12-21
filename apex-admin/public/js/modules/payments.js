/**
 * Payments & revenue. Route: #/payments[/<status>]
 *
 * Read-only for finance.read; refunds need finance.refund. A refund goes
 * through the API (POST /v1/payments/:id/refund): the gateway is called first,
 * then the ledger and the audit log are written. Nothing here can mark a
 * payment as paid. Only verified gateway signals can.
 */
import { snapshot, api, can, playerName } from '../core/store.js';
import { esc, fmtNum, fmtDateTime } from '../core/format.js';
import { pageHeader, createTable, badge, kpi, notice, modal, toast } from '../ui/components.js';

const money = (minor, currency = 'INR') =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 2 }).format((Number(minor) || 0) / 100);

const STATUS_TONE = { paid: 'ok', created: 'info', failed: 'bad', expired: 'muted', refund_due: 'warn', refunded: 'muted', partially_refunded: 'warn' };
const STATUS_LABEL = { created: 'Awaiting payment', paid: 'Paid', failed: 'Failed', expired: 'Expired', refund_due: 'Refund due', refunded: 'Refunded', partially_refunded: 'Part refunded' };

export async function render(el, ctx) {
  const [statusParam] = ctx.params;
  const [snap, payments, refunds, cfg] = await Promise.all([
    snapshot(),
    api().listPayments(),
    api().listRefunds().catch(() => []),
    api().paymentsConfig().catch(() => ({ enabled: false, provider: 'none' }))
  ]);
  const bookingById = Object.fromEntries(snap.bookings.map((b) => [b.id, b]));
  const currency = cfg.currency || payments[0]?.currency || 'INR';

  const paid = payments.filter((p) => ['paid', 'refund_due', 'refunded', 'partially_refunded'].includes(p.status));
  const collected = paid.reduce((s, p) => s + p.amount_minor, 0);
  const refunded = payments.reduce((s, p) => s + (p.refunded_minor || 0), 0);
  const due = payments.filter((p) => p.status === 'refund_due');
  const open = payments.filter((p) => p.status === 'created');

  el.innerHTML = `
    ${pageHeader('Payments', cfg.enabled ? `Online payments via ${esc(cfg.provider)} · ${esc(cfg.mode)} mode · ${esc(currency)}` : 'Online payments are off: bookings are paid at the venue')}
    ${cfg.enabled
      ? cfg.mode === 'test' ? notice('Test mode: these are sandbox payments. No real money moves.', 'warn') : ''
      : notice('To take payments online, set <code>PAYMENT_PROVIDER</code> (razorpay · cashfree · stripe) and its keys in the API\'s environment and restart it. Bookings are then held until paid. Past payments stay listed here.', 'info')}
    ${due.length ? notice(`<b>${fmtNum(due.length)} payment(s) need a refund</b>: paid bookings that were cancelled, or money that arrived after the court was released.`, 'warn') : ''}
    <section class="kpis kpis-4">
      ${kpi({ label: 'Collected', value: money(collected, currency), hint: `${fmtNum(paid.length)} paid payments` })}
      ${kpi({ label: 'Refunded', value: money(refunded, currency), hint: `${fmtNum(refunds.length)} refunds` })}
      ${kpi({ label: 'Net revenue', value: money(collected - refunded, currency) })}
      ${kpi({ label: 'Refunds due', value: fmtNum(due.length), tone: due.length ? 'warn' : '', hint: open.length ? `${fmtNum(open.length)} checkouts in progress` : '' })}
    </section>
    <div class="card" id="pay-table"></div>`;

  createTable(el.querySelector('#pay-table'), {
    id: 'payments',
    rows: payments.map((p) => ({ ...p, _booking: bookingById[p.booking_id] })),
    exportName: 'apex-payments',
    initialSort: { key: 'created_at', dir: 'desc' },
    searchKeys: [(p) => playerName(snap, p.user_id), 'provider_order_id', 'provider_payment_id', (p) => p._booking?.code || ''],
    filters: [{ key: 'status', label: 'Status', value: statusParam || '', options: Object.entries(STATUS_LABEL).map(([value, label]) => ({ value, label })) }],
    columns: [
      { key: 'created_at', label: 'When', render: (p) => esc(fmtDateTime(p.created_at)) },
      { key: 'user_id', label: 'Player', sort: (p) => playerName(snap, p.user_id), render: (p) => `<a href="#/players/${encodeURIComponent(p.user_id)}">${esc(playerName(snap, p.user_id))}</a>` },
      { key: 'booking', label: 'Booking', sort: (p) => p._booking?.code || '', csv: (p) => p._booking?.code || '', render: (p) => (p._booking ? `<span class="mono">${esc(p._booking.code)}</span><br><small class="muted">${esc(p._booking.turf_name || '')}</small>` : '—') },
      { key: 'amount_minor', label: 'Amount', cls: 'num', render: (p) => `<b>${esc(money(p.amount_minor, p.currency))}</b>${p.refunded_minor ? `<br><small class="muted">−${esc(money(p.refunded_minor, p.currency))} refunded</small>` : ''}` },
      { key: 'status', label: 'Status', render: (p) => `${badge(STATUS_TONE[p.status] || 'muted', STATUS_LABEL[p.status] || p.status)}${p.failure_reason ? `<br><small class="muted">${esc(p.failure_reason)}</small>` : ''}` },
      { key: 'provider', label: 'Gateway', render: (p) => `${esc(p.provider)}${p.mode === 'test' ? ' <small class="muted">(test)</small>' : ''}<br><small class="mono muted">${esc(p.provider_payment_id || p.provider_order_id || '')}</small>` },
      ...(can('finance.refund')
        ? [{
            key: 'act', label: '', nosort: true, noexport: true,
            render: (p) => (['paid', 'refund_due', 'partially_refunded'].includes(p.status) && cfg.enabled && p.provider === cfg.provider
              ? `<button class="btn btn-sm ${p.status === 'refund_due' ? 'btn-warn' : ''}" data-refund="${esc(p.id)}">Refund…</button>`
              : '')
          }]
        : [])
    ],
    emptyTitle: cfg.enabled ? 'No payments yet' : 'No online payments',
    emptyHint: cfg.enabled ? 'Payments appear here when players pay for a court.' : ''
  });

  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-refund]');
    if (!b) return;
    const p = payments.find((x) => x.id === b.dataset.refund);
    const remaining = p.amount_minor - (p.refunded_minor || 0);
    const ok = await modal({
      title: 'Issue a refund',
      body: `
        <p class="modal-text">${esc(playerName(snap, p.user_id))} paid <b>${esc(money(p.amount_minor, p.currency))}</b>${p.refunded_minor ? `, ${esc(money(p.refunded_minor, p.currency))} already refunded` : ''}. The money goes back to their original payment method through ${esc(p.provider)}.</p>
        <label class="field"><span>Amount (${esc(p.currency)})</span><input name="amount" type="number" min="0.01" step="0.01" max="${remaining / 100}" value="${remaining / 100}" required></label>
        <label class="field"><span>Reason (stored in the audit log)</span><textarea name="reason" rows="3" required minlength="5"></textarea></label>`,
      submitLabel: 'Refund',
      danger: true,
      onSubmit: async (f) => {
        const minor = Math.round(Number(f.amount.value) * 100);
        if (!Number.isInteger(minor) || minor <= 0 || minor > remaining) throw new Error(`Enter an amount between ${money(1, p.currency)} and ${money(remaining, p.currency)}.`);
        if (f.reason.value.trim().length < 5) throw new Error('Please give a reason of at least 5 characters.');
        return api().refundPayment(p.id, minor, f.reason.value.trim());
      }
    });
    if (ok) {
      toast(ok.result === 'refunded' ? 'Refunded in full' : 'Partial refund issued');
      ctx.rerender();
    }
  });
}
