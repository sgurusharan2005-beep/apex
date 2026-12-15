/**
 * APEX Partner Bookings, Check-In, Court Blocks & Realtime Service (Phase 3)
 *
 * - Paginates 20 rows at a time via `rpc_partner_bookings` (joins `public_profiles` only:
 *   display name & photo; zero player phones, ages, or emails exposed)
 * - Desk transitions via `rpc_checkin_booking`, `rpc_complete_booking`, `rpc_mark_booking_noshow`
 * - Court single & recurring blocks via `rpc_block_turf_slots` / `rpc_unblock_turf_slots`
 * - Realtime subscriptions with reconnect recovery (`subscribeToTable` + `online` listener)
 * - Stale "updated earlier" local fallback cache on offline / transient failure
 */

import { localDateStr } from '../../../apex-pwa/js/components.js';
import { getApiClient, queryWithRetry, mutateWithTimeout, subscribeToTable, clearMemoryCache } from '../../../apex-pwa/js/db.js';
import { formatHourSlot } from '../../../apex-pwa/js/services/turfs.js';
import { getCurrentPartnerUser, getPartnerRecord, isPartnerDemoMode } from '../partner-auth.js';

const LOCAL_BOOKINGS_KEY = 'apex_local_turf_bookings';
const LOCAL_BLOCKS_KEY = 'apex_partner_slot_blocks';
const LOCAL_NOTIFS_KEY = 'apex_local_notifications';
const CACHE_KEY_PREFIX = 'apex_partner_bookings_cache_';

function readJsonList(key) {
  try {
    const val = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(val) ? val : [];
  } catch (e) {
    return [];
  }
}

function writeJsonList(key, list) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch (e) {}
}

function readDemoPlayerPublicProfile(userId) {
  if (!userId) return { full_name: 'APEX Player', photo_url: null };
  try {
    const raw = localStorage.getItem(`apex_profile_${userId}`);
    if (!raw) return { full_name: 'APEX Player', photo_url: null };
    const p = JSON.parse(raw);
    return {
      full_name: (p?.full_name || '').trim() || 'APEX Player',
      photo_url: p?.photo_url || null
    };
  } catch (e) {
    return { full_name: 'APEX Player', photo_url: null };
  }
}

function sanitizePartnerBookingRow(b) {
  const slotHour = Number(b.slot_hour ?? String(b.slot || '00').slice(0, 2));
  const bookingDate = b.booking_date || b.date;
  const profile = b.player_name ? { full_name: b.player_name, photo_url: b.player_photo || null } : readDemoPlayerPublicProfile(b.user_id);

  // Strictly exclude user_id, phone, age, and email from partner UI objects
  return {
    id: b.id,
    code: b.code,
    turf_id: b.turf_id,
    sport: b.sport,
    booking_date: bookingDate,
    slot_hour: slotHour,
    slot_label: formatHourSlot(`${String(slotHour).padStart(2, '0')}:00`),
    price: Number(b.price) || 0,
    payment: b.payment || 'pay_at_venue',
    payment_collected: Boolean(b.payment_collected),
    status: b.status || 'confirmed',
    created_at: b.created_at || null,
    checked_in_at: b.checked_in_at || null,
    completed_at: b.completed_at || null,
    cancelled_at: b.cancelled_at || null,
    player_name: profile.full_name || 'APEX Player',
    player_photo: profile.photo_url || null
  };
}

function saveLastGoodSnapshot(userId, tag, payload) {
  try {
    localStorage.setItem(`${CACHE_KEY_PREFIX}${tag}_${userId}`, JSON.stringify({ payload, savedAt: Date.now() }));
  } catch (e) {}
}

function readLastGoodSnapshot(userId, tag) {
  try {
    const raw = localStorage.getItem(`${CACHE_KEY_PREFIX}${tag}_${userId}`);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function blockAppliesOnDateHour(block, date, hour) {
  if (Number(block.slot_hour) !== Number(hour)) return false;
  if (!block.is_recurring) return block.block_date === date;
  const dow = new Date(`${date}T12:00:00`).getDay();
  if (Number(block.recurrence_dow) !== dow) return false;
  return !block.recurrence_end_date || date <= block.recurrence_end_date;
}

export async function fetchPartnerBookings({
  tab = 'today',
  sport = 'all',
  date = '',
  search = '',
  limit = 20,
  offset = 0
} = {}) {
  const user = await getCurrentPartnerUser();
  if (!user) return { rows: [], total: 0, stale: false, error: null };

  const record = await getPartnerRecord();
  const turfId = record?.turf?.id;
  if (!turfId) return { rows: [], total: 0, stale: false, error: null };

  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const res = await queryWithRetry({
      table: 'turf_bookings',
      queryName: `partnerBookings_${tab}_${sport}_${date}_${offset}_${limit}`,
      // limit is part of the key: "Load more" asks for more rows and must not get the cached first page back
      cacheKey: `partner:bookings:${user.id}:${tab}:${sport}:${date}:${search}:${offset}:${limit}`,
      ttlMs: 8000,
      queryFn: (client) =>
        client.rpc('rpc_partner_bookings', {
          p_tab: tab,
          p_sport: sport || 'all',
          p_date: date || null,
          p_search: search || '',
          p_limit: limit,
          p_offset: offset
        })
    });

    if (res.data) {
      const rows = (res.data.rows || []).map(sanitizePartnerBookingRow);
      const out = {
        rows,
        total: Number(res.data.total || rows.length),
        limit,
        offset,
        stale: Boolean(res.fromCache),
        error: res.error ? res.error : null
      };
      if (!res.fromCache) saveLastGoodSnapshot(user.id, `list_${tab}`, out);
      return out;
    }

    const snap = readLastGoodSnapshot(user.id, `list_${tab}`);
    if (snap?.payload) {
      return { ...snap.payload, stale: true, error: res.error };
    }
    return { rows: [], total: 0, limit, offset, stale: false, error: res.error || new Error('Could not load bookings.') };
  }

  // Demo Mode
  const today = localDateStr();
  const q = String(search || '').trim().toLowerCase();
  const all = readJsonList(LOCAL_BOOKINGS_KEY)
    .filter((b) => b.turf_id === turfId)
    .map(sanitizePartnerBookingRow)
    .filter((b) => {
      if (sport && sport !== 'all' && b.sport !== sport) return false;
      if (date && b.booking_date !== date) return false;
      if (q && !b.code.toLowerCase().includes(q) && !b.player_name.toLowerCase().includes(q)) return false;
      if (tab === 'today') return b.booking_date === today && ['confirmed', 'checked_in', 'completed', 'no_show'].includes(b.status);
      if (tab === 'upcoming') return b.booking_date >= today && ['confirmed', 'checked_in'].includes(b.status);
      if (tab === 'past') return b.booking_date < today || ['completed', 'cancelled', 'no_show'].includes(b.status);
      return true;
    })
    .sort((a, b) => {
      if (tab === 'today' || tab === 'upcoming') {
        return a.booking_date.localeCompare(b.booking_date) || a.slot_hour - b.slot_hour;
      }
      return b.booking_date.localeCompare(a.booking_date) || b.slot_hour - a.slot_hour;
    });

  const sliced = all.slice(offset, offset + limit);
  const out = { rows: sliced, total: all.length, limit, offset, stale: false, error: null };
  saveLastGoodSnapshot(user.id, `list_${tab}`, out);
  return out;
}

export async function getTodayPendingBookingsCount() {
  const user = await getCurrentPartnerUser();
  if (!user) return 0;
  try {
    const res = await fetchPartnerBookings({ tab: 'today', limit: 50, offset: 0 });
    return (res.rows || []).filter((r) => r.status === 'confirmed').length;
  } catch (e) {
    return 0;
  }
}

async function mutateDemoBookingStatus(bookingId, validateAndApply) {
  const user = await getCurrentPartnerUser();
  if (!user) throw new Error('Please sign in first.');
  const record = await getPartnerRecord(true);
  const turfId = record?.turf?.id;
  if (!turfId) throw new Error('Venue not found.');

  const all = readJsonList(LOCAL_BOOKINGS_KEY);
  const idx = all.findIndex((b) => b.id === bookingId);
  if (idx < 0) throw new Error('Booking not found.');
  if (all[idx].turf_id !== turfId) throw new Error('Unauthorized: booking belongs to another partner venue.');

  const updated = validateAndApply({ ...all[idx] }, record);
  all[idx] = updated;
  writeJsonList(LOCAL_BOOKINGS_KEY, all);
  return sanitizePartnerBookingRow(updated);
}

export async function checkInPartnerBooking(bookingId) {
  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const { data, error } = await mutateWithTimeout({
      table: 'turf_bookings',
      mutationName: 'rpc_checkin_booking',
      mutateFn: (client) => client.rpc('rpc_checkin_booking', { p_booking_id: bookingId, p_payment_collected: true })
    });
    if (error) throw new Error(error.message || 'Check-in failed.');
    clearMemoryCache('partner:');
    return sanitizePartnerBookingRow(data);
  }

  return mutateDemoBookingStatus(bookingId, (b) => {
    if (b.status !== 'confirmed') throw new Error(`Cannot check in booking with status "${b.status}".`);
    b.status = 'checked_in';
    b.checked_in_at = new Date().toISOString();
    b.payment_collected = true;
    return b;
  });
}

export async function completePartnerBooking(bookingId) {
  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const { data, error } = await mutateWithTimeout({
      table: 'turf_bookings',
      mutationName: 'rpc_complete_booking',
      mutateFn: (client) => client.rpc('rpc_complete_booking', { p_booking_id: bookingId })
    });
    if (error) throw new Error(error.message || 'Could not complete booking.');
    clearMemoryCache('partner:');
    return sanitizePartnerBookingRow(data);
  }

  return mutateDemoBookingStatus(bookingId, (b) => {
    if (!['confirmed', 'checked_in'].includes(b.status)) {
      throw new Error(`Cannot complete booking with status "${b.status}".`);
    }
    b.status = 'completed';
    b.checked_in_at = b.checked_in_at || new Date().toISOString();
    b.completed_at = new Date().toISOString();
    b.payment_collected = true;
    return b;
  });
}

export async function markPartnerBookingNoShow(bookingId) {
  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const { data, error } = await mutateWithTimeout({
      table: 'turf_bookings',
      mutationName: 'rpc_mark_booking_noshow',
      mutateFn: (client) => client.rpc('rpc_mark_booking_noshow', { p_booking_id: bookingId })
    });
    if (error) throw new Error(error.message || 'Could not mark booking no-show.');
    clearMemoryCache('partner:');
    return sanitizePartnerBookingRow(data);
  }

  return mutateDemoBookingStatus(bookingId, (b, record) => {
    if (b.status !== 'confirmed') throw new Error(`Only confirmed bookings can be marked no-show.`);
    b.status = 'no_show';
    if (b.user_id) {
      const playerNotifs = readJsonList(LOCAL_NOTIFS_KEY);
      playerNotifs.unshift({
        id: `n-${Date.now()}`,
        user_id: b.user_id,
        type: 'booking_noshow',
        title: 'Booking marked no-show',
        body: `Your booking ${b.code} at ${record.turf?.name || 'partner venue'} on ${b.booking_date || b.date} was marked no-show.`,
        data: { booking_id: b.id, turf_id: b.turf_id, code: b.code },
        is_read: false,
        created_at: new Date().toISOString()
      });
      writeJsonList(LOCAL_NOTIFS_KEY, playerNotifs.slice(0, 80));
    }
    return b;
  });
}

export async function fetchPartnerBlocks(sport = 'all') {
  const user = await getCurrentPartnerUser();
  if (!user) return [];
  const record = await getPartnerRecord();
  const turfId = record?.turf?.id;
  if (!turfId) return [];

  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const res = await queryWithRetry({
      table: 'turf_slot_blocks',
      queryName: `partnerBlocks_${turfId}_${sport}`,
      cacheKey: `partner:blocks:${turfId}:${sport}`,
      ttlMs: 10000,
      queryFn: (client) => {
        let q = client.from('turf_slot_blocks').select('*').eq('turf_id', turfId).order('slot_hour', { ascending: true });
        if (sport && sport !== 'all') q = q.eq('sport', sport);
        return q;
      }
    });
    return res.data || [];
  }

  return readJsonList(LOCAL_BLOCKS_KEY)
    .filter((b) => b.turf_id === turfId && (sport === 'all' || b.sport === sport))
    .sort((a, b) => Number(a.slot_hour) - Number(b.slot_hour));
}

export async function fetchPartnerSchedule({ date, sport } = {}) {
  const record = await getPartnerRecord();
  if (!record || !record.turf) return { slots: [], blocks: [] };

  const targetDate = date || localDateStr();
  const sports = record.sports || [];
  const activeSport = sport || sports[0]?.sport || 'badminton';
  const sportCfg = sports.find((s) => s.sport === activeSport) || sports[0] || { sport: activeSport, courts: 1 };
  const totalCourts = Number(sportCfg.courts) || 1;
  const openHour = Number(record.turf.open_hour ?? 6);
  const closeHour = Number(record.turf.close_hour ?? 22);

  const [bookingsRes, blocks] = await Promise.all([
    fetchPartnerBookings({ tab: 'all', sport: activeSport, date: targetDate, limit: 50, offset: 0 }),
    fetchPartnerBlocks(activeSport)
  ]);

  const activeBookings = (bookingsRes.rows || []).filter((b) => ['confirmed', 'checked_in', 'completed'].includes(b.status));
  const slots = [];

  for (let h = openHour; h < closeHour; h++) {
    const hourBookings = activeBookings.filter((b) => b.slot_hour === h);
    const matchingBlocks = blocks.filter((blk) => blockAppliesOnDateHour(blk, targetDate, h));
    const blockedCount = Math.min(totalCourts, matchingBlocks.reduce((sum, blk) => sum + (Number(blk.courts_blocked) || 0), 0));
    const bookedCount = hourBookings.length;
    const openCourts = Math.max(0, totalCourts - bookedCount - blockedCount);

    slots.push({
      hour: h,
      slotLabel: formatHourSlot(`${String(h).padStart(2, '0')}:00`),
      totalCourts,
      bookedCount,
      blockedCount,
      openCourts,
      bookings: hourBookings,
      blocks: matchingBlocks
    });
  }

  return {
    date: targetDate,
    sport: activeSport,
    totalCourts,
    slots,
    blocks,
    stale: Boolean(bookingsRes.stale),
    error: bookingsRes.error
  };
}

export async function blockPartnerSlots({
  sport,
  dates = [],
  hours = [],
  courtsBlocked = 1,
  reason = 'Maintenance',
  isRecurring = false,
  recurrenceDows = [],
  recurrenceEndDate = null
}) {
  const user = await getCurrentPartnerUser();
  if (!user) throw new Error('Please sign in first.');
  const record = await getPartnerRecord(true);
  if (!record?.turf?.id) throw new Error('Venue not found.');
  if (record.partner.status !== 'approved') {
    throw new Error('Only approved partners can block court hours.');
  }

  const sportCfg = (record.sports || []).find((s) => s.sport === sport);
  if (!sportCfg) throw new Error('Select a sport configured at your venue.');
  const totalCourts = Number(sportCfg.courts) || 1;
  const count = Number(courtsBlocked);
  if (!Number.isInteger(count) || count < 1 || count > totalCourts) {
    throw new Error(`Courts to block must be between 1 and ${totalCourts}.`);
  }
  if (!Array.isArray(hours) || hours.length === 0) {
    throw new Error('Select at least one hour to block.');
  }

  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const { data, error } = await mutateWithTimeout({
      table: 'turf_slot_blocks',
      mutationName: 'rpc_block_turf_slots',
      mutateFn: (client) =>
        client.rpc('rpc_block_turf_slots', {
          p_sport: sport,
          p_dates: isRecurring ? [] : dates,
          p_hours: hours.map(Number),
          p_courts_blocked: count,
          p_reason: (reason || 'Maintenance').trim(),
          p_is_recurring: Boolean(isRecurring),
          p_recurrence_dows: isRecurring ? recurrenceDows.map(Number) : null,
          p_recurrence_end_date: isRecurring && recurrenceEndDate ? recurrenceEndDate : null
        })
    });
    if (error) throw new Error(error.message || 'Could not block courts.');
    clearMemoryCache('partner:');
    clearMemoryCache('turf_');
    return data?.blocks || [];
  }

  // Demo Mode
  const allBlocks = readJsonList(LOCAL_BLOCKS_KEY);
  const allBookings = readJsonList(LOCAL_BOOKINGS_KEY).filter(
    (b) => b.turf_id === record.turf.id && b.sport === sport && ['confirmed', 'checked_in'].includes(b.status)
  );
  const created = [];

  if (isRecurring) {
    if (!Array.isArray(recurrenceDows) || recurrenceDows.length === 0) {
      throw new Error('Select at least one weekday for recurring blocks.');
    }
    for (const dow of recurrenceDows) {
      for (const h of hours) {
        const blk = {
          id: `blk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          turf_id: record.turf.id,
          sport,
          block_date: null,
          slot_hour: Number(h),
          courts_blocked: count,
          reason: (reason || 'Maintenance').trim(),
          is_recurring: true,
          recurrence_dow: Number(dow),
          recurrence_end_date: recurrenceEndDate || null,
          created_by: user.id,
          created_at: new Date().toISOString()
        };
        allBlocks.push(blk);
        created.push(blk);
      }
    }
  } else {
    if (!Array.isArray(dates) || dates.length === 0) throw new Error('Select a date to block.');
    for (const d of dates) {
      for (const h of hours) {
        const booked = allBookings.filter((b) => (b.booking_date || b.date) === d && Number(b.slot_hour ?? String(b.slot).slice(0, 2)) === Number(h)).length;
        const alreadyBlocked = allBlocks
          .filter((blk) => blk.turf_id === record.turf.id && blk.sport === sport && blockAppliesOnDateHour(blk, d, Number(h)))
          .reduce((sum, blk) => sum + (Number(blk.courts_blocked) || 0), 0);
        const remaining = Math.max(0, totalCourts - booked - alreadyBlocked);
        if (count > remaining) {
          throw new Error(`Only ${remaining} unbooked courts remain on ${d} at ${formatHourSlot(`${String(h).padStart(2, '0')}:00`)}.`);
        }

        const blk = {
          id: `blk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          turf_id: record.turf.id,
          sport,
          block_date: d,
          slot_hour: Number(h),
          courts_blocked: count,
          reason: (reason || 'Maintenance').trim(),
          is_recurring: false,
          recurrence_dow: null,
          recurrence_end_date: null,
          created_by: user.id,
          created_at: new Date().toISOString()
        };
        allBlocks.push(blk);
        created.push(blk);
      }
    }
  }

  writeJsonList(LOCAL_BLOCKS_KEY, allBlocks);
  return created;
}

export async function unblockPartnerSlots(blockIds) {
  const user = await getCurrentPartnerUser();
  if (!user) throw new Error('Please sign in first.');
  const record = await getPartnerRecord(true);
  if (!record?.turf?.id) throw new Error('Venue not found.');

  const ids = Array.isArray(blockIds) ? blockIds : [blockIds];
  if (!ids.length) return 0;

  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const { data, error } = await mutateWithTimeout({
      table: 'turf_slot_blocks',
      mutationName: 'rpc_unblock_turf_slots',
      mutateFn: (client) => client.rpc('rpc_unblock_turf_slots', { p_block_ids: ids })
    });
    if (error) throw new Error(error.message || 'Could not remove court block.');
    clearMemoryCache('partner:');
    clearMemoryCache('turf_');
    return data?.deleted || 0;
  }

  const allBlocks = readJsonList(LOCAL_BLOCKS_KEY);
  const ownedSet = new Set(ids);
  const remaining = allBlocks.filter((b) => !(ownedSet.has(b.id) && b.turf_id === record.turf.id));
  const deleted = allBlocks.length - remaining.length;
  if (deleted === 0 && allBlocks.some((b) => ownedSet.has(b.id))) {
    throw new Error('Unauthorized: cannot remove another partner venue block.');
  }
  writeJsonList(LOCAL_BLOCKS_KEY, remaining);
  return deleted;
}

export async function fetchPartnerTodaySummary(sport = null) {
  const record = await getPartnerRecord(true);
  if (!record?.turf) return null;

  const today = localDateStr();
  const selectedSport = sport || record.sports?.[0]?.sport || 'badminton';
  const [bookingsRes, schedule] = await Promise.all([
    fetchPartnerBookings({ tab: 'today', sport: 'all', limit: 50, offset: 0 }),
    fetchPartnerSchedule({ date: today, sport: selectedSport })
  ]);

  const rows = bookingsRes.rows || [];
  const activeRows = rows.filter((b) => ['confirmed', 'checked_in', 'completed'].includes(b.status));
  const checkedInCount = rows.filter((b) => ['checked_in', 'completed'].includes(b.status)).length;
  const revenueAtDesk = activeRows.reduce((sum, b) => sum + (Number(b.price) || 0), 0);
  const openCourtHours = schedule.slots.reduce((sum, s) => sum + s.openCourts, 0);

  return {
    today,
    selectedSport,
    todayBookingsCount: activeRows.length,
    checkedInCount,
    revenueAtDesk,
    openCourtHours,
    slots: schedule.slots,
    stale: Boolean(bookingsRes.stale || schedule.stale),
    error: bookingsRes.error || schedule.error
  };
}

/**
 * Fetch 8-week booking trend, busiest hours & sport mix (Phase 4 Insights)
 */
export async function fetchPartnerInsights() {
  const user = await getCurrentPartnerUser();
  if (!user) return null;
  const record = await getPartnerRecord();
  const turfId = record?.turf?.id;
  if (!turfId) return null;

  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const res = await queryWithRetry({
      table: 'turf_bookings',
      queryName: `partnerInsights_${turfId}`,
      cacheKey: `partner:insights:${turfId}`,
      ttlMs: 30000,
      queryFn: (client) => client.rpc('rpc_partner_insights')
    });
    if (res.data) {
      const out = {
        weekly: res.data.weekly || [],
        busiestHours: res.data.busiest_hours || [],
        sportsMix: res.data.sports_mix || [],
        totalBookings: Number(res.data.total_bookings || 0),
        noShowCount: Number(res.data.no_show_count || 0),
        totalRevenue: Number(res.data.total_revenue || 0),
        stale: Boolean(res.fromCache)
      };
      if (!res.fromCache) saveLastGoodSnapshot(user.id, 'insights', out);
      return out;
    }
    const snap = readLastGoodSnapshot(user.id, 'insights');
    if (snap?.payload) return { ...snap.payload, stale: true };
    return null;
  }

  // Demo Mode: aggregate from local bookings across last 8 weeks
  const now = new Date();
  const mondayOffset = (now.getDay() + 6) % 7;
  const currentWeekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset);
  const weekBuckets = [];
  for (let i = 7; i >= 0; i--) {
    const d = new Date(currentWeekStart);
    d.setDate(d.getDate() - i * 7);
    const key = localDateStr(d);
    weekBuckets.push({ week_start: key, bookings: 0, revenue: 0 });
  }
  const minDate = weekBuckets[0].week_start;
  const bookings = readJsonList(LOCAL_BOOKINGS_KEY)
    .filter((b) => b.turf_id === turfId)
    .map(sanitizePartnerBookingRow)
    .filter((b) => b.booking_date >= minDate);

  const active = bookings.filter((b) => ['confirmed', 'checked_in', 'completed'].includes(b.status));
  const noShowCount = bookings.filter((b) => b.status === 'no_show').length;

  const hourCounts = new Map();
  const sportStats = new Map();

  active.forEach((b) => {
    const [y, m, dd] = b.booking_date.split('-').map(Number);
    const bd = new Date(y, m - 1, dd);
    const mOff = (bd.getDay() + 6) % 7;
    bd.setDate(bd.getDate() - mOff);
    const wkKey = localDateStr(bd);
    const bucket = weekBuckets.find((w) => w.week_start === wkKey) || weekBuckets[weekBuckets.length - 1];
    if (bucket) {
      bucket.bookings += 1;
      bucket.revenue += Number(b.price) || 0;
    }

    hourCounts.set(b.slot_hour, (hourCounts.get(b.slot_hour) || 0) + 1);
    const sp = sportStats.get(b.sport) || { sport: b.sport, bookings: 0, revenue: 0 };
    sp.bookings += 1;
    sp.revenue += Number(b.price) || 0;
    sportStats.set(b.sport, sp);
  });

  const busiestHours = [...hourCounts.entries()]
    .map(([slot_hour, count]) => ({ slot_hour, bookings: count }))
    .sort((a, b) => b.bookings - a.bookings || a.slot_hour - b.slot_hour)
    .slice(0, 5);

  const sportsMix = [...sportStats.values()].sort((a, b) => b.bookings - a.bookings);
  const totalRevenue = active.reduce((s, b) => s + (Number(b.price) || 0), 0);

  return {
    weekly: weekBuckets,
    busiestHours,
    sportsMix,
    totalBookings: active.length,
    noShowCount,
    totalRevenue,
    stale: false
  };
}

/**
 * Subscribe to live bookings & court blocks updates for the current partner's venue.
 * Unsubscribes cleanly on route leave and refreshes on browser reconnect.
 */
export function subscribeToPartnerBookings(turfId, onChange) {
  if (!turfId || typeof onChange !== 'function') return () => {};

  if (getApiClient() && !isPartnerDemoMode()) {
    const unsubBookings = subscribeToTable({
      table: 'turf_bookings',
      filter: `turf_id=eq.${turfId}`,
      onEvent: () => {
        clearMemoryCache('partner:bookings:');
        onChange();
      },
      onReconnect: () => onChange()
    });
    const unsubBlocks = subscribeToTable({
      table: 'turf_slot_blocks',
      filter: `turf_id=eq.${turfId}`,
      onEvent: () => {
        clearMemoryCache('partner:blocks:');
        onChange();
      },
      onReconnect: () => onChange()
    });
    const onOnline = () => onChange();
    window.addEventListener('online', onOnline);
    return () => {
      try { unsubBookings(); } catch (e) {}
      try { unsubBlocks(); } catch (e) {}
      window.removeEventListener('online', onOnline);
    };
  }

  let debounce = null;
  const onStorage = (e) => {
    if (!e.key) return;
    if ([LOCAL_BOOKINGS_KEY, LOCAL_BLOCKS_KEY, 'apex_partner_notifications'].includes(e.key)) {
      clearTimeout(debounce);
      debounce = setTimeout(() => onChange(), 180);
    }
  };
  const onOnline = () => onChange();
  window.addEventListener('storage', onStorage);
  window.addEventListener('online', onOnline);
  return () => {
    clearTimeout(debounce);
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('online', onOnline);
  };
}
