/**
 * APEX Turf Booking UI
 *
 * - renderTurfSection(): compact Home preview (small boxes, limited) + "See all"
 * - renderTurfsPage(): dedicated #/turfs page with sport + area filters
 * - showBookingSheet(): pick date (next 7 days) → hourly slot → confirm
 * - renderMyBookings(): list for the Profile page (with cancel)
 */

import { icons } from '../icons.js';
import { esc, localDateStr, formatDateLabel } from '../components.js';
import { getAllSports, getSportById } from '../sports.js';
import { getCurrentUser } from '../auth.js';
import { showLoginSheet } from '../auth/login-sheet.js';
import { showToast } from '../services/notifications.js';
import {
  getTurfs,
  getTurfById,
  getTurfAreas,
  getAvailability,
  primeBookingUser,
  primeTurfs,
  primeAvailability,
  createBooking,
  getMyBookings,
  cancelBooking,
  formatHourSlot
} from '../services/turfs.js';
import { refreshBadges } from './notifications-panel.js';

let activeFilter = 'all';

function sportName(id) {
  return getSportById(id)?.name || id;
}

function renderTurfCard(turf) {
  return `
    <article class="turf-card" data-turf-id="${esc(turf.id)}">
      <div class="turf-card-top">
        <div class="turf-sport-icons" aria-hidden="true">
          ${turf.sports.map((s) => `<span class="turf-sport-icon">${getSportById(s)?.icon || ''}</span>`).join('')}
        </div>
        <span class="turf-rating" aria-label="Rated ${turf.rating} out of 5">★ ${turf.rating.toFixed(1)}</span>
      </div>
      <h3 class="turf-name">${esc(turf.name)}</h3>
      <div class="turf-area">${icons.pin}<span>${esc(turf.area)} · ${esc(turf.surface)}</span></div>
      <div class="turf-tags">
        ${turf.sports.map((s) => `<span class="turf-tag sport">${esc(sportName(s))}</span>`).join('')}
        ${turf.amenities.slice(0, 3).map((a) => `<span class="turf-tag">${esc(a)}</span>`).join('')}
      </div>
      <div class="turf-card-footer">
        <div class="turf-price"><b>₹${turf.pricePerHour}</b><span>/ hour · ${turf.courts} ${turf.courts === 1 ? 'court' : 'courts'}</span></div>
        <button type="button" class="btn-pill btn-sm btn-book-turf" data-turf-id="${esc(turf.id)}">
          <span>Book slot</span>${icons.chevronRight}
        </button>
      </div>
    </article>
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
  await primeTurfs();
  const all = getTurfs();
  // Best-rated first for the preview
  const preview = [...all].sort((a, b) => b.rating - a.rating).slice(0, previewLimit());
  const { upcoming } = await getMyBookings().catch(() => ({ upcoming: [] }));

  mount.innerHTML = `
    <div class="turf-preview-header">
      <div>
        <span class="label-upper">Book a court</span>
        <h2>Turf &amp; Court Booking</h2>
      </div>
      <a href="#/turfs" class="see-all-link" id="btn-turfs-see-all">See all ${all.length} ${icons.chevronRight}</a>
    </div>
    <p class="text-muted turf-sub">Found your opponent? Lock in a court near you, pay at the venue.</p>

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

/**
 * Dedicated page (#/turfs): every venue with sport + area filters
 */
export async function renderTurfsPage(container) {
  const sports = getAllSports();
  await primeTurfs();
  const areas = getTurfAreas();
  const turfs = getTurfs({ sport: activeFilter, area: pageArea });
  const { upcoming } = await getMyBookings().catch(() => ({ upcoming: [] }));

  container.innerHTML = `
    <section class="turfs-page" id="turfs-page">
      <div class="turfs-page-top">
        <a href="#/" class="btn-pill btn-outline btn-sm" style="padding: 6px 10px;" aria-label="Back to Home">${icons.chevronLeft}</a>
        <div>
          <span class="label-upper">Book a court</span>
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

      <div class="turf-results-count text-muted">${turfs.length} ${turfs.length === 1 ? 'venue' : 'venues'}</div>

      <div class="turf-grid">
        ${turfs.length ? turfs.map(renderTurfCard).join('') : `
          <div class="card" style="text-align: center; padding: 24px;">
            <p class="text-muted">No partner venues match these filters yet. More turfs are joining soon!</p>
          </div>
        `}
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
  container.querySelectorAll('.btn-book-turf').forEach((btn) => {
    btn.addEventListener('click', () => {
      const turf = getTurfById(btn.getAttribute('data-turf-id'));
      const preferred = activeFilter !== 'all' && turf.sports.includes(activeFilter) ? activeFilter : turf.sports[0];
      openBooking(turf, preferred, () => renderTurfsPage(container));
    });
  });
}

async function openBooking(turf, sport, onBooked) {
  const user = await getCurrentUser();
  if (!user) {
    showLoginSheet({
      pendingActionDesc: `book ${turf.name}`,
      onComplete: () => showBookingSheet({ turf, sport, onBooked })
    });
    return;
  }
  showBookingSheet({ turf, sport, onBooked });
}

function closeSheet() {
  const c = document.getElementById('turf-booking-container');
  if (c) c.innerHTML = '';
}

/**
 * Booking sheet: date → slot → confirm → success
 */
export async function showBookingSheet({ turf, sport, onBooked = null }) {
  await primeBookingUser();
  let c = document.getElementById('turf-booking-container');
  if (!c) {
    c = document.createElement('div');
    c.id = 'turf-booking-container';
    document.body.appendChild(c);
  }

  const dates = Array.from({ length: 7 }, (_, i) => localDateStr(new Date(Date.now() + i * 86400000)));
  // Live mode: real court counts for the whole week in one round trip
  try {
    await primeAvailability(turf.id, dates[0], dates[dates.length - 1]);
  } catch (err) {
    showToast(err.message || 'Could not load availability.', 'error');
    return;
  }
  let selectedDate = dates[0];
  let selectedSport = sport || turf.sports[0];
  let selectedSlot = null;

  // If nothing is left today, start on tomorrow
  if (!getAvailability(turf.id, selectedDate).some((s) => s.available)) selectedDate = dates[1];

  function render() {
    const slots = getAvailability(turf.id, selectedDate);
    if (selectedSlot && !slots.find((s) => s.slot === selectedSlot && s.available)) selectedSlot = null;

    c.innerHTML = `
      <div class="modal-backdrop visible" id="turf-backdrop"></div>
      <div class="modal-dialog visible turf-dialog" role="dialog" aria-modal="true" aria-labelledby="turf-dialog-title">
        <div class="sheet-header">
          <div>
            <span class="label-upper" style="color: var(--accent-pressed);">BOOK A SLOT · ${esc(turf.area.toUpperCase())}</span>
            <h2 id="turf-dialog-title" style="font-size: 1.3rem; margin-top: 2px;">${esc(turf.name)}</h2>
            <p class="text-muted" style="font-size: 0.82rem; margin-top: 2px;">${esc(turf.surface)} · ₹${turf.pricePerHour}/hour · ★ ${turf.rating.toFixed(1)}</p>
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
            <b>₹${turf.pricePerHour}</b>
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
    c.querySelectorAll('[data-sport-pick]').forEach((b) =>
      b.addEventListener('click', () => {
        selectedSport = b.getAttribute('data-sport-pick');
        render();
      })
    );
    c.querySelectorAll('[data-date]').forEach((b) =>
      b.addEventListener('click', () => {
        selectedDate = b.getAttribute('data-date');
        selectedSlot = null;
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
        <strong>${esc(b.turf_name)}</strong>
        <div class="text-muted" style="font-size: 0.74rem;">${esc(sportName(b.sport))} · ${esc(formatDateLabel(b.date))} · ${esc(formatHourSlot(b.slot))} · ₹${b.price}</div>
      </div>
      <div style="display: flex; align-items: center; gap: 8px; flex-shrink: 0;">
        <span class="booking-code">${b.status === 'cancelled' ? 'CANCELLED' : b.status === 'pending_payment' ? 'PAYMENT PENDING' : esc(b.code)}</span>
        ${canCancel && b.status === 'pending_payment' ? `<button type="button" class="link-btn btn-pay-booking" data-id="${esc(b.id)}">Pay now</button>` : ''}
        ${canCancel ? `<button type="button" class="link-btn btn-cancel-booking" data-id="${esc(b.id)}">Cancel</button>` : ''}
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
        <div style="text-align: center; padding: 12px; color: var(--muted); font-size: 0.85rem;">No bookings yet. Book a court from the Home page.</div>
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
