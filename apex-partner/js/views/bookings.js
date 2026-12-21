/**
 * APEX Partner Bookings & Desk Check-In View (#/bookings) — Phase 3
 *
 * - Tabs: Today | Upcoming | Past | All
 * - Search by APX booking code or player display name
 * - Filter by sport (from shared sports.js) and optional date
 * - Paginated 20 at a time
 * - Desk actions: Check in (marks Pay-at-Venue collected), Complete, Mark No-Show
 * - Never displays player phone, age, or email (display name + avatar/initials only)
 * - Auto-subscribes to live booking updates & cleans up on route leave
 */

import { icons } from '../../../apex-pwa/js/icons.js';
import {
  esc,
  formatDateLabel,
  renderAvatar,
  renderCheckMark,
  renderEmptyState,
  renderErrorState,
  renderSkeletonList
} from '../../../apex-pwa/js/components.js';
import { getSportById } from '../../../apex-pwa/js/sports.js';
import { showToast } from '../../../apex-pwa/js/services/notifications.js';
import { getCurrentPartnerUser, getPartnerRecord } from '../partner-auth.js';
import { refreshPartnerBadges } from '../app.js';
import {
  fetchPartnerBookings,
  checkInPartnerBooking,
  completePartnerBooking,
  markPartnerBookingNoShow,
  subscribeToPartnerBookings
} from '../services/partner-bookings.js';
import { renderStatusBannerHtml, attachStatusBannerHandlers } from './status-banner.js';

const PAGE_SIZE = 20;

let activeTab = 'today';
let filterSport = 'all';
let filterDate = '';
let searchQuery = '';
let loadedPages = 1;

function statusBadgeHtml(status) {
  if (status === 'checked_in') return `<span class="partner-status-pill checked_in">${renderCheckMark(14)} Checked In · Paid</span>`;
  if (status === 'completed') return `<span class="partner-status-pill completed">${renderCheckMark(14)} Completed</span>`;
  if (status === 'no_show') return `<span class="partner-status-pill no_show">No-show</span>`;
  if (status === 'cancelled') return `<span class="partner-status-pill cancelled">Cancelled</span>`;
  return `<span class="partner-status-pill confirmed">Confirmed</span>`;
}

export async function renderPartnerBookingsView(container) {
  const user = await getCurrentPartnerUser();
  if (!user) {
    window.location.hash = '#/';
    return null;
  }

  container.innerHTML = `<section style="margin-top: var(--space-md);">${renderSkeletonList(3, 'card')}</section>`;
  const record = await getPartnerRecord(true);
  if (!record || record.partner.status === 'draft' || record.partner.completion_percentage < 100) {
    window.location.hash = '#/register';
    return null;
  }

  const t = record.turf || {};
  const sports = record.sports || [];
  let destroyed = false;
  // Only the newest load may draw: an older, slower response must not overwrite a newer one
  let drawSeq = 0;
  // Lives across redraws, so a pending search can be cancelled by any other action
  let searchTimer = null;

  async function loadAndDraw() {
    if (destroyed) return;
    clearTimeout(searchTimer);
    const seq = ++drawSeq;
    let res;
    try {
      res = await fetchPartnerBookings({
        tab: activeTab,
        sport: filterSport,
        date: filterDate,
        search: searchQuery,
        limit: PAGE_SIZE * loadedPages,
        offset: 0
      });
    } catch (err) {
      if (destroyed || seq !== drawSeq) return;
      container.innerHTML = `
        <section style="margin-top: var(--space-md);" id="partner-bookings-page">
          ${renderStatusBannerHtml(record)}
          ${renderErrorState({
            message: err.message || 'Could not load bookings.',
            onRetryId: 'btn-retry-bookings'
          })}
        </section>
      `;
      attachStatusBannerHandlers(container, () => renderPartnerBookingsView(container));
      container.querySelector('#btn-retry-bookings')?.addEventListener('click', loadAndDraw);
      return;
    }

    if (destroyed || seq !== drawSeq) return;
    const rows = res.rows || [];
    const total = Number(res.total || rows.length);

    if (res.error && rows.length === 0) {
      container.innerHTML = `
        <section style="margin-top: var(--space-md);" id="partner-bookings-page">
          ${renderStatusBannerHtml(record)}
          ${renderErrorState({
            message: res.error.message || 'Could not load bookings.',
            onRetryId: 'btn-retry-bookings'
          })}
        </section>
      `;
      attachStatusBannerHandlers(container, () => renderPartnerBookingsView(container));
      container.querySelector('#btn-retry-bookings')?.addEventListener('click', loadAndDraw);
      return;
    }

    container.innerHTML = `
      <section style="margin-top: var(--space-md);" id="partner-bookings-page">
        <div class="section-header" style="margin-top: 0;">
          <div>
            <span class="label-upper">Front Desk</span>
            <h1 style="font-size: 1.35rem;">Bookings &amp; Check-In</h1>
          </div>
          <div style="display: flex; align-items: center; gap: 8px;">
            ${res.stale ? `<span class="stale-notice-pill">Updated earlier</span>` : ''}
            <a href="#/schedule" class="btn-pill btn-outline btn-sm">Court Blocks</a>
          </div>
        </div>

        ${renderStatusBannerHtml(record)}

        <!-- Status Tabs -->
        <div class="filter-chips-row" role="tablist" aria-label="Booking tabs" style="padding: 2px 0 10px;">
          ${[
            ['today', 'Today'],
            ['upcoming', 'Upcoming'],
            ['past', 'Past'],
            ['all', 'All']
          ].map(([key, label]) => `
            <button type="button" role="tab" aria-selected="${activeTab === key}" class="filter-chip ${activeTab === key ? 'active' : ''}" data-booking-tab="${key}">
              ${label}
            </button>
          `).join('')}
        </div>

        <!-- Search + Date Filter -->
        <div class="partner-search-row">
          <input id="bookings-search-input" class="input" type="search" value="${esc(searchQuery)}" placeholder="Search APX code or player name…" aria-label="Search bookings by APX code or player name" />
          <input id="bookings-date-filter" class="input" type="date" value="${esc(filterDate)}" aria-label="Filter by date" />
        </div>

        <!-- Sport Filter Chips -->
        ${sports.length > 1 ? `
          <div class="filter-chips-row" role="tablist" aria-label="Filter bookings by sport" style="padding: 0 0 12px;">
            <button type="button" class="filter-chip ${filterSport === 'all' ? 'active' : ''}" data-booking-sport="all">All sports</button>
            ${sports.map((s) => `
              <button type="button" class="filter-chip ${filterSport === s.sport ? 'active' : ''}" data-booking-sport="${esc(s.sport)}">
                ${esc(getSportById(s.sport)?.name || s.sport)}
              </button>
            `).join('')}
          </div>
        ` : ''}

        <div class="text-muted" style="font-size: 0.78rem; margin-bottom: 10px;">
          Showing ${rows.length} of ${total} ${total === 1 ? 'booking' : 'bookings'}
          ${(searchQuery || filterDate || filterSport !== 'all') ? ` · <button type="button" id="btn-clear-booking-filters" class="link-btn" style="font-size: 0.78rem;">Clear filters</button>` : ''}
        </div>

        ${rows.length === 0 ? renderEmptyState({
          title: record.partner.status === 'approved' ? 'No bookings match this view' : 'Preview mode — awaiting approval',
          message: record.partner.status === 'approved'
            ? 'Bookings with APX codes appear here as soon as APEX players reserve a court.'
            : 'Once your venue is verified, players can reserve slots and you can check them in at your desk.',
          icon: icons.matches
        }) : `
          <div style="display: flex; flex-direction: column; gap: 12px;" id="partner-bookings-list">
            ${rows.map((b) => {
              const sp = getSportById(b.sport);
              return `
                <article class="card partner-booking-card" data-booking-id="${esc(b.id)}" data-booking-code="${esc(b.code)}">
                  <div class="partner-booking-top">
                    <div style="display: flex; align-items: center; gap: 10px; min-width: 0;">
                      ${renderAvatar({ name: b.player_name, photoUrl: b.player_photo, size: 38 })}
                      <div style="min-width: 0;">
                        <strong style="display: block; font-size: 0.96rem;" class="truncate">${esc(b.player_name)}</strong>
                        <span class="text-muted" style="font-size: 0.76rem;">
                          ${esc(sp?.name || b.sport)} · ${esc(formatDateLabel(b.booking_date))} · ${esc(b.slot_label)}
                        </span>
                      </div>
                    </div>
                    <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                      <span class="booking-code">${esc(b.code)}</span>
                      ${statusBadgeHtml(b.status)}
                    </div>
                  </div>

                  <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; padding-top: 8px; border-top: 1px dashed var(--outline-subtle);">
                    <div>
                      <strong style="font-family: var(--font-heading);">₹${b.price}</strong>
                      <span class="text-muted" style="font-size: 0.76rem;"> · ${b.payment_collected ? 'Paid at venue' : 'Collect at venue desk'}</span>
                    </div>

                    <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                      ${b.status === 'confirmed' ? `
                        <button type="button" class="btn-pill btn-accent btn-sm btn-booking-checkin" data-id="${esc(b.id)}">
                          <span>Check in (Paid)</span>${icons.check}
                        </button>
                        <button type="button" class="btn-pill btn-outline btn-sm btn-booking-noshow" data-id="${esc(b.id)}">
                          <span>No-show</span>
                        </button>
                      ` : b.status === 'checked_in' ? `
                        <button type="button" class="btn-pill btn-sm btn-booking-complete" data-id="${esc(b.id)}">
                          <span>Mark Completed</span>${icons.check}
                        </button>
                      ` : ''}
                    </div>
                  </div>
                </article>
              `;
            }).join('')}
          </div>

          ${rows.length < total ? `
            <div style="margin-top: 14px; text-align: center;">
              <button type="button" id="btn-load-more-bookings" class="btn-pill btn-outline btn-sm">
                Load more bookings (${total - rows.length} left)
              </button>
            </div>
          ` : ''}
        `}
      </section>
    `;

    attachStatusBannerHandlers(container, () => renderPartnerBookingsView(container));

    container.querySelectorAll('[data-booking-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.getAttribute('data-booking-tab');
        loadedPages = 1;
        loadAndDraw();
      });
    });

    container.querySelectorAll('[data-booking-sport]').forEach((btn) => {
      btn.addEventListener('click', () => {
        filterSport = btn.getAttribute('data-booking-sport');
        loadedPages = 1;
        loadAndDraw();
      });
    });

    container.querySelector('#bookings-search-input')?.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        loadedPages = 1;
        loadAndDraw();
      }, 200);
    });

    container.querySelector('#bookings-date-filter')?.addEventListener('change', (e) => {
      filterDate = e.target.value;
      loadedPages = 1;
      loadAndDraw();
    });

    container.querySelector('#btn-clear-booking-filters')?.addEventListener('click', () => {
      searchQuery = '';
      filterDate = '';
      filterSport = 'all';
      loadedPages = 1;
      loadAndDraw();
    });

    container.querySelector('#btn-load-more-bookings')?.addEventListener('click', () => {
      loadedPages += 1;
      loadAndDraw();
    });

    container.querySelectorAll('.btn-booking-checkin').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await checkInPartnerBooking(btn.getAttribute('data-id'));
          showToast('Booking checked in & Pay-at-Venue marked collected');
          refreshPartnerBadges();
          loadAndDraw();
        } catch (err) {
          showToast(err.message || 'Check-in failed.', 'error');
          btn.disabled = false;
        }
      });
    });

    container.querySelectorAll('.btn-booking-complete').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await completePartnerBooking(btn.getAttribute('data-id'));
          showToast('Session marked completed');
          refreshPartnerBadges();
          loadAndDraw();
        } catch (err) {
          showToast(err.message || 'Update failed.', 'error');
          btn.disabled = false;
        }
      });
    });

    container.querySelectorAll('.btn-booking-noshow').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await markPartnerBookingNoShow(btn.getAttribute('data-id'));
          showToast('Booking marked no-show and player notified');
          refreshPartnerBadges();
          loadAndDraw();
        } catch (err) {
          showToast(err.message || 'Could not update booking.', 'error');
          btn.disabled = false;
        }
      });
    });
  }

  await loadAndDraw();

  const unsub = subscribeToPartnerBookings(t.id, () => {
    refreshPartnerBadges();
    loadAndDraw();
  });

  return () => {
    destroyed = true;
    clearTimeout(searchTimer);
    unsub();
  };
}
