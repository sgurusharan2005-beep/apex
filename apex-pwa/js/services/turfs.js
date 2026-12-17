/**
 * APEX Turf & Court Booking Service
 *
 * - Supabase production mode: queries active approved `turfs` + `turf_sports` +
 *   `turf_slot_blocks` + `turf_slot_counts` via `queryWithRetry`, and executes
 *   bookings/cancellations via `mutateWithTimeout` (`rpc_book_turf` / `rpc_cancel_turf_booking`).
 * - Demo mode (empty env.js): manages `apex_local_turfs`, `apex_local_turf_bookings`,
 *   and `apex_partner_slot_blocks` in localStorage so Partner Portal edits/pauses
 *   and admin console updates reflect live in the Player App on the same origin.
 * - Payment is strictly "pay at the venue"; no in-app payment processing.
 */

import { isSupabaseConfigured } from '../config.js';
import { getSupabase, ensureSessionReady, queryWithRetry, mutateWithTimeout, clearMemoryCache } from '../db.js';
import { getCurrentUser } from '../auth.js';
import { assertCanPlay } from './account.js';
import { localDateStr } from '../components.js';
import { createNotification } from './notifications.js';
import { MORE_TURFS } from '../turf-catalog.js';
import { matchesPriceBand, priceFor } from '../price-bands.js';

const LOCAL_TURFS_KEY = 'apex_local_turfs';
const LOCAL_BOOKINGS_KEY = 'apex_local_turf_bookings';
const LOCAL_BLOCKS_KEY = 'apex_partner_slot_blocks';

export const OPEN_HOUR = 6; // first slot 06:00
export const CLOSE_HOUR = 22; // last slot starts 21:00

/**
 * Default seeded partner venues (8 base listings)
 */
export const TURFS = [
  {
    id: 'turf-adyar-smash',
    name: 'Smash Arena',
    area: 'Adyar',
    address: '42 Sardar Patel Rd, Gandhi Nagar, Adyar, Chennai',
    city: 'Chennai',
    pinCode: '600020',
    sports: ['badminton', 'tabletennis'],
    pricePerHour: 350,
    courts: 4,
    rating: 4.7,
    surface: 'Wooden indoor courts',
    openHour: 6,
    closeHour: 22,
    description: 'Air-conditioned indoor hall with competition-grade teak courts and pro lighting.',
    paymentNote: 'Pay at the venue (Cash / UPI at reception)',
    amenities: ['AC', 'Parking', 'Racket rental', 'Showers', 'Drinking water']
  },
  {
    id: 'turf-guindy-ace',
    name: 'Ace Tennis Centre',
    area: 'Guindy',
    address: '18 Race Course Rd, Guindy Institutional Area, Chennai',
    city: 'Chennai',
    pinCode: '600032',
    sports: ['tennis'],
    pricePerHour: 600,
    courts: 3,
    rating: 4.6,
    surface: 'Synthetic hard court',
    openHour: 6,
    closeHour: 22,
    description: 'ITF-spec acrylic hard courts with LED floodlights for early morning and night singles.',
    paymentNote: 'Pay at the venue (Cash / UPI at court desk)',
    amenities: ['Floodlights', 'Parking', 'Ball machine', 'Locker room']
  },
  {
    id: 'turf-velachery-paddle',
    name: 'Paddle Hub',
    area: 'Velachery',
    address: '105 100 Feet Bypass Rd, Vijayanagar, Velachery, Chennai',
    city: 'Chennai',
    pinCode: '600042',
    sports: ['pickleball', 'tennis'],
    pricePerHour: 450,
    courts: 3,
    rating: 4.5,
    surface: 'Cushioned acrylic',
    openHour: 6,
    closeHour: 22,
    description: 'Dedicated pickleball and mini-tennis facility with cushioned tournament surfacing.',
    paymentNote: 'Pay at the venue (Cash / UPI at reception)',
    amenities: ['Floodlights', 'Paddle rental', 'Cafe', 'Parking']
  },
  {
    id: 'turf-annanagar-wall',
    name: 'Strike & Spare Bowling Lounge',
    area: 'Anna Nagar',
    address: '2nd Avenue, Block AC, Anna Nagar, Chennai',
    city: 'Chennai',
    pinCode: '600040',
    sports: ['bowling'],
    pricePerHour: 400,
    courts: 4,
    rating: 4.8,
    surface: 'Hardwood 10-pin bowling lanes',
    openHour: 6,
    closeHour: 22,
    description: 'Automated 10-pin lanes set up for competitive 1v1 head-to-head frames and casual matches.',
    paymentNote: 'Pay at the venue (Cash / Card / UPI at counter)',
    amenities: ['AC', 'Shoe rental', 'Cafe', 'Seating lounge']
  },
  {
    id: 'turf-tnagar-spin',
    name: 'Spin Point TT Academy',
    area: 'T. Nagar',
    address: '14 North Usman Rd, T. Nagar, Chennai',
    city: 'Chennai',
    pinCode: '600017',
    sports: ['tabletennis'],
    pricePerHour: 200,
    courts: 6,
    rating: 4.4,
    surface: 'ITTF tables, sprung floor',
    openHour: 6,
    closeHour: 22,
    description: 'Six tournament ITTF tables spaced cleanly with anti-glare overhead lighting.',
    paymentNote: 'Pay at the venue (Cash / UPI at desk)',
    amenities: ['AC', 'Bat rental', 'Coaching', 'Drinking water']
  },
  {
    id: 'turf-adyar-cue',
    name: 'Cue Masters Lounge',
    area: 'Adyar',
    address: '7 LB Road, Indira Nagar, Adyar, Chennai',
    city: 'Chennai',
    pinCode: '600020',
    sports: ['snooker'],
    pricePerHour: 300,
    courts: 5,
    rating: 4.6,
    surface: 'Full-size snooker tables',
    openHour: 6,
    closeHour: 22,
    description: 'Quiet, well-maintained 12ft tournament snooker tables ideal for 1v1 frame challenges.',
    paymentNote: 'Pay at the venue (Cash / UPI at counter)',
    amenities: ['AC', 'Cafe', 'Parking', 'Cue rack']
  },
  {
    id: 'turf-omr-multisport',
    name: 'OMR Multi-Sport Dome',
    area: 'OMR',
    address: '88 Rajiv Gandhi Salai (OMR), Thoraipakkam, Chennai',
    city: 'Chennai',
    pinCode: '600097',
    sports: ['badminton', 'bowling', 'pickleball'],
    pricePerHour: 380,
    courts: 6,
    rating: 4.5,
    surface: 'Indoor dome, mixed courts',
    openHour: 6,
    closeHour: 22,
    description: 'All-weather multi-sport dome along OMR with badminton, pickleball courts and bowling lanes.',
    paymentNote: 'Pay at the venue (Cash / UPI at reception)',
    amenities: ['AC', 'Parking', 'Showers', 'Cafe', 'First aid']
  },
  {
    id: 'turf-guindy-shuttle',
    name: 'Shuttle Republic',
    area: 'Guindy',
    address: '29 SIDCO Industrial Estate, Guindy, Chennai',
    city: 'Chennai',
    pinCode: '600032',
    sports: ['badminton'],
    pricePerHour: 300,
    courts: 5,
    rating: 4.3,
    surface: 'Synthetic mat courts',
    openHour: 6,
    closeHour: 22,
    description: 'Five high-ceiling Yonex-style synthetic mat courts tailored for fast 1v1 singles.',
    paymentNote: 'Pay at the venue (Cash / UPI at front desk)',
    amenities: ['Parking', 'Shuttle sales', 'Drinking water']
  }
];

function buildDefaultSportsDetails(t) {
  if (t.sportsDetails && typeof t.sportsDetails === 'object') return t.sportsDetails;
  const map = {};
  (t.sports || []).forEach((s) => {
    map[s] = {
      courts: Number(t.courts) || 1,
      surface: t.surface || 'Standard court',
      pricePerHour: Number(t.pricePerHour) || 300
    };
  });
  return map;
}

export function normalizeTurfRecord(raw) {
  if (!raw) return null;
  const sportsRows = Array.isArray(raw.turf_sports) ? raw.turf_sports : null;
  let sports = Array.isArray(raw.sports) ? [...raw.sports] : [];
  let sportsDetails = raw.sportsDetails && typeof raw.sportsDetails === 'object' ? { ...raw.sportsDetails } : {};

  if (sportsRows && sportsRows.length) {
    sports = sportsRows.map((r) => r.sport);
    sportsDetails = {};
    sportsRows.forEach((r) => {
      sportsDetails[r.sport] = {
        courts: Number(r.courts) || 1,
        surface: r.surface || raw.surface || 'Standard court',
        pricePerHour: Number(r.price_per_hour) || Number(raw.price_per_hour) || 300
      };
    });
  } else if (!Object.keys(sportsDetails).length) {
    sportsDetails = buildDefaultSportsDetails(raw);
  }

  const pricePerHour = Number(raw.pricePerHour ?? raw.price_per_hour) ||
    Math.min(...Object.values(sportsDetails).map((d) => Number(d.pricePerHour) || 300), 300);
  const courts = Number(raw.courts) ||
    Object.values(sportsDetails).reduce((s, d) => s + (Number(d.courts) || 0), 0) || 1;
  const partnerStatus = raw._partnerStatus || raw.partner?.status || (raw.owner_partner_id ? 'approved' : 'approved');

  return {
    id: raw.id,
    name: raw.name,
    area: raw.area,
    address: raw.address || raw.area,
    city: raw.city || 'Chennai',
    pinCode: raw.pinCode || raw.pin_code || '',
    mapsUrl: raw.mapsUrl || raw.maps_url || '',
    sports,
    sportsDetails,
    pricePerHour,
    courts,
    rating: Number(raw.rating ?? 4.5),
    surface: raw.surface || Object.values(sportsDetails)[0]?.surface || 'Standard court',
    openHour: Number(raw.openHour ?? raw.open_hour ?? OPEN_HOUR),
    closeHour: Number(raw.closeHour ?? raw.close_hour ?? CLOSE_HOUR),
    description: raw.description || '',
    paymentNote: raw.paymentNote || 'Pay at the venue (Cash / UPI at reception)',
    amenities: Array.isArray(raw.amenities) ? raw.amenities : [],
    photos: Array.isArray(raw.photos) ? raw.photos.filter(Boolean) : [],
    isActive: raw.isActive !== undefined ? Boolean(raw.isActive) : raw.is_active !== false,
    ownerPartnerId: raw.ownerPartnerId || raw.owner_partner_id || null,
    _partnerStatus: partnerStatus
  };
}

let catalogCache = TURFS.map(normalizeTurfRecord);
let catalogStale = false;
let catalogLastUpdatedAt = null;
let catalogError = null;

// Per-(turfId|date|sport) availability snapshot populated by primeAvailability()
const availabilityRemoteCache = new Map();

function readJsonList(key) {
  try {
    const val = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(val) ? val : [];
  } catch (e) {
    return [];
  }
}

/** Demo mode: add sample venues that an already-saved catalogue doesn't have. */
function withMoreVenues(list) {
  const have = new Set(list.map((t) => t.id));
  const missing = MORE_TURFS.filter((t) => !have.has(t.id))
    .map((t) => normalizeTurfRecord({ ...t, isActive: true, _partnerStatus: 'approved' }));
  return [...list, ...missing];
}

function readDemoTurfsCatalog() {
  return isSupabaseConfigured() ? readSavedTurfsCatalog() : withMoreVenues(readSavedTurfsCatalog());
}

function readSavedTurfsCatalog() {
  try {
    const raw = localStorage.getItem(LOCAL_TURFS_KEY);
    if (!raw) {
      const seeded = TURFS.map((t) => normalizeTurfRecord({ ...t, isActive: true, _partnerStatus: 'approved' }));
      localStorage.setItem(LOCAL_TURFS_KEY, JSON.stringify(seeded));
      return seeded;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      const seeded = TURFS.map((t) => normalizeTurfRecord({ ...t, isActive: true, _partnerStatus: 'approved' }));
      localStorage.setItem(LOCAL_TURFS_KEY, JSON.stringify(seeded));
      return seeded;
    }
    return parsed.map(normalizeTurfRecord).filter(Boolean);
  } catch (e) {
    return TURFS.map(normalizeTurfRecord);
  }
}

function readBookings() {
  return readJsonList(LOCAL_BOOKINGS_KEY);
}

function saveBookings(list) {
  try {
    localStorage.setItem(LOCAL_BOOKINGS_KEY, JSON.stringify(list));
  } catch (e) {}
}

/**
 * Sync the active approved venue catalog from Supabase (with 3x retry & stale fallback)
 * or from `apex_local_turfs` in Demo Mode.
 */
export async function refreshTurfs({ force = false } = {}) {
  if (!isSupabaseConfigured()) {
    catalogCache = readDemoTurfsCatalog();
    catalogStale = false;
    catalogError = null;
    catalogLastUpdatedAt = Date.now();
    return catalogCache;
  }

  try {
    const res = await queryWithRetry({
      table: 'turfs',
      queryName: 'refreshTurfs',
      cacheKey: 'turfs:catalog',
      ttlMs: force ? 0 : 25000,
      queryFn: (client) =>
        client
          .from('turfs')
          .select('*, turf_sports(sport, courts, surface, price_per_hour), partners:owner_partner_id(status)')
          .eq('is_active', true)
          .order('rating', { ascending: false })
    });
    if (res.data) {
      catalogCache = res.data
        .filter((r) => !r.owner_partner_id || r.partners?.status === 'approved')
        .map(normalizeTurfRecord)
        .filter(Boolean);
      catalogStale = Boolean(res.fromCache);
      catalogError = res.error ? res.error.message : null;
      catalogLastUpdatedAt = res.cachedAt || Date.now();
    } else if (res.error) {
      throw res.error;
    }
    return catalogCache;
  } catch (err) {
    catalogError = err?.message || 'Could not refresh venues';
    catalogStale = true;
    return catalogCache;
  }
}

export function getTurfsMeta() {
  return {
    stale: catalogStale,
    lastUpdatedAt: catalogLastUpdatedAt,
    error: catalogError
  };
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

export function formatHourPoint(hour) {
  const hr = hour % 12 === 0 ? 12 : hour % 12;
  const ampm = hour < 12 || hour === 24 ? 'AM' : 'PM';
  return `${hr}:00 ${ampm}`;
}

export const primeTurfs = refreshTurfs;

function getAllActiveTurfs() {
  const list = isSupabaseConfigured() ? catalogCache : readDemoTurfsCatalog();
  return list.filter((t) => t && t.isActive !== false && (!t._partnerStatus || t._partnerStatus === 'approved'));
}

export function getTurfs({ sport = 'all', area = 'all', price = 'all', includeInactive = false } = {}) {
  const source = includeInactive
    ? (isSupabaseConfigured() ? catalogCache : readDemoTurfsCatalog())
    : getAllActiveTurfs();
  return source.filter(
    (t) => (sport === 'all' || t.sports.includes(sport)) && (area === 'all' || t.area === area) && matchesPriceBand(priceFor(t, sport), price)
  );
}

export function getTurfById(id, { includeInactive = false } = {}) {
  const source = includeInactive
    ? (isSupabaseConfigured() ? catalogCache : readDemoTurfsCatalog())
    : getAllActiveTurfs();
  return source.find((t) => t.id === id) || null;
}

export function getTurfAreas() {
  return [...new Set(getAllActiveTurfs().map((t) => t.area))];
}

export function getTurfSportMeta(turf, sport) {
  if (!turf) return { courts: 1, surface: 'Standard court', pricePerHour: 300 };
  const s = sport || turf.sports?.[0];
  const entry = turf.sportsDetails?.[s];
  return {
    courts: Number(entry?.courts ?? turf.courts) || 1,
    surface: entry?.surface || turf.surface || 'Standard court',
    pricePerHour: Number(entry?.pricePerHour ?? turf.pricePerHour) || 300
  };
}

/**
 * Deterministic "already booked by other players" load for built-in demo venues
 * (partner-registered venues use zero synthetic load so capacity matches reality).
 */
function externalLoad(turf, date, hour) {
  if (!turf || turf.ownerPartnerId || String(turf.id).startsWith('turf-p-')) return 0;
  let h = 0;
  const key = `${turf.id}|${date}|${hour}`;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  const peak = hour >= 17 && hour <= 20 ? 2 : hour >= 6 && hour <= 8 ? 1 : 0;
  return (h % 3) + peak - 1; // -1..3, clamped by caller
}

function getBlockedCourtsForDateHour(blocks, turfId, sport, date, hour) {
  const dt = new Date(`${date}T12:00:00`);
  const dow = dt.getDay();
  return blocks
    .filter((b) => {
      if (b.turf_id !== turfId || (b.sport && sport && b.sport !== sport)) return false;
      if (Number(b.slot_hour) !== Number(hour)) return false;
      if (!b.is_recurring) return b.block_date === date;
      if (Number(b.recurrence_dow) !== dow) return false;
      return !b.recurrence_end_date || date <= b.recurrence_end_date;
    })
    .reduce((sum, b) => sum + (Number(b.courts_blocked) || 0), 0);
}

/**
 * Fetch live Supabase slot counts, blocks, and user's own confirmed bookings for (turfId, date, sport).
 */
export async function primeAvailability(turfId, date, sport = null) {
  const turf = getTurfById(turfId, { includeInactive: true });
  if (!turf) return null;
  const effectiveSport = sport || turf.sports?.[0] || 'badminton';

  if (!isSupabaseConfigured()) {
    return null;
  }

  try {
    const user = await getCurrentUser();
    const [countsRes, blocksRes, myRowsRes] = await Promise.all([
      queryWithRetry({
        table: 'turf_slot_counts',
        queryName: `slotCounts_${turfId}_${effectiveSport}_${date}`,
        cacheKey: `turf_slot_counts:${turfId}:${effectiveSport}:${date}`,
        ttlMs: 10000,
        queryFn: (client) =>
          client
            .from('turf_slot_counts')
            .select('slot_hour, booked_count')
            .eq('turf_id', turfId)
            .eq('sport', effectiveSport)
            .eq('booking_date', date)
      }),
      queryWithRetry({
        table: 'turf_slot_blocks',
        queryName: `slotBlocks_${turfId}_${effectiveSport}`,
        cacheKey: `turf_slot_blocks:${turfId}:${effectiveSport}`,
        ttlMs: 15000,
        queryFn: (client) => client.from('turf_slot_blocks').select('*').eq('turf_id', turfId).eq('sport', effectiveSport)
      }),
      user
        ? queryWithRetry({
            table: 'turf_bookings',
            queryName: `mySlots_${user.id}_${turfId}_${date}`,
            cacheKey: `turf_bookings:my:${user.id}:${turfId}:${date}`,
            ttlMs: 10000,
            queryFn: (client) =>
              client
                .from('turf_bookings')
                .select('slot_hour')
                .eq('user_id', user.id)
                .eq('turf_id', turfId)
                .eq('booking_date', date)
                .in('status', ['confirmed', 'checked_in'])
          })
        : Promise.resolve({ data: [] })
    ]);

    const key = `${turfId}|${effectiveSport}|${date}`;
    availabilityRemoteCache.set(key, {
      countsByHour: Object.fromEntries((countsRes.data || []).map((r) => [Number(r.slot_hour), Number(r.booked_count) || 0])),
      blocks: blocksRes.data || [],
      mineHours: new Set((myRowsRes.data || []).map((r) => Number(r.slot_hour)))
    });
    return availabilityRemoteCache.get(key);
  } catch (e) {
    return null;
  }
}

/**
 * Hourly availability for a turf on a date (per sport capacity & court blocks aware).
 * Returns [{ slot: '18:00', label, available, left, bookedCount, blockedCount, past, mine }]
 */
export function getAvailability(turfId, date, sport = null) {
  const turf = getTurfById(turfId, { includeInactive: true });
  if (!turf) return [];
  const effectiveSport = sport || turf.sports?.[0];
  const meta = getTurfSportMeta(turf, effectiveSport);
  const totalCourts = meta.courts;
  const today = localDateStr();
  const nowHour = new Date().getHours();
  const openHr = Number.isFinite(turf.openHour) ? turf.openHour : OPEN_HOUR;
  const closeHr = Number.isFinite(turf.closeHour) ? turf.closeHour : CLOSE_HOUR;

  if (isSupabaseConfigured()) {
    const snap = availabilityRemoteCache.get(`${turfId}|${effectiveSport}|${date}`) || {
      countsByHour: {},
      blocks: [],
      mineHours: new Set()
    };
    const slots = [];
    for (let hour = openHr; hour < closeHr; hour++) {
      const slot = `${String(hour).padStart(2, '0')}:00`;
      const bookedCount = Number(snap.countsByHour[hour] || 0);
      const blockedCount = getBlockedCourtsForDateHour(snap.blocks, turfId, effectiveSport, date, hour);
      const left = Math.max(0, totalCourts - bookedCount - blockedCount);
      const past = date < today || (date === today && hour <= nowHour);
      const mine = snap.mineHours.has(hour);
      slots.push({
        slot,
        label: formatHourSlot(slot),
        left,
        bookedCount,
        blockedCount,
        past,
        mine,
        available: !past && left > 0
      });
    }
    return slots;
  }

  const bookings = readBookings().filter(
    (b) =>
      b.turf_id === turfId &&
      ['confirmed', 'checked_in'].includes(b.status) &&
      b.date === date &&
      (!b.sport || !effectiveSport || b.sport === effectiveSport)
  );
  const blocks = readJsonList(LOCAL_BLOCKS_KEY);
  const me = getCachedUserId();

  const slots = [];
  for (let hour = openHr; hour < closeHr; hour++) {
    const slot = `${String(hour).padStart(2, '0')}:00`;
    const appBooked = bookings.filter((b) => b.slot === slot).length;
    const blockedCount = getBlockedCourtsForDateHour(blocks, turfId, effectiveSport, date, hour);
    const others = Math.max(0, Math.min(Math.max(0, totalCourts - 1), externalLoad(turf, date, hour)));
    const bookedCount = Math.min(totalCourts, appBooked + others);
    const left = Math.max(0, totalCourts - bookedCount - blockedCount);
    const past = date < today || (date === today && hour <= nowHour);
    slots.push({
      slot,
      label: formatHourSlot(slot),
      left,
      bookedCount,
      blockedCount,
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
 * Check whether a post/match place string relates to a partner turf
 */
export function matchesVenuePlace(placeText, turf) {
  if (!placeText || !turf) return false;
  const hay = String(placeText).toLowerCase();
  const name = turf.name.toLowerCase();
  const area = turf.area.toLowerCase();
  return hay.includes(name) || hay.includes(area);
}

/**
 * Gather activity happening at a partner venue:
 * - Current user's bookings at this turf
 * - Open 1v1 game posts hosted at or near this venue
 * - Current user's active/upcoming 1v1 matches scheduled at this venue
 */
export async function getVenueActivity(turfId) {
  const turf = getTurfById(turfId, { includeInactive: true });
  if (!turf) return { turf: null, myBookings: [], openPosts: [], myMatches: [] };

  const user = await getCurrentUser();
  const today = localDateStr();
  const nowHour = new Date().getHours();

  let myBookings = [];
  let openPosts = [];
  let myMatches = [];

  if (isSupabaseConfigured()) {
    const [bRes, pRes, mRes] = await Promise.all([
      user
        ? queryWithRetry({
            table: 'turf_bookings',
            queryName: `venueBookings_${turfId}`,
            queryFn: (client) =>
              client
                .from('turf_bookings')
                .select('*')
                .eq('user_id', user.id)
                .eq('turf_id', turfId)
                .order('booking_date', { ascending: false })
          })
        : Promise.resolve({ data: [] }),
      queryWithRetry({
        table: 'posts',
        queryName: `venuePosts_${turfId}`,
        queryFn: (client) =>
          client
            .from('posts')
            .select('id, user_id, sport, skill_level, place, scheduled_date, time_slot, status, created_at, profiles:user_id(full_name, photo_url)')
            .eq('status', 'open')
            .gte('scheduled_date', today)
            .in('sport', turf.sports)
            .order('created_at', { ascending: false })
            .limit(30)
      }),
      user
        ? queryWithRetry({
            table: 'matches',
            queryName: `venueMatches_${turfId}`,
            queryFn: (client) =>
              client
                .from('matches')
                .select('*')
                .eq('status', 'active')
                .or(`player1_id.eq.${user.id},player2_id.eq.${user.id}`)
                .limit(20)
          })
        : Promise.resolve({ data: [] })
    ]);

    myBookings = (bRes.data || []).map((b) => ({
      ...b,
      date: b.booking_date,
      slot: `${String(b.slot_hour).padStart(2, '0')}:00`,
      turf_name: turf.name,
      turf_area: turf.area
    }));

    openPosts = (pRes.data || [])
      .filter((p) => matchesVenuePlace(p.place, turf))
      .map((p) => ({
        ...p,
        poster_name: p.profiles?.full_name || 'Player',
        poster_photo: p.profiles?.photo_url || null
      }));

    myMatches = (mRes.data || []).filter((m) => matchesVenuePlace(m.venue, turf));
  } else {
    const allBookings = readBookings().filter((b) => b.turf_id === turfId);
    myBookings = user
      ? allBookings
          .filter((b) => b.user_id === user.id)
          .sort((a, b) => (b.date + b.slot).localeCompare(a.date + a.slot))
      : [];

    openPosts = readJsonList('apex_local_posts')
      .filter(
        (p) =>
          p.status === 'open' &&
          (!p.scheduled_date || String(p.scheduled_date).slice(0, 10) >= today) &&
          turf.sports.includes(p.sport) &&
          matchesVenuePlace(p.place, turf)
      )
      .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));

    myMatches = user
      ? readJsonList('apex_local_matches').filter(
          (m) =>
            m.status === 'active' &&
            (m.player1_id === user.id || m.player2_id === user.id) &&
            matchesVenuePlace(m.venue, turf)
        )
      : [];
  }

  const todayAvail = getAvailability(turfId, today, turf.sports?.[0]);
  const upcomingCountToday = todayAvail.reduce((sum, s) => sum + (s.past ? 0 : s.bookedCount), 0);
  const openSlotsToday = todayAvail.filter((s) => s.available).length;

  const isBookingUpcoming = (b) =>
    b.status === 'confirmed' && (b.date > today || (b.date === today && Number(b.slot.slice(0, 2)) > nowHour));

  return {
    turf,
    myBookings: myBookings.map((b) => ({ ...b, isUpcoming: isBookingUpcoming(b) })),
    openPosts,
    myMatches,
    todayStats: {
      openSlotsToday,
      bookedCourtHoursToday: upcomingCountToday
    }
  };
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

  const hourNum = Number(String(slot).slice(0, 2));

  if (isSupabaseConfigured()) {
    const { data: row, error } = await mutateWithTimeout({
      table: 'turf_bookings',
      mutationName: 'rpc_book_turf',
      mutateFn: (client) =>
        client.rpc('rpc_book_turf', {
          p_turf_id: turfId,
          p_sport: sport,
          p_date: date,
          p_hour: hourNum
        })
    });
    if (error) throw new Error(error.message || 'Booking failed. Please try again.');
    clearMemoryCache('turf_');
    availabilityRemoteCache.delete(`${turfId}|${sport}|${date}`);
    return {
      ...row,
      date: row.booking_date,
      slot: `${String(row.slot_hour).padStart(2, '0')}:00`,
      turf_name: turf.name,
      turf_area: turf.area
    };
  }

  const slotInfo = getAvailability(turfId, date, sport).find((s) => s.slot === slot);
  if (!slotInfo) throw new Error('Please pick a valid time slot.');
  if (slotInfo.past) throw new Error('That time slot has already started.');
  if (slotInfo.left <= 0) throw new Error('That slot just got fully booked. Please pick another time.');

  // Live: the database is authoritative (capacity lock, opening hours, restrictions)
  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb.rpc('rpc_book_turf', { p_turf_id: turfId, p_sport: sport, p_date: date, p_hour: Number(String(slot).slice(0, 2)) });
    if (error) throw new Error(error.message || 'Booking failed. Please try again.');
    const booking = fromBookingRow(data, turf);
    await primeAvailability(turfId, date, date).catch(() => {});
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
    (b) => b.user_id === user.id && ['confirmed', 'checked_in'].includes(b.status) && b.date === date && b.slot === slot
  );
  if (clash) {
    throw new Error(`You already have a booking at ${clash.turf_name} for this time.`);
  }
  const activeCount = all.filter(
    (b) => b.user_id === user.id && ['confirmed', 'checked_in'].includes(b.status) && b.date >= localDateStr()
  ).length;
  if (activeCount >= 10) throw new Error('Limit reached: maximum 10 upcoming bookings.');

  const sportMeta = getTurfSportMeta(turf, sport);
  const booking = {
    id: `bk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    code: bookingCode(),
    user_id: user.id,
    player_name: user.user_metadata?.full_name || null,
    turf_id: turf.id,
    turf_name: turf.name,
    turf_area: turf.area,
    sport,
    date,
    slot,
    price: sportMeta.pricePerHour,
    payment: 'pay_at_venue',
    payment_collected: false,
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

  // Also record notification for partner portal in Demo Mode if owned by a demo partner
  if (turf.ownerPartnerId) {
    try {
      const key = 'apex_partner_notifications';
      const pNotifs = readJsonList(key);
      pNotifs.unshift({
        id: `pn-${Date.now()}`,
        user_id: turf.ownerPartnerId,
        type: 'booking_confirmed',
        title: 'New court booking',
        body: `${booking.code} · ${sport} · ${date} · ${formatHourSlot(slot)} at ${turf.name}`,
        data: { booking_id: booking.id, turf_id: turf.id, code: booking.code },
        is_read: false,
        created_at: new Date().toISOString()
      });
      localStorage.setItem(key, JSON.stringify(pNotifs.slice(0, 60)));
    } catch (e) {}
  }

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
    created_at: r.created_at,
    cancelled_at: r.cancelled_at || null
  };
}

async function readMyBookings(userId) {
  const sb = getSupabase();
  if (!sb) return readBookings().filter((b) => b.user_id === userId);
  const { data, error } = await sb
    .from('turf_bookings')
    .select('id, code, user_id, turf_id, sport, booking_date, slot_hour, price, payment, status, created_at, cancelled_at, turfs(name, area)')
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
  let mine = [];
  if (isSupabaseConfigured()) {
    const { data: rows } = await queryWithRetry({
      table: 'turf_bookings',
      queryName: `myBookings_${user.id}`,
      queryFn: (client) =>
        client
          .from('turf_bookings')
          .select('*, turfs:turf_id(name, area)')
          .eq('user_id', user.id)
          .order('booking_date', { ascending: true })
          .order('slot_hour', { ascending: true })
    });
    mine = (rows || []).map((b) => ({
      ...b,
      date: b.booking_date,
      slot: `${String(b.slot_hour).padStart(2, '0')}:00`,
      turf_name: b.turfs?.name || b.turf_id,
      turf_area: b.turfs?.area || ''
    }));
  } else {
    mine = readBookings()
      .filter((b) => b.user_id === user.id)
      .sort((a, b) => (a.date + a.slot).localeCompare(b.date + b.slot));
  }
  const isUpcoming = (b) =>
    ['confirmed', 'checked_in'].includes(b.status) &&
    (b.date > today || (b.date === today && Number(b.slot.slice(0, 2)) > nowHour) || b.status === 'checked_in');
  return {
    upcoming: mine.filter(isUpcoming),
    past: mine.filter((b) => !isUpcoming(b)).reverse()
  };
}

export async function cancelBooking(bookingId) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Please sign in.');
  if (isSupabaseConfigured()) {
    const { data: row, error } = await mutateWithTimeout({
      table: 'turf_bookings',
      mutationName: 'rpc_cancel_turf_booking',
      mutateFn: (client) => client.rpc('rpc_cancel_turf_booking', { p_booking_id: bookingId })
    });
    if (error) throw new Error(error.message || 'Could not cancel booking.');
    clearMemoryCache('turf_');
    availabilityRemoteCache.clear();
    return {
      ...row,
      date: row.booking_date,
      slot: `${String(row.slot_hour).padStart(2, '0')}:00`
    };
  }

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

  await createNotification({
    userId: user.id,
    type: 'booking_cancelled',
    title: 'Booking cancelled',
    body: `${b.turf_name} · ${b.date} · ${formatHourSlot(b.slot)} · ${b.code} cancelled`,
    data: { booking_id: b.id }
  });

  const turf = getTurfById(b.turf_id, { includeInactive: true });
  if (turf?.ownerPartnerId) {
    try {
      const key = 'apex_partner_notifications';
      const pNotifs = readJsonList(key);
      pNotifs.unshift({
        id: `pn-${Date.now()}`,
        user_id: turf.ownerPartnerId,
        type: 'booking_cancelled',
        title: 'Booking cancelled',
        body: `${b.code} cancelled for ${b.date} · ${formatHourSlot(b.slot)} at ${b.turf_name}`,
        data: { booking_id: b.id, turf_id: b.turf_id, code: b.code },
        is_read: false,
        created_at: new Date().toISOString()
      });
      localStorage.setItem(key, JSON.stringify(pNotifs.slice(0, 60)));
    } catch (e) {}
  }

  return b;
}
