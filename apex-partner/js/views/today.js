/**
 * APEX Partner Today Dashboard (#/today) — Phase 3 Live Operations
 *
 * - Stat strip: Today's bookings, Checked In, Pay at Desk ₹, Open court hours
 * - Sport filter chips + quick actions to Bookings (#/bookings) & Court Blocks (#/schedule)
 * - Live hour-by-hour slot feed showing incoming bookings (APX code + player name, 1-tap Check-in)
 *   and active court blocks with quick Block / Unblock controls
 * - Realtime subscription cleaned up automatically on route leave
 */

import { icons } from '../../../apex-pwa/js/icons.js';
import {
  esc,
  localDateStr,
  renderSkeletonList,
  renderEmptyState,
  renderErrorState,
  renderCheckMark
} from '../../../apex-pwa/js/components.js';
import { getSportById } from '../../../apex-pwa/js/sports.js';
import { formatHourPoint } from '../../../apex-pwa/js/services/turfs.js';
import { showToast } from '../../../apex-pwa/js/services/notifications.js';
import { getCurrentPartnerUser, getPartnerRecord } from '../partner-auth.js';
import { refreshPartnerBadges } from '../app.js';
import {
  fetchPartnerTodaySummary,
  fetchPartnerInsights,
  checkInPartnerBooking,
  blockPartnerSlots,
  unblockPartnerSlots,
  subscribeToPartnerBookings
} from '../services/partner-bookings.js';
import { formatHourSlot } from '../../../apex-pwa/js/services/turfs.js';
import { renderStatusBannerHtml, attachStatusBannerHandlers } from './status-banner.js';

let selectedSport = null;

function statusBadgeHtml(status) {
  if (status === 'checked_in') return `<span class="partner-status-pill checked_in">${renderCheckMark(14)} Checked In</span>`;
  if (status === 'completed') return `<span class="partner-status-pill completed">${renderCheckMark(14)} Completed</span>`;
  if (status === 'no_show') return `<span class="partner-status-pill no_show">No-show</span>`;
  if (status === 'cancelled') return `<span class="partner-status-pill cancelled">Cancelled</span>`;
  return `<span class="partner-status-pill confirmed">Confirmed</span>`;
}

export async function renderPartnerTodayView(container) {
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

  const sports = record.sports || [];
  if (!selectedSport || !sports.some((s) => s.sport === selectedSport)) {
    selectedSport = sports[0]?.sport || null;
  }

  const t = record.turf || {};
  const isApproved = record.partner.status === 'approved';
  let destroyed = false;

  async function loadAndDraw() {
    if (destroyed) return;
    let summary = null;
    let insights = null;
    try {
      [summary, insights] = await Promise.all([
        fetchPartnerTodaySummary(selectedSport),
        isApproved ? fetchPartnerInsights().catch(() => null) : Promise.resolve(null)
      ]);
    } catch (err) {
      if (destroyed) return;
      container.innerHTML = `
        <section style="margin-top: var(--space-md);" id="partner-today-page">
          ${renderStatusBannerHtml(record)}
          ${renderErrorState({
            message: err.message || 'Could not load today dashboard.',
            onRetryId: 'btn-retry-today'
          })}
        </section>
      `;
      attachStatusBannerHandlers(container, () => renderPartnerTodayView(container));
      container.querySelector('#btn-retry-today')?.addEventListener('click', loadAndDraw);
      return;
    }

    if (destroyed || !summary) return;
    const totalCourts = sports.reduce((sum, s) => sum + (Number(s.courts) || 0), 0);
    const activeHour = new Date().getHours();

    container.innerHTML = `
      <section style="margin-top: var(--space-md);" id="partner-today-page">
        <div class="section-header" style="margin-top: 0;">
          <div>
            <span class="label-upper">Daily Operations · ${esc(summary.today)}</span>
            <h1 style="font-size: 1.35rem;">${esc(t.name || 'Your Venue')} · Today</h1>
          </div>
          ${summary.stale ? `<span class="stale-notice-pill">Updated earlier</span>` : ''}
        </div>

        ${renderStatusBannerHtml(record)}

        <div class="stats-strip" aria-label="Today summary">
          <div class="stat"><b>${summary.todayBookingsCount}</b><span>Today Bookings</span></div>
          <div class="stat"><b>${summary.checkedInCount}</b><span>Checked In</span></div>
          <div class="stat"><b>₹${summary.revenueAtDesk}</b><span>Pay at Desk</span></div>
          <div class="stat accent"><b>${isApproved ? summary.openCourtHours : totalCourts}</b><span>${isApproved ? 'Open Hrs' : 'Courts'}</span></div>
        </div>

        <div class="btn-row" style="margin-top: var(--space-md);">
          <a href="#/bookings" class="btn-pill btn-sm">
            <span>All Bookings &amp; Check-In</span>${icons.chevronRight}
          </a>
          <a href="#/schedule" class="btn-pill btn-outline btn-sm">
            <span>Manage Court Blocks</span>${icons.chevronRight}
          </a>
        </div>

        ${isApproved ? `
          <div style="margin-top: var(--space-lg);">
            <div class="section-header" style="margin: 0 0 8px;">
              <div>
                <span class="label-upper">Hourly Court Feed</span>
                <h2 style="font-size: 1.12rem;">Today (${esc(formatHourPoint(Number(t.open_hour ?? 6)))} – ${esc(formatHourPoint(Number(t.close_hour ?? 22)))})</h2>
              </div>
              <a href="#/schedule" class="link-btn" style="font-size: 0.8rem;">Recurring blocks</a>
            </div>

            ${sports.length > 1 ? `
              <div class="filter-chips-row" role="tablist" aria-label="Filter hourly feed by sport" style="padding: 4px 0 12px;">
                ${sports.map((s) => `
                  <button type="button" class="filter-chip ${selectedSport === s.sport ? 'active' : ''}" data-today-sport="${esc(s.sport)}">
                    ${esc(getSportById(s.sport)?.name || s.sport)}
                  </button>
                `).join('')}
              </div>
            ` : ''}

            ${summary.slots.length === 0 ? renderEmptyState({
              title: 'No opening hours configured',
              message: 'Set your opening and closing hours under Venue Details.',
              actionLabel: 'Edit Venue',
              actionHash: '#/venue',
              icon: icons.clock
            }) : `
              <div class="partner-hour-list" id="partner-today-feed">
                ${summary.slots.map((slot) => {
                  const hasActivity = slot.bookings.length > 0 || slot.blockedCount > 0;
                  const isPastHour = slot.hour < activeHour;
                  return `
                    <div class="partner-hour-row ${hasActivity ? 'has-activity' : ''}" data-today-hour="${slot.hour}">
                      <div class="partner-hour-head">
                        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                          <strong style="font-family: var(--font-heading); font-size: 0.94rem;">${esc(slot.slotLabel)}</strong>
                          ${slot.hour === activeHour ? `<span class="chip" style="padding: 1px 8px; font-size: 0.65rem;">NOW</span>` : ''}
                          <span class="text-muted" style="font-size: 0.78rem;">
                            ${slot.openCourts}/${slot.totalCourts} open · ${slot.bookedCount} booked${slot.blockedCount > 0 ? ` · ${slot.blockedCount} blocked` : ''}
                          </span>
                        </div>
                        <div style="display: flex; align-items: center; gap: 6px;">
                          ${slot.blocks.filter((blk) => !blk.is_recurring).length > 0 ? `
                            <button type="button" class="link-btn btn-today-unblock" data-block-ids="${esc(slot.blocks.filter((blk) => !blk.is_recurring).map((blk) => blk.id).join(','))}" style="font-size: 0.76rem;">
                              Unblock
                            </button>
                          ` : ''}
                          ${slot.openCourts > 0 && !isPastHour ? `
                            <button type="button" class="btn-pill btn-outline btn-sm btn-today-quick-block" data-hour="${slot.hour}" style="padding: 4px 10px; font-size: 0.72rem;">
                              Block 1 court
                            </button>
                          ` : ''}
                        </div>
                      </div>

                      ${slot.blocks.length > 0 ? `
                        <div style="display: flex; flex-wrap: wrap; gap: 6px;">
                          ${slot.blocks.map((blk) => `
                            <span class="partner-block-badge">
                              ${blk.courts_blocked} court${blk.courts_blocked > 1 ? 's' : ''} blocked · ${esc(blk.reason || 'Maintenance')}${blk.is_recurring ? ' (Recurring)' : ''}
                            </span>
                          `).join('')}
                        </div>
                      ` : ''}

                      ${slot.bookings.length > 0 ? `
                        <div style="display: flex; flex-direction: column; gap: 6px;">
                          ${slot.bookings.map((b) => `
                            <div class="booking-row" style="margin: 0;">
                              <div style="min-width: 0;">
                                <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                                  <span class="booking-code">${esc(b.code)}</span>
                                  <strong>${esc(b.player_name)}</strong>
                                </div>
                                <div class="text-muted" style="font-size: 0.74rem;">₹${b.price} · Pay at venue</div>
                              </div>
                              <div style="display: flex; align-items: center; gap: 8px; flex-shrink: 0;">
                                ${statusBadgeHtml(b.status)}
                                ${b.status === 'confirmed' ? `
                                  <button type="button" class="btn-pill btn-accent btn-sm btn-today-checkin" data-booking-id="${esc(b.id)}" style="padding: 5px 11px; font-size: 0.74rem;">
                                    Check in
                                  </button>
                                ` : ''}
                              </div>
                            </div>
                          `).join('')}
                        </div>
                      ` : ''}
                    </div>
                  `;
                }).join('')}
              </div>
            `}
          </div>

          ${insights ? `
            <div class="card partner-preview-card" id="partner-insights-card" style="margin-top: var(--space-lg);">
              <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; margin-bottom: 10px;">
                <div>
                  <span class="label-upper">Performance · Last 8 Weeks</span>
                  <h2 style="font-size: 1.1rem; margin-top: 2px;">Venue Insights</h2>
                </div>
                <span class="text-muted" style="font-size: 0.78rem;">
                  ${insights.totalBookings} bookings · ₹${insights.totalRevenue} desk value${insights.noShowCount > 0 ? ` · ${insights.noShowCount} no-show` : ''}
                </span>
              </div>

              ${(() => {
                const weeks = insights.weekly || [];
                const maxBookings = Math.max(1, ...weeks.map((w) => Number(w.bookings) || 0));
                return `
                  <div class="partner-insights-bars" aria-label="Last 8 weeks bookings chart">
                    ${weeks.map((w) => {
                      const count = Number(w.bookings) || 0;
                      const pct = count === 0 ? 6 : Math.round((count / maxBookings) * 100);
                      const label = String(w.week_start || '').slice(5);
                      return `
                        <div class="insight-bar-col" title="Week of ${esc(w.week_start)}: ${count} bookings (₹${w.revenue})">
                          <span class="insight-bar-count">${count}</span>
                          <div class="insight-bar-track">
                            <div class="insight-bar-fill ${count > 0 ? 'has-data' : ''}" style="height: ${pct}%;"></div>
                          </div>
                          <span class="insight-bar-label">${esc(label)}</span>
                        </div>
                      `;
                    }).join('')}
                  </div>
                `;
              })()}

              <div style="margin-top: 14px; padding-top: 12px; border-top: 1px dashed var(--outline-subtle); display: flex; flex-direction: column; gap: 10px;">
                <div>
                  <span class="label-upper" style="display: block; margin-bottom: 6px;">Busiest Hours</span>
                  ${(insights.busiestHours || []).length ? `
                    <div class="turf-tags">
                      ${insights.busiestHours.map((h) => `
                        <span class="turf-tag sport">${esc(formatHourSlot(`${String(h.slot_hour).padStart(2, '0')}:00`))} · ${h.bookings} booking${h.bookings === 1 ? '' : 's'}</span>
                      `).join('')}
                    </div>
                  ` : `<span class="text-muted" style="font-size: 0.8rem;">Peak hour trends appear once players complete bookings.</span>`}
                </div>

                ${(insights.sportsMix || []).length ? `
                  <div>
                    <span class="label-upper" style="display: block; margin-bottom: 6px;">Bookings by Sport</span>
                    <div class="turf-tags">
                      ${insights.sportsMix.map((sp) => `
                        <span class="turf-tag">${esc(getSportById(sp.sport)?.name || sp.sport)} · ${sp.bookings} (₹${sp.revenue})</span>
                      `).join('')}
                    </div>
                  </div>
                ` : ''}
              </div>
            </div>
          ` : ''}
        ` : `
          <div class="card partner-preview-card" style="margin-top: var(--space-md);">
            <span class="label-upper">Venue Readiness Summary</span>
            <h2 style="font-size: 1.1rem; margin-top: 4px;">${esc(t.name)} (${esc(t.area)})</h2>
            <p class="text-muted" style="font-size: 0.85rem; margin-top: 4px;">
              Hours: ${esc(formatHourPoint(Number(t.open_hour ?? 6)))} – ${esc(formatHourPoint(Number(t.close_hour ?? 22)))} · Payment: Pay at the venue
            </p>
            <div class="turf-tags" style="margin-top: 10px;">
              ${sports.map((s) => `<span class="turf-tag sport">${esc(getSportById(s.sport)?.name || s.sport)} · ${s.courts} courts · ₹${s.price_per_hour}/hr</span>`).join('')}
            </div>
            <div class="btn-row" style="margin-top: 14px;">
              <a href="#/venue" class="btn-pill btn-outline btn-sm">Venue Details ${icons.chevronRight}</a>
              <a href="#/register" class="btn-pill btn-sm">Application ${icons.chevronRight}</a>
            </div>
          </div>
        `}
      </section>
    `;

    attachStatusBannerHandlers(container, () => renderPartnerTodayView(container));

    container.querySelectorAll('[data-today-sport]').forEach((chip) => {
      chip.addEventListener('click', () => {
        selectedSport = chip.getAttribute('data-today-sport');
        loadAndDraw();
      });
    });

    container.querySelectorAll('.btn-today-checkin').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await checkInPartnerBooking(btn.getAttribute('data-booking-id'));
          showToast('Player checked in & payment marked received');
          refreshPartnerBadges();
          loadAndDraw();
        } catch (err) {
          showToast(err.message || 'Check-in failed.', 'error');
          btn.disabled = false;
        }
      });
    });

    container.querySelectorAll('.btn-today-quick-block').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const hr = Number(btn.getAttribute('data-hour'));
          await blockPartnerSlots({
            sport: selectedSport,
            dates: [localDateStr()],
            hours: [hr],
            courtsBlocked: 1,
            reason: 'Blocked at venue'
          });
          showToast('1 court blocked for this hour');
          loadAndDraw();
        } catch (err) {
          showToast(err.message || 'Could not block court.', 'error');
          btn.disabled = false;
        }
      });
    });

    container.querySelectorAll('.btn-today-unblock').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const ids = (btn.getAttribute('data-block-ids') || '').split(',').filter(Boolean);
          await unblockPartnerSlots(ids);
          showToast('Court block removed');
          loadAndDraw();
        } catch (err) {
          showToast(err.message || 'Could not remove block.', 'error');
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
    unsub();
  };
}
