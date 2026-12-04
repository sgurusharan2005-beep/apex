/**
 * APEX Partner Account & Verification View (#/account) — Phase 4
 *
 * - Business & GSTIN management (approved identity changes require confirmation -> pending_review)
 * - Direct link to Customer Listing in apex-pwa
 * - Private ownership proof check (partner-docs)
 * - Sign Out & Delete Partner Account (preserves apex-pwa Player profile)
 */

import { icons } from '../../../apex-pwa/js/icons.js';
import { esc, renderSkeletonList, renderCheckMark } from '../../../apex-pwa/js/components.js';
import {
  getCurrentPartnerUser,
  getPartnerRecord,
  updatePartnerBusinessDetails,
  deletePartnerAccount,
  signOutPartner,
  switchPartnerAccount,
  isPartnerDemoMode,
  getOwnProofDocPreview
} from '../partner-auth.js';
import { openPartnerLoginSheet } from '../app.js';
import { showToast } from '../../../apex-pwa/js/services/notifications.js';
import { renderStatusBannerHtml, attachStatusBannerHandlers } from './status-banner.js';

export async function renderPartnerAccountView(container) {
  const user = await getCurrentPartnerUser();
  if (!user) {
    window.location.hash = '#/';
    return;
  }

  container.innerHTML = `<section style="margin-top: var(--space-md);">${renderSkeletonList(2, 'card')}</section>`;
  const record = await getPartnerRecord(true);
  const p = record?.partner || {};
  const t = record?.turf || {};
  const isApproved = p.status === 'approved';
  const playerBase = document.querySelector('link[href*="_shared/"]') ? '../' : '../apex-pwa/';
  const playerListingHref = isApproved && t.is_active !== false && t.id ? `${playerBase}#/turf/${esc(t.id)}` : `${playerBase}#/turfs`;

  container.innerHTML = `
    <section style="margin-top: var(--space-md);" id="partner-account-page">
      <div class="section-header" style="margin-top: 0;">
        <div>
          <span class="label-upper">Partner Account</span>
          <h1 style="font-size: 1.35rem;">Account &amp; Verification</h1>
        </div>
        <button type="button" id="btn-partner-signout" class="btn-pill btn-outline btn-sm">Sign out</button>
      </div>

      ${renderStatusBannerHtml(record)}

      <div class="card">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;">
          <div>
            <div style="display: flex; align-items: center; gap: 6px;">
              <h2 style="font-size: 1.15rem;">${esc(p.business_name || 'Unfinished Registration')}</h2>
              ${isApproved ? renderCheckMark(18) : ''}
            </div>
            <p class="text-muted" style="font-size: 0.82rem; margin-top: 2px;">
              ${esc(p.contact_name || 'Partner')} · ${esc(user.phone || p.contact_phone || '')}
            </p>
            ${p.business_email ? `<p class="text-muted" style="font-size: 0.78rem;">${esc(p.business_email)}${p.gstin ? ` · GSTIN ${esc(p.gstin)}` : ''}</p>` : ''}
          </div>
          <div style="display: flex; gap: 8px; flex-wrap: wrap;">
            <a href="${playerListingHref}" class="btn-pill btn-outline btn-sm" id="btn-open-customer-listing">
              <span>${isApproved ? 'View in Player App' : 'Open Player App'}</span>${icons.chevronRight}
            </a>
            <a href="#/register" class="btn-pill btn-sm">
              <span>${['draft', 'rejected'].includes(p.status) ? 'Continue setup' : 'Application'}</span>
            </a>
          </div>
        </div>

        ${p.proof_doc_path ? `
          <div style="margin-top: 14px; padding-top: 12px; border-top: 1px dashed var(--outline-subtle); display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
            <div>
              <span class="label-upper">Private Proof Document</span>
              <div style="font-size: 0.82rem;">${esc(p.proof_doc_name || 'Uploaded proof')}</div>
            </div>
            <button type="button" id="btn-verify-own-doc" class="btn-pill btn-outline btn-sm">Check private access</button>
          </div>
        ` : ''}
      </div>

      ${p.completion_percentage >= 20 ? `
        <form class="card partner-preview-card" id="partner-business-edit-form" novalidate style="display: flex; flex-direction: column; gap: 12px;">
          <div>
            <span class="label-upper">Registered Business Identity</span>
            <h2 style="font-size: 1.05rem; margin-top: 2px;">Edit Business &amp; GSTIN</h2>
            ${isApproved ? `
              <p class="text-muted" style="font-size: 0.76rem; margin-top: 2px;">
                Updating contact name or email keeps your listing live. Changing your legal Business Name or GSTIN requires verification re-review.
              </p>
            ` : ''}
          </div>

          <div class="partner-form-grid two-col">
            <div class="input-group">
              <label class="input-label" for="acc-business-name">BUSINESS NAME *</label>
              <input id="acc-business-name" class="input" type="text" maxlength="60" value="${esc(p.business_name || '')}" required />
            </div>
            <div class="input-group">
              <label class="input-label" for="acc-contact-name">CONTACT NAME *</label>
              <input id="acc-contact-name" class="input" type="text" maxlength="50" value="${esc(p.contact_name || '')}" required />
            </div>
          </div>

          <div class="partner-form-grid two-col">
            <div class="input-group">
              <label class="input-label" for="acc-business-email">BUSINESS EMAIL *</label>
              <input id="acc-business-email" class="input" type="email" value="${esc(p.business_email || '')}" required />
            </div>
            <div class="input-group">
              <label class="input-label" for="acc-gstin">GSTIN (OPTIONAL)</label>
              <input id="acc-gstin" class="input" type="text" maxlength="15" value="${esc(p.gstin || '')}" placeholder="e.g. 33AABCU9603R1ZM" />
            </div>
          </div>

          <div id="acc-rereview-box" class="partner-agree-row" style="display: none; border-color: #D4AC0D; background: #FEF9E7;">
            <input id="chk-acc-confirm-rereview" type="checkbox" />
            <label for="chk-acc-confirm-rereview" style="cursor: pointer;">
              <strong>Re-verification required:</strong> Changing Business Name or GSTIN moves this venue back to <em>Pending Review</em> and hides it until approved. Check to confirm.
            </label>
          </div>

          <span class="inline-error" id="acc-business-error"></span>

          <button type="submit" id="btn-save-business-details" class="btn-pill btn-block">
            <span>Save Business Details</span>
          </button>
        </form>
      ` : ''}

      ${isPartnerDemoMode() ? `
        <div class="card demo-tools-card">
          <span class="label-upper">DEMO PARTNER TOOLS</span>
          <p class="text-muted" style="font-size: 0.8rem; margin: 4px 0 12px;">
            Switch to another partner phone number in this tab without disturbing other tabs.
          </p>
          <div class="btn-row">
            <button type="button" id="btn-partner-demo-switch" class="btn-pill btn-sm">Switch partner (this tab)</button>
            ${p.status === 'pending_review' ? `<button type="button" id="btn-partner-demo-reject" class="btn-pill btn-outline btn-sm danger-outline">Simulate rejection</button>` : ''}
          </div>
        </div>
      ` : ''}

      <div class="card partner-danger-card" style="margin-top: var(--space-md);">
        <span class="label-upper" style="color: var(--error);">Danger Zone</span>
        <h3 style="font-size: 1rem; margin-top: 2px;">Delete Partner Account</h3>
        <p class="text-muted" style="font-size: 0.8rem; margin: 4px 0 12px;">
          Removes your partner business profile and takes your venue offline. Your APEX Player account and match history are never affected.
        </p>
        <div id="delete-confirm-area" style="display: none; margin-bottom: 10px;">
          <label class="input-label" for="input-confirm-delete">TYPE "DELETE" TO CONFIRM</label>
          <input id="input-confirm-delete" class="input" type="text" placeholder="DELETE" />
        </div>
        <button type="button" id="btn-delete-partner-account" class="btn-pill btn-outline btn-sm danger-outline">
          Delete partner account
        </button>
      </div>
    </section>
  `;

  attachStatusBannerHandlers(container, () => renderPartnerAccountView(container));

  container.querySelector('#btn-partner-signout')?.addEventListener('click', async () => {
    await signOutPartner();
    window.location.hash = '#/';
  });

  container.querySelector('#btn-verify-own-doc')?.addEventListener('click', async () => {
    try {
      const url = await getOwnProofDocPreview(user.id);
      showToast(url ? 'Private proof document verified (owner access OK).' : 'No proof document uploaded yet.');
    } catch (err) {
      showToast(err.message || 'Could not access proof document.', 'error');
    }
  });

  const bNameInput = container.querySelector('#acc-business-name');
  const gstinInput = container.querySelector('#acc-gstin');
  const reReviewBox = container.querySelector('#acc-rereview-box');
  const checkIdentityChange = () => {
    if (!reReviewBox || !isApproved) return;
    const changed =
      (bNameInput?.value || '').trim() !== (p.business_name || '') ||
      (gstinInput?.value || '').trim().toUpperCase() !== ((p.gstin || '').toUpperCase());
    reReviewBox.style.display = changed ? 'flex' : 'none';
  };
  bNameInput?.addEventListener('input', checkIdentityChange);
  gstinInput?.addEventListener('input', checkIdentityChange);

  container.querySelector('#partner-business-edit-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = container.querySelector('#acc-business-error');
    const btn = container.querySelector('#btn-save-business-details');
    if (errEl) errEl.textContent = '';

    const bName = bNameInput?.value || '';
    const cName = container.querySelector('#acc-contact-name')?.value || '';
    const bEmail = container.querySelector('#acc-business-email')?.value || '';
    const gstin = gstinInput?.value || '';
    const identityChanged =
      bName.trim() !== (p.business_name || '') ||
      gstin.trim().toUpperCase() !== ((p.gstin || '').toUpperCase());
    const confirmed = container.querySelector('#chk-acc-confirm-rereview')?.checked || false;

    if (isApproved && identityChanged && !confirmed) {
      checkIdentityChange();
      if (errEl) errEl.textContent = 'Check the confirmation box to proceed with Business Name / GSTIN re-review.';
      return;
    }

    if (btn) btn.disabled = true;
    try {
      const updated = await updatePartnerBusinessDetails(
        { business_name: bName, contact_name: cName, business_email: bEmail, gstin },
        confirmed
      );
      showToast(
        updated.partner.status === 'pending_review' && isApproved
          ? 'Business updated — submitted for re-verification.'
          : 'Business details saved.'
      );
      renderPartnerAccountView(container);
    } catch (err) {
      if (errEl) errEl.textContent = err.message || 'Could not save business details.';
      if (btn) btn.disabled = false;
    }
  });

  let confirmArmed = false;
  container.querySelector('#btn-delete-partner-account')?.addEventListener('click', async (e) => {
    const area = container.querySelector('#delete-confirm-area');
    const inp = container.querySelector('#input-confirm-delete');
    if (!confirmArmed) {
      confirmArmed = true;
      if (area) area.style.display = 'block';
      e.currentTarget.textContent = 'Confirm permanent partner deletion';
      inp?.focus();
      return;
    }
    if ((inp?.value || '').trim().toUpperCase() !== 'DELETE') {
      showToast('Type DELETE to confirm deleting your partner account.', 'error');
      return;
    }
    e.currentTarget.disabled = true;
    try {
      await deletePartnerAccount();
      showToast('Partner account deleted.');
      window.location.hash = '#/';
    } catch (err) {
      showToast(err.message || 'Could not delete partner account.', 'error');
      e.currentTarget.disabled = false;
    }
  });

  container.querySelector('#btn-partner-demo-switch')?.addEventListener('click', async () => {
    await switchPartnerAccount();
    openPartnerLoginSheet({
      pendingActionDesc: 'sign in as another partner',
      onComplete: (res) => {
        const st = res?.record?.partner?.status;
        window.location.hash = st === 'approved' || st === 'pending_review' ? '#/today' : '#/register';
      }
    });
  });

  container.querySelector('#btn-partner-demo-reject')?.addEventListener('click', async () => {
    const { devRejectPartner } = await import('../partner-demo-seed.js');
    await devRejectPartner('Proof document unclear. Please upload a sharper PDF or photo.');
    showToast('Simulated verification rejection');
    renderPartnerAccountView(container);
  });
}
