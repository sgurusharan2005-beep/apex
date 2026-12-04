/**
 * APEX Partner Venue Management Service (Phase 2)
 *
 * - Backend production mode: calls `rpc_update_partner_venue` and
 *   `rpc_toggle_venue_active` via `mutateWithTimeout` (no blind write retries).
 * - Demo mode: persists to `apex_partner_record_*` and syncs live into
 *   `apex_local_turfs` so Player App updates immediately on the same origin.
 */

import { getApiClient, mutateWithTimeout } from '../../../apex-pwa/js/db.js';
import { getSportById } from '../../../apex-pwa/js/sports.js';
import { normalizeTurfRecord } from '../../../apex-pwa/js/services/turfs.js';
import {
  getCurrentPartnerUser,
  getPartnerRecord,
  saveLocalPartnerRecord,
  setActivePartnerRecord,
  isPartnerDemoMode
} from '../partner-auth.js';
import { syncApprovedTurfToSharedCatalog } from '../partner-demo-seed.js';

const LAST_VENUE_CACHE_KEY = 'apex_partner_last_good_venue_';

function saveLastGoodSnapshot(userId, record) {
  try {
    localStorage.setItem(
      `${LAST_VENUE_CACHE_KEY}${userId}`,
      JSON.stringify({ record, savedAt: Date.now() })
    );
  } catch (e) {}
}

function readLastGoodSnapshot(userId) {
  try {
    const raw = localStorage.getItem(`${LAST_VENUE_CACHE_KEY}${userId}`);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

export async function fetchPartnerVenueState({ force = true } = {}) {
  const user = await getCurrentPartnerUser();
  if (!user) return { record: null, stale: false, error: null };

  try {
    const record = await getPartnerRecord(force);
    if (record) {
      saveLastGoodSnapshot(user.id, record);
      return { record, stale: false, error: null };
    }
    throw new Error('Could not load your venue record.');
  } catch (err) {
    const fallback = readLastGoodSnapshot(user.id);
    if (fallback?.record) {
      return { record: fallback.record, stale: true, cachedAt: fallback.savedAt, error: err };
    }
    return { record: null, stale: false, error: err };
  }
}

export function validateVenuePayload(payload) {
  const name = (payload.name || '').trim();
  const address = (payload.address || '').trim();
  const area = (payload.area || '').trim();
  const city = (payload.city || '').trim();
  const pinCode = (payload.pin_code || '').trim();
  const mapsUrl = (payload.maps_url || '').trim();
  const openHour = Number(payload.open_hour);
  const closeHour = Number(payload.close_hour);
  const sports = Array.isArray(payload.sports) ? payload.sports : [];
  const photos = Array.isArray(payload.photos) ? payload.photos.filter(Boolean) : [];

  if (name.length < 2 || name.length > 80) throw new Error('Venue name must be 2 to 80 characters.');
  if (address.length < 5) throw new Error('Enter a complete street address (at least 5 characters).');
  if (area.length < 2 || city.length < 2) throw new Error('Enter both area/locality and city.');
  if (!/^\d{6}$/.test(pinCode)) throw new Error('Enter a valid 6-digit PIN code.');
  if (mapsUrl && !/^https?:\/\//i.test(mapsUrl)) throw new Error('Google Maps link must start with http:// or https://.');
  if (!Number.isInteger(openHour) || !Number.isInteger(closeHour) || closeHour <= openHour) {
    throw new Error('Closing hour must be after opening hour.');
  }
  if (!sports.length) throw new Error('Select at least 1 sport offered at your venue.');

  for (const s of sports) {
    if (!getSportById(s.sport)) throw new Error(`Unsupported sport: ${s.sport}`);
    if (!Number.isInteger(Number(s.courts)) || Number(s.courts) < 1 || Number(s.courts) > 50) {
      throw new Error(`Courts for ${getSportById(s.sport)?.name || s.sport} must be between 1 and 50.`);
    }
    if (String(s.surface || '').trim().length < 2) {
      throw new Error(`Enter the surface type for ${getSportById(s.sport)?.name || s.sport}.`);
    }
    if (!Number.isInteger(Number(s.price_per_hour)) || Number(s.price_per_hour) <= 0) {
      throw new Error(`Enter a valid ₹ hourly price (> 0) for ${getSportById(s.sport)?.name || s.sport}.`);
    }
  }

  if (photos.length < 1 || photos.length > 6) {
    throw new Error('Keep between 1 and 6 venue photos.');
  }
}

export async function updatePartnerVenue(payload) {
  const user = await getCurrentPartnerUser();
  if (!user) throw new Error('Please sign in first.');

  validateVenuePayload(payload);

  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const { data, error } = await mutateWithTimeout({
      table: 'turfs',
      mutationName: 'rpc_update_partner_venue',
      mutateFn: (client) => client.rpc('rpc_update_partner_venue', { p_payload: payload })
    });
    if (error) throw new Error(error.message || 'Could not update venue details.');
    const refreshed = {
      partner: data.partner,
      turf: data.turf,
      sports: Array.isArray(data.sports) ? data.sports : []
    };
    setActivePartnerRecord(user, refreshed);
    saveLastGoodSnapshot(user.id, refreshed);
    return refreshed;
  }

  // Demo Mode update + immediate player catalog sync
  const current = await getPartnerRecord(true);
  if (!current) throw new Error('Partner record not found.');

  const sports = payload.sports.map((s) => ({
    sport: s.sport,
    courts: Number(s.courts),
    surface: String(s.surface).trim(),
    price_per_hour: Number(s.price_per_hour)
  }));

  current.turf.name = payload.name.trim();
  current.turf.description = (payload.description || '').trim();
  current.turf.address = payload.address.trim();
  current.turf.area = payload.area.trim();
  current.turf.city = payload.city.trim();
  current.turf.pin_code = payload.pin_code.trim();
  current.turf.maps_url = (payload.maps_url || '').trim();
  current.turf.open_hour = Number(payload.open_hour);
  current.turf.close_hour = Number(payload.close_hour);
  current.turf.amenities = Array.isArray(payload.amenities) ? payload.amenities : [];
  current.turf.photos = Array.isArray(payload.photos) ? payload.photos.filter(Boolean) : [];
  current.turf.price_per_hour = Math.min(...sports.map((s) => s.price_per_hour));
  current.turf.courts = sports.reduce((sum, s) => sum + s.courts, 0);
  current.turf.surface = sports[0]?.surface || 'Standard court';
  current.turf.sports = sports.map((s) => s.sport);
  current.turf.updated_at = new Date().toISOString();
  current.sports = sports;

  const saved = saveLocalPartnerRecord(user.id, current);
  if (saved.partner.status === 'approved') {
    syncApprovedTurfToSharedCatalog(saved);
  }
  setActivePartnerRecord(user, saved);
  saveLastGoodSnapshot(user.id, saved);
  return saved;
}

export async function toggleVenueActive(isActive) {
  const user = await getCurrentPartnerUser();
  if (!user) throw new Error('Please sign in first.');

  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const { data, error } = await mutateWithTimeout({
      table: 'turfs',
      mutationName: 'rpc_toggle_venue_active',
      mutateFn: (client) => client.rpc('rpc_toggle_venue_active', { p_is_active: Boolean(isActive) })
    });
    if (error) throw new Error(error.message || 'Could not update venue visibility.');
    const refreshed = {
      partner: data.partner,
      turf: data.turf,
      sports: Array.isArray(data.sports) ? data.sports : []
    };
    setActivePartnerRecord(user, refreshed);
    saveLastGoodSnapshot(user.id, refreshed);
    return refreshed;
  }

  const current = await getPartnerRecord(true);
  if (!current) throw new Error('Partner record not found.');
  if (current.partner.status !== 'approved') {
    throw new Error('Only verified partners can publish or pause their venue.');
  }

  current.turf.is_active = Boolean(isActive);
  current.turf.updated_at = new Date().toISOString();
  const saved = saveLocalPartnerRecord(user.id, current);
  syncApprovedTurfToSharedCatalog(saved);
  setActivePartnerRecord(user, saved);
  saveLastGoodSnapshot(user.id, saved);
  return saved;
}

/**
 * Convert a partner record (+ optional live form overrides) into the exact normalized
 * player turf object expected by apex-pwa's `renderTurfDetailContent()`.
 */
export function toNormalizedPreviewTurf(record, overrides = null) {
  const t = record?.turf || {};
  const sportsRows = Array.isArray(overrides?.sports) ? overrides.sports : (record?.sports || []);
  const computedCourts = sportsRows.reduce((s, r) => s + (Number(r.courts) || 0), 0) || t.courts || 1;
  const computedMinPrice = sportsRows.length
    ? Math.min(...sportsRows.map((s) => Number(s.price_per_hour) || 300))
    : (t.price_per_hour || 300);
  const merged = {
    ...t,
    name: overrides?.name ?? t.name,
    description: overrides?.description ?? t.description,
    address: overrides?.address ?? t.address,
    area: overrides?.area ?? t.area,
    city: overrides?.city ?? t.city,
    pin_code: overrides?.pin_code ?? t.pin_code,
    maps_url: overrides?.maps_url ?? t.maps_url,
    open_hour: overrides?.open_hour ?? t.open_hour ?? 6,
    close_hour: overrides?.close_hour ?? t.close_hour ?? 22,
    amenities: overrides?.amenities ?? t.amenities ?? [],
    photos: overrides?.photos ?? t.photos ?? [],
    courts: computedCourts,
    price_per_hour: computedMinPrice,
    surface: sportsRows[0]?.surface || t.surface || 'Standard court',
    turf_sports: sportsRows,
    sports: sportsRows.map((s) => s.sport)
  };
  return normalizeTurfRecord(merged);
}
