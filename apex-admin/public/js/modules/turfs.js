/**
 * Turfs & courts. Routes: #/turfs/<venues|bookings|utilisation>
 */

import { snapshot, can, mutate, playerName, api } from '../core/store.js';
import { esc, fmtNum, fmtMoney, fmtDate, timeAgo, localDateStr } from '../core/format.js';
import { pageHeader, createTable, badge, tabs, confirmAction, toast, kpi, notice, modal } from '../ui/components.js';
import { SPORTS, sportName, sportOptions } from '../core/domain.js';
import { columns as colChart, hbars, bindTooltips } from '../ui/charts.js';

const TABS = [
  { id: 'venues', label: 'Venues' },
  { id: 'bookings', label: 'Bookings' },
  { id: 'utilisation', label: 'Utilisation' }
];

const hourLabel = (h) => `${String(h).padStart(2, '0')}:00`;

export async function render(el, ctx) {
  const tab = ctx.params[0] || 'venues';
  const snap = await snapshot();
  const today = localDateStr();
  const confirmed = snap.bookings.filter((b) => b.status === 'confirmed');
  const upcoming = confirmed.filter((b) => b.booking_date >= today);

  el.innerHTML = `
    ${pageHeader('Turfs & bookings', `${snap.turfs.length} venues`,
      can('turfs.write') && snap.capabilities?.turfWrite ? '<button class="btn btn-primary btn-sm" data-new-venue>Add venue</button>' : '')}
    ${snap.capabilities?.turfReason ? notice(esc(snap.capabilities.turfReason), 'info') : ''}
    ${api().mode === 'supabase' ? notice('The player app still books against its built-in catalogue in this browser. Bookings appear here once turf booking is wired to <code>rpc_book_turf</code>.', 'warn') : ''}
    <section class="kpis">
      ${kpi({ label: 'Active venues', value: fmtNum(snap.turfs.filter((t) => t.is_active).length) })}
      ${kpi({ label: 'Upcoming bookings', value: fmtNum(upcoming.length) })}
      ${kpi({ label: 'Booked value', value: fmtMoney(confirmed.reduce((s, b) => s + (Number(b.price) || 0), 0)), hint: 'Pay at venue · not collected by APEX' })}
      ${kpi({ label: 'Cancelled', value: fmtNum(snap.bookings.length - confirmed.length) })}
    </section>
    ${tabs('turfs', TABS.map((t) => ({ ...t, count: { venues: snap.turfs.length, bookings: snap.bookings.length }[t.id] })), tab)}
    <section class="card" id="t-body"></section>`;

  el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => (location.hash = `#/turfs/${b.dataset.tab}`)));
  el.querySelector('[data-new-venue]')?.addEventListener('click', () => editVenue(null, ctx));
  const body = el.querySelector('#t-body');

  if (tab === 'venues') venues(body, snap, ctx);
  else if (tab === 'bookings') bookings(body, snap, ctx);
  else utilisation(body, snap);
}

function venues(host, snap, ctx) {
  const editable = can('turfs.write') && snap.capabilities?.turfWrite;
  createTable(host, {
    id: 'venues',
    rows: snap.turfs.map((t) => ({ ...t, _bookings: snap.bookings.filter((b) => b.turf_id === t.id && b.status === 'confirmed').length })),
    exportName: 'apex-venues',
    searchKeys: ['name', 'area'],
    filters: [{ key: 'sport', label: 'Sport', options: sportOptions(), match: (t, v) => (t.sports || []).includes(v) }],
    columns: [
      { key: 'name', label: 'Venue', render: (t) => `<b>${esc(t.name)}</b><br><small class="muted mono">${esc(t.id)}</small>` },
      { key: 'area', label: 'Area' },
      { key: 'sports', label: 'Sports', csv: (t) => (t.sports || []).join(' '), render: (t) => (t.sports || []).map((s) => `<span class="chip">${esc(sportName(s))}</span>`).join('') },
      { key: 'courts', label: 'Courts', cls: 'num' },
      { key: 'price_per_hour', label: '₹ / hour', cls: 'num', render: (t) => fmtMoney(t.price_per_hour) },
      { key: 'hours', label: 'Hours', sort: (t) => t.open_hour, render: (t) => `${hourLabel(t.open_hour)}–${hourLabel(t.close_hour)}` },
      { key: '_bookings', label: 'Bookings', cls: 'num' },
      { key: 'is_active', label: 'Status', render: (t) => badge(t.is_active ? 'active' : 'cancelled', t.is_active ? 'Active' : 'Inactive') },
      ...(editable ? [{ key: 'act', label: '', nosort: true, noexport: true, render: (t) => `<button class="btn btn-sm btn-ghost" data-edit="${esc(t.id)}">Edit</button>` }] : [])
    ],
    emptyTitle: 'No venues yet',
    emptyHint: 'Add your first partner venue.'
  });
  host.addEventListener('click', (e) => {
    const b = e.target.closest('[data-edit]');
    if (b) editVenue(snap.turfs.find((t) => t.id === b.dataset.edit), ctx);
  });
}

async function editVenue(t, ctx) {
  const v = t || { id: '', name: '', area: '', sports: [], price_per_hour: 300, courts: 2, surface: '', amenities: [], open_hour: 6, close_hour: 22, is_active: true };
  const ok = await modal({
    title: t ? `Edit ${t.name}` : 'Add venue',
    wide: true,
    submitLabel: t ? 'Save changes' : 'Create venue',
    body: `
      <div class="form-row">
        <label class="field"><span>Venue ID</span><input name="id" value="${esc(v.id)}" ${t ? 'readonly' : ''} pattern="[a-z0-9-]{3,60}" placeholder="turf-adyar-smash" required></label>
        <label class="field"><span>Name</span><input name="name" value="${esc(v.name)}" maxlength="80" required></label>
        <label class="field"><span>Area</span><input name="area" value="${esc(v.area)}" maxlength="60" required></label>
      </div>
      <fieldset class="check-grid"><legend>Sports offered</legend>${SPORTS.map((s) => `<label><input type="checkbox" name="sports" value="${s.id}" ${v.sports.includes(s.id) ? 'checked' : ''}> ${esc(s.name)}</label>`).join('')}</fieldset>
      <div class="form-row">
        <label class="field"><span>Price per hour (₹)</span><input name="price" type="number" min="1" max="100000" value="${esc(v.price_per_hour)}" required></label>
        <label class="field"><span>Courts</span><input name="courts" type="number" min="1" max="100" value="${esc(v.courts)}" required></label>
        <label class="field"><span>Opens (hour)</span><input name="open" type="number" min="0" max="23" value="${esc(v.open_hour)}" required></label>
        <label class="field"><span>Closes (hour)</span><input name="close" type="number" min="1" max="24" value="${esc(v.close_hour)}" required></label>
      </div>
      <label class="field"><span>Surface</span><input name="surface" value="${esc(v.surface || '')}" maxlength="120"></label>
      <label class="field"><span>Amenities (comma separated)</span><input name="amenities" value="${esc((v.amenities || []).join(', '))}" maxlength="300"></label>
      <label class="check"><input type="checkbox" name="active" ${v.is_active ? 'checked' : ''}> Active (bookable)</label>
      <label class="field"><span>Reason for change (audit log)</span><input name="reason" required minlength="5"></label>`,
    onSubmit: (f) => {
      const sports = [...f.querySelectorAll('[name=sports]:checked')].map((c) => c.value);
      const num = (x) => Number(f[x].value);
      if (!/^[a-z0-9-]{3,60}$/.test(f.id.value)) throw new Error('Venue ID: 3–60 characters, lowercase letters, digits and dashes.');
      if (!f.name.value.trim() || !f.area.value.trim()) throw new Error('Name and area are required.');
      if (!sports.length) throw new Error('Pick at least one sport.');
      if (!(num('price') > 0) || !(num('courts') >= 1)) throw new Error('Price and courts must be positive.');
      if (!(num('open') >= 0 && num('close') <= 24 && num('open') < num('close'))) throw new Error('Opening hour must be before closing hour.');
      if (f.reason.value.trim().length < 5) throw new Error('Please give a reason of at least 5 characters.');
      const payload = {
        id: f.id.value, name: f.name.value.trim(), area: f.area.value.trim(), sports,
        price_per_hour: num('price'), courts: num('courts'), open_hour: num('open'), close_hour: num('close'),
        surface: f.surface.value.trim() || null,
        amenities: f.amenities.value.split(',').map((s) => s.trim()).filter(Boolean),
        is_active: f.active.checked
      };
      return mutate((a) => a.upsertTurf(payload, f.reason.value.trim()));
    }
  });
  if (ok) {
    toast(t ? 'Venue updated' : 'Venue created');
    ctx.rerender();
  }
}

function bookings(host, snap, ctx) {
  const cancellable = can('bookings.write');
  const today = localDateStr();
  createTable(host, {
    id: 'bookings',
    rows: snap.bookings,
    exportName: 'apex-turf-bookings',
    searchKeys: ['code', 'turf_name', (b) => playerName(snap, b.user_id)],
    initialSort: { key: 'booking_date', dir: 'desc' },
    filters: [
      { key: 'status', label: 'Status', options: [{ value: 'confirmed', label: 'Confirmed' }, { value: 'cancelled', label: 'Cancelled' }] },
      { key: 'sport', label: 'Sport', options: sportOptions() },
      { key: 'turf_id', label: 'Venue', options: snap.turfs.map((t) => ({ value: t.id, label: t.name })) }
    ],
    columns: [
      { key: 'code', label: 'Code', render: (b) => `<span class="mono">${esc(b.code)}</span>` },
      { key: 'player', label: 'Player', sort: (b) => playerName(snap, b.user_id), render: (b) => `<a href="#/players/${encodeURIComponent(b.user_id)}">${esc(playerName(snap, b.user_id))}</a>` },
      { key: 'turf_name', label: 'Venue' },
      { key: 'sport', label: 'Sport', render: (b) => esc(sportName(b.sport)) },
      { key: 'booking_date', label: 'Slot', sort: (b) => `${b.booking_date} ${String(b.slot_hour).padStart(2, '0')}`, render: (b) => `${esc(fmtDate(b.booking_date))} · ${hourLabel(b.slot_hour)}` },
      { key: 'price', label: 'Amount', cls: 'num', render: (b) => fmtMoney(b.price) },
      { key: 'payment', label: 'Payment', render: (b) => esc(String(b.payment || 'pay_at_venue').replace(/_/g, ' ')) },
      { key: 'status', label: 'Status', render: (b) => badge(b.status) },
      { key: 'created_at', label: 'Booked', render: (b) => esc(timeAgo(b.created_at)) },
      ...(cancellable ? [{ key: 'act', label: '', nosort: true, noexport: true, render: (b) => (b.status === 'confirmed' && b.booking_date >= today ? `<button class="btn btn-sm btn-ghost" data-cancel-booking="${esc(b.id)}">Cancel</button>` : '') }] : [])
    ],
    emptyTitle: 'No bookings yet'
  });
  host.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-cancel-booking]');
    if (!btn) return;
    const b = snap.bookings.find((x) => x.id === btn.dataset.cancelBooking);
    const ok = await confirmAction({
      title: 'Cancel booking',
      message: `Cancel <b>${esc(b.code)}</b> at ${esc(b.turf_name)} on ${esc(fmtDate(b.booking_date))} ${hourLabel(b.slot_hour)}? The player is notified. Payment is at the venue, so no refund is issued by APEX.`,
      confirmLabel: 'Cancel booking',
      danger: true,
      run: (reason) => mutate((a) => a.cancelBooking(b.id, reason))
    });
    if (ok) {
      toast('Booking cancelled');
      ctx.rerender();
    }
  });
}

function utilisation(host, snap) {
  const confirmed = snap.bookings.filter((b) => b.status === 'confirmed');
  const byHour = [];
  for (let h = 6; h < 22; h++) byHour.push({ label: `${hourLabel(h)}–${hourLabel(h + 1)}`, short: String(h), value: confirmed.filter((b) => Number(b.slot_hour) === h).length });
  const byVenue = snap.turfs
    .map((t) => ({ label: t.name, value: confirmed.filter((b) => b.turf_id === t.id).length, sub: fmtMoney(confirmed.filter((b) => b.turf_id === t.id).reduce((s, b) => s + (Number(b.price) || 0), 0)) }))
    .sort((a, b) => b.value - a.value);
  host.innerHTML = `
    <h2 class="card-title">Bookings by start hour</h2>${colChart(byHour)}
    <h2 class="card-title">Bookings by venue</h2>${hbars(byVenue)}`;
  bindTooltips(host);
}
