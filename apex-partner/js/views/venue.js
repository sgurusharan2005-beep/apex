/**
 * APEX Partner Venue Management View (#/venue) — Phase 2
 *
 * - Edit venue details, address, area, city, PIN, maps link, description
 * - Edit sports offered (from shared sports.js), courts (1–50), surface & hourly ₹ rates
 * - Edit opening & closing hours + fixed non-editable "Pay at the venue" notice
 * - Edit amenities & venue photos (1–6 compressed < 1MB photos)
 * - Toggle venue active / paused (`is_active`) when approved
 * - Live Player-View Preview reusing `renderTurfDetailContent()` from apex-pwa
 */

import { icons } from '../../../apex-pwa/js/icons.js';
import {
  esc,
  renderSkeletonList,
  renderErrorState,
  renderCheckMark,
  compressImageFile
} from '../../../apex-pwa/js/components.js';
import { getAllSports, getSportById } from '../../../apex-pwa/js/sports.js';
import { formatHourPoint } from '../../../apex-pwa/js/services/turfs.js';
import { renderTurfDetailContent } from '../../../apex-pwa/js/views/turf-booking.js';
import { showToast } from '../../../apex-pwa/js/services/notifications.js';
import {
  PARTNER_AMENITIES,
  getCurrentPartnerUser,
  uploadVenuePhotoBlob
} from '../partner-auth.js';
import {
  fetchPartnerVenueState,
  updatePartnerVenue,
  toggleVenueActive,
  toNormalizedPreviewTurf
} from '../services/partner-venues.js';
import { renderStatusBannerHtml, attachStatusBannerHandlers } from './status-banner.js';

let activeTab = 'edit'; // 'edit' | 'preview'

function buildHourOptions(selected) {
  return Array.from({ length: 25 }, (_, h) => {
    const label = h === 24 ? '12:00 AM (Midnight)' : formatHourPoint(h);
    return `<option value="${h}" ${Number(selected) === h ? 'selected' : ''}>${esc(label)}</option>`;
  }).join('');
}

export async function renderPartnerVenueView(container) {
  const user = await getCurrentPartnerUser();
  if (!user) {
    window.location.hash = '#/';
    return;
  }

  container.innerHTML = `<section style="margin-top: var(--space-md);">${renderSkeletonList(3, 'card')}</section>`;

  const state = await fetchPartnerVenueState({ force: true });
  if (!state.record && state.error) {
    container.innerHTML = `
      <section style="margin-top: var(--space-md);">
        ${renderErrorState({
          message: state.error.message || 'Could not load your venue details.',
          onRetryId: 'btn-retry-partner-venue'
        })}
      </section>
    `;
    container.querySelector('#btn-retry-partner-venue')?.addEventListener('click', () => renderPartnerVenueView(container));
    return;
  }

  const record = state.record;
  if (!record || record.partner.status === 'draft' || record.partner.completion_percentage < 100) {
    window.location.hash = '#/register';
    return;
  }

  const allSports = getAllSports();
  const isApproved = record.partner.status === 'approved';
  const canEdit = ['approved', 'pending_review', 'rejected'].includes(record.partner.status);

  // Working form state initialized from saved record (updates live for Player Preview)
  const draft = {
    name: record.turf?.name || '',
    description: record.turf?.description || '',
    address: record.turf?.address || '',
    area: record.turf?.area || '',
    city: record.turf?.city || 'Chennai',
    pin_code: record.turf?.pin_code || '',
    maps_url: record.turf?.maps_url || '',
    open_hour: Number(record.turf?.open_hour ?? 6),
    close_hour: Number(record.turf?.close_hour ?? 22),
    amenities: [...(Array.isArray(record.turf?.amenities) ? record.turf.amenities : [])],
    photos: [...(Array.isArray(record.turf?.photos) ? record.turf.photos : [])],
    sportsMap: Object.fromEntries(
      (record.sports || []).map((s) => [
        s.sport,
        {
          courts: Number(s.courts) || 1,
          surface: s.surface || 'Standard court',
          price_per_hour: Number(s.price_per_hour) || 400
        }
      ])
    )
  };

  function draftSportsArray() {
    return Object.entries(draft.sportsMap).map(([sport, cfg]) => ({
      sport,
      courts: Number(cfg.courts) || 1,
      surface: (cfg.surface || '').trim(),
      price_per_hour: Number(cfg.price_per_hour) || 0
    }));
  }

  function syncDraftFromDom() {
    const form = container.querySelector('#partner-venue-form');
    if (!form) return;
    draft.name = form.querySelector('#pv-name')?.value || draft.name;
    draft.description = form.querySelector('#pv-desc')?.value ?? draft.description;
    draft.address = form.querySelector('#pv-address')?.value || draft.address;
    draft.area = form.querySelector('#pv-area')?.value || draft.area;
    draft.city = form.querySelector('#pv-city')?.value || draft.city;
    draft.pin_code = form.querySelector('#pv-pin')?.value || draft.pin_code;
    draft.maps_url = form.querySelector('#pv-maps')?.value ?? draft.maps_url;
    draft.open_hour = Number(form.querySelector('#pv-open')?.value ?? draft.open_hour);
    draft.close_hour = Number(form.querySelector('#pv-close')?.value ?? draft.close_hour);

    form.querySelectorAll('.pv-sport-courts').forEach((inp) => {
      const sp = inp.getAttribute('data-sport');
      if (draft.sportsMap[sp]) draft.sportsMap[sp].courts = Number(inp.value) || 0;
    });
    form.querySelectorAll('.pv-sport-surface').forEach((inp) => {
      const sp = inp.getAttribute('data-sport');
      if (draft.sportsMap[sp]) draft.sportsMap[sp].surface = inp.value;
    });
    form.querySelectorAll('.pv-sport-price').forEach((inp) => {
      const sp = inp.getAttribute('data-sport');
      if (draft.sportsMap[sp]) draft.sportsMap[sp].price_per_hour = Number(inp.value) || 0;
    });
  }

  function redraw() {
    const isLive = isApproved && record.turf?.is_active !== false;
    const previewTurf = toNormalizedPreviewTurf(record, {
      ...draft,
      sports: draftSportsArray()
    });

    container.innerHTML = `
      <section style="margin-top: var(--space-md);" id="partner-venue-page">
        <div class="section-header" style="margin-top: 0;">
          <div>
            <span class="label-upper">Venue Management</span>
            <h1 style="font-size: 1.35rem;">${esc(record.turf?.name || 'Your Venue')}</h1>
          </div>
          ${state.stale ? `<span class="stale-notice-pill">Updated earlier</span>` : ''}
        </div>

        ${renderStatusBannerHtml(record)}

        <!-- Live Visibility Toggle Card -->
        <div class="card partner-visibility-card ${isApproved && !isLive ? 'paused' : ''}" id="partner-visibility-card">
          <div style="min-width: 200px; flex: 1;">
            <span class="label-upper">Player App Visibility</span>
            <h2 style="font-size: 1.02rem; margin-top: 2px;">
              ${!isApproved ? 'Hidden until verification' : isLive ? 'Live on APEX' : 'Paused (hidden from players)'}
            </h2>
            <p class="text-muted" style="font-size: 0.78rem; margin-top: 2px;">
              ${!isApproved
                ? 'Once your registration is verified, you can publish or pause your listing anytime.'
                : isLive
                  ? 'Players can discover this venue, view slots and book courts with Pay at the venue.'
                  : 'Players cannot see or book this venue while paused. Resume anytime with one click.'}
            </p>
          </div>
          <button type="button"
            id="btn-toggle-venue-active"
            class="btn-pill btn-sm ${isLive ? 'btn-outline' : 'btn-accent'}"
            ${isApproved ? '' : 'disabled'}>
            <span>${!isApproved ? 'Pending approval' : isLive ? 'Pause venue' : 'Go live'}</span>
          </button>
        </div>

        <!-- Edit vs Live Player Preview Tabs -->
        <div class="pill-radio-group" role="tablist" aria-label="Venue page mode" style="margin-bottom: var(--space-md);">
          <button type="button" id="tab-venue-edit" role="tab" aria-selected="${activeTab === 'edit'}" class="pill-radio ${activeTab === 'edit' ? 'active' : ''}">
            Edit Details
          </button>
          <button type="button" id="tab-venue-preview" role="tab" aria-selected="${activeTab === 'preview'}" class="pill-radio ${activeTab === 'preview' ? 'active' : ''}">
            Player Preview
          </button>
        </div>

        ${activeTab === 'preview' ? `
          <div class="partner-preview-frame" id="partner-player-preview">
            <div class="partner-preview-note">
              <span class="chip">${icons.check} Exact APEX Player View</span>
              <span class="text-muted" style="font-size: 0.78rem;">Preview updates automatically from your form edits</span>
            </div>
            ${renderTurfDetailContent(previewTurf, { previewMode: true })}
          </div>
        ` : `
          <form class="card partner-preview-card" id="partner-venue-form" novalidate style="display: flex; flex-direction: column; gap: 16px;">
            <div>
              <span class="label-upper">Basic Information</span>
              <div class="partner-form-grid" style="margin-top: 8px;">
                <div class="input-group">
                  <label class="input-label" for="pv-name">VENUE NAME *</label>
                  <input class="input" id="pv-name" type="text" maxlength="80" value="${esc(draft.name)}" ${canEdit ? '' : 'disabled'} required />
                </div>
                <div class="input-group">
                  <label class="input-label" for="pv-desc">SHORT DESCRIPTION</label>
                  <textarea class="textarea" id="pv-desc" rows="2" maxlength="280" placeholder="Surface highlights, indoor/outdoor, lighting…" ${canEdit ? '' : 'disabled'}>${esc(draft.description)}</textarea>
                </div>
              </div>
            </div>

            <div style="border-top: 1px dashed var(--outline-subtle); padding-top: 14px;">
              <span class="label-upper">Location</span>
              <div class="partner-form-grid" style="margin-top: 8px;">
                <div class="input-group">
                  <label class="input-label" for="pv-address">STREET ADDRESS *</label>
                  <input class="input" id="pv-address" type="text" value="${esc(draft.address)}" ${canEdit ? '' : 'disabled'} required />
                </div>
                <div class="partner-form-grid two-col">
                  <div class="input-group">
                    <label class="input-label" for="pv-area">AREA / LOCALITY *</label>
                    <input class="input" id="pv-area" type="text" value="${esc(draft.area)}" ${canEdit ? '' : 'disabled'} required />
                  </div>
                  <div class="input-group">
                    <label class="input-label" for="pv-city">CITY *</label>
                    <input class="input" id="pv-city" type="text" value="${esc(draft.city)}" ${canEdit ? '' : 'disabled'} required />
                  </div>
                </div>
                <div class="partner-form-grid two-col">
                  <div class="input-group">
                    <label class="input-label" for="pv-pin">6-DIGIT PIN CODE *</label>
                    <input class="input" id="pv-pin" type="text" inputmode="numeric" maxlength="6" value="${esc(draft.pin_code)}" ${canEdit ? '' : 'disabled'} required />
                  </div>
                  <div class="input-group">
                    <label class="input-label" for="pv-maps">GOOGLE MAPS LINK</label>
                    <input class="input" id="pv-maps" type="url" value="${esc(draft.maps_url)}" placeholder="https://maps.google.com/..." ${canEdit ? '' : 'disabled'} />
                  </div>
                </div>
              </div>
            </div>

            <div style="border-top: 1px dashed var(--outline-subtle); padding-top: 14px;">
              <span class="label-upper">Sports, Courts &amp; Hourly ₹ Pricing</span>
              <p class="text-muted" style="font-size: 0.78rem; margin-top: 2px;">Pulled directly from the shared APEX sports catalogue.</p>
              <div class="partner-sports-list" style="margin-top: 8px;">
                ${allSports.map((sp) => {
                  const cfg = draft.sportsMap[sp.id];
                  const selected = Boolean(cfg);
                  return `
                    <div class="sport-edit-card ${selected ? 'selected' : ''}" style="${selected ? 'border-color: var(--accent-pressed);' : ''}">
                      <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px;">
                        <div style="display: flex; align-items: center; gap: 10px;">
                          <span class="turf-sport-icon" style="width: 34px; height: 34px;">${sp.icon}</span>
                          <div>
                            <strong style="font-family: var(--font-heading); font-size: 0.94rem;">${esc(sp.name)}</strong>
                            <div class="text-muted" style="font-size: 0.72rem;">${esc(sp.format)}</div>
                          </div>
                        </div>
                        <button type="button" class="btn-pill btn-sm ${selected ? 'btn-accent' : 'btn-outline'} btn-pv-toggle-sport" data-sport="${esc(sp.id)}" ${canEdit ? '' : 'disabled'}>
                          ${selected ? `${icons.check} Offered` : `${icons.plus} Add`}
                        </button>
                      </div>
                      ${selected ? `
                        <div class="partner-form-grid two-col" style="margin-top: 10px; padding-top: 10px; border-top: 1px dashed var(--outline-subtle);">
                          <div class="input-group">
                            <label class="input-label" for="pv-courts-${esc(sp.id)}">COURTS (1–50) *</label>
                            <input class="input pv-sport-courts" id="pv-courts-${esc(sp.id)}" data-sport="${esc(sp.id)}" type="number" min="1" max="50" value="${esc(String(cfg.courts))}" ${canEdit ? '' : 'disabled'} />
                          </div>
                          <div class="input-group">
                            <label class="input-label" for="pv-price-${esc(sp.id)}">PRICE / HOUR (₹) *</label>
                            <input class="input pv-sport-price" id="pv-price-${esc(sp.id)}" data-sport="${esc(sp.id)}" type="number" min="1" step="10" value="${esc(String(cfg.price_per_hour))}" ${canEdit ? '' : 'disabled'} />
                          </div>
                        </div>
                        <div class="input-group" style="margin-top: 8px;">
                          <label class="input-label" for="pv-surface-${esc(sp.id)}">SURFACE TYPE *</label>
                          <input class="input pv-sport-surface" id="pv-surface-${esc(sp.id)}" data-sport="${esc(sp.id)}" type="text" maxlength="60" value="${esc(cfg.surface)}" ${canEdit ? '' : 'disabled'} />
                        </div>
                      ` : ''}
                    </div>
                  `;
                }).join('')}
              </div>
            </div>

            <div style="border-top: 1px dashed var(--outline-subtle); padding-top: 14px;">
              <span class="label-upper">Opening Hours &amp; Amenities</span>
              <div class="partner-form-grid two-col" style="margin-top: 8px;">
                <div class="input-group">
                  <label class="input-label" for="pv-open">OPENS AT</label>
                  <select class="select" id="pv-open" ${canEdit ? '' : 'disabled'}>${buildHourOptions(draft.open_hour)}</select>
                </div>
                <div class="input-group">
                  <label class="input-label" for="pv-close">CLOSES AT</label>
                  <select class="select" id="pv-close" ${canEdit ? '' : 'disabled'}>${buildHourOptions(draft.close_hour)}</select>
                </div>
              </div>

              <div class="filter-chips-row" style="padding: 10px 0 4px;" aria-label="Amenities">
                ${PARTNER_AMENITIES.map((am) => {
                  const on = draft.amenities.includes(am);
                  return `<button type="button" class="filter-chip ${on ? 'active' : ''}" data-pv-amenity="${esc(am)}" ${canEdit ? '' : 'disabled'}>${esc(am)}</button>`;
                }).join('')}
              </div>

              <div class="partner-pay-banner" role="note" style="margin-top: 8px;">
                ${renderCheckMark(20)}
                <div>
                  <strong>Payment policy: Pay at the venue</strong>
                  <div class="text-muted" style="font-size: 0.74rem;">Players always pay directly at your desk (Cash / UPI). Cannot be changed.</div>
                </div>
              </div>
            </div>

            <div style="border-top: 1px dashed var(--outline-subtle); padding-top: 14px;">
              <span class="label-upper">Venue Photos (1–6 uploaded images)</span>
              <p class="text-muted" style="font-size: 0.76rem; margin-top: 2px;">Compressed automatically to &lt; 1 MB. Shown to players only when uploaded.</p>
              ${canEdit && draft.photos.length < 6 ? `
                <div style="margin-top: 8px;">
                  <input type="file" id="pv-photos-input" accept="image/*" multiple style="display: none;" />
                  <button type="button" id="btn-pv-add-photo" class="btn-pill btn-outline btn-sm">
                    ${icons.plus}
                    <span>Upload photos (${draft.photos.length}/6)</span>
                  </button>
                </div>
              ` : ''}
              <div class="partner-photo-grid">
                ${draft.photos.map((url, idx) => `
                  <div class="partner-photo-thumb">
                    <img src="${esc(url)}" alt="Venue photo ${idx + 1}" />
                    ${canEdit && draft.photos.length > 1 ? `<button type="button" class="partner-photo-remove" data-pv-remove-photo="${idx}" aria-label="Remove photo">${icons.close}</button>` : ''}
                  </div>
                `).join('')}
              </div>
            </div>

            <span class="inline-error" id="pv-form-error"></span>

            ${canEdit ? `
              <button type="submit" id="btn-save-venue" class="btn-pill btn-accent btn-block">
                <span>Save Venue Changes</span>
                ${icons.check}
              </button>
            ` : `
              <p class="text-muted" style="font-size: 0.82rem;">Venue editing is locked while this account is suspended.</p>
            `}
          </form>
        `}
      </section>
    `;

    attachStatusBannerHandlers(container, () => renderPartnerVenueView(container));

    container.querySelector('#tab-venue-edit')?.addEventListener('click', () => {
      activeTab = 'edit';
      redraw();
    });

    container.querySelector('#tab-venue-preview')?.addEventListener('click', () => {
      syncDraftFromDom();
      activeTab = 'preview';
      redraw();
    });

    container.querySelector('#btn-toggle-venue-active')?.addEventListener('click', async (e) => {
      if (!isApproved) return;
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const updated = await toggleVenueActive(!isLive);
        record.turf = updated.turf;
        record.partner = updated.partner;
        showToast(updated.turf.is_active ? 'Venue is now live for APEX players!' : 'Venue paused and hidden from players.');
        redraw();
      } catch (err) {
        btn.disabled = false;
        showToast(err.message || 'Could not update visibility.', 'error');
      }
    });

    container.querySelectorAll('.btn-pv-toggle-sport').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncDraftFromDom();
        const sp = btn.getAttribute('data-sport');
        if (draft.sportsMap[sp]) {
          delete draft.sportsMap[sp];
        } else {
          draft.sportsMap[sp] = { courts: 2, surface: 'Standard court', price_per_hour: 400 };
        }
        redraw();
      });
    });

    container.querySelectorAll('[data-pv-amenity]').forEach((chip) => {
      chip.addEventListener('click', () => {
        syncDraftFromDom();
        const am = chip.getAttribute('data-pv-amenity');
        const idx = draft.amenities.indexOf(am);
        if (idx >= 0) draft.amenities.splice(idx, 1);
        else draft.amenities.push(am);
        redraw();
      });
    });

    container.querySelector('#btn-pv-add-photo')?.addEventListener('click', () => {
      container.querySelector('#pv-photos-input')?.click();
    });

    container.querySelector('#pv-photos-input')?.addEventListener('change', async (e) => {
      syncDraftFromDom();
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      const errEl = container.querySelector('#pv-form-error');
      if (errEl) errEl.textContent = '';

      for (const file of files) {
        if (draft.photos.length >= 6) break;
        try {
          const blob = await compressImageFile(file, { maxWidth: 1200, maxHeight: 900, maxBytes: 1024 * 1024 });
          const url = await uploadVenuePhotoBlob(blob);
          if (url) draft.photos.push(url);
        } catch (err) {
          if (errEl) errEl.textContent = err.message || 'Could not process photo.';
        }
      }
      redraw();
    });

    container.querySelectorAll('[data-pv-remove-photo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncDraftFromDom();
        const idx = Number(btn.getAttribute('data-pv-remove-photo'));
        if (draft.photos.length > 1) {
          draft.photos.splice(idx, 1);
          redraw();
        }
      });
    });

    container.querySelector('#partner-venue-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      syncDraftFromDom();
      const btn = container.querySelector('#btn-save-venue');
      const errEl = container.querySelector('#pv-form-error');
      if (errEl) errEl.textContent = '';
      if (btn) btn.disabled = true;

      try {
        const updated = await updatePartnerVenue({
          name: draft.name,
          description: draft.description,
          address: draft.address,
          area: draft.area,
          city: draft.city,
          pin_code: draft.pin_code,
          maps_url: draft.maps_url,
          open_hour: draft.open_hour,
          close_hour: draft.close_hour,
          amenities: draft.amenities,
          photos: draft.photos,
          sports: draftSportsArray()
        });
        record.partner = updated.partner;
        record.turf = updated.turf;
        record.sports = updated.sports;
        showToast('Venue details updated!');
        redraw();
      } catch (err) {
        if (errEl) errEl.textContent = err.message || 'Failed to save venue changes.';
        if (btn) btn.disabled = false;
      }
    });
  }

  redraw();
}
