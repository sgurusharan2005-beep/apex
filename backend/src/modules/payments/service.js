/**
 * Payments: checkout, verification, webhooks and refunds.
 *
 * Who can change what
 *   * Players only START a checkout for their own held booking, and ASK the API
 *     to verify. Every state change happens in SECURITY DEFINER functions from
 *     migration 013, called on the service connection, after a signature or a
 *     server-to-server status check.
 *   * Refunds require the admin permission finance.refund; the gateway is
 *     called first, then the refund is recorded and audited.
 */
import crypto from 'node:crypto';
import { ApiError, badRequest, forbidden, notFound } from '../../lib/errors.js';
import { isUuid } from '../../lib/security.js';

const PUBLIC_PAYMENT_COLUMNS = 'id, booking_id, provider, status, amount_minor, currency, refunded_minor, failure_reason, checkout, created_at, paid_at';

export function createPaymentService({ db, gateway, config, logger }) {
  const enabled = Boolean(gateway);

  function requireEnabled() {
    if (!enabled) throw new ApiError(409, 'Online payments are not enabled', 'PAYMENTS_DISABLED');
  }

  /** Tell the database which gateway is active (rpc_book_turf reads it). Called on boot. */
  async function syncPlatformSettings() {
    await db.query(
      `UPDATE public.platform_settings SET payments_provider = $1, payments_mode = $2, payments_currency = $3, updated_at = NOW() WHERE id = 1`,
      [config.payments.provider, config.payments.mode, config.payments.currency]
    );
  }

  function publicConfig() {
    return { enabled, provider: config.payments.provider, mode: config.payments.mode, currency: config.payments.currency, public_key: config.payments.publicKey || null };
  }

  const ownPayment = (claims, paymentId) =>
    db.asUser(claims, async (c) => (await c.query(`SELECT ${PUBLIC_PAYMENT_COLUMNS}, provider_order_id, provider_payment_id FROM public.payments WHERE id = $1`, [paymentId])).rows[0]);

  /** Start (or resume) checkout for the caller's held booking */
  async function checkout(claims, bookingId) {
    requireEnabled();
    if (!isUuid(bookingId)) throw badRequest('booking_id must be a UUID', 'INVALID_BOOKING');

    // RLS: a player only sees their own bookings
    const booking = await db.asUser(claims, async (c) =>
      (await c.query('SELECT id, code, user_id, status, price, hold_expires_at FROM public.turf_bookings WHERE id = $1', [bookingId])).rows[0]
    );
    if (!booking) throw notFound('Booking not found', 'BOOKING_NOT_FOUND');
    if (booking.status === 'confirmed') throw new ApiError(409, 'This booking is already paid', 'ALREADY_PAID');
    if (booking.status !== 'pending_payment' || !booking.hold_expires_at || new Date(booking.hold_expires_at) <= new Date()) {
      throw new ApiError(409, 'This booking hold has expired. Please book again.', 'HOLD_EXPIRED');
    }

    // Resume an open checkout instead of creating duplicates
    const existing = (await db.query(`SELECT * FROM public.payments WHERE booking_id = $1 AND status = 'created'`, [bookingId])).rows[0];
    if (existing?.provider_order_id) return { payment: present(existing), hold_expires_at: booking.hold_expires_at };

    const customer = (await db.query('SELECT id, phone, email FROM auth.users WHERE id = $1', [booking.user_id])).rows[0];
    const payment =
      existing ||
      (
        await db.query(
          `INSERT INTO public.payments (user_id, booking_id, provider, mode, amount_minor, currency) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
          [booking.user_id, booking.id, gateway.name, config.payments.mode, Math.round(Number(booking.price) * 100), config.payments.currency]
        )
      ).rows[0];

    let order;
    try {
      order = await gateway.createOrder({ payment, booking, customer });
    } catch (err) {
      await db.query(`UPDATE public.payments SET status = 'failed', failure_reason = $2, updated_at = NOW() WHERE id = $1`, [payment.id, String(err.message).slice(0, 300)]);
      throw err;
    }
    const saved = (
      await db.query(`UPDATE public.payments SET provider_order_id = $2, checkout = $3, updated_at = NOW() WHERE id = $1 RETURNING *`, [payment.id, order.orderId, order.checkout])
    ).rows[0];
    logger.info('checkout created', { payment: saved.id, provider: gateway.name, amount: saved.amount_minor });
    return { payment: present(saved), hold_expires_at: booking.hold_expires_at };
  }

  /** The player came back from the gateway: confirm server-side (never trust the browser) */
  async function verify(claims, paymentId, body = {}) {
    requireEnabled();
    if (!isUuid(paymentId)) throw badRequest('payment_id must be a UUID', 'INVALID_PAYMENT');
    const p = await ownPayment(claims, paymentId);
    if (!p) throw notFound('Payment not found', 'PAYMENT_NOT_FOUND');
    if (p.status === 'created' && p.provider_order_id) {
      const fromClient = gateway.verifyClientReturn(p, body); // Razorpay: signed handler response
      const st = fromClient || (await gateway.fetchStatus(p));
      if (st?.paid) await apply(p.id, { outcome: 'paid', providerPaymentId: st.providerPaymentId, amountMinor: st.amountMinor }, 'verify');
      else if (st?.failed) await apply(p.id, { outcome: 'failed', reason: st.reason }, 'verify');
    }
    return status(claims, paymentId);
  }

  async function status(claims, paymentId) {
    const p = await ownPayment(claims, paymentId);
    if (!p) throw notFound('Payment not found', 'PAYMENT_NOT_FOUND');
    const b = await db.asUser(claims, async (c) => (await c.query('SELECT id, code, status, hold_expires_at FROM public.turf_bookings WHERE id = $1', [p.booking_id])).rows[0]);
    return { payment: present(p), booking: b || null };
  }

  async function apply(paymentId, ev, source) {
    if (ev.outcome === 'paid') {
      const r = (await db.query('SELECT public.apex_payment_succeeded($1, $2, $3) AS r', [paymentId, ev.providerPaymentId || null, ev.amountMinor ?? null])).rows[0].r;
      logger.info('payment succeeded', { payment: paymentId, result: r, source });
      if (r === 'amount_mismatch') logger.error('payment amount mismatch', { payment: paymentId, amount: ev.amountMinor });
      return r;
    }
    if (ev.outcome === 'failed') return (await db.query('SELECT public.apex_payment_failed($1, $2) AS r', [paymentId, ev.reason || 'Payment failed'])).rows[0].r;
    if (ev.outcome === 'refunded') {
      const results = [];
      for (const rf of ev.refunds || []) {
        if (!rf?.refundId || !(rf.amountMinor > 0)) continue;
        results.push((await db.query('SELECT public.apex_payment_refunded($1, $2, $3, $4) AS r', [paymentId, rf.amountMinor, `Gateway refund (${source})`, String(rf.refundId)])).rows[0].r);
      }
      return results.join(',') || 'ignored';
    }
    return 'ignored';
  }

  /** Gateway → us. Signature first; every event stored once. */
  async function webhook(provider, raw, headers) {
    if (!enabled || provider !== gateway.name) throw notFound('Unknown payment provider', 'UNKNOWN_PROVIDER');
    const ev = gateway.parseWebhook(raw, headers); // throws 400 on a bad signature
    let payload;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch (e) {
      throw badRequest('Malformed webhook body', 'BAD_JSON');
    }

    const inserted = await db.query(
      `INSERT INTO public.payment_events (provider, event_id, type, payload) VALUES ($1, $2, $3, $4)
       ON CONFLICT (provider, event_id) DO NOTHING RETURNING id`,
      [provider, String(ev.eventId), String(ev.type || 'unknown').slice(0, 100), payload]
    );
    if (!inserted.rowCount) return { received: true, duplicate: true };
    const eventRowId = inserted.rows[0].id;

    let result = 'ignored';
    let paymentId = null;
    if (ev.outcome !== 'ignore') {
      const p = ev.orderId
        ? (await db.query('SELECT id FROM public.payments WHERE provider = $1 AND provider_order_id = $2', [provider, ev.orderId])).rows[0]
        : ev.providerPaymentId
          ? (await db.query('SELECT id FROM public.payments WHERE provider = $1 AND provider_payment_id = $2', [provider, ev.providerPaymentId])).rows[0]
          : null;
      paymentId = p?.id || null;
      result = paymentId ? await apply(paymentId, ev, `webhook:${ev.type}`) : 'unknown_payment';
      if (!paymentId) logger.warn('webhook for an unknown payment', { provider, type: ev.type, order: ev.orderId });
    }
    await db.query('UPDATE public.payment_events SET processed_at = NOW(), result = $2, payment_id = $3 WHERE id = $1', [eventRowId, result, paymentId]);
    return { received: true, result };
  }

  /** Admin refund: permission → gateway → ledger → audit */
  async function refund(claims, paymentId, { amount_minor: amount, reason } = {}) {
    requireEnabled();
    if (!isUuid(paymentId)) throw badRequest('payment id must be a UUID', 'INVALID_PAYMENT');
    if (!reason || String(reason).trim().length < 5) throw badRequest('A reason of at least 5 characters is required', 'REASON_REQUIRED');
    const { allowed, p } = await db.asUser(claims, async (c) => ({
      allowed: (await c.query(`SELECT public.has_admin_permission('finance.refund') AS ok`)).rows[0].ok,
      p: (await c.query('SELECT * FROM public.payments WHERE id = $1', [paymentId])).rows[0]
    }));
    if (!allowed) throw forbidden('You need the finance.refund permission', '42501');
    if (!p) throw notFound('Payment not found', 'PAYMENT_NOT_FOUND');
    if (!['paid', 'refund_due', 'partially_refunded'].includes(p.status)) throw new ApiError(409, `A ${p.status} payment can't be refunded`, 'NOT_REFUNDABLE');
    if (p.provider !== gateway.name) throw new ApiError(409, `This payment was made with ${p.provider}; refund it from that dashboard`, 'PROVIDER_CHANGED');
    const remaining = p.amount_minor - p.refunded_minor;
    const value = amount === undefined || amount === null ? remaining : Number(amount);
    if (!Number.isInteger(value) || value <= 0 || value > remaining) throw badRequest(`Refund must be a whole amount between 1 and ${remaining}`, 'INVALID_AMOUNT');

    const refundKey = `rf_${p.id.replace(/-/g, '').slice(0, 20)}_${crypto.randomBytes(4).toString('hex')}`;
    const r = await gateway.refund(p, value, refundKey);
    const result = (await db.query('SELECT public.apex_payment_refunded($1, $2, $3, $4, $5) AS r', [p.id, value, String(reason).trim(), String(r.refundId), claims.sub])).rows[0].r;
    await db.asUser(claims, (c) => c.query('SELECT public.apex_admin_log_refund($1, $2, $3, $4)', [p.id, value, String(reason).trim(), String(r.refundId)]));
    logger.info('refund issued', { payment: p.id, amount: value, by: claims.sub, result });
    return { refunded: value, gateway_status: r.status, result };
  }

  /** Development/tests only: pretend the gateway called us (signed like a real webhook) */
  async function mockComplete(claims, paymentId, outcome = 'paid') {
    if (gateway?.name !== 'mock' || config.isProd) throw notFound('Not available', 'NOT_FOUND');
    const p = await ownPayment(claims, paymentId);
    if (!p) throw notFound('Payment not found', 'PAYMENT_NOT_FOUND');
    const body = Buffer.from(JSON.stringify({ id: `mock_evt_${crypto.randomUUID()}`, type: `payment.${outcome}`, outcome, order_id: p.provider_order_id, payment_id: `mock_pay_${p.id}`, amount: p.amount_minor, reason: outcome === 'failed' ? 'Declined by the test card' : undefined }));
    const { signMock } = await import('../../providers/payments.js');
    await webhook('mock', body, { 'x-mock-signature': signMock(gateway, body) });
    return status(claims, paymentId);
  }

  return { enabled, syncPlatformSettings, publicConfig, checkout, verify, status, webhook, refund, mockComplete };
}

/** What a browser may see about a payment */
function present(p) {
  return {
    id: p.id,
    booking_id: p.booking_id,
    provider: p.provider,
    status: p.status,
    amount_minor: p.amount_minor,
    currency: p.currency,
    refunded_minor: p.refunded_minor,
    failure_reason: p.failure_reason,
    checkout: p.status === 'created' ? p.checkout : null,
    created_at: p.created_at,
    paid_at: p.paid_at
  };
}
