/**
 * APEX Turf & Court Booking Service
 *
 * - Catalogue of partner turfs / courts (demo data; moves to the `turfs` table later)
 * - Hourly slot availability per turf, date and sport (court capacity aware)
 * - Book, list and cancel bookings with a short booking code
 *
 * Demo mode: bookings are stored in this browser (localStorage), like the rest
 * of the demo. The matching Supabase schema is in sql/phase6_turf_bookings.sql.
 * Payment is "pay at venue" for now; online payment is a later phase.
 */

import { getCurrentUser } from '../auth.js';
import { localDateStr } from '../components.js';
import { createNotification } from './notifications.js';

const LOCAL_BOOKINGS_KEY = 'apex_local_turf_bookings';

export const OPEN_HOUR = 6; // first slot 06:00
export const CLOSE_HOUR = 22; // last slot starts 21:00

/**
 * Partner venues (fictional demo listings)
 */
export const TURFS = [
  {
    id: 'turf-adyar-smash',
    name: 'Smash Arena',
    area: 'Adyar',
    sports: ['badminton', 'tabletennis'],
    pricePerHour: 350,
    courts: 4,
    rating: 4.7,
    surface: 'Wooden indoor courts',
    amenities: ['AC', 'Parking', 'Racket rental', 'Showers']
  },
  {
    id: 'turf-guindy-ace',
    name: 'Ace Tennis Centre',
    area: 'Guindy',
    sports: ['tennis'],
    pricePerHour: 600,
    courts: 3,
    rating: 4.6,
    surface: 'Synthetic hard court',
    amenities: ['Floodlights', 'Parking', 'Ball machine']
  },
  {
    id: 'turf-velachery-paddle',
    name: 'Paddle Hub',
    area: 'Velachery',
    sports: ['pickleball', 'tennis'],
    pricePerHour: 450,
    courts: 3,
    rating: 4.5,
    surface: 'Cushioned acrylic',
    amenities: ['Floodlights', 'Paddle rental', 'Cafe']
  },
  {
    id: 'turf-annanagar-wall',
    name: 'Strike & Spare Bowling Lounge',
    area: 'Anna Nagar',
    sports: ['bowling'],
    pricePerHour: 400,
    courts: 4,
    rating: 4.8,
    surface: 'Hardwood 10-pin bowling lanes',
    amenities: ['AC', 'Shoe rental', 'Cafe']
  },
  {
    id: 'turf-tnagar-spin',
    name: 'Spin Point TT Academy',
    area: 'T. Nagar',
    sports: ['tabletennis'],
    pricePerHour: 200,
    courts: 6,
    rating: 4.4,
    surface: 'ITTF tables, sprung floor',
    amenities: ['AC', 'Bat rental', 'Coaching']
  },
  {
    id: 'turf-adyar-cue',
    name: 'Cue Masters Lounge',
    area: 'Adyar',
    sports: ['snooker'],
    pricePerHour: 300,
    courts: 5,
    rating: 4.6,
    surface: 'Full-size snooker tables',
    amenities: ['AC', 'Cafe', 'Parking']
  },
  {
    id: 'turf-omr-multisport',
    name: 'OMR Multi-Sport Dome',
    area: 'OMR',
    sports: ['badminton', 'bowling', 'pickleball'],
    pricePerHour: 380,
    courts: 6,
    rating: 4.5,
    surface: 'Indoor dome, mixed courts',
    amenities: ['AC', 'Parking', 'Showers', 'Cafe']
  },
  {
    id: 'turf-guindy-shuttle',
    name: 'Shuttle Republic',
    area: 'Guindy',
    sports: ['badminton'],
    pricePerHour: 300,
    courts: 5,
    rating: 4.3,
    surface: 'Synthetic mat courts',
    amenities: ['Parking', 'Shuttle sales']
  }
];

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

export function getTurfs({ sport = 'all', area = 'all' } = {}) {
  return TURFS.filter(
    (t) => (sport === 'all' || t.sports.includes(sport)) && (area === 'all' || t.area === area)
  );
}

export function getTurfById(id) {
  return TURFS.find((t) => t.id === id) || null;
}

export function getTurfAreas() {
  return [...new Set(TURFS.map((t) => t.area))];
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
  const bookings = readBookings().filter((b) => b.turf_id === turfId && b.date === date && b.status === 'confirmed');
  const me = getCachedUserId();

  const slots = [];
  for (let hour = OPEN_HOUR; hour < CLOSE_HOUR; hour++) {
    const slot = `${String(hour).padStart(2, '0')}:00`;
    const appBooked = bookings.filter((b) => b.slot === slot).length;
    const others = Math.max(0, Math.min(turf.courts - 1, externalLoad(turfId, date, hour)));
    const left = Math.max(0, turf.courts - appBooked - others);
    const past = date < today || (date === today && hour <= nowHour);
    slots.push({
      slot,
      label: formatHourSlot(slot),
      left,
      past,
      mine: Boolean(me && bookings.some((b) => b.slot === slot && b.user_id === me)),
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

export async function getMyBookings() {
  const user = await getCurrentUser();
  if (!user) return { upcoming: [], past: [] };
  const today = localDateStr();
  const nowHour = new Date().getHours();
  const mine = readBookings()
    .filter((b) => b.user_id === user.id)
    .sort((a, b) => (a.date + a.slot).localeCompare(b.date + b.slot));
  const isUpcoming = (b) =>
    b.status === 'confirmed' && (b.date > today || (b.date === today && Number(b.slot.slice(0, 2)) > nowHour));
  return {
    upcoming: mine.filter(isUpcoming),
    past: mine.filter((b) => !isUpcoming(b)).reverse()
  };
}

export async function cancelBooking(bookingId) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Please sign in.');
  const all = readBookings();
  const b = all.find((x) => x.id === bookingId);
  if (!b) throw new Error('Booking not found.');
  if (b.user_id !== user.id) throw new Error('You can only cancel your own bookings.');
  if (b.status !== 'confirmed') throw new Error('This booking is already cancelled.');
  const today = localDateStr();
  if (b.date < today || (b.date === today && Number(b.slot.slice(0, 2)) <= new Date().getHours())) {
    throw new Error('This booking has already started and cannot be cancelled.');
  }
  b.status = 'cancelled';
  b.cancelled_at = new Date().toISOString();
  saveBookings(all);
  return b;
}
