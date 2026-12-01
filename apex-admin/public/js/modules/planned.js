/**
 * Planned modules. These are deliberately NOT mocked: no fake numbers, no
 * buttons that do nothing. Each page states what exists today and what has
 * to be built before the module can go live.
 */

import { esc } from '../core/format.js';
import { pageHeader, badge, notice } from '../ui/components.js';

const PLANS = {
  payments: {
    title: 'Payments & revenue',
    today: 'Turf bookings are “pay at venue”. APEX does not collect money yet, so there are no transactions to show.',
    needs: [
      'Payment gateway account (e.g. Razorpay / Cashfree) and a server-side webhook (Supabase Edge Function) that verifies signatures',
      '`payments` table written only by the webhook — the UI never marks a payment successful on its own',
      '`refund_requests` table and an approval workflow with audit',
      'GST invoice numbering and CSV / Excel export'
    ],
    features: ['Pairing fees (₹50 per player)', 'Subscriptions', 'Turf listing fees', 'Tournament registration', 'Advertising', 'Refunds & commissions']
  },
  subscriptions: {
    title: 'Subscriptions',
    today: 'No paid plans exist in the player app yet.',
    needs: ['Decide premium features with product', '`subscription_plans` and `user_subscriptions` tables', 'Gateway recurring billing + renewal / failure webhooks', 'Feature gating in the player app'],
    features: ['Monthly / yearly plans', 'Free trials', 'Renewals & churn', 'Coupons', 'Revenue by plan']
  },
  tournaments: {
    title: 'Tournaments & events',
    today: 'The player app has 1v1 matchmaking only; there is no tournament flow for players to join.',
    needs: ['`tournaments`, `tournament_registrations` and bracket/fixture tables', 'Player-side registration and fixtures screens', 'Registration fees through the payments module', 'Results feeding the Elo engine'],
    features: ['Create events', 'Registrations', 'Brackets & schedules', 'Results & winners']
  },
  marketing: {
    title: 'Marketing & ads',
    today: 'In-app announcements are live under Announcements. There is no ad inventory or referral system in the player app.',
    needs: ['Ad placements in the player app', '`advertisements` and `referrals` tables', 'Click / conversion event tracking', 'Coupon codes tied to payments'],
    features: ['Campaigns', 'Coupons', 'Referral programme', 'Sponsored placements', 'Conversion analytics']
  },
  support: {
    title: 'Support desk',
    today: 'Players can report other players (see Reports & Safety). There is no help / ticket form in the player app yet.',
    needs: ['“Help” form in the player app', '`support_tickets` table with RLS (player sees own tickets)', 'Assignment, SLA timers and canned replies'],
    features: ['Tickets', 'Feedback', 'Complaints', 'SLA tracking']
  }
};

export async function render(el, ctx) {
  const p = PLANS[ctx.name];
  el.innerHTML = `
    ${pageHeader(p.title, '', badge('planned', 'Planned'))}
    ${notice(`<b>Today:</b> ${esc(p.today)}`, 'info')}
    <section class="grid-2">
      <article class="card"><h2 class="card-title">What this module will cover</h2><ul class="ticks">${p.features.map((f) => `<li>${esc(f)}</li>`).join('')}</ul></article>
      <article class="card"><h2 class="card-title">Needed before it can go live</h2><ol class="steps">${p.needs.map((n) => `<li>${esc(n).replace(/`([^`]+)`/g, '<code>$1</code>')}</li>`).join('')}</ol></article>
    </section>`;
}
