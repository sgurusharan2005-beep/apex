/**
 * APEX Partner Demo Mode Tools & Seed (excluded from production bundle by build-production.js)
 *
 * - devApprovePartner(): Dev-only simulation of `rpc_review_partner(..., 'approved')`
 *   so Demo Mode users and E2E tests can test the post-approval workflow and sync
 *   their new venue into `apex_local_turfs` for the player app.
 * - devRejectPartner(reason): Dev-only simulation of rejection feedback.
 */

import { TURFS } from '../../apex-pwa/js/services/turfs.js';
import {
  getCurrentPartnerUser,
  getPartnerRecord,
  saveLocalPartnerRecord,
  isPartnerDemoMode
} from './partner-auth.js';
import { addLocalPartnerNotification } from './services/partner-notifications.js';

const SHARED_TURFS_KEY = 'apex_local_turfs';

function readSharedTurfs() {
  try {
    const raw = localStorage.getItem(SHARED_TURFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) {}
  return TURFS.map((t) => ({ ...t, is_active: true }));
}

export function syncApprovedTurfToSharedCatalog(record) {
  if (!record || !record.turf) return;
  const list = readSharedTurfs();
  const t = record.turf;
  const sports = Array.isArray(record.sports) ? record.sports : [];
  const pricePerHour = sports.length
    ? Math.min(...sports.map((s) => Number(s.price_per_hour) || 300))
    : Number(t.price_per_hour) || 300;
  const totalCourts = sports.length
    ? sports.reduce((sum, s) => sum + (Number(s.courts) || 1), 0)
    : Number(t.courts) || 1;
  const sportsDetails = {};
  sports.forEach((s) => {
    sportsDetails[s.sport] = {
      courts: Number(s.courts) || 1,
      surface: s.surface || t.surface || 'Standard court',
      pricePerHour: Number(s.price_per_hour) || pricePerHour
    };
  });
  const isLive = record.partner.status === 'approved' && t.is_active !== false;

  const entry = {
    id: t.id,
    owner_partner_id: record.partner.id,
    ownerPartnerId: record.partner.id,
    _partnerStatus: record.partner.status,
    name: t.name,
    area: t.area,
    address: t.address,
    city: t.city,
    pinCode: t.pin_code,
    mapsUrl: t.maps_url || '',
    sports: sports.map((s) => s.sport),
    turf_sports: sports,
    sportsDetails,
    pricePerHour,
    courts: totalCourts,
    rating: Number(t.rating || 4.5),
    surface: t.surface || sports[0]?.surface || 'Standard court',
    openHour: Number(t.open_hour ?? 6),
    closeHour: Number(t.close_hour ?? 22),
    description: t.description || `${t.name} in ${t.area}, ${t.city}.`,
    paymentNote: 'Pay at the venue (Cash / UPI at reception)',
    amenities: Array.isArray(t.amenities) ? t.amenities : [],
    photos: Array.isArray(t.photos) ? t.photos : [],
    is_active: isLive,
    isActive: isLive
  };

  const idx = list.findIndex((item) => item.id === entry.id);
  if (idx >= 0) list[idx] = entry;
  else list.push(entry);

  try {
    localStorage.setItem(SHARED_TURFS_KEY, JSON.stringify(list));
  } catch (e) {}
}

export async function devApprovePartner() {
  if (!isPartnerDemoMode()) {
    throw new Error('Dev approval is only available in Demo Mode.');
  }
  const user = await getCurrentPartnerUser();
  if (!user) throw new Error('Not signed in.');
  const record = await getPartnerRecord(true);
  if (!record || record.partner.completion_percentage < 100) {
    throw new Error('Complete and submit all 5 registration steps first.');
  }

  record.partner.status = 'approved';
  record.partner.rejection_reason = null;
  record.partner.reviewed_at = new Date().toISOString();
  record.turf.is_active = true;

  const saved = saveLocalPartnerRecord(user.id, record);
  syncApprovedTurfToSharedCatalog(saved);
  addLocalPartnerNotification({
    userId: user.id,
    type: 'partner_approved',
    title: 'Venue Approved!',
    body: `${saved.turf.name} is verified and now live for players on APEX.`,
    data: { partner_id: user.id, status: 'approved' }
  });
  return saved;
}

export async function devRejectPartner(reason = 'Proof document is blurry. Please re-upload a clear image or PDF.') {
  if (!isPartnerDemoMode()) {
    throw new Error('Dev rejection is only available in Demo Mode.');
  }
  const user = await getCurrentPartnerUser();
  if (!user) throw new Error('Not signed in.');
  const record = await getPartnerRecord(true);

  record.partner.status = 'rejected';
  record.partner.rejection_reason = reason;
  record.partner.reviewed_at = new Date().toISOString();
  record.turf.is_active = false;

  const saved = saveLocalPartnerRecord(user.id, record);
  syncApprovedTurfToSharedCatalog(saved);
  addLocalPartnerNotification({
    userId: user.id,
    type: 'partner_rejected',
    title: 'Verification Needs Changes',
    body: reason,
    data: { partner_id: user.id, status: 'rejected' }
  });
  return saved;
}
