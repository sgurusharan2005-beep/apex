/**
 * Payment gateways behind one interface. No SDKs: plain HTTPS + HMAC, so the
 * image stays small and every byte that touches money is readable here.
 *
 *   createOrder({ payment, booking, customer })  → { orderId, checkout }   (checkout = what the browser needs)
 *   verifyClientReturn(payment, body)            → { paid, providerPaymentId, amountMinor } | null
 *   fetchStatus(payment)                         → { paid, failed, providerPaymentId, amountMinor, reason }
 *   parseWebhook(rawBody, headers)               → { eventId, type, outcome, orderId, providerPaymentId, amountMinor, reason, refunds }
 *                                                   (refunds = [{ refundId, amountMinor }] for outcome 'refunded')
 *                                                   (throws WEBHOOK_SIGNATURE if the signature is wrong)
 *   refund(payment, amountMinor, refundKey)      → { refundId, status }
 *
 * outcome ∈ 'paid' | 'failed' | 'refunded' | 'ignore'
 * Amounts are always integers in the smallest unit (paise for INR).
 */
import crypto from 'node:crypto';
import { ApiError } from '../lib/errors.js';
import { safeEqual } from '../lib/security.js';

const hmacHex = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');
const hmacB64 = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('base64');
const header = (headers, name) => headers[name] ?? headers[name.toLowerCase()];

function badSignature() {
  return new ApiError(400, 'Invalid webhook signature', 'WEBHOOK_SIGNATURE');
}

function gatewayError(provider, status, body) {
  const msg = body?.error?.description || body?.error?.message || body?.message || `HTTP ${status}`;
  return new ApiError(502, `Payment gateway (${provider}) error: ${msg}`, 'GATEWAY_ERROR');
}

async function call(provider, url, { method = 'POST', headers = {}, body, form } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: form ? new URLSearchParams(form).toString() : body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000)
    });
  } catch (e) {
    throw new ApiError(502, `Payment gateway (${provider}) unreachable`, 'GATEWAY_UNREACHABLE');
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) throw gatewayError(provider, res.status, json);
  return json;
}

const withQuery = (url, params) => `${url}${url.includes('?') ? '&' : '?'}${new URLSearchParams(params)}`;

// ======================================================================= Razorpay
function razorpay(cfg, common) {
  const { keyId, keySecret, webhookSecret } = cfg.razorpay;
  const auth = { Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}` };
  const API = 'https://api.razorpay.com/v1';
  return {
    name: 'razorpay',
    async createOrder({ payment, booking }) {
      const o = await call('razorpay', `${API}/orders`, {
        headers: auth,
        body: { amount: payment.amount_minor, currency: payment.currency, receipt: payment.id, notes: { payment_id: payment.id, booking_code: booking.code } }
      });
      return {
        orderId: o.id,
        checkout: { key: keyId, order_id: o.id, amount: payment.amount_minor, currency: payment.currency, name: 'APEX', description: `Court booking ${booking.code}` }
      };
    },
    // Razorpay Checkout's handler returns order_id|payment_id signed with the key secret
    verifyClientReturn(payment, body) {
      const { razorpay_order_id: orderId, razorpay_payment_id: payId, razorpay_signature: sig } = body || {};
      if (!orderId || !payId || !sig || orderId !== payment.provider_order_id) return null;
      if (!safeEqual(hmacHex(keySecret, `${orderId}|${payId}`), sig)) throw badSignature();
      return { paid: true, providerPaymentId: payId, amountMinor: null };
    },
    async fetchStatus(payment) {
      const list = await call('razorpay', `${API}/orders/${encodeURIComponent(payment.provider_order_id)}/payments`, { method: 'GET', headers: auth });
      const ok = (list.items || []).find((p) => p.status === 'captured');
      if (ok) return { paid: true, providerPaymentId: ok.id, amountMinor: ok.amount };
      const bad = (list.items || []).find((p) => p.status === 'failed');
      return { paid: false, failed: Boolean(bad), reason: bad?.error_description || null };
    },
    parseWebhook(raw, headers) {
      const sig = header(headers, 'x-razorpay-signature');
      if (!sig || !safeEqual(hmacHex(webhookSecret, raw), sig)) throw badSignature();
      const e = JSON.parse(raw.toString('utf8'));
      const pay = e.payload?.payment?.entity;
      const refund = e.payload?.refund?.entity;
      const eventId = header(headers, 'x-razorpay-event-id') || `${e.event}:${pay?.id || refund?.id}`;
      if (e.event === 'payment.captured' || e.event === 'order.paid') {
        return { eventId, type: e.event, outcome: 'paid', orderId: pay?.order_id || e.payload?.order?.entity?.id, providerPaymentId: pay?.id, amountMinor: pay?.amount };
      }
      if (e.event === 'payment.failed') return { eventId, type: e.event, outcome: 'failed', orderId: pay?.order_id, reason: pay?.error_description };
      if (e.event === 'refund.processed') return { eventId, type: e.event, outcome: 'refunded', providerPaymentId: refund?.payment_id, refunds: [{ refundId: refund?.id, amountMinor: refund?.amount }] };
      return { eventId, type: e.event || 'unknown', outcome: 'ignore' };
    },
    async refund(payment, amountMinor) {
      const r = await call('razorpay', `${API}/payments/${encodeURIComponent(payment.provider_payment_id)}/refund`, { headers: auth, body: { amount: amountMinor } });
      return { refundId: r.id, status: r.status };
    },
    ...common
  };
}

// ======================================================================= Cashfree (PG API 2023-08-01)
function cashfree(cfg, common) {
  const { appId, secretKey, baseUrl } = cfg.cashfree;
  const headers = { 'x-client-id': appId, 'x-client-secret': secretKey, 'x-api-version': '2023-08-01' };
  return {
    name: 'cashfree',
    async createOrder({ payment, booking, customer }) {
      const o = await call('cashfree', `${baseUrl}/orders`, {
        headers,
        body: {
          order_id: payment.id,
          order_amount: payment.amount_minor / 100,
          order_currency: payment.currency,
          customer_details: { customer_id: customer.id, customer_phone: String(customer.phone || '').slice(-10) },
          order_meta: { return_url: withQuery(cfg.returnUrl, { payment_id: payment.id }) },
          order_note: `Court booking ${booking.code}`
        }
      });
      return { orderId: o.order_id, checkout: { payment_session_id: o.payment_session_id, mode: cfg.mode === 'live' ? 'production' : 'sandbox' } };
    },
    verifyClientReturn() {
      return null; // the browser only returns to us; status is fetched server-side
    },
    async fetchStatus(payment) {
      const o = await call('cashfree', `${baseUrl}/orders/${encodeURIComponent(payment.provider_order_id)}`, { method: 'GET', headers });
      if (o.order_status === 'PAID') return { paid: true, providerPaymentId: null, amountMinor: Math.round(Number(o.order_amount) * 100) };
      return { paid: false, failed: ['EXPIRED', 'TERMINATED'].includes(o.order_status), reason: o.order_status };
    },
    parseWebhook(raw, h) {
      const sig = header(h, 'x-webhook-signature');
      const ts = header(h, 'x-webhook-timestamp');
      if (!sig || !ts || !safeEqual(hmacB64(secretKey, ts + raw.toString('utf8')), sig)) throw badSignature();
      const e = JSON.parse(raw.toString('utf8'));
      const d = e.data || {};
      const eventId = `${e.type}:${d.payment?.cf_payment_id || d.refund?.cf_refund_id || d.order?.order_id}:${ts}`;
      if (e.type === 'PAYMENT_SUCCESS_WEBHOOK') {
        return { eventId, type: e.type, outcome: 'paid', orderId: d.order?.order_id, providerPaymentId: String(d.payment?.cf_payment_id || ''), amountMinor: Math.round(Number(d.payment?.payment_amount) * 100) };
      }
      if (e.type === 'PAYMENT_FAILED_WEBHOOK' || e.type === 'PAYMENT_USER_DROPPED_WEBHOOK') {
        return { eventId, type: e.type, outcome: 'failed', orderId: d.order?.order_id, reason: d.payment?.payment_message || e.type };
      }
      if (e.type === 'REFUND_STATUS_WEBHOOK' && d.refund?.refund_status === 'SUCCESS') {
        return { eventId, type: e.type, outcome: 'refunded', orderId: d.refund?.order_id, refunds: [{ refundId: d.refund?.refund_id, amountMinor: Math.round(Number(d.refund?.refund_amount) * 100) }] };
      }
      return { eventId, type: e.type || 'unknown', outcome: 'ignore' };
    },
    async refund(payment, amountMinor, refundKey) {
      const r = await call('cashfree', `${baseUrl}/orders/${encodeURIComponent(payment.provider_order_id)}/refunds`, {
        headers,
        body: { refund_amount: amountMinor / 100, refund_id: refundKey }
      });
      return { refundId: r.refund_id || refundKey, status: r.refund_status };
    },
    ...common
  };
}

// ======================================================================= Stripe (Checkout Sessions)
function stripe(cfg, common) {
  const { secretKey, webhookSecret } = cfg.stripe;
  const auth = { Authorization: `Bearer ${secretKey}` };
  const API = 'https://api.stripe.com/v1';
  return {
    name: 'stripe',
    async createOrder({ payment, booking }) {
      const s = await call('stripe', `${API}/checkout/sessions`, {
        headers: { ...auth, 'Idempotency-Key': `checkout-${payment.id}` },
        form: {
          mode: 'payment',
          client_reference_id: payment.id,
          'metadata[payment_id]': payment.id,
          'payment_intent_data[metadata][payment_id]': payment.id,
          'line_items[0][quantity]': '1',
          'line_items[0][price_data][currency]': payment.currency.toLowerCase(),
          'line_items[0][price_data][unit_amount]': String(payment.amount_minor),
          'line_items[0][price_data][product_data][name]': `APEX court booking ${booking.code}`,
          success_url: withQuery(cfg.returnUrl, { payment_id: payment.id }),
          cancel_url: withQuery(cfg.returnUrl, { payment_id: payment.id, cancelled: '1' })
        }
      });
      return { orderId: s.id, checkout: { url: s.url, publishable_key: cfg.stripe.publishableKey } };
    },
    verifyClientReturn() {
      return null;
    },
    async fetchStatus(payment) {
      const s = await call('stripe', `${API}/checkout/sessions/${encodeURIComponent(payment.provider_order_id)}`, { method: 'GET', headers: auth });
      if (s.payment_status === 'paid') return { paid: true, providerPaymentId: s.payment_intent, amountMinor: s.amount_total };
      return { paid: false, failed: s.status === 'expired', reason: s.status };
    },
    parseWebhook(raw, h) {
      const sigHeader = String(header(h, 'stripe-signature') || '');
      const parts = Object.fromEntries(sigHeader.split(',').map((kv) => kv.split('=')));
      const t = Number(parts.t);
      const v1s = sigHeader.split(',').filter((kv) => kv.startsWith('v1=')).map((kv) => kv.slice(3));
      const expected = hmacHex(webhookSecret, `${parts.t}.${raw.toString('utf8')}`);
      if (!t || !v1s.some((v) => safeEqual(expected, v))) throw badSignature();
      if (Math.abs(Date.now() / 1000 - t) > 300) throw new ApiError(400, 'Webhook timestamp outside tolerance', 'WEBHOOK_SIGNATURE');
      const e = JSON.parse(raw.toString('utf8'));
      const o = e.data?.object || {};
      if (e.type === 'checkout.session.completed' || e.type === 'checkout.session.async_payment_succeeded') {
        if (o.payment_status !== 'paid') return { eventId: e.id, type: e.type, outcome: 'ignore' };
        return { eventId: e.id, type: e.type, outcome: 'paid', orderId: o.id, providerPaymentId: o.payment_intent, amountMinor: o.amount_total };
      }
      if (e.type === 'checkout.session.async_payment_failed' || e.type === 'checkout.session.expired') {
        return { eventId: e.id, type: e.type, outcome: 'failed', orderId: o.id, reason: e.type };
      }
      if (e.type === 'charge.refunded') {
        return { eventId: e.id, type: e.type, outcome: 'refunded', providerPaymentId: o.payment_intent, refunds: (o.refunds?.data || []).map((x) => ({ refundId: x.id, amountMinor: x.amount })) };
      }
      return { eventId: e.id, type: e.type || 'unknown', outcome: 'ignore' };
    },
    async refund(payment, amountMinor, refundKey) {
      const r = await call('stripe', `${API}/refunds`, {
        headers: { ...auth, 'Idempotency-Key': refundKey },
        form: { payment_intent: payment.provider_payment_id, amount: String(amountMinor) }
      });
      return { refundId: r.id, status: r.status };
    },
    ...common
  };
}

// ======================================================================= Mock (development / tests only)
// Behaves like a real gateway: orders, signed webhooks (x-mock-signature =
// HMAC-SHA256(raw body) with a secret derived from JWT_SECRET), refunds.
function mock(cfg, common, mockSecret) {
  return {
    name: 'mock',
    mockSecret,
    async createOrder({ payment }) {
      return { orderId: `mock_order_${payment.id}`, checkout: { mock: true, order_id: `mock_order_${payment.id}`, amount: payment.amount_minor, currency: payment.currency } };
    },
    verifyClientReturn() {
      return null;
    },
    async fetchStatus() {
      return { paid: false, failed: false };
    },
    parseWebhook(raw, h) {
      const sig = header(h, 'x-mock-signature');
      if (!sig || !safeEqual(hmacHex(mockSecret, raw), sig)) throw badSignature();
      const e = JSON.parse(raw.toString('utf8'));
      return { eventId: e.id, type: e.type || `payment.${e.outcome}`, outcome: e.outcome, orderId: e.order_id, providerPaymentId: e.payment_id, amountMinor: e.amount, reason: e.reason, refunds: e.refunds };
    },
    async refund(payment, amountMinor, refundKey) {
      return { refundId: `mock_refund_${refundKey}`, status: 'processed' };
    },
    ...common
  };
}

export function createPaymentGateway(paymentsConfig, { jwtSecret } = {}) {
  const cfg = paymentsConfig;
  const common = { mode: cfg.mode, currency: cfg.currency, publicKey: cfg.publicKey };
  switch (cfg.provider) {
    case 'razorpay':
      return razorpay(cfg, common);
    case 'cashfree':
      return cashfree(cfg, common);
    case 'stripe':
      return stripe(cfg, common);
    case 'mock':
      return mock(cfg, common, hmacHex(jwtSecret || 'apex', 'apex-mock-payments'));
    default:
      return null;
  }
}

/** Sign a mock webhook body (tests and the dev-only "simulate payment" endpoint) */
export function signMock(gateway, rawBody) {
  return hmacHex(gateway.mockSecret, rawBody);
}

export const _test = { hmacHex, hmacB64 };
