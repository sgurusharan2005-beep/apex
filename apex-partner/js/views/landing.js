/**
 * APEX Partner Guest Landing Page (#/)
 * Text and 2px line icons only — zero fake images.
 */

import { icons } from '../../../apex-pwa/js/icons.js';
import { openPartnerLoginSheet } from '../app.js';

export function renderPartnerLanding(container) {
  container.innerHTML = `
    <section class="partner-landing" id="partner-landing">
      <div class="card partner-landing-hero">
        <span class="chip">APEX PARTNER</span>
        <h1 style="margin-top: 12px;">List your venue, fill <span>every court.</span></h1>
        <p class="text-muted" style="margin-top: 10px; max-width: 580px;">
          Connect your turf, badminton hall, tennis club, bowling alley, or snooker room directly to verified 1v1 APEX players nearby. Players book in-app and pay at your reception desk.
        </p>

        <div class="btn-row" style="margin-top: 20px; max-width: 440px;">
          <button type="button" id="btn-landing-register" class="btn-pill btn-accent">
            <span>Register your venue</span>
            ${icons.chevronRight}
          </button>
          <button type="button" id="btn-landing-login" class="btn-pill btn-outline">
            <span>Log in</span>
          </button>
        </div>
      </div>

      <div class="partner-landing-points">
        <article class="card partner-point-card">
          <div class="partner-point-icon">${icons.check}</div>
          <span class="label-upper">01 · Register &amp; Verify</span>
          <h3>5-step setup in minutes</h3>
          <p class="text-muted" style="font-size: 0.85rem;">
            Add business info, court counts per sport, hours, hourly pricing, venue photos and ownership proof. Resume anytime where you left off.
          </p>
        </article>

        <article class="card partner-point-card">
          <div class="partner-point-icon">${icons.clock}</div>
          <span class="label-upper">02 · Live Slots &amp; Blocks</span>
          <h3>Control court availability</h3>
          <p class="text-muted" style="font-size: 0.85rem;">
            Your approved venue appears directly in the APEX player app. Block maintenance or coaching hours instantly without double bookings.
          </p>
        </article>

        <article class="card partner-point-card">
          <div class="partner-point-icon">${icons.pin}</div>
          <span class="label-upper">03 · Pay at the Venue</span>
          <h3>Simple front-desk check-in</h3>
          <p class="text-muted" style="font-size: 0.85rem;">
            Verify players by their APX booking code at your desk and collect payment directly in person — zero online gateway friction.
          </p>
        </article>
      </div>
    </section>
  `;

  container.querySelector('#btn-landing-register')?.addEventListener('click', () => {
    openPartnerLoginSheet({
      pendingActionDesc: 'register your sports venue',
      onComplete: () => {
        window.location.hash = '#/register';
      }
    });
  });

  container.querySelector('#btn-landing-login')?.addEventListener('click', () => {
    openPartnerLoginSheet({
      pendingActionDesc: 'access your partner dashboard',
      onComplete: (result) => {
        const status = result?.record?.partner?.status;
        const pct = result?.record?.partner?.completion_percentage || 0;
        window.location.hash = status === 'approved' || status === 'pending_review' ? '#/today' : pct < 100 ? '#/register' : '#/register';
      }
    });
  });
}
