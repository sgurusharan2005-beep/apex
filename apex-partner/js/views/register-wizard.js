/**
 * APEX Partner 5-Step Registration & Verification Wizard (#/register)
 *
 * - Same SVG progress ring as player profile (5 steps x 20% = 100%)
 * - Resumes at last incomplete step on next login
 * - Step 1: BUSINESS (name, contact, phone, email, optional GSTIN)
 * - Step 2: LOCATION (venue name, address, area, city, 6-digit PIN, optional Maps URL)
 * - Step 3: SPORTS & COURTS (dynamic from apex-pwa/js/sports.js; 1-50 courts, surface)
 * - Step 4: HOURS & PRICING (open/close hours, positive rupee price per sport, amenities, fixed Pay at Venue notice)
 * - Step 5: PHOTOS & PROOF (1-6 compressed photos < 1MB -> venue-photos, 1 private proof doc < 3MB -> partner-docs)
 * - Review & Submit screen with Edit links, agreement checkbox, Submit for verification
 */

import { icons } from '../../../apex-pwa/js/icons.js';
import {
  esc,
  renderProgressRing,
  renderCheckMark,
  renderSkeletonList,
  compressImageFile
} from '../../../apex-pwa/js/components.js';
import { getAllSports, getSportById } from '../../../apex-pwa/js/sports.js';
import { formatHourPoint } from '../../../apex-pwa/js/services/turfs.js';
import { showToast } from '../../../apex-pwa/js/services/notifications.js';
import {
  PARTNER_AMENITIES,
  getCurrentPartnerUser,
  getPartnerRecord,
  calculatePartnerCompletion,
  getPartnerStepStatuses,
  getNextIncompletePartnerStep,
  savePartnerStep,
  submitPartnerForReview,
  uploadVenuePhotoBlob,
  uploadPartnerProofDoc
} from '../partner-auth.js';
import { renderStatusBannerHtml, attachStatusBannerHandlers } from './status-banner.js';

const STEP_LABELS = ['Business', 'Location', 'Sports', 'Pricing', 'Proof'];

let activeStep = null;

export async function renderRegisterWizard(container) {
  const user = await getCurrentPartnerUser();
  if (!user) {
    window.location.hash = '#/';
    return;
  }

  container.innerHTML = `<div class="partner-wizard-wrap">${renderSkeletonList(3, 'card')}</div>`;

  let record = await getPartnerRecord(true);
  const status = record?.partner?.status || 'draft';

  if (activeStep === null || activeStep < 0 || activeStep > 5) {
    activeStep = status === 'pending_review' || status === 'approved' ? 5 : getNextIncompletePartnerStep(record);
  }

  function redraw() {
    const pct = calculatePartnerCompletion(record);
    const flags = getPartnerStepStatuses(record);
    const nextIncomplete = getNextIncompletePartnerStep(record);
    const canEdit = ['draft', 'rejected'].includes(record.partner.status);

    if (!canEdit && activeStep < 5) activeStep = 5;

    container.innerHTML = `
      <section class="partner-wizard-wrap" id="partner-register-page">
        ${renderStatusBannerHtml(record)}

        <div class="card partner-wizard-card">
          <div class="setup-header">
            ${renderProgressRing({ percent: pct })}
            <div style="text-align: center; margin-top: 8px;">
              <span class="label-upper" style="color: var(--accent-pressed);">PARTNER ONBOARDING</span>
              <h1 style="font-size: 1.35rem; margin-top: 2px;">Venue Verification Setup</h1>
              <p class="text-muted" style="font-size: 0.82rem; margin-top: 4px;">
                Complete all 5 steps (${pct}% saved) to submit your venue for APEX verification.
              </p>
            </div>

            <div class="partner-checklist" role="tablist" aria-label="Partner registration steps">
              ${STEP_LABELS.map((label, i) => {
                const done = flags[i];
                const unlocked = canEdit && (done || i <= nextIncomplete);
                return `
                  <button type="button"
                    class="checklist-item ${done ? 'done' : ''} ${activeStep === i ? 'current' : ''}"
                    data-wizard-step="${i}"
                    ${unlocked ? '' : 'disabled'}
                    aria-label="Step ${i + 1}: ${label}">
                    <span class="check-icon">${done ? icons.check : i + 1}</span>
                    <span>${label}</span>
                  </button>
                `;
              }).join('')}
            </div>
          </div>

          <div id="partner-wizard-body" style="margin-top: 16px;"></div>
        </div>
      </section>
    `;

    attachStatusBannerHandlers(container, () => renderRegisterWizard(container));

    container.querySelectorAll('[data-wizard-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        activeStep = Number(btn.getAttribute('data-wizard-step'));
        redraw();
      });
    });

    const body = container.querySelector('#partner-wizard-body');
    if (activeStep === 0) renderStep1Business(body, record, onStepSaved);
    else if (activeStep === 1) renderStep2Location(body, record, onStepSaved);
    else if (activeStep === 2) renderStep3Sports(body, record, onStepSaved);
    else if (activeStep === 3) renderStep4HoursPricing(body, record, onStepSaved);
    else if (activeStep === 4) renderStep5PhotosProof(body, record, onStepSaved);
    else renderReviewStep(body, record, () => { activeStep = null; renderRegisterWizard(container); }, (stepIdx) => { activeStep = stepIdx; redraw(); });
  }

  function onStepSaved(updated) {
    record = updated;
    activeStep = getNextIncompletePartnerStep(record);
    redraw();
  }

  redraw();
}

function renderStep1Business(mount, record, onSaved) {
  const p = record.partner;
  mount.innerHTML = `
    <span class="label-upper">STEP 1 OF 5 · BUSINESS</span>
    <h2 style="margin: 4px 0 6px; font-size: 1.15rem;">Business &amp; Contact Details</h2>
    <p class="text-muted" style="font-size: 0.82rem; margin-bottom: 14px;">Tell us about the operating company or venue brand.</p>

    <form id="partner-step-1-form" class="partner-form-grid" novalidate>
      <div class="input-group">
        <label for="p-business-name" class="label-upper">Business / Brand Name (2–60 chars)</label>
        <input id="p-business-name" class="text-input" maxlength="60" value="${esc(p.business_name)}" placeholder="e.g. Smash Sports Arena Pvt Ltd" required />
      </div>

      <div class="partner-form-grid two-col">
        <div class="input-group">
          <label for="p-contact-name" class="label-upper">Contact Person Name</label>
          <input id="p-contact-name" class="text-input" maxlength="50" value="${esc(p.contact_name)}" placeholder="e.g. Karthik Sundaram" required />
        </div>
        <div class="input-group">
          <label for="p-contact-phone" class="label-upper">Verified Phone</label>
          <input id="p-contact-phone" class="text-input partner-readonly-input" value="${esc(p.contact_phone)}" readonly />
        </div>
      </div>

      <div class="partner-form-grid two-col">
        <div class="input-group">
          <label for="p-business-email" class="label-upper">Business Email</label>
          <input id="p-business-email" type="email" class="text-input" value="${esc(p.business_email)}" placeholder="desk@smasharena.in" required />
        </div>
        <div class="input-group">
          <label for="p-gstin" class="label-upper">GSTIN (Optional)</label>
          <input id="p-gstin" class="text-input" maxlength="15" value="${esc(p.gstin)}" placeholder="33AABCU9603R1ZM" />
        </div>
      </div>

      <span class="inline-error" id="step-1-error"></span>

      <button type="submit" id="btn-save-step-1" class="btn-pill btn-block">
        <span>Save &amp; Continue</span>
        ${icons.chevronRight}
      </button>
    </form>
  `;

  const form = mount.querySelector('#partner-step-1-form');
  const errEl = mount.querySelector('#step-1-error');
  const btn = mount.querySelector('#btn-save-step-1');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.textContent = '';
    btn.disabled = true;
    btn.innerHTML = '<span>Saving...</span>';
    try {
      const updated = await savePartnerStep(1, {
        business_name: mount.querySelector('#p-business-name').value,
        contact_name: mount.querySelector('#p-contact-name').value,
        business_email: mount.querySelector('#p-business-email').value,
        gstin: mount.querySelector('#p-gstin').value
      });
      showToast('Business details saved (20%)');
      onSaved(updated);
    } catch (err) {
      errEl.textContent = err.message || 'Could not save business details.';
      btn.disabled = false;
      btn.innerHTML = `<span>Save &amp; Continue</span> ${icons.chevronRight}`;
    }
  });
}

function renderStep2Location(mount, record, onSaved) {
  const t = record.turf || {};
  mount.innerHTML = `
    <span class="label-upper">STEP 2 OF 5 · LOCATION</span>
    <h2 style="margin: 4px 0 6px; font-size: 1.15rem;">Venue Address &amp; Map Pin</h2>
    <p class="text-muted" style="font-size: 0.82rem; margin-bottom: 14px;">Players use this location to find courts near them.</p>

    <form id="partner-step-2-form" class="partner-form-grid" novalidate>
      <div class="input-group">
        <label for="p-venue-name" class="label-upper">Public Venue Name</label>
        <input id="p-venue-name" class="text-input" maxlength="80" value="${esc(t.name)}" placeholder="e.g. Smash Arena Adyar" required />
      </div>

      <div class="input-group">
        <label for="p-address" class="label-upper">Full Street Address</label>
        <input id="p-address" class="text-input" maxlength="160" value="${esc(t.address)}" placeholder="42 Sardar Patel Rd, Gandhi Nagar" required />
      </div>

      <div class="partner-form-grid two-col">
        <div class="input-group">
          <label for="p-area" class="label-upper">Area / Locality</label>
          <input id="p-area" class="text-input" maxlength="60" value="${esc(t.area)}" placeholder="e.g. Adyar" required />
        </div>
        <div class="input-group">
          <label for="p-city" class="label-upper">City</label>
          <input id="p-city" class="text-input" maxlength="60" value="${esc(t.city || 'Chennai')}" placeholder="Chennai" required />
        </div>
      </div>

      <div class="partner-form-grid two-col">
        <div class="input-group">
          <label for="p-pin" class="label-upper">PIN Code (6 digits)</label>
          <input id="p-pin" class="text-input" maxlength="6" inputmode="numeric" value="${esc(t.pin_code)}" placeholder="600020" required />
        </div>
        <div class="input-group">
          <label for="p-maps-url" class="label-upper">Google Maps Link (Optional)</label>
          <input id="p-maps-url" type="url" class="text-input" value="${esc(t.maps_url)}" placeholder="https://maps.google.com/?q=..." />
        </div>
      </div>

      <span class="inline-error" id="step-2-error"></span>

      <button type="submit" id="btn-save-step-2" class="btn-pill btn-block">
        <span>Save &amp; Continue</span>
        ${icons.chevronRight}
      </button>
    </form>
  `;

  const form = mount.querySelector('#partner-step-2-form');
  const errEl = mount.querySelector('#step-2-error');
  const btn = mount.querySelector('#btn-save-step-2');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.textContent = '';
    btn.disabled = true;
    btn.innerHTML = '<span>Saving...</span>';
    try {
      const updated = await savePartnerStep(2, {
        venue_name: mount.querySelector('#p-venue-name').value,
        address: mount.querySelector('#p-address').value,
        area: mount.querySelector('#p-area').value,
        city: mount.querySelector('#p-city').value,
        pin_code: mount.querySelector('#p-pin').value,
        maps_url: mount.querySelector('#p-maps-url').value
      });
      showToast('Location details saved (40%)');
      onSaved(updated);
    } catch (err) {
      errEl.textContent = err.message || 'Could not save location.';
      btn.disabled = false;
      btn.innerHTML = `<span>Save &amp; Continue</span> ${icons.chevronRight}`;
    }
  });
}

function renderStep3Sports(mount, record, onSaved) {
  const allSports = getAllSports();
  const selectedMap = new Map(
    (record.sports || []).map((s) => [s.sport, { courts: s.courts || 2, surface: s.surface || 'Indoor synthetic court', price_per_hour: s.price_per_hour || 0 }])
  );

  function renderSportsCards() {
    return allSports.map((sp) => {
      const selected = selectedMap.has(sp.id);
      const cfg = selectedMap.get(sp.id) || { courts: 2, surface: '' };
      return `
        <div class="exp-sport-item card ${selected ? 'selected' : ''}" data-partner-sport-item="${esc(sp.id)}" style="margin-bottom: 10px; padding: 12px;">
          <div class="exp-toggle-row" data-toggle-sport="${esc(sp.id)}" style="display: flex; align-items: center; justify-content: space-between; cursor: pointer;">
            <div style="display: flex; align-items: center; gap: 10px;">
              <span style="display: flex;">${sp.icon}</span>
              <div>
                <strong>${esc(sp.name)}</strong>
                <div style="font-size: 0.72rem; color: var(--muted);">${esc(sp.format)}</div>
              </div>
            </div>
            <div class="check-box-pill ${selected ? 'active' : ''}">
              ${selected ? icons.check : icons.plus}
            </div>
          </div>

          ${selected ? `
            <div class="partner-form-grid two-col" style="margin-top: 12px; padding-top: 12px; border-top: 1px dashed var(--outline-subtle);">
              <div class="input-group">
                <label class="label-upper">Courts / Lanes / Tables (1–50)</label>
                <input type="number" min="1" max="50" class="text-input sport-courts-input" data-sport="${esc(sp.id)}" value="${esc(cfg.courts)}" />
              </div>
              <div class="input-group">
                <label class="label-upper">Surface Type</label>
                <input type="text" class="text-input sport-surface-input" data-sport="${esc(sp.id)}" value="${esc(cfg.surface)}" placeholder="e.g. Wooden court, Acrylic" />
              </div>
            </div>
          ` : ''}
        </div>
      `;
    }).join('');
  }

  mount.innerHTML = `
    <span class="label-upper">STEP 3 OF 5 · SPORTS &amp; COURTS</span>
    <h2 style="margin: 4px 0 6px; font-size: 1.15rem;">Sports &amp; Court Capacity</h2>
    <p class="text-muted" style="font-size: 0.82rem; margin-bottom: 14px;">Pick from the official APEX sports list and enter court count and surface.</p>

    <div id="partner-sports-list">${renderSportsCards()}</div>
    <span class="inline-error" id="step-3-error" style="display: block; margin: 8px 0;"></span>

    <button type="button" id="btn-save-step-3" class="btn-pill btn-block" style="margin-top: 8px;">
      <span>Save &amp; Continue</span>
      ${icons.chevronRight}
    </button>
  `;

  const listEl = mount.querySelector('#partner-sports-list');
  const errEl = mount.querySelector('#step-3-error');
  const saveBtn = mount.querySelector('#btn-save-step-3');

  function wire() {
    listEl.querySelectorAll('[data-toggle-sport]').forEach((row) => {
      row.addEventListener('click', () => {
        const spId = row.getAttribute('data-toggle-sport');
        if (selectedMap.has(spId)) selectedMap.delete(spId);
        else selectedMap.set(spId, { courts: 2, surface: 'Standard court', price_per_hour: 0 });
        listEl.innerHTML = renderSportsCards();
        wire();
      });
    });

    listEl.querySelectorAll('.sport-courts-input').forEach((inp) => {
      inp.addEventListener('input', () => {
        const spId = inp.getAttribute('data-sport');
        const cur = selectedMap.get(spId) || {};
        selectedMap.set(spId, { ...cur, courts: Number(inp.value) });
      });
    });

    listEl.querySelectorAll('.sport-surface-input').forEach((inp) => {
      inp.addEventListener('input', () => {
        const spId = inp.getAttribute('data-sport');
        const cur = selectedMap.get(spId) || {};
        selectedMap.set(spId, { ...cur, surface: inp.value });
      });
    });
  }

  wire();

  saveBtn.addEventListener('click', async () => {
    errEl.textContent = '';
    const sportsPayload = [];
    selectedMap.forEach((val, sport) => {
      sportsPayload.push({ sport, courts: Number(val.courts), surface: val.surface, price_per_hour: val.price_per_hour || 0 });
    });

    saveBtn.disabled = true;
    saveBtn.innerHTML = '<span>Saving...</span>';
    try {
      const updated = await savePartnerStep(3, { sports: sportsPayload });
      showToast('Sports & courts saved (60%)');
      onSaved(updated);
    } catch (err) {
      errEl.textContent = err.message || 'Could not save sports.';
      saveBtn.disabled = false;
      saveBtn.innerHTML = `<span>Save &amp; Continue</span> ${icons.chevronRight}`;
    }
  });
}

function renderStep4HoursPricing(mount, record, onSaved) {
  const t = record.turf || {};
  const sports = record.sports || [];
  const selectedAmenities = new Set(Array.isArray(t.amenities) ? t.amenities : []);
  const hoursOptions = Array.from({ length: 25 }, (_, h) => h);

  mount.innerHTML = `
    <span class="label-upper">STEP 4 OF 5 · HOURS &amp; PRICING</span>
    <h2 style="margin: 4px 0 6px; font-size: 1.15rem;">Hours, Hourly Rates &amp; Amenities</h2>
    <p class="text-muted" style="font-size: 0.82rem; margin-bottom: 14px;">Set operating hours and per-sport hourly rates in whole rupees.</p>

    <form id="partner-step-4-form" class="partner-form-grid" novalidate>
      <div class="partner-form-grid two-col">
        <div class="input-group">
          <label for="p-open-hour" class="label-upper">Opening Hour</label>
          <select id="p-open-hour" class="text-input">
            ${hoursOptions.slice(0, 24).map((h) => `<option value="${h}" ${Number(t.open_hour ?? 6) === h ? 'selected' : ''}>${esc(formatHourPoint(h))}</option>`).join('')}
          </select>
        </div>
        <div class="input-group">
          <label for="p-close-hour" class="label-upper">Closing Hour</label>
          <select id="p-close-hour" class="text-input">
            ${hoursOptions.slice(1).map((h) => `<option value="${h}" ${Number(t.close_hour ?? 22) === h ? 'selected' : ''}>${esc(formatHourPoint(h))}</option>`).join('')}
          </select>
        </div>
      </div>

      <div class="input-group">
        <span class="label-upper">Hourly Price per Sport (₹ / hour)</span>
        <div class="partner-form-grid two-col">
          ${sports.map((s) => {
            const spName = getSportById(s.sport)?.name || s.sport;
            return `
              <div class="input-group">
                <label for="price-${esc(s.sport)}" class="text-muted" style="font-size: 0.78rem; font-weight: 600;">${esc(spName)}</label>
                <input id="price-${esc(s.sport)}" data-price-sport="${esc(s.sport)}" type="number" min="1" step="1" class="text-input" value="${s.price_per_hour > 0 ? s.price_per_hour : ''}" placeholder="e.g. 350" required />
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <div class="input-group">
        <span class="label-upper">Amenities</span>
        <div class="pill-radio-group" id="partner-amenities-group">
          ${PARTNER_AMENITIES.map((a) => `
            <button type="button" class="pill-radio ${selectedAmenities.has(a) ? 'active' : ''}" data-amenity="${esc(a)}">${esc(a)}</button>
          `).join('')}
        </div>
      </div>

      <div class="partner-pay-banner" role="note">
        <span class="check-circle" style="width: 20px; height: 20px;">${icons.check}</span>
        <div>
          <strong>Payment Policy: Pay at the venue</strong>
          <div class="text-muted" style="font-size: 0.76rem;">Fixed APEX policy — players reserve in-app and pay directly at your venue desk.</div>
        </div>
      </div>

      <span class="inline-error" id="step-4-error"></span>

      <button type="submit" id="btn-save-step-4" class="btn-pill btn-block">
        <span>Save &amp; Continue</span>
        ${icons.chevronRight}
      </button>
    </form>
  `;

  mount.querySelectorAll('[data-amenity]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const a = chip.getAttribute('data-amenity');
      if (selectedAmenities.has(a)) selectedAmenities.delete(a);
      else selectedAmenities.add(a);
      chip.classList.toggle('active', selectedAmenities.has(a));
    });
  });

  const form = mount.querySelector('#partner-step-4-form');
  const errEl = mount.querySelector('#step-4-error');
  const btn = mount.querySelector('#btn-save-step-4');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.textContent = '';
    const prices = {};
    mount.querySelectorAll('[data-price-sport]').forEach((inp) => {
      prices[inp.getAttribute('data-price-sport')] = Number(inp.value);
    });

    btn.disabled = true;
    btn.innerHTML = '<span>Saving...</span>';
    try {
      const updated = await savePartnerStep(4, {
        open_hour: Number(mount.querySelector('#p-open-hour').value),
        close_hour: Number(mount.querySelector('#p-close-hour').value),
        prices,
        amenities: [...selectedAmenities]
      });
      showToast('Hours & pricing saved (80%)');
      onSaved(updated);
    } catch (err) {
      errEl.textContent = err.message || 'Could not save hours and pricing.';
      btn.disabled = false;
      btn.innerHTML = `<span>Save &amp; Continue</span> ${icons.chevronRight}`;
    }
  });
}

function renderStep5PhotosProof(mount, record, onSaved) {
  let photos = Array.isArray(record.turf?.photos) ? [...record.turf.photos] : [];
  let proof = record.partner?.proof_doc_path
    ? {
        path: record.partner.proof_doc_path,
        name: record.partner.proof_doc_name || 'Proof document',
        type: record.partner.proof_doc_type || '',
        size: record.partner.proof_doc_size || 0
      }
    : null;

  function renderBody() {
    mount.innerHTML = `
      <span class="label-upper">STEP 5 OF 5 · PHOTOS &amp; PROOF</span>
      <h2 style="margin: 4px 0 6px; font-size: 1.15rem;">Venue Photos &amp; Ownership Proof</h2>
      <p class="text-muted" style="font-size: 0.82rem; margin-bottom: 14px;">
        Upload 1 to 6 real venue photos (compressed under 1 MB) and 1 private business/ownership proof document (under 3 MB).
      </p>

      <div class="input-group" style="margin-bottom: 14px;">
        <span class="label-upper">Venue Photos (${photos.length}/6 uploaded)</span>
        <input id="venue-photos-input" type="file" accept="image/jpeg,image/png,image/webp" multiple style="display: none;" />
        <div style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center;">
          <button type="button" id="btn-pick-venue-photos" class="btn-pill btn-outline btn-sm" ${photos.length >= 6 ? 'disabled' : ''}>
            ${icons.plus}
            <span>Add Venue Photo(s)</span>
          </button>
          <span class="text-muted" style="font-size: 0.76rem;">JPG, PNG or WebP · max 1 MB each</span>
        </div>

        <div id="photo-progress-wrap" style="display: none; margin-top: 8px;">
          <div class="progress-bar-track"><div id="photo-progress-fill" class="progress-bar-fill" style="width: 0%;"></div></div>
          <span id="photo-progress-text" class="text-muted" style="font-size: 0.74rem; display: block; margin-top: 4px;">Uploading...</span>
        </div>

        ${photos.length > 0 ? `
          <div class="partner-photo-grid">
            ${photos.map((url, idx) => `
              <div class="partner-photo-thumb">
                <img src="${esc(url)}" alt="Uploaded venue photo ${idx + 1}" />
                <button type="button" class="partner-photo-remove" data-remove-photo="${idx}" aria-label="Remove photo ${idx + 1}">
                  ${icons.close}
                </button>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </div>

      <div class="input-group" style="margin-bottom: 14px;">
        <span class="label-upper">Ownership / Business Proof (Private)</span>
        <input id="partner-proof-input" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" style="display: none;" />
        <div class="partner-doc-box ${proof ? 'uploaded' : ''}">
          <div style="min-width: 0;">
            <strong style="font-size: 0.88rem; display: block;">
              ${proof ? esc(proof.name) : 'No proof document uploaded'}
            </strong>
            <span class="text-muted" style="font-size: 0.74rem;">
              ${proof ? `Stored privately (${Math.max(1, Math.round((proof.size || 1024) / 1024))} KB)` : 'Lease deed, GST certificate, or utility bill · JPG/PNG/WebP/PDF < 3 MB'}
            </span>
          </div>
          <button type="button" id="btn-pick-proof" class="btn-pill btn-outline btn-sm">
            <span>${proof ? 'Replace file' : 'Upload proof'}</span>
          </button>
        </div>

        <div id="doc-progress-wrap" style="display: none; margin-top: 8px;">
          <div class="progress-bar-track"><div id="doc-progress-fill" class="progress-bar-fill" style="width: 0%;"></div></div>
          <span id="doc-progress-text" class="text-muted" style="font-size: 0.74rem; display: block; margin-top: 4px;">Uploading proof...</span>
        </div>
      </div>

      <span class="inline-error" id="step-5-error" style="display: block; margin-bottom: 8px;"></span>

      <button type="button" id="btn-save-step-5" class="btn-pill btn-block">
        <span>Save &amp; Review Submission</span>
        ${icons.chevronRight}
      </button>
    `;

    const photoInput = mount.querySelector('#venue-photos-input');
    const docInput = mount.querySelector('#partner-proof-input');
    const errEl = mount.querySelector('#step-5-error');

    mount.querySelector('#btn-pick-venue-photos')?.addEventListener('click', () => photoInput?.click());
    mount.querySelector('#btn-pick-proof')?.addEventListener('click', () => docInput?.click());

    mount.querySelectorAll('[data-remove-photo]').forEach((b) => {
      b.addEventListener('click', () => {
        const idx = Number(b.getAttribute('data-remove-photo'));
        photos.splice(idx, 1);
        renderBody();
      });
    });

    photoInput?.addEventListener('change', async (e) => {
      errEl.textContent = '';
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      const room = 6 - photos.length;
      const batch = files.slice(0, room);
      const pWrap = mount.querySelector('#photo-progress-wrap');
      const pFill = mount.querySelector('#photo-progress-fill');
      const pText = mount.querySelector('#photo-progress-text');
      pWrap.style.display = 'block';

      try {
        for (const f of batch) {
          if (!['image/jpeg', 'image/png', 'image/webp'].includes(f.type)) {
            throw new Error('Photos must be JPG, PNG, or WebP.');
          }
          pText.textContent = `Compressing & uploading ${f.name}...`;
          const blob = await compressImageFile(f, { maxWidth: 1200, maxHeight: 900, maxBytes: 1024 * 1024 });
          const url = await uploadVenuePhotoBlob(blob, (pct) => {
            pFill.style.width = `${pct}%`;
          });
          photos.push(url);
        }
        renderBody();
      } catch (err) {
        errEl.textContent = err.message || 'Photo upload failed. Please try again.';
        pWrap.style.display = 'none';
      }
    });

    docInput?.addEventListener('change', async (e) => {
      errEl.textContent = '';
      const file = e.target.files?.[0];
      if (!file) return;
      const dWrap = mount.querySelector('#doc-progress-wrap');
      const dFill = mount.querySelector('#doc-progress-fill');
      dWrap.style.display = 'block';

      try {
        proof = await uploadPartnerProofDoc(file, (pct) => {
          dFill.style.width = `${pct}%`;
        });
        renderBody();
      } catch (err) {
        errEl.textContent = err.message || 'Proof upload failed. Please try again.';
        dWrap.style.display = 'none';
      }
    });

    const saveBtn = mount.querySelector('#btn-save-step-5');
    saveBtn.addEventListener('click', async () => {
      errEl.textContent = '';
      saveBtn.disabled = true;
      saveBtn.innerHTML = '<span>Saving...</span>';
      try {
        const updated = await savePartnerStep(5, {
          photos,
          proof_doc_path: proof?.path || '',
          proof_doc_name: proof?.name || '',
          proof_doc_type: proof?.type || '',
          proof_doc_size: proof?.size || 0
        });
        showToast('Photos & proof saved (100%)');
        onSaved(updated);
      } catch (err) {
        errEl.textContent = err.message || 'Could not save photos and proof.';
        saveBtn.disabled = false;
        saveBtn.innerHTML = `<span>Save &amp; Review Submission</span> ${icons.chevronRight}`;
      }
    });
  }

  renderBody();
}

function renderReviewStep(mount, record, onSubmitted, onEditStep) {
  const p = record.partner;
  const t = record.turf || {};
  const sports = record.sports || [];
  const photos = Array.isArray(t.photos) ? t.photos : [];
  const canSubmit = ['draft', 'rejected'].includes(p.status);

  mount.innerHTML = `
    <span class="label-upper">REVIEW &amp; SUBMIT</span>
    <h2 style="margin: 4px 0 6px; font-size: 1.15rem;">
      ${p.status === 'pending_review' ? 'Submitted Application' : p.status === 'approved' ? 'Verified Venue Profile' : 'Review Before Submitting'}
    </h2>

    <div style="display: flex; flex-direction: column; gap: 10px; margin-top: 12px;">
      <div class="partner-review-section">
        <div class="partner-review-head">
          <span class="label-upper">1. Business</span>
          ${canSubmit ? `<button type="button" class="link-btn" data-edit-step="0">Edit</button>` : ''}
        </div>
        <strong>${esc(p.business_name)}</strong>
        <span class="text-muted" style="font-size: 0.8rem;">${esc(p.contact_name)} · ${esc(p.contact_phone)} · ${esc(p.business_email)}${p.gstin ? ` · GSTIN ${esc(p.gstin)}` : ''}</span>
      </div>

      <div class="partner-review-section">
        <div class="partner-review-head">
          <span class="label-upper">2. Location</span>
          ${canSubmit ? `<button type="button" class="link-btn" data-edit-step="1">Edit</button>` : ''}
        </div>
        <strong>${esc(t.name)}</strong>
        <span class="text-muted" style="font-size: 0.8rem;">${esc(t.address)}, ${esc(t.area)}, ${esc(t.city)} – ${esc(t.pin_code)}</span>
      </div>

      <div class="partner-review-section">
        <div class="partner-review-head">
          <span class="label-upper">3. Sports &amp; Courts</span>
          ${canSubmit ? `<button type="button" class="link-btn" data-edit-step="2">Edit</button>` : ''}
        </div>
        <div class="turf-tags">
          ${sports.map((s) => `<span class="turf-tag sport">${esc(getSportById(s.sport)?.name || s.sport)} · ${s.courts} courts (${esc(s.surface)})</span>`).join('')}
        </div>
      </div>

      <div class="partner-review-section">
        <div class="partner-review-head">
          <span class="label-upper">4. Hours &amp; Pricing</span>
          ${canSubmit ? `<button type="button" class="link-btn" data-edit-step="3">Edit</button>` : ''}
        </div>
        <span style="font-size: 0.84rem;">${esc(formatHourPoint(Number(t.open_hour ?? 6)))} – ${esc(formatHourPoint(Number(t.close_hour ?? 22)))} · Payment: <strong>Pay at the venue</strong></span>
        <div class="turf-tags">
          ${sports.map((s) => `<span class="turf-tag">${esc(getSportById(s.sport)?.name || s.sport)}: ₹${s.price_per_hour}/hr</span>`).join('')}
        </div>
      </div>

      <div class="partner-review-section">
        <div class="partner-review-head">
          <span class="label-upper">5. Photos &amp; Proof</span>
          ${canSubmit ? `<button type="button" class="link-btn" data-edit-step="4">Edit</button>` : ''}
        </div>
        <span class="text-muted" style="font-size: 0.8rem;">${photos.length} venue photo(s) · Private proof: ${esc(p.proof_doc_name || 'Uploaded')}</span>
      </div>
    </div>

    ${canSubmit ? `
      <label class="partner-agree-row" style="margin-top: 14px;">
        <input type="checkbox" id="chk-partner-agree" ${p.agreement_accepted ? 'checked' : ''} />
        <span>I confirm that I am authorized to list this venue on APEX and agree to accept bookings on a <strong>Pay at the venue</strong> basis.</span>
      </label>

      <span class="inline-error" id="submit-review-error" style="display: block; margin-top: 8px;"></span>

      <button type="button" id="btn-submit-verification" class="btn-pill btn-accent btn-block" style="margin-top: 10px;">
        <span>Submit for verification</span>
        ${icons.check}
      </button>
    ` : `
      <div class="btn-row" style="margin-top: 16px;">
        <a href="#/today" class="btn-pill btn-block">Go to Today Preview ${icons.chevronRight}</a>
      </div>
    `}
  `;

  mount.querySelectorAll('[data-edit-step]').forEach((b) => {
    b.addEventListener('click', () => onEditStep(Number(b.getAttribute('data-edit-step'))));
  });

  const submitBtn = mount.querySelector('#btn-submit-verification');
  const agreeChk = mount.querySelector('#chk-partner-agree');
  const errEl = mount.querySelector('#submit-review-error');

  submitBtn?.addEventListener('click', async () => {
    errEl.textContent = '';
    if (!agreeChk?.checked) {
      errEl.textContent = 'Please check the agreement box before submitting.';
      return;
    }
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span>Submitting...</span>';
    try {
      await submitPartnerForReview(true);
      showToast('Submitted for verification!');
      onSubmitted();
    } catch (err) {
      errEl.textContent = err.message || 'Submission failed.';
      submitBtn.disabled = false;
      submitBtn.innerHTML = `<span>Submit for verification</span> ${icons.check}`;
    }
  });
}
