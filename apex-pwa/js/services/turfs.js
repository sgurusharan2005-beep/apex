/**
 * APEX Turf & Court Booking Service
 *
 * - Catalogue of partner turfs / courts (demo data; moves to the `turfs` table later)
 * - Hourly slot availability per turf, date and sport (court capacity aware)
 * - Book, list and cancel bookings with a short booking code
 *
 * Demo mode: venues come from js/turf-catalog.js and bookings are stored in
 * this browser (localStorage), like the rest of the demo.
 *
 * Live mode (backend configured): venues come from the `turfs` table, so
 * changes made in the admin console (price, courts, hours, closing a venue)
 * reach players. Bookings go through rpc_book_turf (row-locked capacity check)
 * and availability through rpc_turf_availability (migration 03). Admins see and
 * cancel the same rows. Payment is "pay at venue" for now.
 */

import { getCurrentUser } from '../auth.js';
import { getApiClient } from '../db.js';
import { assertCanPlay } from './account.js';
import { localDateStr } from '../components.js';
import { createNotification } from './notifications.js';
import { TURFS } from '../turf-catalog.js';

const LOCAL_BOOKINGS_KEY = 'apex_local_turf_bookings';

export const OPEN_HOUR = 6; // first slot 06:00
export const CLOSE_HOUR = 22; // last slot starts 21:00

// Venue catalogue lives in a pure module so the admin console can share it
export { TURFS };

function readBookings() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_BOOKINGS_KEY) || '[]');
  } catch (e) {
    return [];
  }
}

function saveBookings(list) {
  try {
    localStorage.setItem(LOCAL_BOOKINGS_KEY, JSON.stringify(list));
  } catch (e) {}
}

/** "18:00" -> "6–7 PM" */
export function formatHourSlot(slot) {
  const h = Number(String(slot).slice(0, 2));
  const fmt = (x) => {
    const hr = x % 12 === 0 ? 12 : x % 12;
    return { hr, ampm: x < 12 || x === 24 ? 'AM' : 'PM' };
  };
  const a = fmt(h);
  const b = fmt(h + 1);
  return a.ampm === b.ampm ? `${a.hr}–${b.hr} ${b.ampm}` : `${a.hr} ${a.ampm}–${b.hr} ${b.ampm}`;
}

// ---------------------------------------------------------------- live venues
let liveTurfs = null; // venues from the turfs table (live mode)
const liveLoad = new Map(); // "turfId|date" -> { [hour]: confirmed bookings }
const liveMine = new Set(); // "turfId|date|hour" booked by me

const fromRow = (t) => ({
  id: t.id,
  name: t.name,
  area: t.area,
  sports: t.sports || [],
  pricePerHour: Number(t.price_per_hour),
  courts: Number(t.courts),
  rating: Number(t.rating ?? 4.5),
  surface: t.surface || '',
  amenities: t.amenities || [],
  openHour: t.open_hour ?? OPEN_HOUR,
  closeHour: t.close_hour ?? CLOSE_HOUR
});

const catalog = () => liveTurfs || TURFS;

/**
 * Live mode: load venues managed in the admin console. Call before rendering
 * venue lists. Falls back to the built-in catalogue if the table is empty or
 * unreachable, so the page never goes blank.
 */
export async function primeTurfs() {
  const sb = getApiClient();
  if (!sb) return catalog();
  try {
    const { data, error } = await sb
      .from('turfs')
      .select('id, name, area, sports, price_per_hour, courts, rating, surface, amenities, open_hour, close_hour')
      .eq('is_active', true)
      .order('name');
    if (!error && Array.isArray(data) && data.length) liveTurfs = data.map(fromRow);
  } catch (e) {
    console.warn('[APEX Turfs] Could not load venues, using built-in list:', e);
  }
  return catalog();
}

/** Live mode: real booked-court counts for a turf over a date range (inclusive) */
export async function primeAvailability(turfId, fromDate, toDate) {
  const sb = getApiClient();
  if (!sb) return;
  const { data, error } = await sb.rpc('rpc_turf_availability', { p_turf_id: turfId, p_from: fromDate, p_to: toDate });
  if (error) throw new Error(error.message || 'Could not load availability.');
  for (const key of [...liveLoad.keys()]) {
    const d = key.split('|')[1];
    if (key.startsWith(`${turfId}|`) && d >= fromDate && d <= toDate) liveLoad.delete(key);
  }
  for (const key of [...liveMine]) {
    const d = key.split('|')[1];
    if (key.startsWith(`${turfId}|`) && d >= fromDate && d <= toDate) liveMine.delete(key);
  }
  (data || []).forEach((r) => {
    const key = `${turfId}|${String(r.booking_date).slice(0, 10)}`;
    const day = liveLoad.get(key) || {};
    day[r.slot_hour] = Number(r.booked) || 0;
    liveLoad.set(key, day);
    if (r.mine) liveMine.add(`${key}|${r.slot_hour}`);
  });
}

export function getTurfs({ sport = 'all', area = 'all' } = {}) {
  return catalog().filter(
    (t) => (sport === 'all' || t.sports.includes(sport)) && (area === 'all' || t.area === area)
  );
}

export function getTurfById(id) {
  return catalog().find((t) => t.id === id) || null;
}

export function getTurfAreas() {
  return [...new Set(catalog().map((t) => t.area))];
}

/**
 * Deterministic "already booked by other players" load, so the demo calendar
 * looks realistic (and stable across reloads) without a backend.
 */
function externalLoad(turfId, date, hour) {
  let h = 0;
  const key = `${turfId}|${date}|${hour}`;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  const peak = hour >= 17 && hour <= 20 ? 2 : hour >= 6 && hour <= 8 ? 1 : 0;
  return (h % 3) + peak - 1; // -1..3, clamped by caller
}

/**
 * Hourly availability for a turf on a date.
 * Returns [{ slot: '18:00', label, available, left, past, mine }]
 */
export function getAvailability(turfId, date) {
  const turf = getTurfById(turfId);
  if (!turf) return [];
  const today = localDateStr();
  const nowHour = new Date().getHours();
  const live = Boolean(getApiClient());
  const bookings = live ? [] : readBookings().filter((b) => b.turf_id === turfId && b.date === date && b.status === 'confirmed');
  const liveDay = liveLoad.get(`${turfId}|${date}`) || {};
  const me = getCachedUserId();

  const slots = [];
  for (let hour = turf.openHour ?? OPEN_HOUR; hour < (turf.closeHour ?? CLOSE_HOUR); hour++) {
    const slot = `${String(hour).padStart(2, '0')}:00`;
    // Live: real confirmed bookings from every player. Demo: this browser + a simulated load.
    const taken = live
      ? liveDay[hour] || 0
      : bookings.filter((b) => b.slot === slot).length + Math.max(0, Math.min(turf.courts - 1, externalLoad(turfId, date, hour)));
    const left = Math.max(0, turf.courts - taken);
    const past = date < today || (date === today && hour <= nowHour);
    slots.push({
      slot,
      label: formatHourSlot(slot),
      left,
      past,
      mine: live ? liveMine.has(`${turfId}|${date}|${hour}`) : Boolean(me && bookings.some((b) => b.slot === slot && b.user_id === me)),
      available: !past && left > 0
    });
  }
  return slots;
}

let cachedUserId = null;
function getCachedUserId() {
  return cachedUserId;
}

/** Call before rendering availability so "mine" flags are accurate */
export async function primeBookingUser() {
  const user = await getCurrentUser();
  cachedUserId = user?.id || null;
  return cachedUserId;
}

function bookingCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return `APX-${code}`;
}

/**
 * Book one hour at a turf
 */
export async function createBooking({ turfId, sport, date, slot }) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Please sign in to book a turf.');
  await assertCanPlay('book turfs');

  const turf = getTurfById(turfId);
  if (!turf) throw new Error('This turf is no longer available.');
  if (!sport || !turf.sports.includes(sport)) throw new Error('Please pick a sport offered at this turf.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new Error('Please pick a date.');
  if (date < localDateStr()) throw new Error('You cannot book a date in the past.');
  const maxDate = localDateStr(new Date(Date.now() + 14 * 86400000));
  if (date > maxDate) throw new Error('Bookings open up to 14 days in advance.');

  const slotInfo = getAvailability(turfId, date).find((s) => s.slot === slot);
  if (!slotInfo) throw new Error('Please pick a valid time slot.');
  if (slotInfo.past) throw new Error('That time slot has already started.');
  if (slotInfo.left <= 0) throw new Error('That slot just got fully booked. Please pick another time.');

  // Live: the database is authoritative (capacity lock, opening hours, restrictions)
  const sb = getApiClient();
  if (sb) {
    const { data, error } = await sb.rpc('rpc_book_turf', { p_turf_id: turfId, p_sport: sport, p_date: date, p_hour: Number(String(slot).slice(0, 2)) });
    if (error) throw new Error(error.message || 'Booking failed. Please try again.');
    const booking = fromBookingRow(data, turf);
    await primeAvailability(turfId, date, date).catch(() => {});
    // Online payment on: the court is only HELD; the server confirms (and notifies) once paid
    if (booking.status === 'pending_payment') return booking;
    await createNotification({
      userId: user.id,
      type: 'booking_confirmed',
      title: 'Turf booked ✅',
      body: `${turf.name}, ${turf.area} · ${date} · ${formatHourSlot(slot)} · code ${booking.code}`,
      data: { booking_id: booking.id }
    });
    return booking;
  }

  const all = readBookings();
  const clash = all.find(
    (b) => b.user_id === user.id && b.status === 'confirmed' && b.date === date && b.slot === slot
  );
  if (clash) {
    throw new Error(`You already have a booking at ${clash.turf_name} for this time.`);
  }
  const activeCount = all.filter((b) => b.user_id === user.id && b.status === 'confirmed' && b.date >= localDateStr()).length;
  if (activeCount >= 10) throw new Error('Limit reached: maximum 10 upcoming bookings.');

  const booking = {
    id: `bk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    code: bookingCode(),
    user_id: user.id,
    turf_id: turf.id,
    turf_name: turf.name,
    turf_area: turf.area,
    sport,
    date,
    slot,
    price: turf.pricePerHour,
    payment: 'pay_at_venue',
    status: 'confirmed',
    created_at: new Date().toISOString()
  };
  all.push(booking);
  saveBookings(all);

  await createNotification({
    userId: user.id,
    type: 'booking_confirmed',
    title: 'Turf booked ✅',
    body: `${turf.name}, ${turf.area} · ${date} · ${formatHourSlot(slot)} · code ${booking.code}`,
    data: { booking_id: booking.id }
  });

  return booking;
}

/** turf_bookings row -> the shape the views use */
function fromBookingRow(r, turf = null) {
  const t = turf || getTurfById(r.turf_id) || {};
  return {
    id: r.id,
    code: r.code,
    user_id: r.user_id,
    turf_id: r.turf_id,
    turf_name: r.turfs?.name || t.name || r.turf_id,
    turf_area: r.turfs?.area || t.area || '',
    sport: r.sport,
    date: String(r.booking_date).slice(0, 10),
    slot: `${String(r.slot_hour).padStart(2, '0')}:00`,
    price: r.price,
    payment: r.payment,
    status: r.status,
    hold_expires_at: r.hold_expires_at || null,
    paid_at: r.paid_at || null,
    created_at: r.created_at,
    cancelled_at: r.cancelled_at || null
  };
}

async function readMyBookings(userId) {
  const sb = getApiClient();
  if (!sb) return readBookings().filter((b) => b.user_id === userId);
  const { data, error } = await sb
    .from('turf_bookings')
    .select('id, code, user_id, turf_id, sport, booking_date, slot_hour, price, payment, status, hold_expires_at, paid_at, created_at, cancelled_at, turfs(name, area)')
    .eq('user_id', userId)
    .order('booking_date', { ascending: false })
    .limit(200);
  if (error) throw new Error(error.message || 'Could not load your bookings.');
  return (data || []).map((r) => fromBookingRow(r));
}

export async function getMyBookings() {
  const user = await getCurrentUser();
  if (!user) return { upcoming: [], past: [] };
  const today = localDateStr();
  const nowHour = new Date().getHours();
  const mine = (await readMyBookings(user.id))
    .sort((a, b) => (a.date + a.slot).localeCompare(b.date + b.slot));
  const liveHold = (b) => b.status === 'pending_payment' && b.hold_expires_at && new Date(b.hold_expires_at) > new Date();
  const isUpcoming = (b) =>
    (b.status === 'confirmed' || liveHold(b)) && (b.date > today || (b.date === today && Number(b.slot.slice(0, 2)) > nowHour));
  return {
    upcoming: mine.filter(isUpcoming),
    past: mine.filter((b) => !isUpcoming(b)).reverse()
  };
}

export async function cancelBooking(bookingId) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Please sign in.');
  const sb = getApiClient();
  const all = sb ? [] : readBookings();
  const b = sb ? (await readMyBookings(user.id)).find((x) => x.id === bookingId) : all.find((x) => x.id === bookingId);
  if (!b) throw new Error('Booking not found.');
  if (b.user_id !== user.id) throw new Error('You can only cancel your own bookings.');
  if (b.status !== 'confirmed') throw new Error('This booking is already cancelled.');
  const today = localDateStr();
  if (b.date < today || (b.date === today && Number(b.slot.slice(0, 2)) <= new Date().getHours())) {
    throw new Error('This booking has already started and cannot be cancelled.');
  }
  b.status = 'cancelled';
  b.cancelled_at = new Date().toISOString();
  if (sb) {
    // RLS: players may only flip their own booking to 'cancelled'
    const { error } = await sb.from('turf_bookings').update({ status: 'cancelled', cancelled_at: b.cancelled_at }).eq('id', bookingId).eq('user_id', user.id);
    if (error) throw new Error(error.message || 'Could not cancel. Please try again.');
    return b;
  }
  saveBookings(all);
  return b;
}
