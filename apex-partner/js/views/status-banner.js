/**
 * Partner Verification Status Banner (shown on every authenticated Partner Portal page)
 */

import { icons } from '../../../apex-pwa/js/icons.js';
import { esc, renderCheckMark } from '../../../apex-pwa/js/components.js';
import { isPartnerDemoMode } from '../partner-auth.js';
import { showToast } from '../../../apex-pwa/js/services/notifications.js';

export function renderStatusBannerHtml(record) {
  if (!record || !record.partner) return '';
  const status = record.partner.status || 'draft';
  const pct = record.partner.completion_percentage || 0;
  const reason = record.partner.rejection_reason;

  let badge = 'DRAFT';
  let title = `Draft registration (${pct}% complete)`;
  let subtitle = 'Complete all 5 steps and submit your venue for verification.';
  let iconHtml = icons.alert;

  if (status === 'pending_review') {
    badge = 'PENDING REVIEW';
    title = 'Pending verification (read-only preview)';
    subtitle = 'APEX team is reviewing your business & ownership proof. Your venue will go live once approved.';
    iconHtml = icons.clock;
  } else if (status === 'approved') {
    badge = 'VERIFIED PARTNER';
    title = 'Approved & live for players';
    subtitle = record.turf?.is_active
      ? 'Players on APEX can discover your venue and book available slots.'
      : 'Your venue is verified. Booking visibility is currently paused.';
    iconHtml = renderCheckMark(22);
  } else if (status === 'rejected') {
    badge = 'CHANGES REQUIRED';
    title = 'Verification rejected — update and resubmit';
    subtitle = reason ? `Feedback: ${reason}` : 'Please review your venue details and resubmit.';
  } else if (status === 'suspended') {
    badge = 'SUSPENDED';
    title = 'Venue suspended';
    subtitle = reason ? `Reason: ${reason}` : 'Contact APEX support for assistance.';
  }

  const showDemoApprove = isPartnerDemoMode() && (status === 'pending_review' || (status === 'draft' && pct === 100));

  return `
    <div class="partner-status-banner ${esc(status)}" id="partner-status-banner" role="status">
      <div class="partner-status-left">
        <span style="display: inline-flex; flex-shrink: 0; margin-top: 2px;">${iconHtml}</span>
        <div style="min-width: 0;">
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
            <span class="label-upper" style="font-size: 0.65rem;">${esc(badge)}</span>
          </div>
          <strong style="font-family: var(--font-heading); font-size: 0.94rem; display: block;">${esc(title)}</strong>
          <p class="text-muted" style="font-size: 0.8rem; margin-top: 2px;">${esc(subtitle)}</p>
        </div>
      </div>
      <div class="partner-status-actions">
        ${status === 'rejected' ? `<a href="#/register" class="btn-pill btn-sm">Fix &amp; Resubmit</a>` : ''}
        ${showDemoApprove ? `
          <button type="button" id="btn-demo-approve-me" class="btn-pill btn-accent btn-sm">
            <span>Demo: Approve me</span>
            ${icons.check}
          </button>
        ` : ''}
      </div>
    </div>
  `;
}

export function attachStatusBannerHandlers(container, onStatusChanged) {
  const btn = container.querySelector('#btn-demo-approve-me');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const { devApprovePartner } = await import('../partner-demo-seed.js');
      await devApprovePartner();
      showToast('Demo partner approved! Venue is now live.');
      if (typeof onStatusChanged === 'function') onStatusChanged();
    } catch (err) {
      btn.disabled = false;
      showToast(err.message || 'Could not approve partner.', 'error');
    }
  });
}
