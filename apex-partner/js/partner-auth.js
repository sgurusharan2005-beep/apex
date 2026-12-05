/**
 * APEX Partner Authentication, Registration & Completion Service
 *
 * - Reuses shared AuthAdapter, BackendAuthAdapter, DemoOtpAuthAdapter (isolated 'apex_partner_' keys),
 *   db.js reliability primitives (queryWithRetry / mutateWithTimeout), and sports.js
 * - Computes 5-step (20% each) completion strictly from saved DB/local rows
 * - Handles venue-photos (public) and partner-docs (private) uploads
 */

import { config, isBackendConfigured } from '../../apex-pwa/js/config.js';
import { getApiClient, queryWithRetry, mutateWithTimeout, resetSessionReady, clearMemoryCache } from '../../apex-pwa/js/db.js';
import { normalizePhoneNumber } from '../../apex-pwa/js/auth.js';
import { BackendAuthAdapter } from '../../apex-pwa/js/auth/backend-adapter.js';
import { DemoOtpAuthAdapter, DEMO_TEST_PHONE_NUMBERS } from '../../apex-pwa/js/auth/demo-adapter.js';
import { getSportById } from '../../apex-pwa/js/sports.js';
import { clearLocalPushSubscriptions } from '../../apex-pwa/js/services/web-push.js';

export { normalizePhoneNumber };
export const PARTNER_TEST_PHONE_NUMBERS = DEMO_TEST_PHONE_NUMBERS;

export const PARTNER_AMENITIES = [
  'AC',
  'Parking',
  'Washroom',
  'Changing room',
  'Drinking water',
  'Equipment rental',
  'Lighting',
  'Cafe',
  'First aid'
];

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PIN_REGEX = /^\d{6}$/;
const MAPS_URL_REGEX = /^https?:\/\/(www\.)?(google\.com\/maps|maps\.google\.|maps\.app\.goo\.gl|goo\.gl\/maps)/i;

let partnerAdapter = null;
let activePartnerUser = null;
let activePartnerRecord = null;
const partnerAuthListeners = new Set();

export function getPartnerAuthAdapter() {
  if (partnerAdapter) return partnerAdapter;
  if (config.demoAuth || !isBackendConfigured()) {
    partnerAdapter = new DemoOtpAuthAdapter({ storagePrefix: 'apex_partner_' });
  } else {
    partnerAdapter = new BackendAuthAdapter();
  }
  return partnerAdapter;
}

export function isPartnerDemoMode() {
  const adapter = getPartnerAuthAdapter();
  return typeof adapter.isDemo === 'function' && adapter.isDemo();
}

export function onPartnerAuthChange(fn) {
  partnerAuthListeners.add(fn);
  return () => partnerAuthListeners.delete(fn);
}

function notifyPartnerAuth(user, record) {
  partnerAuthListeners.forEach((fn) => {
    try {
      fn({ user, record });
    } catch (e) {
      console.error('[APEX Partner Auth Listener]', e);
    }
  });
}

export function setActivePartnerRecord(user, record) {
  activePartnerRecord = record || null;
  clearMemoryCache('partner:');
  notifyPartnerAuth(user, activePartnerRecord);
  return activePartnerRecord;
}

export async function getCurrentPartnerUser(forceRefresh = false) {
  if (activePartnerUser && !forceRefresh) return activePartnerUser;
  const adapter = getPartnerAuthAdapter();
  try {
    const user = await adapter.getCurrentUser();
    activePartnerUser = user || null;
    return activePartnerUser;
  } catch (e) {
    activePartnerUser = null;
    return null;
  }
}

export async function sendPartnerOtp(phone) {
  const formatted = normalizePhoneNumber(phone);
  if (!formatted || formatted.length !== 13) {
    throw new Error('Please enter a valid 10-digit mobile number.');
  }
  return getPartnerAuthAdapter().sendCode(formatted);
}

export async function verifyPartnerOtp(phone, token) {
  const formatted = normalizePhoneNumber(phone);
  const res = await getPartnerAuthAdapter().verifyCode(formatted, String(token || '').trim());
  activePartnerUser = res.user;
  const record = await getPartnerRecord(true);
  notifyPartnerAuth(activePartnerUser, record);
  return { success: true, user: res.user, record };
}

export async function signOutPartner() {
  try {
    await clearLocalPushSubscriptions();
  } catch (e) {
    console.warn('[APEX Partner Auth] Push subscription cleanup warning:', e.message || e);
  }
  await getPartnerAuthAdapter().signOut();
  activePartnerUser = null;
  activePartnerRecord = null;
  resetSessionReady();
  clearMemoryCache('partner:');
  notifyPartnerAuth(null, null);
}

export async function switchPartnerAccount() {
  const adapter = getPartnerAuthAdapter();
  if (typeof adapter.switchAccount === 'function') {
    await adapter.switchAccount();
    activePartnerUser = null;
    activePartnerRecord = null;
    clearMemoryCache('partner:');
    notifyPartnerAuth(null, null);
  } else {
    await signOutPartner();
  }
}

/**
 * Empty baseline partner record
 */
function emptyPartnerRecord(user) {
  return {
    partner: {
      id: user.id,
      business_name: '',
      contact_name: '',
      contact_phone: user.phone || '',
      business_email: '',
      gstin: '',
      proof_doc_path: '',
      proof_doc_name: '',
      proof_doc_type: '',
      proof_doc_size: 0,
      status: 'draft',
      rejection_reason: null,
      agreement_accepted: false,
      completion_percentage: 0,
      submitted_at: null,
      reviewed_at: null
    },
    turf: {
      id: `turf-p-${String(user.id).replace(/[^a-zA-Z0-9]/g, '')}`,
      owner_partner_id: user.id,
      name: '',
      address: '',
      area: '',
      city: 'Chennai',
      pin_code: '',
      maps_url: '',
      open_hour: 6,
      close_hour: 22,
      amenities: [],
      photos: [],
      is_active: false,
      rating: 4.5
    },
    sports: []
  };
}

/**
 * Compute completion percentage strictly from saved row data (5 steps * 20% = 100%)
 */
export function calculatePartnerCompletion(record) {
  if (!record || !record.partner) return 0;
  const p = record.partner;
  const t = record.turf || {};
  const sports = Array.isArray(record.sports) ? record.sports : [];
  let pct = 0;

  // Step 1: BUSINESS (20%)
  const bName = (p.business_name || '').trim();
  const cName = (p.contact_name || '').trim();
  const cPhone = (p.contact_phone || '').trim();
  const bEmail = (p.business_email || '').trim();
  const gstin = (p.gstin || '').trim();
  if (
    bName.length >= 2 && bName.length <= 60 &&
    cName.length >= 2 &&
    cPhone.length >= 10 &&
    EMAIL_REGEX.test(bEmail) &&
    (!gstin || GSTIN_REGEX.test(gstin))
  ) {
    pct += 20;
  }

  // Step 2: LOCATION (20%)
  const vName = (t.name || '').trim();
  const addr = (t.address || '').trim();
  const area = (t.area || '').trim();
  const city = (t.city || '').trim();
  const pin = (t.pin_code || '').trim();
  const maps = (t.maps_url || '').trim();
  if (
    vName.length >= 2 &&
    addr.length >= 5 &&
    area.length >= 2 &&
    city.length >= 2 &&
    PIN_REGEX.test(pin) &&
    (!maps || MAPS_URL_REGEX.test(maps))
  ) {
    pct += 20;
  }

  // Step 3: SPORTS & COURTS (20%)
  const hasValidSports =
    sports.length > 0 &&
    sports.every(
      (s) =>
        Boolean(getSportById(s.sport)) &&
        Number.isInteger(Number(s.courts)) &&
        Number(s.courts) >= 1 &&
        Number(s.courts) <= 50 &&
        String(s.surface || '').trim().length >= 2
    );
  if (hasValidSports) {
    pct += 20;
  }

  // Step 4: HOURS & PRICING (20%)
  const openH = Number(t.open_hour);
  const closeH = Number(t.close_hour);
  const hasValidHours =
    Number.isInteger(openH) &&
    Number.isInteger(closeH) &&
    openH >= 0 &&
    openH <= 23 &&
    closeH >= 1 &&
    closeH <= 24 &&
    closeH > openH;
  const hasValidPrices =
    hasValidSports &&
    sports.every((s) => Number.isInteger(Number(s.price_per_hour)) && Number(s.price_per_hour) > 0);
  if (hasValidHours && hasValidPrices) {
    pct += 20;
  }

  // Step 5: PHOTOS (1..6) & PROOF DOC (20%)
  const photos = Array.isArray(t.photos) ? t.photos : [];
  if (photos.length >= 1 && photos.length <= 6 && String(p.proof_doc_path || '').trim().length > 0) {
    pct += 20;
  }

  return pct;
}

export function getPartnerStepStatuses(record) {
  const p = record?.partner || {};
  const t = record?.turf || {};
  const sports = Array.isArray(record?.sports) ? record.sports : [];
  const photos = Array.isArray(t.photos) ? t.photos : [];

  const step1 =
    (p.business_name || '').trim().length >= 2 &&
    (p.business_name || '').trim().length <= 60 &&
    (p.contact_name || '').trim().length >= 2 &&
    (p.contact_phone || '').trim().length >= 10 &&
    EMAIL_REGEX.test((p.business_email || '').trim()) &&
    (!(p.gstin || '').trim() || GSTIN_REGEX.test((p.gstin || '').trim()));

  const step2 =
    (t.name || '').trim().length >= 2 &&
    (t.address || '').trim().length >= 5 &&
    (t.area || '').trim().length >= 2 &&
    (t.city || '').trim().length >= 2 &&
    PIN_REGEX.test((t.pin_code || '').trim()) &&
    (!(t.maps_url || '').trim() || MAPS_URL_REGEX.test((t.maps_url || '').trim()));

  const step3 =
    sports.length > 0 &&
    sports.every((s) => Boolean(getSportById(s.sport)) && Number(s.courts) >= 1 && Number(s.courts) <= 50 && String(s.surface || '').trim().length >= 2);

  const openH = Number(t.open_hour);
  const closeH = Number(t.close_hour);
  const step4 =
    step3 &&
    Number.isInteger(openH) &&
    Number.isInteger(closeH) &&
    closeH > openH &&
    sports.every((s) => Number.isInteger(Number(s.price_per_hour)) && Number(s.price_per_hour) > 0);

  const step5 = photos.length >= 1 && photos.length <= 6 && String(p.proof_doc_path || '').trim().length > 0;

  return [step1, step2, step3, step4, step5];
}

export function getNextIncompletePartnerStep(record) {
  const flags = getPartnerStepStatuses(record);
  const idx = flags.findIndex((done) => !done);
  return idx === -1 ? 5 : idx;
}

function readLocalPartnerRecord(userId) {
  try {
    const raw = localStorage.getItem(`apex_partner_record_${userId}`);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

export function saveLocalPartnerRecord(userId, record) {
  const copy = JSON.parse(JSON.stringify(record));
  copy.partner.completion_percentage = calculatePartnerCompletion(copy);
  localStorage.setItem(`apex_partner_record_${userId}`, JSON.stringify(copy));
  return copy;
}

/**
 * Fetch current partner's saved record (partners + turfs + turf_sports)
 */
export async function getPartnerRecord(forceRefresh = false) {
  if (activePartnerRecord && !forceRefresh) return activePartnerRecord;

  const user = await getCurrentPartnerUser();
  if (!user) {
    activePartnerRecord = null;
    return null;
  }

  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const { data: partnerData } = await queryWithRetry({
      table: 'partners',
      queryName: `getPartner_${user.id}`,
      cacheKey: `partner:record:${user.id}`,
      queryFn: (client) =>
        client
          .from('partners')
          .select('*')
          .eq('id', user.id)
          .maybeSingle()
    });

    if (partnerData && partnerData.id) {
      const { data: turfData } = await queryWithRetry({
        table: 'turfs',
        queryName: `getPartnerTurf_${user.id}`,
        cacheKey: `partner:turf:${user.id}`,
        queryFn: (client) =>
          client
            .from('turfs')
            .select('*')
            .eq('owner_partner_id', user.id)
            .maybeSingle()
      });

      let sportsData = [];
      if (turfData && turfData.id) {
        const { data: sp } = await queryWithRetry({
          table: 'turf_sports',
          queryName: `getPartnerTurfSports_${turfData.id}`,
          cacheKey: `partner:sports:${turfData.id}`,
          queryFn: (client) =>
            client
              .from('turf_sports')
              .select('*')
              .eq('turf_id', turfData.id)
        });
        if (Array.isArray(sp)) sportsData = sp;
      }

      const base = emptyPartnerRecord(user);
      const merged = {
        partner: { ...base.partner, ...partnerData },
        turf: turfData && turfData.id ? { ...base.turf, ...turfData } : base.turf,
        sports: sportsData
      };
      merged.partner.completion_percentage = calculatePartnerCompletion(merged);
      activePartnerRecord = merged;
      return activePartnerRecord;
    }
  }

  // Demo mode / local fallback
  const local = readLocalPartnerRecord(user.id);
  if (local && local.partner?.id === user.id) {
    local.partner.completion_percentage = calculatePartnerCompletion(local);
    activePartnerRecord = local;
    return activePartnerRecord;
  }

  activePartnerRecord = emptyPartnerRecord(user);
  return activePartnerRecord;
}

/**
 * Validate and persist a single wizard step (1..5)
 */
export async function savePartnerStep(stepNumber, payload) {
  const user = await getCurrentPartnerUser();
  if (!user) throw new Error('Please sign in to continue.');

  const current = (await getPartnerRecord(true)) || emptyPartnerRecord(user);
  if (current.partner.id !== user.id) {
    throw new Error('Unauthorized: You can only edit your own partner account.');
  }
  if (!['draft', 'rejected'].includes(current.partner.status)) {
    throw new Error(`Registration cannot be edited while status is ${current.partner.status}.`);
  }

  // Validate per step
  if (stepNumber === 1) {
    const bName = String(payload.business_name || '').trim();
    const cName = String(payload.contact_name || '').trim();
    const bEmail = String(payload.business_email || '').trim().toLowerCase();
    const gstin = String(payload.gstin || '').trim().toUpperCase();
    if (bName.length < 2 || bName.length > 60) throw new Error('Business name must be 2 to 60 characters.');
    if (cName.length < 2 || cName.length > 50) throw new Error('Contact person name must be 2 to 50 characters.');
    if (!EMAIL_REGEX.test(bEmail)) throw new Error('Please enter a valid business email address.');
    if (gstin && !GSTIN_REGEX.test(gstin)) throw new Error('Invalid GSTIN format (15-character alphanumeric code).');

    current.partner = {
      ...current.partner,
      business_name: bName,
      contact_name: cName,
      contact_phone: user.phone || current.partner.contact_phone,
      business_email: bEmail,
      gstin
    };
  } else if (stepNumber === 2) {
    const vName = String(payload.venue_name || '').trim();
    const address = String(payload.address || '').trim();
    const area = String(payload.area || '').trim();
    const city = String(payload.city || '').trim();
    const pin = String(payload.pin_code || '').trim();
    const maps = String(payload.maps_url || '').trim();
    if (vName.length < 2 || vName.length > 80) throw new Error('Venue name must be 2 to 80 characters.');
    if (address.length < 5) throw new Error('Please enter the complete venue street address.');
    if (area.length < 2) throw new Error('Please enter the locality / area.');
    if (city.length < 2) throw new Error('Please enter the city.');
    if (!PIN_REGEX.test(pin)) throw new Error('PIN code must be exactly 6 digits.');
    if (maps && !MAPS_URL_REGEX.test(maps)) throw new Error('Please enter a valid Google Maps link (e.g. https://maps.google.com/...).');

    current.turf = {
      ...current.turf,
      name: vName,
      address,
      area,
      city,
      pin_code: pin,
      maps_url: maps
    };
  } else if (stepNumber === 3) {
    const list = Array.isArray(payload.sports) ? payload.sports : [];
    if (list.length === 0) throw new Error('Please select at least one sport offered at your venue.');
    const existingPrices = new Map((current.sports || []).map((s) => [s.sport, s.price_per_hour]));
    const cleanSports = list.map((item) => {
      const sp = getSportById(item.sport);
      if (!sp) throw new Error(`Unsupported sport: ${item.sport}`);
      const courts = Number(item.courts);
      if (!Number.isInteger(courts) || courts < 1 || courts > 50) {
        throw new Error(`${sp.name}: number of courts/lanes/tables must be 1 to 50.`);
      }
      const surface = String(item.surface || '').trim();
      if (surface.length < 2) {
        throw new Error(`${sp.name}: please enter the court/surface type.`);
      }
      return {
        turf_id: current.turf.id,
        sport: sp.id,
        courts,
        surface,
        price_per_hour: existingPrices.get(sp.id) || Number(item.price_per_hour) || 0
      };
    });
    current.sports = cleanSports;
    current.turf.sports = cleanSports.map((s) => s.sport);
    current.turf.courts = Math.max(...cleanSports.map((s) => s.courts));
    current.turf.surface = cleanSports[0].surface;
  } else if (stepNumber === 4) {
    const openHour = Number(payload.open_hour);
    const closeHour = Number(payload.close_hour);
    if (!Number.isInteger(openHour) || openHour < 0 || openHour > 23) throw new Error('Select a valid opening hour.');
    if (!Number.isInteger(closeHour) || closeHour < 1 || closeHour > 24 || closeHour <= openHour) {
      throw new Error('Closing hour must be after opening hour.');
    }
    const prices = payload.prices || {};
    if (!current.sports || current.sports.length === 0) {
      throw new Error('Please select sports in Step 3 before setting prices.');
    }
    current.sports = current.sports.map((s) => {
      const price = Number(prices[s.sport]);
      if (!Number.isInteger(price) || price <= 0) {
        const spName = getSportById(s.sport)?.name || s.sport;
        throw new Error(`Enter a valid positive whole-rupee price per hour for ${spName}.`);
      }
      return { ...s, price_per_hour: price };
    });
    current.turf.open_hour = openHour;
    current.turf.close_hour = closeHour;
    current.turf.price_per_hour = Math.min(...current.sports.map((s) => s.price_per_hour));
    current.turf.amenities = Array.isArray(payload.amenities) ? payload.amenities : [];
  } else if (stepNumber === 5) {
    const photos = Array.isArray(payload.photos) ? payload.photos.filter(Boolean) : [];
    if (photos.length < 1 || photos.length > 6) {
      throw new Error('Please upload between 1 and 6 venue photos.');
    }
    const docPath = String(payload.proof_doc_path || '').trim();
    if (!docPath) {
      throw new Error('Please upload an ownership or business proof document.');
    }
    current.turf.photos = photos;
    current.partner.proof_doc_path = docPath;
    current.partner.proof_doc_name = String(payload.proof_doc_name || 'proof');
    current.partner.proof_doc_type = String(payload.proof_doc_type || 'application/pdf');
    current.partner.proof_doc_size = Number(payload.proof_doc_size) || 0;
  }

  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const rpcPayload = stepNumber === 4 ? { ...payload, prices: Object.fromEntries(current.sports.map((s) => [s.sport, s.price_per_hour])) } : payload;
    const { data, error } = await mutateWithTimeout({
      table: 'partners',
      mutationName: `rpc_save_partner_step_${stepNumber}`,
      mutateFn: (client) =>
        client.rpc('rpc_save_partner_step', {
          p_step: stepNumber,
          p_payload: { ...rpcPayload, contact_phone: user.phone || current.partner.contact_phone }
        })
    });
    if (error) throw error;
    if (data && data.partner) {
      const refreshed = {
        partner: data.partner,
        turf: data.turf || current.turf,
        sports: Array.isArray(data.sports) ? data.sports : current.sports
      };
      refreshed.partner.completion_percentage = calculatePartnerCompletion(refreshed);
      activePartnerRecord = refreshed;
      clearMemoryCache('partner:');
      notifyPartnerAuth(user, activePartnerRecord);
      return activePartnerRecord;
    }
  }

  // Demo Mode persistence
  activePartnerRecord = saveLocalPartnerRecord(user.id, current);
  notifyPartnerAuth(user, activePartnerRecord);
  return activePartnerRecord;
}

/**
 * Submit 100%-complete registration for verification
 */
export async function submitPartnerForReview(agreementAccepted) {
  const user = await getCurrentPartnerUser();
  if (!user) throw new Error('Please sign in first.');
  if (!agreementAccepted) throw new Error('Please confirm the partner declaration checkbox before submitting.');

  const current = await getPartnerRecord(true);
  const pct = calculatePartnerCompletion(current);
  if (pct < 100) {
    throw new Error(`Registration is ${pct}% complete. Finish all 5 steps before submitting.`);
  }
  if (!['draft', 'rejected'].includes(current.partner.status)) {
    throw new Error(`Cannot submit while status is ${current.partner.status}.`);
  }

  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const { data, error } = await mutateWithTimeout({
      table: 'partners',
      mutationName: 'rpc_submit_partner_for_review',
      mutateFn: (client) => client.rpc('rpc_submit_partner_for_review', { p_agreement_accepted: true })
    });
    if (error) throw error;
    clearMemoryCache('partner:');
    activePartnerRecord = { ...current, partner: data };
    notifyPartnerAuth(user, activePartnerRecord);
    return activePartnerRecord;
  }

  current.partner.status = 'pending_review';
  current.partner.agreement_accepted = true;
  current.partner.rejection_reason = null;
  current.partner.submitted_at = new Date().toISOString();
  activePartnerRecord = saveLocalPartnerRecord(user.id, current);
  notifyPartnerAuth(user, activePartnerRecord);
  return activePartnerRecord;
}

/**
 * Upload compressed venue photo (< 1 MB) to public venue-photos/{partner_id}/ bucket
 */
export async function uploadVenuePhotoBlob(blob, onProgress) {
  const user = await getCurrentPartnerUser();
  if (!user) throw new Error('Must be signed in to upload venue photos.');
  if (blob.size > 1024 * 1024) throw new Error('Compressed photo still exceeds 1 MB.');

  const filePath = `${user.id}/photo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.jpg`;
  const sb = getApiClient();

  if (sb && !isPartnerDemoMode()) {
    if (typeof onProgress === 'function') onProgress(30);
    const { data: uploaded, error } = await sb.storage.from('venue-photos').upload(filePath, blob, {
      contentType: 'image/jpeg',
      upsert: false
    });
    if (error) throw error;
    if (typeof onProgress === 'function') onProgress(85);
    // Prefer the API's absolute URL: the venue check requires https?:// links
    const url = uploaded?.publicUrl || sb.storage.from('venue-photos').getPublicUrl(filePath).data?.publicUrl;
    if (typeof onProgress === 'function') onProgress(100);
    return url || '';
  }

  if (typeof onProgress === 'function') onProgress(50);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof onProgress === 'function') onProgress(100);
      resolve(reader.result);
    };
    reader.onerror = () => reject(new Error('Could not process photo.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Upload ownership / business proof document (< 3 MB) to PRIVATE partner-docs/{partner_id}/ bucket
 */
export async function uploadPartnerProofDoc(file, onProgress) {
  const user = await getCurrentPartnerUser();
  if (!user) throw new Error('Must be signed in to upload proof document.');

  const allowed = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
  if (!allowed.includes(file.type)) {
    throw new Error('Proof document must be a JPG, PNG, WebP image, or PDF.');
  }
  if (file.size > 3 * 1024 * 1024) {
    throw new Error('Proof document must be under 3 MB.');
  }

  const ext = file.type === 'application/pdf' ? 'pdf' : file.type.split('/')[1] || 'jpg';
  const filePath = `${user.id}/proof_${Date.now()}.${ext}`;
  const sb = getApiClient();

  if (sb && !isPartnerDemoMode()) {
    if (typeof onProgress === 'function') onProgress(35);
    const { error } = await sb.storage.from('partner-docs').upload(filePath, file, {
      contentType: file.type,
      upsert: true
    });
    if (error) throw error;
    if (typeof onProgress === 'function') onProgress(100);
    return {
      path: filePath,
      name: file.name,
      type: file.type,
      size: file.size
    };
  }

  if (typeof onProgress === 'function') onProgress(60);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof onProgress === 'function') onProgress(100);
      localStorage.setItem(`apex_partner_private_doc_${user.id}`, reader.result);
      resolve({
        path: `private://${filePath}`,
        name: file.name,
        type: file.type,
        size: file.size
      });
    };
    reader.onerror = () => reject(new Error('Could not read proof document.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Owner-only access to private proof document (enforces strict ownership check)
 */
export async function getOwnProofDocPreview(ownerPartnerId) {
  const user = await getCurrentPartnerUser();
  if (!user || user.id !== ownerPartnerId) {
    throw new Error('Unauthorized: Private partner documents are accessible only to the owner.');
  }
  const record = await getPartnerRecord();
  const docPath = record?.partner?.proof_doc_path;
  if (!docPath) return null;

  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const { data, error } = await sb.storage.from('partner-docs').createSignedUrl(docPath, 300);
    if (error) throw error;
    return data?.signedUrl || null;
  }

  return localStorage.getItem(`apex_partner_private_doc_${user.id}`) || docPath;
}

/**
 * Update partner business & contact details.
 * If an approved partner alters business_name or GSTIN, triggers re-review (pending_review).
 */
export async function updatePartnerBusinessDetails(payload, confirmReReview = false) {
  const user = await getCurrentPartnerUser();
  if (!user) throw new Error('Please sign in first.');

  const bName = (payload.business_name || '').trim();
  const cName = (payload.contact_name || '').trim();
  const bEmail = (payload.business_email || '').trim();
  const gstin = (payload.gstin || '').trim().toUpperCase();

  if (bName.length < 2 || bName.length > 60) throw new Error('Business name must be 2 to 60 characters.');
  if (cName.length < 2) throw new Error('Contact person name is required.');
  if (!EMAIL_REGEX.test(bEmail)) throw new Error('Enter a valid business email.');
  if (gstin && !GSTIN_REGEX.test(gstin)) throw new Error('GSTIN must follow the 15-character Indian format.');

  const current = await getPartnerRecord(true);
  if (!current) throw new Error('Partner record not found.');

  const identityChanged =
    bName !== (current.partner.business_name || '') ||
    gstin !== ((current.partner.gstin || '').toUpperCase());

  if (current.partner.status === 'approved' && identityChanged && !confirmReReview) {
    throw new Error('Changing your registered business name or GSTIN requires re-verification confirmation.');
  }

  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const { data, error } = await mutateWithTimeout({
      table: 'partners',
      mutationName: 'rpc_update_partner_business',
      mutateFn: (client) =>
        client.rpc('rpc_update_partner_business', {
          p_payload: { business_name: bName, contact_name: cName, business_email: bEmail, gstin },
          p_confirm_re_review: Boolean(confirmReReview)
        })
    });
    if (error) throw new Error(error.message || 'Could not update business details.');
    const refreshed = { ...current, partner: data };
    if (data.status !== 'approved' && refreshed.turf) refreshed.turf.is_active = false;
    return setActivePartnerRecord(user, refreshed);
  }

  current.partner.business_name = bName;
  current.partner.contact_name = cName;
  current.partner.business_email = bEmail;
  current.partner.gstin = gstin;
  if (current.partner.status === 'approved' && identityChanged) {
    current.partner.status = 'pending_review';
    current.partner.submitted_at = new Date().toISOString();
    if (current.turf) current.turf.is_active = false;
  }

  const saved = saveLocalPartnerRecord(user.id, current);
  if (identityChanged) {
    try {
      const { syncApprovedTurfToSharedCatalog } = await import('./partner-demo-seed.js');
      syncApprovedTurfToSharedCatalog(saved);
    } catch (e) {}
  }
  return setActivePartnerRecord(user, saved);
}

/**
 * Delete partner account & deactivate listing while preserving the user's apex-pwa Player profile.
 */
export async function deletePartnerAccount() {
  const user = await getCurrentPartnerUser();
  if (!user) throw new Error('Please sign in first.');
  const current = await getPartnerRecord(true);
  const turfId = current?.turf?.id;

  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const { error } = await mutateWithTimeout({
      table: 'partners',
      mutationName: 'rpc_delete_partner_account',
      mutateFn: (client) => client.rpc('rpc_delete_partner_account')
    });
    if (error) throw new Error(error.message || 'Could not delete partner account.');
    await signOutPartner();
    return { deleted: true };
  }

  // Demo Mode: remove ONLY partner keys & partner turf entry; preserve apex_profile_* and matches!
  localStorage.removeItem(`apex_partner_record_${user.id}`);
  localStorage.removeItem(`apex_partner_private_doc_${user.id}`);
  localStorage.removeItem(`apex_partner_last_good_venue_${user.id}`);

  if (turfId) {
    try {
      const turfs = JSON.parse(localStorage.getItem('apex_local_turfs') || '[]');
      localStorage.setItem('apex_local_turfs', JSON.stringify(turfs.filter((t) => t.id !== turfId)));
      const blocks = JSON.parse(localStorage.getItem('apex_partner_slot_blocks') || '[]');
      localStorage.setItem('apex_partner_slot_blocks', JSON.stringify(blocks.filter((b) => b.turf_id !== turfId)));
    } catch (e) {}
  }

  await signOutPartner();
  return { deleted: true };
}
