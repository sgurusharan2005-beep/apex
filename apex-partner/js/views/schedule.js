/**
 * APEX Partner Schedule & Court Blocking View (#/schedule) — Phase 3
 *
 * - 7-day date strip + Sport filter chips
 * - Hourly court availability grid showing Booked, Blocked & Open courts per hour
 * - Single-hour quick Block / Unblock OR multi-hour / recurring weekly blocks
 *   (e.g., "Every Tue & Thu 5–7 PM" coaching / maintenance)
 * - Syncs immediately with Player App's live slot availability
 */

import { icons } from '../../../apex-pwa/js/icons.js';
import {
  esc,
  localDateStr,
  renderSkeletonList,
  renderErrorState
} from '../../../apex-pwa/js/components.js';
import { getSportById } from '../../../apex-pwa/js/sports.js';
import { formatHourPoint } from '../../../apex-pwa/js/services/turfs.js';
import { showToast } from '../../../apex-pwa/js/services/notifications.js';
import { getCurrentPartnerUser, getPartnerRecord } from '../partner-auth.js';
import {
  fetchPartnerSchedule,
  blockPartnerSlots,
  unblockPartnerSlots,
  subscribeToPartnerBookings
} from '../services/partner-bookings.js';
import { renderStatusBannerHtml, attachStatusBannerHandlers } from './status-banner.js';

const DOW_LABELS = [
  [0, 'Sun'],
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat']
];

const REASONS = ['Maintenance', 'Coaching', 'Private Event', 'Tournament', 'Other'];

let selectedDate = null;
let selectedSport = null;

export async function renderPartnerScheduleView(container) {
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

  const dates = Array.from({ length: 7 }, (_, i) => localDateStr(new Date(Date.now() + i * 86400000)));
  if (!selectedDate || !dates.includes(selectedDate)) selectedDate = dates[0];

  const sports = record.sports || [];
  if (!selectedSport || !sports.some((s) => s.sport === selectedSport)) {
    selectedSport = sports[0]?.sport || null;
  }

  const t = record.turf || {};
  const isApproved = record.partner.status === 'approved';
  const openHr = Number(t.open_hour ?? 6);
  const closeHr = Number(t.close_hour ?? 22);
  let destroyed = false;

  // Block builder state
  let blockMode = 'single'; // 'single' | 'recurring'
  let startHour = openHr;
  let endHour = Math.min(closeHr, openHr + 1);
  let courtsToBlock = 1;
  let blockReason = 'Maintenance';
  let recurringDows = new Set([2, 4]); // Tue & Thu default
  let recurringEndDate = '';

  function buildHourSelect(selected, minH, maxH) {
    const opts = [];
    for (let h = minH; h <= maxH; h++) {
      const label = h === 24 ? '12:00 AM' : formatHourPoint(h);
      opts.push(`<option value="${h}" ${Number(selected) === h ? 'selected' : ''}>${esc(label)}</option>`);
    }
    return opts.join('');
  }

  async function loadAndDraw() {
    if (destroyed) return;
    let schedule;
    try {
      schedule = await fetchPartnerSchedule({ date: selectedDate, sport: selectedSport });
    } catch (err) {
      if (destroyed) return;
      container.innerHTML = `
        <section style="margin-top: var(--space-md);" id="partner-schedule-page">
          ${renderStatusBannerHtml(record)}
          ${renderErrorState({
            message: err.message || 'Could not load court schedule.',
            onRetryId: 'btn-retry-schedule'
          })}
        </section>
      `;
      attachStatusBannerHandlers(container, () => renderPartnerScheduleView(container));
      container.querySelector('#btn-retry-schedule')?.addEventListener('click', loadAndDraw);
      return;
    }

    if (destroyed) return;
    const recurringBlocks = (schedule.blocks || []).filter((b) => b.is_recurring);
    if (courtsToBlock > schedule.totalCourts) courtsToBlock = schedule.totalCourts;

    container.innerHTML = `
      <section style="margin-top: var(--space-md);" id="partner-schedule-page">
        <div class="section-header" style="margin-top: 0;">
          <div>
            <span class="label-upper">Court Availability</span>
            <h1 style="font-size: 1.35rem;">Schedule &amp; Blocks</h1>
          </div>
          <div style="display: flex; align-items: center; gap: 8px;">
            ${schedule.stale ? `<span class="stale-notice-pill">Updated earlier</span>` : ''}
            <a href="#/today" class="btn-pill btn-outline btn-sm">Today</a>
          </div>
        </div>

        ${renderStatusBannerHtml(record)}

        ${sports.length > 1 ? `
          <div class="filter-chips-row" role="tablist" aria-label="Select sport schedule" style="padding: 2px 0 10px;">
            ${sports.map((s) => `
              <button type="button" class="filter-chip ${selectedSport === s.sport ? 'active' : ''}" data-sched-sport="${esc(s.sport)}">
                ${esc(getSportById(s.sport)?.name || s.sport)} (${s.courts})
              </button>
            `).join('')}
          </div>
        ` : ''}

        <!-- 7-Day Date Strip -->
        <div class="date-strip" role="listbox" aria-label="Pick schedule date" style="margin-bottom: var(--space-md);">
          ${dates.map((d) => {
            const [y, m, dd] = d.split('-').map(Number);
            const dt = new Date(y, m - 1, dd);
            return `
              <button type="button" class="date-chip ${d === selectedDate ? 'active' : ''}" data-sched-date="${d}" role="option" aria-selected="${d === selectedDate}">
                <small>${d === dates[0] ? 'Today' : dt.toLocaleDateString([], { weekday: 'short' })}</small>
                <b>${dd}</b>
                <small>${dt.toLocaleDateString([], { month: 'short' })}</small>
              </button>
            `;
          }).join('')}
        </div>

        <!-- Add Single or Recurring Block Form -->
        <form class="card partner-preview-card" id="partner-block-form" style="margin-top: 0; margin-bottom: var(--space-md); display: flex; flex-direction: column; gap: 12px;">
          <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;">
            <div>
              <span class="label-upper">Hold Courts Offline</span>
              <h2 style="font-size: 1.05rem;">Block Courts or Recurring Hours</h2>
            </div>
            <div class="pill-radio-group">
              <button type="button" class="pill-radio ${blockMode === 'single' ? 'active' : ''}" data-block-mode="single">This Date</button>
              <button type="button" class="pill-radio ${blockMode === 'recurring' ? 'active' : ''}" data-block-mode="recurring">Weekly Recurring</button>
            </div>
          </div>

          ${blockMode === 'recurring' ? `
            <div class="input-group">
              <span class="input-label">REPEAT ON WEEKDAYS</span>
              <div class="dow-chips" role="group" aria-label="Recurring weekdays">
                ${DOW_LABELS.map(([dow, lbl]) => `
                  <button type="button" class="filter-chip ${recurringDows.has(dow) ? 'active' : ''}" data-dow="${dow}">${lbl}</button>
                `).join('')}
              </div>
            </div>
            <div class="input-group">
              <label class="input-label" for="blk-end-date">END DATE (OPTIONAL)</label>
              <input id="blk-end-date" class="input" type="date" min="${esc(dates[0])}" value="${esc(recurringEndDate)}" />
            </div>
          ` : ''}

          <div class="partner-form-grid two-col">
            <div class="input-group">
              <label class="input-label" for="blk-start-hour">FROM</label>
              <select id="blk-start-hour" class="select">${buildHourSelect(startHour, openHr, closeHr - 1)}</select>
            </div>
            <div class="input-group">
              <label class="input-label" for="blk-end-hour">TO</label>
              <select id="blk-end-hour" class="select">${buildHourSelect(endHour, openHr + 1, closeHr)}</select>
            </div>
          </div>

          <div class="partner-form-grid two-col">
            <div class="input-group">
              <label class="input-label" for="blk-courts">COURTS TO BLOCK (MAX ${schedule.totalCourts})</label>
              <input id="blk-courts" class="input" type="number" min="1" max="${schedule.totalCourts}" value="${courtsToBlock}" />
            </div>
            <div class="input-group">
              <label class="input-label" for="blk-reason">REASON</label>
              <select id="blk-reason" class="select">
                ${REASONS.map((r) => `<option value="${esc(r)}" ${blockReason === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}
              </select>
            </div>
          </div>

          <span class="inline-error" id="sched-block-error"></span>

          <button type="submit" id="btn-apply-block" class="btn-pill btn-block" ${isApproved ? '' : 'disabled'}>
            <span>${isApproved ? 'Apply Court Block' : 'Approval required to block slots'}</span>
          </button>
        </form>

        <!-- Active Recurring Blocks -->
        ${recurringBlocks.length > 0 ? `
          <div class="card" style="margin-bottom: var(--space-md); padding: 12px 14px;">
            <span class="label-upper" style="display: block; margin-bottom: 8px;">Active Recurring Blocks (${esc(getSportById(selectedSport)?.name || selectedSport)})</span>
            <div style="display: flex; flex-direction: column; gap: 6px;">
              ${recurringBlocks.map((b) => {
                const dowName = DOW_LABELS.find(([d]) => d === Number(b.recurrence_dow))?.[1] || 'Weekly';
                const hrText = formatHourPoint(Number(b.slot_hour));
                return `
                  <div class="booking-row" style="margin: 0;">
                    <div style="min-width: 0;">
                      <strong>Every ${esc(dowName)} · ${esc(hrText)}</strong>
                      <div class="text-muted" style="font-size: 0.74rem;">
                        ${b.courts_blocked} court${b.courts_blocked > 1 ? 's' : ''} · ${esc(b.reason || 'Maintenance')}${b.recurrence_end_date ? ` · Until ${esc(b.recurrence_end_date)}` : ''}
                      </div>
                    </div>
                    <button type="button" class="link-btn btn-unblock-one" data-block-id="${esc(b.id)}">Remove</button>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        ` : ''}

        <!-- Hourly Schedule Grid -->
        <div class="section-header" style="margin: 0 0 8px;">
          <div>
            <span class="label-upper">Hourly Breakdown</span>
            <h2 style="font-size: 1.12rem;">${esc(getSportById(selectedSport)?.name || selectedSport)} · ${esc(selectedDate)}</h2>
          </div>
        </div>
        <div class="partner-hour-list" id="partner-schedule-grid">
          ${schedule.slots.map((slot) => `
            <div class="partner-hour-row ${slot.bookedCount > 0 || slot.blockedCount > 0 ? 'has-activity' : ''}" data-sched-hour="${slot.hour}">
              <div class="partner-hour-head">
                <div>
                  <strong style="font-family: var(--font-heading); font-size: 0.94rem;">${esc(slot.slotLabel)}</strong>
                  <div class="text-muted" style="font-size: 0.76rem;">
                    ${slot.openCourts} open of ${slot.totalCourts} · ${slot.bookedCount} booked · ${slot.blockedCount} blocked
                  </div>
                </div>
                <div style="display: flex; align-items: center; gap: 8px;">
                  ${slot.blocks.filter((b) => !b.is_recurring).length > 0 ? `
                    <button type="button" class="link-btn btn-unblock-hour" data-block-ids="${esc(slot.blocks.filter((b) => !b.is_recurring).map((b) => b.id).join(','))}" style="font-size: 0.78rem;">
                      Unblock
                    </button>
                  ` : ''}
                  ${isApproved && slot.openCourts > 0 ? `
                    <button type="button" class="btn-pill btn-outline btn-sm btn-sched-quick-block" data-hour="${slot.hour}" style="padding: 4px 10px; font-size: 0.72rem;">
                      Block 1 court
                    </button>
                  ` : ''}
                </div>
              </div>
              ${slot.blocks.length > 0 ? `
                <div style="display: flex; flex-wrap: wrap; gap: 6px;">
                  ${slot.blocks.map((blk) => `
                    <span class="partner-block-badge">
                      ${blk.courts_blocked} blocked · ${esc(blk.reason || 'Maintenance')}${blk.is_recurring ? ' (Recurring)' : ''}
                    </span>
                  `).join('')}
                </div>
              ` : ''}
            </div>
          `).join('')}
        </div>
      </section>
    `;

    attachStatusBannerHandlers(container, () => renderPartnerScheduleView(container));

    container.querySelectorAll('[data-sched-sport]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedSport = btn.getAttribute('data-sched-sport');
        loadAndDraw();
      });
    });

    container.querySelectorAll('[data-sched-date]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedDate = btn.getAttribute('data-sched-date');
        loadAndDraw();
      });
    });

    container.querySelectorAll('[data-block-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        blockMode = btn.getAttribute('data-block-mode');
        loadAndDraw();
      });
    });

    container.querySelectorAll('[data-dow]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dow = Number(btn.getAttribute('data-dow'));
        if (recurringDows.has(dow)) recurringDows.delete(dow);
        else recurringDows.add(dow);
        loadAndDraw();
      });
    });

    container.querySelector('#blk-start-hour')?.addEventListener('change', (e) => {
      startHour = Number(e.target.value);
      if (endHour <= startHour) endHour = startHour + 1;
    });
    container.querySelector('#blk-end-hour')?.addEventListener('change', (e) => {
      endHour = Number(e.target.value);
    });
    container.querySelector('#blk-courts')?.addEventListener('change', (e) => {
      courtsToBlock = Number(e.target.value) || 1;
    });
    container.querySelector('#blk-reason')?.addEventListener('change', (e) => {
      blockReason = e.target.value;
    });
    container.querySelector('#blk-end-date')?.addEventListener('change', (e) => {
      recurringEndDate = e.target.value;
    });

    container.querySelector('#partner-block-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = container.querySelector('#sched-block-error');
      const btn = container.querySelector('#btn-apply-block');
      if (errEl) errEl.textContent = '';

      startHour = Number(container.querySelector('#blk-start-hour')?.value ?? startHour);
      endHour = Number(container.querySelector('#blk-end-hour')?.value ?? endHour);
      courtsToBlock = Number(container.querySelector('#blk-courts')?.value ?? 1);
      blockReason = container.querySelector('#blk-reason')?.value || 'Maintenance';
      recurringEndDate = container.querySelector('#blk-end-date')?.value || '';

      if (endHour <= startHour) {
        if (errEl) errEl.textContent = 'End time must be after start time.';
        return;
      }

      const hours = [];
      for (let h = startHour; h < endHour; h++) hours.push(h);

      if (btn) btn.disabled = true;
      try {
        await blockPartnerSlots({
          sport: selectedSport,
          dates: [selectedDate],
          hours,
          courtsBlocked: courtsToBlock,
          reason: blockReason,
          isRecurring: blockMode === 'recurring',
          recurrenceDows: Array.from(recurringDows),
          recurrenceEndDate: recurringEndDate || null
        });
        showToast(blockMode === 'recurring' ? 'Recurring court block saved!' : 'Courts blocked successfully!');
        loadAndDraw();
      } catch (err) {
        if (errEl) errEl.textContent = err.message || 'Could not apply court block.';
        if (btn) btn.disabled = false;
      }
    });

    container.querySelectorAll('.btn-sched-quick-block').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await blockPartnerSlots({
            sport: selectedSport,
            dates: [selectedDate],
            hours: [Number(btn.getAttribute('data-hour'))],
            courtsBlocked: 1,
            reason: 'Maintenance'
          });
          showToast('1 court blocked');
          loadAndDraw();
        } catch (err) {
          showToast(err.message || 'Could not block court.', 'error');
          btn.disabled = false;
        }
      });
    });

    container.querySelectorAll('.btn-unblock-hour, .btn-unblock-one').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const single = btn.getAttribute('data-block-id');
          const multi = (btn.getAttribute('data-block-ids') || '').split(',').filter(Boolean);
          await unblockPartnerSlots(single ? [single] : multi);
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

  const unsub = subscribeToPartnerBookings(t.id, () => loadAndDraw());

  return () => {
    destroyed = true;
    unsub();
  };
}
