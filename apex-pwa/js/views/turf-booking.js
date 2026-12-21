/**
 * APEX Turf & Partner Venue UI
 *
 * - renderTurfSection(): compact Home preview (small boxes, limited) + "See all"
 * - renderTurfsPage(): dedicated #/turfs page with sport + area filters
 * - renderTurfDetailPage(): full partner/venue page (#/turf/:id or #/partner/:id) with
 *   venue details, sports offered, live slot availability, and bookings/matches at the venue
 * - showBookingSheet(): pick date (next 7 days) → hourly slot → confirm (pay at venue)
 * - renderMyBookings(): list for the Profile page (with cancel)
 */

import { icons } from '../icons.js';
import {
  esc,
  localDateStr,
  formatDateLabel,
  formatSlotLabel,
  renderAvatar,
  renderCheckMark,
  renderSkeletonList,
  renderEmptyState,
  renderErrorState
} from '../components.js';
import { getAllSports, getSportById } from '../sports.js';
import { getCurrentUser } from '../auth.js';
import { showLoginSheet } from '../auth/login-sheet.js';
import { showToast, showNotificationToast } from '../services/notifications.js';
import { handleMissingSport } from './add-sport-prompt.js';
import { requestMatch, getRequestsInbox } from '../services/matches.js';
import {
  getTurfs,
  getTurfById,
  getTurfAreas,
  getTurfSportMeta,
  refreshTurfs,
  getTurfsMeta,
  getAvailability,
  getVenueActivity,
  primeBookingUser,
  primeAvailability,
  createBooking,
  getMyBookings,
  cancelBooking,
  formatHourSlot,
  formatHourPoint,
  matchesVenuePlace
} from '../services/turfs.js';
import { turfArt } from '../turf-art.js';
import { PRICE_BANDS, priceFor } from '../price-bands.js';
import { refreshBadges } from './notifications-panel.js';

let activeFilter = 'all';
const detailStateByTurf = new Map();

function sportName(id) {
  return getSportById(id)?.name || id;
}

function isVerifiedPartnerVenue(turf) {
  return Boolean(turf && (turf.ownerPartnerId || String(turf.id || '').startsWith('turf-p-')));
}

function bookingStatusBadge(b) {
  if (b.status === 'cancelled') return 'CANCELLED';
  if (b.status === 'no_show') return 'NO-SHOW';
  if (b.status === 'completed') return `${esc(b.code)} · COMPLETED`;
  if (b.status === 'checked_in') return `${esc(b.code)} · CHECKED IN`;
  if (b.status === 'pending_payment') return 'PAYMENT PENDING';
  return esc(b.code);
}

function renderTurfCard(turf, { openPostCount = 0, myBookingCount = 0 } = {}) {
  const openHr = turf.openHour ?? 6;
  const closeHr = turf.closeHour ?? 22;
  const photos = Array.isArray(turf.photos) ? turf.photos.filter(Boolean) : [];
  const verified = isVerifiedPartnerVenue(turf);

  return `
    <article class="turf-card" data-turf-id="${esc(turf.id)}">
      <div class="turf-card-top">
        <div class="turf-sport-icons" aria-hidden="true">
          ${turf.sports.map((s) => `<span class="turf-sport-icon" title="${esc(sportName(s))}">${getSportById(s)?.icon || ''}</span>`).join('')}
        </div>
        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
          ${verified ? `<span class="turf-activity-pill" title="Verified APEX Partner">${renderCheckMark(14)} Verified</span>` : ''}
          ${myBookingCount > 0 ? `<span class="turf-activity-pill booked">Booked</span>` : ''}
          ${openPostCount > 0 ? `<span class="turf-activity-pill">${openPostCount} open ${openPostCount === 1 ? 'game' : 'games'}</span>` : ''}
          <span class="turf-rating" aria-label="Rated ${turf.rating} out of 5">★ ${turf.rating.toFixed(1)}</span>
        </div>
      </div>

      <h3 class="turf-name">
        <a href="#/turf/${esc(turf.id)}" class="turf-name-link">${esc(turf.name)}</a>
      </h3>

      <div class="turf-area">${icons.pin}<span>${esc(turf.area)} · ${esc(turf.surface)}</span></div>
      <div class="turf-hours">${icons.clock}<span>${esc(formatHourPoint(openHr))} – ${esc(formatHourPoint(closeHr))} · Pay at venue</span></div>

      ${photos.length ? '' : `<div class="turf-card-art">${turfArt(turf.sports[0])}<span class="turf-art-note">Illustration</span></div>`}
      ${photos.length ? `
        <div class="turf-card-photo-row" aria-label="${esc(turf.name)} photos">
          ${photos.slice(0, 4).map((url, idx) => `<img src="${esc(url)}" alt="${esc(turf.name)} photo ${idx + 1}" class="turf-card-photo-thumb" loading="lazy" />`).join('')}
        </div>
      ` : ''}

      <div class="turf-tags">
        ${turf.sports.map((s) => `<span class="turf-tag sport">${esc(sportName(s))}</span>`).join('')}
        ${turf.amenities.slice(0, 3).map((a) => `<span class="turf-tag">${esc(a)}</span>`).join('')}
      </div>

      <div class="turf-card-footer">
        <div class="turf-price"><b>₹${turf.pricePerHour}</b><span>/ hour · ${turf.courts} ${turf.courts === 1 ? 'court' : 'courts'}</span></div>
        <div class="turf-card-actions">
          <a href="#/turf/${esc(turf.id)}" class="btn-pill btn-outline btn-sm">
            <span>Details</span>
          </a>
          <button type="button" class="btn-pill btn-sm btn-book-turf" data-turf-id="${esc(turf.id)}">
            <span>Book slot</span>${icons.chevronRight}
          </button>
        </div>
      </div>
    </article>
  `;
}

/**
 * Shared Player-View Venue Overview + Sports List renderer
 * Used both on #/turf/:id in apex-pwa AND in Partner Portal #/venue live preview.
 */
export function renderTurfDetailContent(turf, { previewMode = false } = {}) {
  if (!turf) return '';
  const openHr = turf.openHour ?? 6;
  const closeHr = turf.closeHour ?? 22;
  const photos = Array.isArray(turf.photos) ? turf.photos.filter(Boolean) : [];
  const mapsLink = turf.mapsUrl ? `<a href="${esc(turf.mapsUrl)}" target="_blank" rel="noopener noreferrer" class="link-btn" style="font-size: 0.78rem; margin-left: 6px;">Map</a>` : '';

  return `
    <!-- Venue Overview Card -->
    <div class="card partner-hero-card">
      ${photos.length ? '' : `<div class="turf-card-art turf-hero-art">${turfArt(turf.sports[0])}<span class="turf-art-note">Illustration · venue photos not added yet</span></div>`}
      ${photos.length ? `
        <div class="turf-photos-strip" aria-label="${esc(turf.name)} photos">
          ${photos.map((url, idx) => `<div class="turf-photo-card"><img src="${esc(url)}" alt="${esc(turf.name)} photo ${idx + 1}" /></div>`).join('')}
        </div>
      ` : ''}

      ${turf.description ? `<p class="partner-desc">${esc(turf.description)}</p>` : ''}

      <div class="partner-meta-grid">
        <div class="partner-meta-item">
          <span class="label-upper">Address</span>
          <div class="partner-meta-val">${icons.pin}<span>${esc(turf.address || turf.area)}${mapsLink}</span></div>
        </div>
        <div class="partner-meta-item">
          <span class="label-upper">Hours</span>
          <div class="partner-meta-val">${icons.clock}<span>${esc(formatHourPoint(openHr))} – ${esc(formatHourPoint(closeHr))}</span></div>
        </div>
        <div class="partner-meta-item">
          <span class="label-upper">Courts &amp; Surface</span>
          <div class="partner-meta-val"><strong>${turf.courts} ${turf.courts === 1 ? 'court' : 'courts'}</strong> · ${esc(turf.surface)}</div>
        </div>
        <div class="partner-meta-item">
          <span class="label-upper">Hourly Rate</span>
          <div class="partner-meta-val"><strong>From ₹${turf.pricePerHour}</strong> / hour</div>
        </div>
      </div>

      ${Array.isArray(turf.amenities) && turf.amenities.length ? `
        <div class="partner-amenities">
          <span class="label-upper" style="display: block; margin-bottom: 6px;">Amenities</span>
          <div class="turf-tags">
            ${turf.amenities.map((a) => `<span class="turf-tag">${esc(a)}</span>`).join('')}
          </div>
        </div>
      ` : ''}

      <!-- Pay at Venue Policy Banner -->
      <div class="partner-pay-banner" role="note">
        <span class="check-circle" style="width: 20px; height: 20px;">${icons.check}</span>
        <div>
          <strong>${esc(turf.paymentNote || 'Pay at the venue')}</strong>
          <div class="text-muted" style="font-size: 0.74rem;">No in-app payment required · Free cancellation before slot starts</div>
        </div>
      </div>

      ${!previewMode ? `
        <div class="btn-row" style="margin-top: 12px;">
          <button type="button" id="btn-partner-book-now" class="btn-pill btn-accent btn-sm">
            <span>Book a court</span>
            ${icons.chevronRight}
          </button>
          <button type="button" id="btn-partner-post-game" class="btn-pill btn-outline btn-sm">
            ${icons.plus}
            <span>Post 1v1 game here</span>
          </button>
        </div>
      ` : ''}
    </div>

    <!-- Sports Offered -->
    <div class="partner-section">
      <div class="section-header" style="margin: 0 0 10px;">
        <div>
          <span class="label-upper">Sports Offered</span>
          <h2 style="font-size: 1.18rem;">Available at ${esc(turf.name)}</h2>
        </div>
      </div>
      <div class="partner-sports-list">
        ${(turf.sports || []).map((sId) => {
          const sp = getSportById(sId);
          const meta = getTurfSportMeta(turf, sId);
          return `
            <div class="card partner-sport-row">
              <div style="display: flex; align-items: center; gap: 10px; min-width: 0;">
                <span class="turf-sport-icon" style="width: 38px; height: 38px; flex-shrink: 0;">${sp?.icon || ''}</span>
                <div style="min-width: 0;">
                  <strong style="font-family: var(--font-heading); font-size: 0.96rem; display: block;">${esc(sp?.name || sId)}</strong>
                  <span class="text-muted" style="font-size: 0.76rem;">${esc(sp?.format || '1v1')} · ${meta.courts} ${meta.courts === 1 ? 'court' : 'courts'} (${esc(meta.surface)}) · ₹${meta.pricePerHour}/hr</span>
                </div>
              </div>
              ${!previewMode ? `
                <div class="partner-sport-actions">
                  <a href="#/sport/${esc(sId)}" class="btn-pill btn-outline btn-sm">Find players</a>
                  <button type="button" class="btn-pill btn-sm btn-book-sport-quick" data-sport="${esc(sId)}">Book</button>
                </div>
              ` : ''}
            </div>
          `;
        }).join('')}
      </div>
    </div>
  `;
}

function nextBookingStrip(next) {
  if (!next) return '';
  return `
    <a href="#/profile" class="next-booking-strip" aria-label="Your next booking">
      <span class="next-booking-label">YOUR NEXT BOOKING</span>
      <span><strong>${esc(next.turf_name)}</strong> · ${esc(sportName(next.sport))} · ${esc(formatDateLabel(next.date))} · ${esc(formatHourSlot(next.slot))}</span>
      <span class="booking-code">${esc(next.code)}</span>
    </a>
  `;
}

/** Small tappable box used in the Home preview */
function renderTurfMini(turf) {
  return `
    <button type="button" class="turf-mini" data-turf-id="${esc(turf.id)}" aria-label="Book ${esc(turf.name)}, ${esc(turf.area)}, ₹${turf.pricePerHour} per hour">
      <span class="turf-mini-top">
        <span class="turf-mini-icons" aria-hidden="true">
          ${turf.sports.slice(0, 3).map((s) => `<span class="turf-mini-icon">${getSportById(s)?.icon || ''}</span>`).join('')}
        </span>
        <span class="turf-mini-rating">★ ${turf.rating.toFixed(1)}</span>
      </span>
      <span class="turf-mini-name">${esc(turf.name)}</span>
      <span class="turf-mini-area">${esc(turf.area)}</span>
      <span class="turf-mini-price"><b>₹${turf.pricePerHour}</b>/hr</span>
    </button>
  `;
}

/** How many venues the Home preview shows (phone 2×2, larger screens one row) */
function previewLimit() {
  const w = window.innerWidth;
  if (w < 600) return 4;
  if (w < 1024) return 3;
  return 6;
}

/**
 * Home page: compact preview + "See all" -> dedicated #/turfs page
 */
export async function renderTurfSection(mount) {
  if (!mount) return;
  await refreshTurfs();
  const all = getTurfs();
  const preview = [...all].sort((a, b) => b.rating - a.rating).slice(0, previewLimit());
  const { upcoming } = await getMyBookings().catch(() => ({ upcoming: [] }));

  mount.innerHTML = `
    <div class="turf-preview-header">
      <div>
        <span class="section-kicker">Partner Venues</span>
        <h2 class="section-title">Turf &amp; <span class="hl">Court Booking</span></h2>
      </div>
      <a href="#/turfs" class="see-all-link" id="btn-turfs-see-all">See all ${all.length} ${icons.chevronRight}</a>
    </div>
    <p class="text-muted turf-sub">Found your opponent? Lock in a court near you — pay at the venue.</p>

    ${nextBookingStrip(upcoming[0])}

    <div class="turf-mini-grid">
      ${preview.map(renderTurfMini).join('')}
    </div>

  `;

  mount.querySelectorAll('.turf-mini').forEach((box) => {
    box.addEventListener('click', () => {
      const turf = getTurfById(box.getAttribute('data-turf-id'));
      openBooking(turf, turf.sports[0], () => renderTurfSection(mount));
    });
  });
}

let pageArea = 'all';
let pagePrice = 'all';

// Tap a venue photo to see it full size
document.addEventListener('click', (e) => {
  const img = e.target.closest?.('.turf-photo-card img, .turf-card-photo-thumb');
  if (!img) return;
  const viewer = document.createElement('dialog');
  viewer.className = 'photo-viewer';
  viewer.innerHTML = `<img src="${esc(img.getAttribute('src'))}" alt="${esc(img.alt)}"><form method="dialog"><button class="btn-pill btn-sm">Close</button></form>`;
  viewer.addEventListener('close', () => viewer.remove());
  document.body.appendChild(viewer);
  viewer.showModal();
});

/**
 * Dedicated page (#/turfs or #/partners): every partner venue with sport + area filters
 */
export async function renderTurfsPage(container) {
  container.innerHTML = `
    <section class="turfs-page" id="turfs-page">
      <div class="turfs-page-top">
        <a href="#/" class="btn-pill btn-outline btn-sm" style="padding: 6px 10px;" aria-label="Back to Home">${icons.chevronLeft}</a>
        <div>
          <span class="label-upper">Partner Venues</span>
          <h1 class="turfs-page-title">Turf &amp; Court Booking</h1>
        </div>
      </div>
      <div style="margin-top: 16px;">${renderSkeletonList(3, 'card')}</div>
    </section>
  `;

  try {
    await refreshTurfs();
    const meta = getTurfsMeta();
    const sports = getAllSports();
    const areas = getTurfAreas();
    const turfs = getTurfs({ sport: activeFilter, area: pageArea, price: pagePrice });
    const { upcoming } = await getMyBookings();

    // Count open posts per turf for live activity pills
    let openPosts = [];
    try {
      const raw = JSON.parse(localStorage.getItem('apex_local_posts') || '[]');
      const today = localDateStr();
      openPosts = Array.isArray(raw)
        ? raw.filter((p) => p.status === 'open' && (!p.scheduled_date || String(p.scheduled_date).slice(0, 10) >= today))
        : [];
    } catch (e) {}

    container.innerHTML = `
      <section class="turfs-page" id="turfs-page">
        <div class="turfs-page-top">
          <a href="#/" class="btn-pill btn-outline btn-sm" style="padding: 6px 10px;" aria-label="Back to Home">${icons.chevronLeft}</a>
          <div>
            <span class="label-upper">Partner Venues</span>
            <h1 class="turfs-page-title">Turf &amp; Court Booking</h1>
          </div>
        </div>
        <p class="text-muted turf-sub">${getTurfs().length} partner venues · pay at the venue · free cancellation before your slot.</p>

        ${nextBookingStrip(upcoming[0])}

        <div class="filter-chips-row turf-filters" role="tablist" aria-label="Filter by sport">
          <button class="filter-chip ${activeFilter === 'all' ? 'active' : ''}" data-turf-filter="all" type="button">All sports</button>
          ${sports.map((s) => `
            <button class="filter-chip ${activeFilter === s.id ? 'active' : ''}" data-turf-filter="${esc(s.id)}" type="button">${esc(s.name)}</button>
          `).join('')}
        </div>
        <div class="filter-chips-row turf-filters turf-area-filters" role="tablist" aria-label="Filter by area">
          <button class="filter-chip ${pageArea === 'all' ? 'active' : ''}" data-area-filter="all" type="button">All areas</button>
          ${areas.map((a) => `
            <button class="filter-chip ${pageArea === a ? 'active' : ''}" data-area-filter="${esc(a)}" type="button">${esc(a)}</button>
          `).join('')}
        </div>

        <div class="filter-chips-row turf-filters turf-area-filters" role="tablist" aria-label="Filter by price per hour">
          <button class="filter-chip ${pagePrice === 'all' ? 'active' : ''}" data-price-filter="all" type="button">Any price</button>
          ${PRICE_BANDS.map((b) => `
            <button class="filter-chip ${pagePrice === b.id ? 'active' : ''}" data-price-filter="${b.id}" type="button">${b.label}</button>
          `).join('')}
        </div>

        <div class="turf-results-count text-muted">
          ${turfs.length} ${turfs.length === 1 ? 'venue' : 'venues'} · Tap a venue name or <strong>Details</strong> for slots &amp; live games
          ${meta.stale ? `<span class="stale-notice-pill" style="margin-left: 8px;">Updated earlier</span>` : ''}
        </div>

        ${turfs.length ? `
          <div class="turf-grid">
            ${turfs.map((t) => {
              const postCount = openPosts.filter((p) => t.sports.includes(p.sport) && matchesVenuePlace(p.place, t)).length;
              const bookCount = upcoming.filter((b) => b.turf_id === t.id).length;
              return renderTurfCard({ ...t, pricePerHour: priceFor(t, activeFilter) }, { openPostCount: postCount, myBookingCount: bookCount });
            }).join('')}
          </div>
        ` : renderEmptyState({
          title: 'No partner venues match these filters',
          message: 'Try clearing the sport, area or price filter to see all available partner courts.',
          actionLabel: 'Reset filters',
          actionId: 'btn-reset-turf-filters',
          icon: icons.pin
        })}

        <div class="card" style="margin-top: var(--space-lg); display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px;">
          <div>
            <span class="label-upper">For Venue Owners</span>
            <strong style="display: block; font-size: 0.98rem;">Own a court, turf, bowling alley or snooker room?</strong>
            <span class="text-muted" style="font-size: 0.8rem;">List your venue on APEX Partner and manage bookings with Pay at the venue.</span>
          </div>
          <a href="${window.location.pathname.includes('/apex-pwa') ? '../apex-partner/' : './apex-partner/'}" class="btn-pill btn-outline btn-sm" id="btn-open-partner-portal">
            <span>Partner Portal</span>${icons.chevronRight}
          </a>
        </div>
      </section>
    `;

    // Keep the selected chip visible inside its horizontally scrolling row
    container.querySelectorAll('.turf-filters').forEach((row) => {
      const active = row.querySelector('.filter-chip.active');
      if (active) row.scrollLeft = active.offsetLeft - row.clientWidth / 2 + active.offsetWidth / 2;
    });

    container.querySelectorAll('[data-turf-filter]').forEach((chip) => {
      chip.addEventListener('click', () => {
        activeFilter = chip.getAttribute('data-turf-filter');
        renderTurfsPage(container);
      });
    });
    container.querySelectorAll('[data-area-filter]').forEach((chip) => {
      chip.addEventListener('click', () => {
        pageArea = chip.getAttribute('data-area-filter');
        renderTurfsPage(container);
      });
    });
    container.querySelectorAll('[data-price-filter]').forEach((chip) => {
      chip.addEventListener('click', () => {
        pagePrice = chip.getAttribute('data-price-filter');
        renderTurfsPage(container);
      });
    });
    container.querySelector('#btn-reset-turf-filters')?.addEventListener('click', () => {
      activeFilter = 'all';
      pageArea = 'all';
      pagePrice = 'all';
      renderTurfsPage(container);
    });
    container.querySelectorAll('.btn-book-turf').forEach((btn) => {
      btn.addEventListener('click', () => {
        const turf = getTurfById(btn.getAttribute('data-turf-id'));
        const preferred = activeFilter !== 'all' && turf.sports.includes(activeFilter) ? activeFilter : turf.sports[0];
        openBooking(turf, preferred, () => renderTurfsPage(container));
      });
    });
  } catch (err) {
    container.innerHTML = renderErrorState({
      message: 'Could not load partner venues.',
      onRetryId: 'btn-retry-turfs'
    });
    container.querySelector('#btn-retry-turfs')?.addEventListener('click', () => renderTurfsPage(container));
  }
}

/**
 * Full Partner / Venue Page (#/turf/:id or #/partner/:id)
 * Shows venue details, sports offered, live slot availability, and bookings/matches at the venue.
 */
export async function renderTurfDetailPage(container, turfId) {
  await refreshTurfs();
  const turf = getTurfById(turfId);
  if (!turf) {
    container.innerHTML = `
      <section class="turfs-page">
        ${renderErrorState({
          message: 'Partner venue not found.',
          onRetryId: 'btn-back-turfs'
        })}
      </section>
    `;
    const retryBtn = container.querySelector('#btn-back-turfs');
    if (retryBtn) {
      retryBtn.innerHTML = `${icons.chevronLeft}<span>Back to Partner Venues</span>`;
      retryBtn.addEventListener('click', () => {
        window.location.hash = '#/turfs';
      });
    }
    return;
  }

  container.innerHTML = `
    <section class="turfs-page partner-detail-page" id="partner-detail-page">
      <div class="turfs-page-top">
        <a href="#/turfs" class="btn-pill btn-outline btn-sm" style="padding: 6px 10px;" aria-label="Back to Partner Venues">${icons.chevronLeft}</a>
        <div>
          <span class="label-upper">Partner Venue</span>
          <h1 class="turfs-page-title">${esc(turf.name)}</h1>
        </div>
      </div>
      <div style="margin-top: 16px;">${renderSkeletonList(3, 'card')}</div>
    </section>
  `;

  try {
    await primeBookingUser();
    const user = await getCurrentUser();
    const activity = await getVenueActivity(turf.id);

    let myPendingPostIds = new Set();
    if (user) {
      try {
        const { sent } = await getRequestsInbox();
        myPendingPostIds = new Set(sent.filter((r) => r.status === 'pending').map((r) => r.post_id));
      } catch (e) {}
    }

    const dates = Array.from({ length: 7 }, (_, i) => localDateStr(new Date(Date.now() + i * 86400000)));
    const savedDetail = detailStateByTurf.get(turf.id) || {};
    let selectedDate = savedDetail.date && dates.includes(savedDetail.date) ? savedDetail.date : dates[0];
    let selectedSport = savedDetail.sport && turf.sports.includes(savedDetail.sport) ? savedDetail.sport : turf.sports[0];
    await primeAvailability(turf.id, selectedDate, selectedSport);
    if (!savedDetail.date && !getAvailability(turf.id, selectedDate, selectedSport).some((s) => s.available)) {
      selectedDate = dates[1];
      await primeAvailability(turf.id, selectedDate, selectedSport);
    }
    detailStateByTurf.set(turf.id, { date: selectedDate, sport: selectedSport });

    const renderPage = () => {
      const slots = getAvailability(turf.id, selectedDate, selectedSport);
      const availableCount = slots.filter((s) => s.available).length;
      const sportMeta = getTurfSportMeta(turf, selectedSport);

      container.innerHTML = `
        <section class="turfs-page partner-detail-page" id="partner-detail-page" data-turf-id="${esc(turf.id)}">
          <!-- Top Bar -->
          <div class="partner-top-bar">
            <div class="turfs-page-top">
              <a href="#/turfs" class="btn-pill btn-outline btn-sm" style="padding: 6px 10px;" aria-label="Back to Partner Venues">${icons.chevronLeft}</a>
              <div style="min-width: 0;">
                <span class="label-upper">Partner Venue · ${esc(turf.area)}</span>
                <h1 class="turfs-page-title">${esc(turf.name)}</h1>
              </div>
            </div>
            <span class="turf-rating" aria-label="Rated ${turf.rating} out of 5">★ ${turf.rating.toFixed(1)}</span>
          </div>

          ${renderTurfDetailContent(turf, { previewMode: false })}

          <!-- Live Available Slots -->
          <div class="partner-section">
            <div class="section-header" style="margin: 0 0 8px;">
              <div>
                <span class="label-upper">Live Availability</span>
                <h2 style="font-size: 1.18rem;">Available Slots</h2>
              </div>
              <span class="text-muted" style="font-size: 0.76rem;">${availableCount} ${availableCount === 1 ? 'slot' : 'slots'} open</span>
            </div>

            <div class="card partner-slots-card">
              ${turf.sports.length > 1 ? `
                <div class="input-group" style="margin-bottom: 12px;">
                  <span class="label-upper">Sport</span>
                  <div class="pill-radio-group">
                    ${turf.sports.map((s) => `
                      <button type="button" class="pill-radio ${s === selectedSport ? 'active' : ''}" data-partner-sport="${esc(s)}">${esc(sportName(s))}</button>
                    `).join('')}
                  </div>
                </div>
              ` : ''}

              <div class="date-strip" role="listbox" aria-label="Pick a date">
                ${dates.map((d) => {
                  const [y, m, dd] = d.split('-').map(Number);
                  const dt = new Date(y, m - 1, dd);
                  return `
                    <button type="button" class="date-chip ${d === selectedDate ? 'active' : ''}" data-partner-date="${d}" role="option" aria-selected="${d === selectedDate}">
                      <small>${d === dates[0] ? 'Today' : dt.toLocaleDateString([], { weekday: 'short' })}</small>
                      <b>${dd}</b>
                      <small>${dt.toLocaleDateString([], { month: 'short' })}</small>
                    </button>
                  `;
                }).join('')}
              </div>

              <div class="slot-grid" style="margin-top: 12px;">
                ${slots.map((s) => `
                  <button type="button"
                    class="slot-btn ${s.mine ? 'mine' : ''}"
                    data-partner-slot="${s.slot}"
                    ${s.available ? '' : 'disabled'}
                    aria-label="${esc(s.label)}${s.past ? ', past' : s.left === 0 ? ', full' : `, ${s.left} courts left`}">
                    <span>${esc(s.label)}</span>
                    <small>${s.mine ? 'Yours' : s.past ? '—' : s.left === 0 ? 'Full' : `${s.left} left`}</small>
                  </button>
                `).join('')}
              </div>
              <p class="text-muted" style="font-size: 0.74rem; margin-top: 10px;">Tap any open slot to reserve a court · Pay ₹${sportMeta.pricePerHour} at the venue.</p>
            </div>
          </div>

          <!-- Bookings & Matches Happening at This Venue -->
          <div class="partner-section">
            <div class="section-header" style="margin: 0 0 10px;">
              <div>
                <span class="label-upper">Venue Activity</span>
                <h2 style="font-size: 1.18rem;">Bookings &amp; Matches Here</h2>
              </div>
            </div>

            <div class="partner-activity-grid">
              <!-- Bookings at this venue -->
              <div class="card partner-activity-card">
                <div class="partner-card-head">
                  <span class="label-upper">Your Bookings at ${esc(turf.name)}</span>
                  <span class="turf-tag">${activity.myBookings.filter((b) => b.status === 'confirmed').length} active</span>
                </div>
                ${!user ? `
                  <div class="partner-empty-inline">
                    <p class="text-muted" style="font-size: 0.82rem; margin-bottom: 10px;">Sign in to see or manage your bookings at this venue.</p>
                    <button type="button" id="btn-partner-signin" class="btn-pill btn-outline btn-sm">Sign in with Phone</button>
                  </div>
                ` : activity.myBookings.length === 0 ? `
                  <div class="partner-empty-inline">
                    <p class="text-muted" style="font-size: 0.82rem;">No bookings at ${esc(turf.name)} yet. Pick a slot above to reserve.</p>
                  </div>
                ` : `
                  <div style="display: flex; flex-direction: column; gap: 8px; margin-top: 10px;">
                    ${activity.myBookings.slice(0, 6).map((b) => `
                      <div class="booking-row ${b.status === 'cancelled' ? 'cancelled' : ''}">
                        <div style="min-width: 0;">
                          <strong>${esc(sportName(b.sport))} · ${esc(formatDateLabel(b.date))}</strong>
                          <div class="text-muted" style="font-size: 0.74rem;">${esc(formatHourSlot(b.slot))} · Pay ₹${b.price} at venue</div>
                        </div>
                        <div style="display: flex; align-items: center; gap: 8px; flex-shrink: 0;">
                          <span class="booking-code">${bookingStatusBadge(b)}</span>
                          ${b.isUpcoming ? `<button type="button" class="link-btn btn-cancel-partner-booking" data-id="${esc(b.id)}">Cancel</button>` : ''}
                        </div>
                      </div>
                    `).join('')}
                  </div>
                `}
              </div>

              <!-- 1v1 Matches & Open Games at this venue -->
              <div class="card partner-activity-card">
                <div class="partner-card-head">
                  <span class="label-upper">1v1 Games &amp; Matches Here</span>
                  <span class="turf-tag sport">${activity.openPosts.length + activity.myMatches.length} listed</span>
                </div>

                ${activity.myMatches.length > 0 ? `
                  <div style="display: flex; flex-direction: column; gap: 8px; margin-top: 10px;">
                    ${activity.myMatches.map((m) => {
                      const oppName = m.player1_id === user.id ? (m.player2_name || 'Opponent') : (m.player1_name || 'Opponent');
                      return `
                        <a href="#/chat/${esc(m.id)}" class="partner-match-link">
                          <div>
                            <strong>1v1 ${esc(sportName(m.sport))} vs ${esc(oppName)}</strong>
                            <div class="text-muted" style="font-size: 0.74rem;">${esc(formatDateLabel(m.scheduled_date))} · ${esc(formatSlotLabel(m.time_slot))}</div>
                          </div>
                          <span class="skill-badge intermediate">MATCHED</span>
                        </a>
                      `;
                    }).join('')}
                  </div>
                ` : ''}

                ${activity.openPosts.length > 0 ? `
                  <div style="display: flex; flex-direction: column; gap: 8px; margin-top: 10px;">
                    ${activity.openPosts.slice(0, 5).map((p) => {
                      const isOwner = user && user.id === p.user_id;
                      const isPending = myPendingPostIds.has(p.id);
                      return `
                        <div class="partner-open-post">
                          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                            <div style="display: flex; align-items: center; gap: 8px; min-width: 0;">
                              ${renderAvatar({ name: p.poster_name || 'Player', photoUrl: p.poster_photo, size: 34 })}
                              <div style="min-width: 0;">
                                <strong style="font-size: 0.86rem; display: block;" class="truncate">${esc(p.poster_name || 'Player')}</strong>
                                <div class="text-muted" style="font-size: 0.72rem;">${esc(sportName(p.sport))} · ${esc(formatDateLabel(p.scheduled_date))} · ${esc(formatSlotLabel(p.time_slot))}</div>
                              </div>
                            </div>
                            <span class="skill-badge ${esc(p.skill_level || 'intermediate')}">${esc((p.skill_level || 'open').toUpperCase())}</span>
                          </div>
                          <div style="margin-top: 8px;">
                            ${isOwner ? `
                              <a href="#/sport/${esc(p.sport)}" class="btn-pill btn-outline btn-sm btn-block">Your post · manage</a>
                            ` : isPending ? `
                              <button type="button" class="btn-pill btn-sm btn-block btn-requested" disabled>Requested ${icons.check}</button>
                            ` : `
                              <button type="button" class="btn-pill btn-sm btn-block btn-partner-request" data-post-id="${esc(p.id)}" data-sport="${esc(p.sport)}" data-poster-id="${esc(p.user_id)}">
                                <span>Request to play</span>
                                ${icons.chevronRight}
                              </button>
                            `}
                          </div>
                        </div>
                      `;
                    }).join('')}
                  </div>
                ` : activity.myMatches.length === 0 ? `
                  <div class="partner-empty-inline">
                    <p class="text-muted" style="font-size: 0.82rem; margin-bottom: 10px;">No open 1v1 games posted at ${esc(turf.name)} yet.</p>
                    <button type="button" id="btn-partner-empty-post" class="btn-pill btn-outline btn-sm">
                      ${icons.plus}
                      <span>Post a game at ${esc(turf.name)}</span>
                    </button>
                  </div>
                ` : ''}
              </div>
            </div>
          </div>
        </section>
      `;

      // Wire events
      container.querySelector('#btn-partner-book-now')?.addEventListener('click', () => {
        openBooking(turf, selectedSport, () => renderTurfDetailPage(container, turf.id), { initialDate: selectedDate });
      });

      const openPostHere = async () => {
        const { showPostGameModal } = await import('./post-game.js');
        showPostGameModal({
          initialSport: selectedSport,
          initialPlace: `${turf.name}, ${turf.area}`,
          initialDate: selectedDate,
          onComplete: () => renderTurfDetailPage(container, turf.id)
        });
      };
      container.querySelector('#btn-partner-post-game')?.addEventListener('click', openPostHere);
      container.querySelector('#btn-partner-empty-post')?.addEventListener('click', openPostHere);

      container.querySelector('#btn-partner-signin')?.addEventListener('click', () => {
        showLoginSheet({
          pendingActionDesc: `view your bookings at ${turf.name}`,
          onComplete: () => renderTurfDetailPage(container, turf.id)
        });
      });

      container.querySelectorAll('.btn-book-sport-quick').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sp = btn.getAttribute('data-sport');
          openBooking(turf, sp, () => renderTurfDetailPage(container, turf.id), { initialDate: selectedDate });
        });
      });

      container.querySelectorAll('[data-partner-sport]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          selectedSport = btn.getAttribute('data-partner-sport');
          detailStateByTurf.set(turf.id, { date: selectedDate, sport: selectedSport });
          await primeAvailability(turf.id, selectedDate, selectedSport);
          renderPage();
        });
      });

      container.querySelectorAll('[data-partner-date]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          selectedDate = btn.getAttribute('data-partner-date');
          detailStateByTurf.set(turf.id, { date: selectedDate, sport: selectedSport });
          await primeAvailability(turf.id, selectedDate, selectedSport);
          renderPage();
        });
      });

      container.querySelectorAll('[data-partner-slot]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const slot = btn.getAttribute('data-partner-slot');
          openBooking(turf, selectedSport, () => renderTurfDetailPage(container, turf.id), {
            initialDate: selectedDate,
            initialSlot: slot
          });
        });
      });

      container.querySelectorAll('.btn-cancel-partner-booking').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('Cancel this booking?')) return;
          try {
            await cancelBooking(btn.getAttribute('data-id'));
            showToast('Booking cancelled');
            renderTurfDetailPage(container, turf.id);
          } catch (err) {
            showToast(err.message || 'Could not cancel booking.', 'error');
          }
        });
      });

      container.querySelectorAll('.btn-partner-request').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const postId = btn.getAttribute('data-post-id');
          const sport = btn.getAttribute('data-sport');
          const posterId = btn.getAttribute('data-poster-id');
          const me = await getCurrentUser();
          if (!me) {
            showLoginSheet({
              pendingActionDesc: 'request to play this match',
              onComplete: async () => {
                try {
                  await requestMatch(postId, sport);
                  showNotificationToast({ title: 'Match request sent!', body: 'Track it in Matches → Requests.', actionHash: '#/matches?tab=requests' });
                } catch (err) {
                  if (!handleMissingSport(err)) showToast(err.message || 'Could not send request.', 'error');
                }
                renderTurfDetailPage(container, turf.id);
              }
            });
            return;
          }
          btn.disabled = true;
          try {
            await requestMatch(postId, sport, posterId);
            showNotificationToast({ title: 'Match request sent!', body: 'Track it in Matches → Requests.', actionHash: '#/matches?tab=requests' });
            renderTurfDetailPage(container, turf.id);
          } catch (err) {
            btn.disabled = false;
            if (!handleMissingSport(err)) showToast(err.message || 'Could not send request.', 'error');
          }
        });
      });
    };

    renderPage();
  } catch (err) {
    container.innerHTML = renderErrorState({
      message: 'Could not load venue details.',
      onRetryId: 'btn-retry-partner'
    });
    container.querySelector('#btn-retry-partner')?.addEventListener('click', () => renderTurfDetailPage(container, turf.id));
  }
}

async function openBooking(turf, sport, onBooked, prefill = {}) {
  const user = await getCurrentUser();
  if (!user) {
    showLoginSheet({
      pendingActionDesc: `book ${turf.name}`,
      onComplete: () => showBookingSheet({ turf, sport, onBooked, ...prefill })
    });
    return;
  }
  showBookingSheet({ turf, sport, onBooked, ...prefill });
}

function closeSheet() {
  const c = document.getElementById('turf-booking-container');
  if (c) c.innerHTML = '';
}

/**
 * Booking sheet: date → slot → confirm → success
 */
export async function showBookingSheet({ turf, sport, onBooked = null, initialDate = null, initialSlot = null }) {
  await Promise.all([refreshTurfs(), primeBookingUser()]);
  let c = document.getElementById('turf-booking-container');
  if (!c) {
    c = document.createElement('div');
    c.id = 'turf-booking-container';
    document.body.appendChild(c);
  }

  const dates = Array.from({ length: 7 }, (_, i) => localDateStr(new Date(Date.now() + i * 86400000)));
  let selectedDate = initialDate && dates.includes(initialDate) ? initialDate : dates[0];
  let selectedSport = sport || turf.sports[0];
  let selectedSlot = initialSlot || null;

  await primeAvailability(turf.id, selectedDate, selectedSport);
  // If nothing is left today, start on tomorrow
  if (!initialDate && !getAvailability(turf.id, selectedDate, selectedSport).some((s) => s.available)) {
    selectedDate = dates[1];
    await primeAvailability(turf.id, selectedDate, selectedSport);
  }

  function render() {
    const slots = getAvailability(turf.id, selectedDate, selectedSport);
    const sportMeta = getTurfSportMeta(turf, selectedSport);
    if (selectedSlot && !slots.find((s) => s.slot === selectedSlot && s.available)) selectedSlot = null;

    c.innerHTML = `
      <div class="modal-backdrop visible" id="turf-backdrop"></div>
      <div class="modal-dialog visible turf-dialog" role="dialog" aria-modal="true" aria-labelledby="turf-dialog-title">
        <div class="sheet-header">
          <div>
            <span class="label-upper" style="color: var(--accent-pressed);">BOOK A SLOT · ${esc(turf.area.toUpperCase())}</span>
            <h2 id="turf-dialog-title" style="font-size: 1.3rem; margin-top: 2px;">${esc(turf.name)}</h2>
            <p class="text-muted" style="font-size: 0.82rem; margin-top: 2px;">
              ${esc(sportMeta.surface)} · ₹${sportMeta.pricePerHour}/hour · ★ ${turf.rating.toFixed(1)} ·
              <a href="#/turf/${esc(turf.id)}" id="link-booking-venue-details" class="link-btn" style="font-size: 0.8rem;">Venue details</a>
            </p>
          </div>
          <button class="sheet-close-btn" id="btn-close-turf" type="button" aria-label="Close">${icons.close}</button>
        </div>

        ${turf.sports.length > 1 ? `
          <div class="input-group" style="margin-top: 14px;">
            <span class="label-upper">Sport</span>
            <div class="pill-radio-group">
              ${turf.sports.map((s) => `<button type="button" class="pill-radio ${s === selectedSport ? 'active' : ''}" data-sport-pick="${esc(s)}">${esc(sportName(s))}</button>`).join('')}
            </div>
          </div>
        ` : ''}

        <div class="input-group" style="margin-top: 14px;">
          <span class="label-upper">Date</span>
          <div class="date-strip" role="listbox" aria-label="Pick a date">
            ${dates.map((d) => {
              const [y, m, dd] = d.split('-').map(Number);
              const dt = new Date(y, m - 1, dd);
              return `
                <button type="button" class="date-chip ${d === selectedDate ? 'active' : ''}" data-date="${d}" role="option" aria-selected="${d === selectedDate}">
                  <small>${d === dates[0] ? 'Today' : dt.toLocaleDateString([], { weekday: 'short' })}</small>
                  <b>${dd}</b>
                  <small>${dt.toLocaleDateString([], { month: 'short' })}</small>
                </button>`;
            }).join('')}
          </div>
        </div>

        <div class="input-group" style="margin-top: 14px;">
          <div style="display: flex; justify-content: space-between; align-items: baseline;">
            <span class="label-upper">Time (1 hour)</span>
            <span class="text-muted" style="font-size: 0.72rem;">Number = courts left</span>
          </div>
          <div class="slot-grid">
            ${slots.map((s) => `
              <button type="button" class="slot-btn ${s.slot === selectedSlot ? 'active' : ''} ${s.mine ? 'mine' : ''}"
                data-slot="${s.slot}" ${s.available ? '' : 'disabled'}
                aria-label="${esc(s.label)}${s.past ? ', past' : s.left === 0 ? ', full' : `, ${s.left} left`}">
                <span>${esc(s.label)}</span>
                <small>${s.mine ? 'Yours' : s.past ? '—' : s.left === 0 ? 'Full' : `${s.left} left`}</small>
              </button>
            `).join('')}
          </div>
        </div>

        <div class="booking-summary">
          <div>
            <span class="label-upper">Total</span>
            <b>₹${sportMeta.pricePerHour}</b>
            <small class="text-muted">${selectedSlot ? `${esc(sportName(selectedSport))} · ${esc(formatDateLabel(selectedDate))} · ${esc(formatHourSlot(selectedSlot))}` : 'Pick a time slot'}</small>
          </div>
          <button type="button" class="btn-pill btn-accent" id="btn-confirm-booking" ${selectedSlot ? '' : 'disabled'}>
            Confirm booking ${icons.check}
          </button>
        </div>
        <p class="text-muted" style="font-size: 0.72rem; margin-top: 8px; text-align: center;">Pay at the venue · Free cancellation before the slot starts</p>
        <span class="inline-error" id="booking-error" style="display: block; text-align: center;"></span>
      </div>
    `;

    c.querySelector('#turf-backdrop').addEventListener('click', closeSheet);
    c.querySelector('#btn-close-turf').addEventListener('click', closeSheet);
    c.querySelector('#link-booking-venue-details')?.addEventListener('click', closeSheet);
    c.querySelectorAll('[data-sport-pick]').forEach((b) =>
      b.addEventListener('click', async () => {
        selectedSport = b.getAttribute('data-sport-pick');
        await primeAvailability(turf.id, selectedDate, selectedSport);
        render();
      })
    );
    c.querySelectorAll('[data-date]').forEach((b) =>
      b.addEventListener('click', async () => {
        selectedDate = b.getAttribute('data-date');
        selectedSlot = null;
        await primeAvailability(turf.id, selectedDate, selectedSport);
        render();
      })
    );
    c.querySelectorAll('[data-slot]').forEach((b) =>
      b.addEventListener('click', () => {
        selectedSlot = b.getAttribute('data-slot');
        render();
      })
    );
    c.querySelector('#btn-confirm-booking').addEventListener('click', async (e) => {
      const btn = e.currentTarget; // currentTarget is null after the await below
      btn.disabled = true;
      try {
        const booking = await createBooking({ turfId: turf.id, sport: selectedSport, date: selectedDate, slot: selectedSlot });
        if (booking.status === 'pending_payment') {
          // Court is held while the player pays; only the server can confirm it
          btn.textContent = 'Opening payment…';
          const { payForBooking } = await import('../services/payments.js');
          try {
            await payForBooking(booking);
          } catch (payErr) {
            renderPaymentPending(booking, payErr);
            refreshBadges();
            return;
          }
          booking.status = 'confirmed';
        }
        renderSuccess(booking);
        refreshBadges();
        if (typeof onBooked === 'function') onBooked(booking);
      } catch (err) {
        c.querySelector('#booking-error').textContent = err.message || 'Booking failed. Please try again.';
        btn.disabled = false;
      }
    });
  }

  /** Payment not finished: the court stays held until hold_expires_at; the player can retry from here or Profile */
  function renderPaymentPending(b, err) {
    const until = b.hold_expires_at ? new Date(b.hold_expires_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    c.querySelector('.turf-dialog').innerHTML = `
      <div class="booking-success">
        <span class="label-upper" style="color: var(--error);">PAYMENT NOT COMPLETED</span>
        <h2 style="font-size: 1.3rem; margin-top: 4px;">${esc(b.turf_name)}</h2>
        <p class="text-muted" style="margin-top: 4px;">${esc(err?.code === 'PAYMENT_CANCELLED' ? 'You closed the payment window.' : err?.message || 'The payment did not go through.')}</p>
        <p class="text-muted" style="font-size: 0.78rem;">${until ? `We're holding this court for you until ${esc(until)}.` : ''} You can also pay later from Profile → My turf bookings.</p>
        <span class="inline-error" id="pay-retry-error" style="display: block;"></span>
        <div class="btn-row" style="margin-top: 16px;">
          <button type="button" class="btn-pill btn-outline" id="btn-pay-later">Later</button>
          <button type="button" class="btn-pill btn-accent" id="btn-pay-retry">Pay now</button>
        </div>
      </div>`;
    c.querySelector('#btn-pay-later').addEventListener('click', closeSheet);
    c.querySelector('#btn-pay-retry').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const { payForBooking } = await import('../services/payments.js');
        await payForBooking(b);
        b.status = 'confirmed';
        renderSuccess(b);
        refreshBadges();
        if (typeof onBooked === 'function') onBooked(b);
      } catch (e2) {
        c.querySelector('#pay-retry-error').textContent = e2.message || 'Payment failed.';
        btn.disabled = false;
      }
    });
  }

  function renderSuccess(b) {
    c.querySelector('.turf-dialog').innerHTML = `
      <div class="booking-success">
        <div class="booking-success-icon">${icons.check}</div>
        <span class="label-upper" style="color: var(--accent-pressed);">BOOKING CONFIRMED</span>
        <h2 style="font-size: 1.35rem; margin-top: 4px;">${esc(b.turf_name)}</h2>
        <p class="text-muted" style="margin-top: 4px;">${esc(sportName(b.sport))} · ${esc(formatDateLabel(b.date))} · ${esc(formatHourSlot(b.slot))}</p>
        <div class="booking-code-big" aria-label="Booking code">${esc(b.code)}</div>
        <p class="text-muted" style="font-size: 0.78rem;">Show this code at the front desk · ${b.payment === 'online' ? `Paid ₹${b.price} online` : `Pay ₹${b.price} at the venue`}</p>
        <div class="btn-row" style="margin-top: 16px;">
          <button type="button" class="btn-pill btn-outline" id="btn-booking-post">Find an opponent</button>
          <button type="button" class="btn-pill" id="btn-booking-done">Done</button>
        </div>
      </div>
    `;
    c.querySelector('#btn-booking-done').addEventListener('click', closeSheet);
    c.querySelector('#btn-booking-post').addEventListener('click', async () => {
      closeSheet();
      const { showPostGameModal } = await import('./post-game.js');
      const slotHour = Number(b.slot.slice(0, 2));
      showPostGameModal({
        initialSport: b.sport,
        initialPlace: `${b.turf_name}, ${b.turf_area}`,
        initialDate: b.date,
        initialHour: slotHour
      });
    });
  }

  render();
}

/**
 * Profile page: "My turf bookings"
 */
export async function renderMyBookings(mount) {
  if (!mount) return;
  const { upcoming, past } = await getMyBookings().catch(() => ({ upcoming: [], past: [] }));
  const row = (b, canCancel) => `
    <div class="booking-row ${b.status === 'cancelled' ? 'cancelled' : ''}">
      <div style="min-width: 0;">
        <a href="#/turf/${esc(b.turf_id)}" class="turf-name-link"><strong>${esc(b.turf_name)}</strong></a>
        <div class="text-muted" style="font-size: 0.74rem;">${esc(sportName(b.sport))} · ${esc(formatDateLabel(b.date))} · ${esc(formatHourSlot(b.slot))} · ${b.payment === 'online' ? `₹${b.price} online` : `Pay ₹${b.price} at venue`}</div>
      </div>
      <div style="display: flex; align-items: center; gap: 8px; flex-shrink: 0;">
        <span class="booking-code">${bookingStatusBadge(b)}</span>
        ${canCancel && b.status === 'pending_payment' ? `<button type="button" class="link-btn btn-pay-booking" data-id="${esc(b.id)}">Pay now</button>` : ''}
        ${canCancel && ['confirmed', 'pending_payment'].includes(b.status) ? `<button type="button" class="link-btn btn-cancel-booking" data-id="${esc(b.id)}">Cancel</button>` : ''}
      </div>
    </div>
  `;
  mount.innerHTML = `
    <div style="display: flex; align-items: center; justify-content: space-between; margin: var(--space-lg) 0 var(--space-xs);">
      <span class="label-upper">MY TURF BOOKINGS</span>
      <a href="#/turfs" class="link-btn" style="font-size: 0.78rem;">Book a court</a>
    </div>
    <div class="card" style="padding: 12px; display: flex; flex-direction: column; gap: 8px;">
      ${upcoming.length === 0 && past.length === 0 ? `
        <div style="text-align: center; padding: 12px; color: var(--muted); font-size: 0.85rem;">No bookings yet. Book a court from Partner Venues.</div>
      ` : ''}
      ${upcoming.map((b) => row(b, true)).join('')}
      ${past.slice(0, 5).map((b) => row(b, false)).join('')}
    </div>
  `;
  mount.querySelectorAll('.btn-pay-booking').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const b = upcoming.find((x) => x.id === btn.getAttribute('data-id'));
      btn.disabled = true;
      try {
        const { payForBooking } = await import('../services/payments.js');
        await payForBooking(b);
        showToast('Payment received. Booking confirmed!');
      } catch (err) {
        if (err.code !== 'PAYMENT_CANCELLED') showToast(err.message || 'Payment failed.', 'error');
      }
      renderMyBookings(mount);
    });
  });
  mount.querySelectorAll('.btn-cancel-booking').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Cancel this booking?')) return;
      try {
        await cancelBooking(btn.getAttribute('data-id'));
        showToast('Booking cancelled');
      } catch (err) {
        showToast(err.message || 'Could not cancel booking.', 'error');
      }
      renderMyBookings(mount);
    });
  });
}
