/**
 * Gateway signature handling, without network or database.
 * Each real gateway must accept a correctly signed event and reject a forged,
 * tampered or (Stripe) stale one. These are the checks that stand between an
 * attacker and "mark my booking as paid".
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createPaymentGateway } from '../src/providers/payments.js';
import { loadConfig } from '../src/config/index.js';

const base = { DATABASE_URL: 'postgres://x@localhost/x', JWT_SECRET: 'unit-test-secret-unit-test-secret-123', PAYMENT_RETURN_URL: 'http://localhost:8080/' };
const hex = (k, d) => crypto.createHmac('sha256', k).update(d).digest('hex');
const b64 = (k, d) => crypto.createHmac('sha256', k).update(d).digest('base64');
const rejects = (fn) => assert.throws(fn, (e) => e.code === 'WEBHOOK_SIGNATURE');

test('payments are off by default: no gateway', () => {
  assert.equal(createPaymentGateway(loadConfig(base).payments), null);
});

test('razorpay: webhook signature, checkout handler signature, event mapping', () => {
  const cfg = loadConfig({ ...base, PAYMENT_PROVIDER: 'razorpay', RAZORPAY_KEY_ID: 'rzp_test_abc', RAZORPAY_KEY_SECRET: 'key-secret', RAZORPAY_WEBHOOK_SECRET: 'hook-secret' });
  const g = createPaymentGateway(cfg.payments);
  const body = Buffer.from(JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1', amount: 35000, status: 'captured' } } } }));
  const ev = g.parseWebhook(body, { 'x-razorpay-signature': hex('hook-secret', body), 'x-razorpay-event-id': 'evt_1' });
  assert.deepEqual([ev.outcome, ev.orderId, ev.providerPaymentId, ev.amountMinor, ev.eventId], ['paid', 'order_1', 'pay_1', 35000, 'evt_1']);
  rejects(() => g.parseWebhook(body, { 'x-razorpay-signature': hex('wrong', body) }));
  rejects(() => g.parseWebhook(Buffer.from(body.toString().replace('35000', '1')), { 'x-razorpay-signature': hex('hook-secret', body) }));
  rejects(() => g.parseWebhook(body, {}));

  const payment = { provider_order_id: 'order_1' };
  const ok = g.verifyClientReturn(payment, { razorpay_order_id: 'order_1', razorpay_payment_id: 'pay_1', razorpay_signature: hex('key-secret', 'order_1|pay_1') });
  assert.equal(ok.paid, true);
  rejects(() => g.verifyClientReturn(payment, { razorpay_order_id: 'order_1', razorpay_payment_id: 'pay_1', razorpay_signature: hex('key-secret', 'order_1|pay_2') }));
  assert.equal(g.verifyClientReturn(payment, { razorpay_order_id: 'order_OTHER', razorpay_payment_id: 'pay_1', razorpay_signature: 'x' }), null, 'a signature for a different order is ignored');

  const refund = Buffer.from(JSON.stringify({ event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_1', payment_id: 'pay_1', amount: 10000 } } } }));
  assert.deepEqual(g.parseWebhook(refund, { 'x-razorpay-signature': hex('hook-secret', refund) }).refunds, [{ refundId: 'rfnd_1', amountMinor: 10000 }]);
});

test('cashfree: timestamped base64 signature and event mapping', () => {
  const cfg = loadConfig({ ...base, PAYMENT_PROVIDER: 'cashfree', CASHFREE_APP_ID: 'app', CASHFREE_SECRET_KEY: 'cf-secret' });
  const g = createPaymentGateway(cfg.payments);
  assert.equal(cfg.payments.cashfree.baseUrl, 'https://sandbox.cashfree.com/pg');
  const body = Buffer.from(JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: 'o1' }, payment: { cf_payment_id: 77, payment_status: 'SUCCESS', payment_amount: 350 } } }));
  const ts = String(Date.now());
  const ev = g.parseWebhook(body, { 'x-webhook-signature': b64('cf-secret', ts + body), 'x-webhook-timestamp': ts });
  assert.deepEqual([ev.outcome, ev.orderId, ev.amountMinor], ['paid', 'o1', 35000]);
  rejects(() => g.parseWebhook(body, { 'x-webhook-signature': b64('cf-secret', '0' + body), 'x-webhook-timestamp': ts }));
});

test('stripe: v1 signature over t.payload, replay window, event mapping', () => {
  const cfg = loadConfig({ ...base, PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_test_1', STRIPE_PUBLISHABLE_KEY: 'pk_test_1', STRIPE_WEBHOOK_SECRET: 'whsec_x' });
  const g = createPaymentGateway(cfg.payments);
  const body = Buffer.from(JSON.stringify({ id: 'evt_9', type: 'checkout.session.completed', data: { object: { id: 'cs_1', payment_status: 'paid', amount_total: 35000, payment_intent: 'pi_1' } } }));
  const t = Math.floor(Date.now() / 1000);
  const ev = g.parseWebhook(body, { 'stripe-signature': `t=${t},v1=${hex('whsec_x', `${t}.${body}`)}` });
  assert.deepEqual([ev.eventId, ev.outcome, ev.orderId, ev.providerPaymentId, ev.amountMinor], ['evt_9', 'paid', 'cs_1', 'pi_1', 35000]);
  rejects(() => g.parseWebhook(body, { 'stripe-signature': `t=${t},v1=${hex('whsec_other', `${t}.${body}`)}` }));
  const old = t - 3600;
  rejects(() => g.parseWebhook(body, { 'stripe-signature': `t=${old},v1=${hex('whsec_x', `${old}.${body}`)}` }));
  const unpaid = Buffer.from(JSON.stringify({ id: 'evt_10', type: 'checkout.session.completed', data: { object: { id: 'cs_2', payment_status: 'unpaid' } } }));
  assert.equal(g.parseWebhook(unpaid, { 'stripe-signature': `t=${t},v1=${hex('whsec_x', `${t}.${unpaid}`)}` }).outcome, 'ignore', 'async methods are not "paid" yet');
});

test('config: mock is refused in production, test/live keys must match the mode', () => {
  assert.throws(() => loadConfig({ ...base, NODE_ENV: 'production', PAYMENT_PROVIDER: 'mock', SMS_PROVIDER: 'twilio', TWILIO_ACCOUNT_SID: 'a', TWILIO_AUTH_TOKEN: 'b', TWILIO_FROM: 'c', CORS_ORIGINS: 'https://a', PUBLIC_API_URL: 'https://api', DATABASE_SSL: 'require' }), /mock is for development only/);
  assert.throws(() => loadConfig({ ...base, PAYMENT_PROVIDER: 'razorpay', PAYMENT_MODE: 'live', RAZORPAY_KEY_ID: 'rzp_test_1', RAZORPAY_KEY_SECRET: 's', RAZORPAY_WEBHOOK_SECRET: 'w' }), /rzp_live_/);
});
