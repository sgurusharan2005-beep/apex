/**
 * Online payment for turf bookings (live mode only).
 *
 * The browser NEVER decides a payment succeeded. It only:
 *   1. asks the API to start checkout for a held booking,
 *   2. opens the gateway (Razorpay / Cashfree popup, Stripe hosted page, or the
 *      dev-only mock sheet),
 *   3. asks the API to verify. The API checks the signature or asks the gateway.
 * Webhooks confirm the payment even if the player closes the tab.
 *
 * Gateway scripts load only when a payment starts, straight from the gateway's
 * own CDN, so no payment code ships in the app shell.
 */
import { getApiClient } from '../db.js';
import { esc } from '../components.js';

const SCRIPTS = {
  razorpay: 'https://checkout.razorpay.com/v1/checkout.js',
  cashfree: 'https://sdk.cashfree.com/js/v3/cashfree.js'
};

let configCache = null;

async function api(path, body, method = 'POST') {
  const sb = getApiClient();
  if (!sb) throw new Error('Online payment needs the APEX server.');
  const { data, error } = await sb.request(path, { method, body });
  if (error) throw Object.assign(new Error(error.message || 'Payment request failed'), { code: error.code });
  return data;
}

/** { enabled, provider, mode, currency, public_key } (null when offline/demo) */
export async function getPaymentConfig() {
  if (configCache) return configCache;
  const sb = getApiClient();
  if (!sb) return { enabled: false, provider: 'none' };
  try {
    configCache = await api('/v1/payments/config', undefined, 'GET');
  } catch (e) {
    configCache = { enabled: false, provider: 'none' };
  }
  return configCache;
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load the payment page. Check your connection and try again.'));
    document.head.appendChild(s);
  });
}

export const formatAmount = (minor, currency = 'INR') =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 2 }).format(minor / 100);

/** Ask the API whether the payment went through (server-side check) */
export function verifyPayment(paymentId, extra = {}) {
  return api(`/v1/payments/${encodeURIComponent(paymentId)}/verify`, extra);
}

/**
 * Pay for a held booking. Resolves with the API's verified status
 * ({ payment, booking }) or rejects if the player gives up / it fails.
 * Stripe and Cashfree may navigate away; the app finishes on return
 * (see handlePaymentReturn).
 */
export async function payForBooking(booking, { prefillPhone } = {}) {
  const { payment } = await api('/v1/payments/checkout', { booking_id: booking.id });
  const co = payment.checkout || {};

  if (payment.provider === 'mock') return mockSheet(payment);

  if (payment.provider === 'razorpay') {
    await loadScript(SCRIPTS.razorpay);
    return new Promise((resolve, reject) => {
      const rzp = new window.Razorpay({
        key: co.key,
        order_id: co.order_id,
        amount: co.amount,
        currency: co.currency,
        name: co.name || 'APEX',
        description: co.description,
        prefill: prefillPhone ? { contact: prefillPhone } : undefined,
        theme: { color: '#5BC87A' },
        handler: async (resp) => {
          try {
            resolve(await verifyPayment(payment.id, resp));
          } catch (e) {
            reject(e);
          }
        },
        modal: { ondismiss: () => reject(Object.assign(new Error('Payment cancelled'), { code: 'PAYMENT_CANCELLED' })) }
      });
      rzp.on('payment.failed', (r) => reject(new Error(r?.error?.description || 'Payment failed')));
      rzp.open();
    });
  }

  if (payment.provider === 'cashfree') {
    await loadScript(SCRIPTS.cashfree);
    const cf = window.Cashfree({ mode: co.mode || 'sandbox' });
    // Same tab: Cashfree returns to PAYMENT_RETURN_URL?payment_id=…, handled on app start
    await cf.checkout({ paymentSessionId: co.payment_session_id, redirectTarget: '_self' });
    return new Promise(() => {});
  }

  if (payment.provider === 'stripe') {
    window.location.href = co.url; // hosted Checkout, returns to PAYMENT_RETURN_URL?payment_id=…
    return new Promise(() => {});
  }

  throw new Error('This payment method is not supported in the app yet.');
}

/** Dev/test gateway: a clearly labelled sheet that moves no money */
function mockSheet(payment) {
  return new Promise((resolve, reject) => {
    const host = document.createElement('div');
    host.id = 'mock-pay-container';
    host.innerHTML = `
      <div class="modal-backdrop visible"></div>
      <div class="modal-dialog visible" role="dialog" aria-modal="true" aria-labelledby="mock-pay-title">
        <span class="label-upper" style="color: var(--accent-pressed);">TEST PAYMENT · NO REAL MONEY</span>
        <h2 id="mock-pay-title" style="font-size: 1.25rem; margin-top: 4px;">Pay ${esc(formatAmount(payment.amount_minor, payment.currency))}</h2>
        <p class="text-muted" style="font-size: 0.8rem; margin-top: 6px;">This server uses the mock gateway (development only). Choose what the "bank" does.</p>
        <div class="btn-row" style="margin-top: 14px;">
          <button type="button" class="btn-pill btn-outline" data-outcome="failed">Decline</button>
          <button type="button" class="btn-pill btn-accent" data-outcome="paid">Pay</button>
        </div>
      </div>`;
    document.body.appendChild(host);
    host.querySelectorAll('[data-outcome]').forEach((b) =>
      b.addEventListener('click', async () => {
        host.querySelectorAll('button').forEach((x) => (x.disabled = true));
        try {
          const res = await api(`/v1/payments/${encodeURIComponent(payment.id)}/mock-complete`, { outcome: b.dataset.outcome });
          host.remove();
          if (res.payment.status === 'paid') resolve(res);
          else reject(new Error(res.payment.failure_reason || 'Payment declined'));
        } catch (e) {
          host.remove();
          reject(e);
        }
      })
    );
  });
}

/**
 * On app start: if we came back from a hosted payment page
 * (…?payment_id=<id>), verify it with the server and clean the URL.
 * Returns the verified status or null.
 */
export async function handlePaymentReturn() {
  const url = new URL(window.location.href);
  const fromSearch = url.searchParams.get('payment_id');
  const hashQuery = new URLSearchParams(url.hash.split('?')[1] || '');
  const paymentId = fromSearch || hashQuery.get('payment_id');
  if (!paymentId || !getApiClient()) return null;
  const cancelled = (url.searchParams.get('cancelled') || hashQuery.get('cancelled')) === '1';
  url.searchParams.delete('payment_id');
  url.searchParams.delete('cancelled');
  history.replaceState(null, '', url.pathname + (url.searchParams.toString() ? `?${url.searchParams}` : '') + url.hash.split('?')[0]);
  if (cancelled) return { cancelled: true };
  try {
    return await verifyPayment(paymentId);
  } catch (e) {
    return { error: e.message };
  }
}
