/**
 * Demo-mode data adapter.
 *
 * The player app in demo mode stores everything in this browser's
 * localStorage (keys `apex_*`). The admin console is served from the same
 * origin, so it reads and moderates exactly that data — nothing is invented.
 *
 * Admin-owned demo data lives under `apex_admin_*` keys. Every mutation
 * appends to the local audit log, mirroring the server-side RPC contract in
 * sql/migrations/02_admin_panel.sql so both adapters behave the same.
 */

import { calculateEloChange, MIN_RATING_FLOOR } from '../shared/elo.js';
import { TURFS } from '../shared/turf-catalog.js';

const K = {
  posts: 'apex_local_posts',
  requests: 'apex_local_requests',
  matches: 'apex_local_matches',
  reports: 'apex_local_reports',
  blocks: 'apex_local_blocked_users',
  bookings: 'apex_local_turf_bookings',
  notifications: 'apex_local_notifications',
  audit: 'apex_admin_audit',
  notes: 'apex_admin_player_notes',
  reportMeta: 'apex_admin_report_meta',
  reportNotes: 'apex_admin_report_notes',
  corrections: 'apex_admin_rating_corrections',
  ratingAdjust: 'apex_admin_rating_history',
  resolutions: 'apex_admin_match_resolutions',
  settings: 'apex_admin_matching_settings',
  profileMeta: 'apex_admin_profile_meta'
};

export const DEFAULT_MATCHING_SETTINGS = {
  skill_weight: 50,
  distance_weight: 30,
  schedule_weight: 20,
  max_distance_km: 15,
  rating_tolerance: 400,
  request_expiry_hours: 48,
  max_pending_requests: 30,
  min_match_score: 0
};

function read(key, fallback = []) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (e) {
    return fallback;
  }
}

function write(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function uid(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function requireReason(reason) {
  if (!reason || String(reason).trim().length < 5) {
    throw new Error('A reason of at least 5 characters is required for this action.');
  }
  return String(reason).trim();
}

function todayStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function readProfiles() {
  const meta = read(K.profileMeta, {});
  const list = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith('apex_profile_')) continue;
    try {
      const p = JSON.parse(localStorage.getItem(key));
      if (!p || !p.id) continue;
      const m = meta[p.id] || {};
      list.push({
        ...p,
        account_status: m.account_status || 'active',
        is_verified: Boolean(m.is_verified),
        status_reason: m.status_reason || null,
        created_at: p.created_at || null
      });
    } catch (e) {
      /* skip corrupt row */
    }
  }
  return list;
}

function readProfile(id) {
  try {
    return JSON.parse(localStorage.getItem(`apex_profile_${id}`) || 'null');
  } catch (e) {
    return null;
  }
}

/*
 * Player-facing messages for admin decisions. Keep the wording identical to
 * the triggers in apex-pwa/sql/migrations/03_customer_admin_link.sql so a
 * player sees the same thing in demo and live mode.
 */
const STATUS_NOTICE = {
  suspended: (reason) => ({ title: 'Your account is suspended', body: `You can't post games, send requests or book turfs right now. Reason: ${reason}` }),
  banned: (reason) => ({ title: 'Your account has been banned', body: `Reason: ${reason}. Contact APEX support if you think this is a mistake.` }),
  active: () => ({ title: 'Your account is active again', body: 'You can post games, send requests and book turfs again.' })
};
const VERIFY_NOTICE = {
  on: { title: "You're verified ✓", body: 'APEX verified your profile. Other players now see a verified badge.' },
  off: { title: 'Verification removed', body: 'Your verified badge was removed. Contact APEX support for details.' }
};
const RATING_NOTICE = (sport, from, to) => ({ title: 'Rating updated', body: `APEX adjusted your ${sport} rating from ${from} to ${to}.` });
const REPORT_NOTICE = { title: 'Thanks for your report', body: 'Our safety team reviewed your report and took action where needed.' };

function notify(userId, type, title, body, data = {}) {
  const list = read(K.notifications);
  list.unshift({ id: uid('notif'), user_id: userId, type, title, body, data, is_read: false, created_at: new Date().toISOString() });
  write(K.notifications, list);
}

export function createLocalAdapter(getAdmin) {
  function audit(action, entityType, entityId, reason = null, before = null, after = null) {
    const admin = getAdmin();
    const list = read(K.audit);
    list.unshift({
      id: uid('audit'),
      admin_id: admin?.user_id || null,
      admin_email: admin?.email || null,
      admin_role: admin?.role_id || null,
      action,
      entity_type: entityType,
      entity_id: entityId,
      reason,
      before_data: before,
      after_data: after,
      created_at: new Date().toISOString()
    });
    write(K.audit, list.slice(0, 5000));
  }

  function setProfileMeta(id, patch) {
    const meta = read(K.profileMeta, {});
    meta[id] = { ...(meta[id] || {}), ...patch };
    write(K.profileMeta, meta);
  }

  function writeRating(userId, sport, value) {
    const prof = readProfile(userId);
    if (!prof) throw new Error('Player not found in this browser.');
    prof.sports_ratings = { ...(prof.sports_ratings || {}), [sport]: value };
    localStorage.setItem(`apex_profile_${userId}`, JSON.stringify(prof));
  }

  function normalizeBooking(b) {
    return {
      ...b,
      booking_date: b.booking_date || b.date,
      slot_hour: b.slot_hour ?? Number(String(b.slot || '0').slice(0, 2)),
      turf_name: b.turf_name || TURFS.find((t) => t.id === b.turf_id)?.name || b.turf_id
    };
  }

  function ratingHistory() {
    const fromMatches = [];
    read(K.matches).forEach((m) => {
      if (m.status !== 'completed' || m.player1_rating_after === undefined) return;
      const at = m.completed_at || m.updated_at || m.created_at;
      fromMatches.push(
        { id: `${m.id}-p1`, match_id: m.id, user_id: m.player1_id, sport: m.sport, rating_before: m.player1_rating_before, rating_after: m.player1_rating_after, delta: m.player1_rating_after - m.player1_rating_before, source: m.admin_resolved ? 'admin_resolution' : 'match', recorded_at: at },
        { id: `${m.id}-p2`, match_id: m.id, user_id: m.player2_id, sport: m.sport, rating_before: m.player2_rating_before, rating_after: m.player2_rating_after, delta: m.player2_rating_after - m.player2_rating_before, source: m.admin_resolved ? 'admin_resolution' : 'match', recorded_at: at }
      );
    });
    return [...fromMatches, ...read(K.ratingAdjust)].sort((a, b) => String(b.recorded_at).localeCompare(String(a.recorded_at)));
  }

  return {
    mode: 'demo',

    async snapshot() {
      const reportMeta = read(K.reportMeta, {});
      return {
        profiles: readProfiles(),
        posts: read(K.posts),
        requests: read(K.requests),
        matches: read(K.matches),
        reports: read(K.reports).map((r) => ({ status: 'open', priority: r.reason === 'harassment' ? 'high' : 'medium', ...r, ...(reportMeta[r.id] || {}) })),
        blocks: read(K.blocks),
        bookings: read(K.bookings).map(normalizeBooking),
        turfs: TURFS.map((t) => ({
          id: t.id, name: t.name, area: t.area, sports: t.sports, price_per_hour: t.pricePerHour, courts: t.courts,
          rating: t.rating, surface: t.surface, amenities: t.amenities, open_hour: 6, close_hour: 22, is_active: true
        })),
        ratingHistory: ratingHistory(),
        corrections: read(K.corrections),
        resolutions: read(K.resolutions),
        settings: { ...DEFAULT_MATCHING_SETTINGS, ...read(K.settings, {}) },
        notificationsCount: read(K.notifications).length,
        fetchedAt: new Date().toISOString(),
        capabilities: { turfWrite: false, turfReason: 'Demo venues come from js/turf-catalog.js (code). Connect Supabase to manage venues in the turfs table.' }
      };
    },

    async listAudit() {
      return read(K.audit);
    },

    async listPlayerNotes(userId) {
      return read(K.notes).filter((n) => n.user_id === userId);
    },

    async listReportNotes(reportId) {
      return read(K.reportNotes).filter((n) => n.report_id === reportId);
    },

    async matchChatMeta(matchId) {
      const msgs = read(`apex_local_messages_${matchId}`);
      return { message_count: msgs.length, last_message_at: msgs.length ? msgs[msgs.length - 1].created_at : null };
    },

    // ---------------- Players ----------------
    async setPlayerStatus(userId, status, reason) {
      reason = requireReason(reason);
      if (!['active', 'suspended', 'banned'].includes(status)) throw new Error('Invalid status');
      const before = readProfiles().find((p) => p.id === userId);
      if (!before) throw new Error('Player not found.');
      setProfileMeta(userId, { account_status: status, status_reason: reason, status_changed_at: new Date().toISOString() });
      if (status !== 'active') {
        const posts = read(K.posts);
        posts.forEach((p) => {
          if (p.user_id === userId && p.status === 'open') { p.status = 'cancelled'; p.updated_at = new Date().toISOString(); }
        });
        write(K.posts, posts);
        const reqs = read(K.requests);
        reqs.forEach((r) => {
          if (r.status === 'pending' && (r.requester_id === userId || r.poster_id === userId)) { r.status = 'cancelled'; r.updated_at = new Date().toISOString(); }
        });
        write(K.requests, reqs);
      }
      if (status !== before.account_status) {
        const msg = STATUS_NOTICE[status](reason);
        notify(userId, 'account_notice', msg.title, msg.body, { kind: 'account_status', status });
      }
      audit('player.status', 'profile', userId, reason, { account_status: before.account_status }, { account_status: status });
    },

    async setPlayerVerified(userId, verified, reason) {
      reason = requireReason(reason);
      const before = readProfiles().find((p) => p.id === userId);
      if (!before) throw new Error('Player not found.');
      setProfileMeta(userId, { is_verified: verified, verified_at: verified ? new Date().toISOString() : null });
      if (Boolean(before.is_verified) !== Boolean(verified)) {
        const msg = VERIFY_NOTICE[verified ? 'on' : 'off'];
        notify(userId, 'account_notice', msg.title, msg.body, { kind: 'verification', verified });
      }
      audit('player.verify', 'profile', userId, reason, { is_verified: before.is_verified }, { is_verified: verified });
    },

    async addPlayerNote(userId, note) {
      const text = String(note || '').trim();
      if (!text) throw new Error('Note cannot be empty.');
      const admin = getAdmin();
      const list = read(K.notes);
      const row = { id: uid('note'), user_id: userId, admin_id: admin.user_id, admin_email: admin.email, note: text.slice(0, 2000), created_at: new Date().toISOString() };
      list.unshift(row);
      write(K.notes, list);
      audit('player.note', 'profile', userId, null, null, { note_id: row.id });
    },

    async warnPlayer(userId, message) {
      message = requireReason(message);
      notify(userId, 'account_notice', 'Warning from APEX Safety', message);
      audit('player.warn', 'profile', userId, message);
    },

    // ---------------- Matchmaking ----------------
    async cancelPost(postId, reason) {
      reason = requireReason(reason);
      const posts = read(K.posts);
      const post = posts.find((p) => p.id === postId);
      if (!post) throw new Error('Post not found.');
      if (post.status !== 'open') throw new Error(`Only open posts can be cancelled (status: ${post.status}).`);
      post.status = 'cancelled';
      post.updated_at = new Date().toISOString();
      write(K.posts, posts);
      const reqs = read(K.requests);
      reqs.forEach((r) => { if (r.post_id === postId && r.status === 'pending') r.status = 'cancelled'; });
      write(K.requests, reqs);
      notify(post.user_id, 'account_notice', 'Game post removed', `An APEX moderator removed your game post. Reason: ${reason}`, { post_id: postId });
      audit('post.cancel', 'post', postId, reason, { status: 'open' }, { status: 'cancelled' });
    },

    async expirePosts() {
      const today = todayStr();
      const posts = read(K.posts);
      let n = 0;
      posts.forEach((p) => {
        if (p.status === 'open' && String(p.scheduled_date).slice(0, 10) < today) { p.status = 'expired'; p.updated_at = new Date().toISOString(); n++; }
      });
      write(K.posts, posts);
      audit('post.expire_sweep', 'post', null, null, null, { expired: n });
      return n;
    },

    async saveMatchingSettings(settings, reason) {
      reason = requireReason(reason);
      const before = { ...DEFAULT_MATCHING_SETTINGS, ...read(K.settings, {}) };
      write(K.settings, settings);
      audit('matching.settings', 'matching_settings', '1', reason, before, settings);
    },

    // ---------------- Matches ----------------
    async cancelMatch(matchId, reason) {
      reason = requireReason(reason);
      const list = read(K.matches);
      const m = list.find((x) => x.id === matchId);
      if (!m) throw new Error('Match not found.');
      if (m.status !== 'active') throw new Error(`Only active matches can be cancelled (status: ${m.status}).`);
      const resolutions = read(K.resolutions);
      resolutions.unshift({ id: uid('res'), match_id: matchId, action: 'cancel', original_status: m.status, original_result_status: m.result_status, original_reported_winner_id: m.reported_winner_id || null, original_reported_by_id: m.reported_by_id || null, reason, admin_id: getAdmin().user_id, created_at: new Date().toISOString() });
      write(K.resolutions, resolutions);
      m.status = 'cancelled';
      m.cancellation_reason = `Cancelled by APEX admin: ${reason}`;
      m.updated_at = new Date().toISOString();
      write(K.matches, list);
      [m.player1_id, m.player2_id].forEach((u) => notify(u, 'match_cancelled', 'Match cancelled by APEX', `Reason: ${reason}`, { match_id: matchId }));
      audit('match.cancel', 'match', matchId, reason, { status: 'active', result_status: m.result_status }, { status: 'cancelled' });
    },

    async resolveMatch(matchId, action, winnerId, reason) {
      reason = requireReason(reason);
      const list = read(K.matches);
      const m = list.find((x) => x.id === matchId);
      if (!m) throw new Error('Match not found.');
      if (m.status !== 'active' || m.result_status === 'confirmed') {
        throw new Error('Confirmed or closed matches cannot be re-resolved. Use a rating correction instead.');
      }
      const resolutions = read(K.resolutions);
      const original = { original_status: m.status, original_result_status: m.result_status, original_reported_winner_id: m.reported_winner_id || null, original_reported_by_id: m.reported_by_id || null };

      if (action === 'void') {
        resolutions.unshift({ id: uid('res'), match_id: matchId, action: 'void', ...original, reason, admin_id: getAdmin().user_id, created_at: new Date().toISOString() });
        write(K.resolutions, resolutions);
        m.status = 'cancelled';
        m.result_status = 'none';
        m.updated_at = new Date().toISOString();
        write(K.matches, list);
        audit('match.void', 'match', matchId, reason, original, { status: 'cancelled' });
        return;
      }
      if (action !== 'award' || ![m.player1_id, m.player2_id].includes(winnerId)) {
        throw new Error('Award requires a winner who played in this match.');
      }
      const p1 = readProfile(m.player1_id);
      const p2 = readProfile(m.player2_id);
      if (!p1 || !p2) throw new Error('Both player profiles must exist to apply ratings.');
      const r1 = Number(p1.sports_ratings?.[m.sport]) || 1000;
      const r2 = Number(p2.sports_ratings?.[m.sport]) || 1000;
      const elo = calculateEloChange(r1, r2, winnerId === m.player1_id);
      // Disputed results move at most 16 points
      if (m.result_status === 'disputed' && Math.abs(elo.deltaA) > 16) {
        const d = Math.sign(elo.deltaA) * 16;
        Object.assign(elo, { deltaA: d, newRatingA: Math.max(MIN_RATING_FLOOR, r1 + d), newRatingB: Math.max(MIN_RATING_FLOOR, r2 - d) });
      }
      writeRating(m.player1_id, m.sport, elo.newRatingA);
      writeRating(m.player2_id, m.sport, elo.newRatingB);

      resolutions.unshift({ id: uid('res'), match_id: matchId, action: 'award', ...original, awarded_winner_id: winnerId, reason, admin_id: getAdmin().user_id, created_at: new Date().toISOString() });
      write(K.resolutions, resolutions);
      Object.assign(m, {
        status: 'completed', result_status: 'confirmed', reported_winner_id: winnerId, confirmed_by_id: null, admin_resolved: true,
        player1_rating_before: r1, player1_rating_after: elo.newRatingA, player2_rating_before: r2, player2_rating_after: elo.newRatingB,
        rating_delta: Math.abs(elo.deltaA), completed_at: new Date().toISOString(), updated_at: new Date().toISOString()
      });
      write(K.matches, list);
      [m.player1_id, m.player2_id].forEach((u) => notify(u, 'result_confirmed', 'Result decided by APEX', `An APEX admin resolved this match. Reason: ${reason}`, { match_id: matchId }));
      audit('match.award', 'match', matchId, reason, original, { winner_id: winnerId, p1: [r1, elo.newRatingA], p2: [r2, elo.newRatingB] });
    },

    // ---------------- Ratings ----------------
    async adjustRating(userId, sport, delta, reason) {
      reason = requireReason(reason);
      const change = Math.round(Number(delta));
      if (!change || Math.abs(change) > 1000) throw new Error('Enter a change between -1000 and +1000 (not 0).');
      const prof = readProfile(userId);
      if (!prof) throw new Error('Player not found.');
      const current = Number(prof.sports_ratings?.[sport]) || 1000;
      const next = Math.min(3500, Math.max(MIN_RATING_FLOOR, current + change));
      if (next === current) throw new Error('The rating is already at its limit.');
      writeRating(userId, sport, next);
      const hist = read(K.ratingAdjust);
      hist.unshift({ id: uid('rh'), match_id: null, user_id: userId, sport, rating_before: current, rating_after: next, delta: next - current, source: 'admin_correction', recorded_at: new Date().toISOString() });
      write(K.ratingAdjust, hist);
      const msg = RATING_NOTICE(sport, current, next);
      notify(userId, 'account_notice', msg.title, msg.body, { kind: 'rating', sport });
      audit('rating.adjust', 'profile', userId, reason, { sport, rating: current }, { sport, rating: next });
    },

    async requestRatingCorrection(userId, sport, newRating, reason) {
      reason = requireReason(reason);
      const value = Math.round(Number(newRating));
      if (!Number.isFinite(value) || value < MIN_RATING_FLOOR || value > 3500) throw new Error(`Rating must be between ${MIN_RATING_FLOOR} and 3500.`);
      const prof = readProfile(userId);
      if (!prof) throw new Error('Player not found.');
      const current = Number(prof.sports_ratings?.[sport]) || 1000;
      if (current === value) throw new Error('New rating equals the current rating.');
      const admin = getAdmin();
      const list = read(K.corrections);
      const row = { id: uid('corr'), user_id: userId, sport, current_rating: current, requested_rating: value, reason, status: 'pending', requested_by: admin.user_id, requested_by_email: admin.email, created_at: new Date().toISOString() };
      list.unshift(row);
      write(K.corrections, list);
      audit('rating.correction_requested', 'profile', userId, reason, { sport, rating: current }, { sport, rating: value, correction_id: row.id });
    },

    async decideRatingCorrection(id, approve, note) {
      note = requireReason(note);
      const admin = getAdmin();
      const list = read(K.corrections);
      const c = list.find((x) => x.id === id);
      if (!c) throw new Error('Correction not found.');
      if (c.status !== 'pending') throw new Error(`Correction already ${c.status}.`);
      if (c.requested_by === admin.user_id) throw new Error('A different admin must approve this correction (four-eyes rule).');
      if (approve) {
        const prof = readProfile(c.user_id);
        const current = Number(prof?.sports_ratings?.[c.sport]) || 1000;
        if (current !== c.current_rating) throw new Error(`Rating changed since the request (${c.current_rating} → ${current}). Reject and file a new correction.`);
        writeRating(c.user_id, c.sport, c.requested_rating);
        const hist = read(K.ratingAdjust);
        hist.unshift({ id: uid('rh'), match_id: null, user_id: c.user_id, sport: c.sport, rating_before: current, rating_after: c.requested_rating, delta: c.requested_rating - current, source: 'admin_correction', correction_id: id, recorded_at: new Date().toISOString() });
        write(K.ratingAdjust, hist);
        const msg = RATING_NOTICE(c.sport, current, c.requested_rating);
        notify(c.user_id, 'account_notice', msg.title, msg.body, { kind: 'rating', sport: c.sport });
      }
      Object.assign(c, { status: approve ? 'approved' : 'rejected', decided_by: admin.user_id, decided_by_email: admin.email, decision_note: note, decided_at: new Date().toISOString() });
      write(K.corrections, list);
      audit(approve ? 'rating.correction_approved' : 'rating.correction_rejected', 'profile', c.user_id, note, { sport: c.sport, rating: c.current_rating }, { sport: c.sport, rating: approve ? c.requested_rating : c.current_rating });
    },

    // ---------------- Safety ----------------
    async updateReport(reportId, patch, note) {
      const reports = read(K.reports);
      const r = reports.find((x) => x.id === reportId);
      if (!r) throw new Error('Report not found.');
      const metaAll = read(K.reportMeta, {});
      const before = { status: 'open', priority: 'medium', ...(metaAll[reportId] || {}) };
      const status = patch.status || before.status;
      const closing = ['resolved', 'dismissed'].includes(status) && !['resolved', 'dismissed'].includes(before.status);
      if (closing) note = requireReason(note);
      const admin = getAdmin();
      const next = { ...before, ...patch, status };
      if (closing) Object.assign(next, { resolution: note, resolved_by: admin.user_id, resolved_at: new Date().toISOString() });
      if (['open', 'investigating'].includes(status)) next.resolved_at = null;
      metaAll[reportId] = next;
      write(K.reportMeta, metaAll);
      if (note && String(note).trim()) {
        const notes = read(K.reportNotes);
        notes.unshift({ id: uid('rnote'), report_id: reportId, admin_id: admin.user_id, admin_email: admin.email, note: String(note).trim(), created_at: new Date().toISOString() });
        write(K.reportNotes, notes);
      }
      // Close the loop with the reporter, without revealing the outcome for the other player
      if (closing && r.reporter_id) notify(r.reporter_id, 'account_notice', REPORT_NOTICE.title, REPORT_NOTICE.body, { kind: 'report', report_id: reportId });
      audit('report.update', 'report', reportId, note || null, before, patch);
    },

    // ---------------- Turfs ----------------
    async upsertTurf() {
      throw new Error('Demo venues are defined in code (js/turf-catalog.js). Connect Supabase to manage venues.');
    },

    async cancelBooking(bookingId, reason) {
      reason = requireReason(reason);
      const list = read(K.bookings);
      const b = list.find((x) => x.id === bookingId);
      if (!b) throw new Error('Booking not found.');
      if (b.status !== 'confirmed') throw new Error(`Booking already ${b.status}.`);
      b.status = 'cancelled';
      b.cancelled_at = new Date().toISOString();
      write(K.bookings, list);
      notify(b.user_id, 'booking_cancelled', 'Booking cancelled', `Booking ${b.code} was cancelled by APEX. Reason: ${reason}`, { booking_id: bookingId });
      audit('booking.cancel', 'booking', bookingId, reason, { status: 'confirmed' }, { status: 'cancelled' });
    },

    // ---------------- Communication ----------------
    async broadcast({ title, body, sport, userIds }) {
      if (!title || title.trim().length < 3 || !body || body.trim().length < 3) throw new Error('Title and message are required.');
      const targets = readProfiles().filter(
        (p) => p.account_status === 'active' &&
          (!userIds || userIds.includes(p.id)) &&
          (!sport || (p.sports_experience || []).some((e) => e.sport === sport))
      );
      targets.forEach((p) => notify(p.id, 'announcement', title.trim().slice(0, 120), body.trim().slice(0, 1000), { source: 'admin' }));
      audit('comms.broadcast', 'notification', null, null, null, { title, sport: sport || null, recipients: targets.length });
      return targets.length;
    },

    // ---------------- Partners ----------------
    // Demo records exist only if the Partner Portal ran on this same origin.
    async listPartners() {
      return Object.keys(localStorage)
        .filter((k) => k.startsWith('apex_partner_record_'))
        .map((k) => read(k, null))
        .filter((r) => r?.partner)
        .map((r) => ({ ...r.partner, id: r.partner.id || r.turf?.owner_partner_id, venues: r.turf ? [r.turf] : [] }));
    },

    async reviewPartner(id, decision, reason) {
      requireReason(reason);
      const key = `apex_partner_record_${id}`;
      const record = read(key, null);
      if (!record?.partner) throw new Error('Partner not found in this browser.');
      const before = record.partner.status;
      const live = decision === 'approved';
      Object.assign(record.partner, { status: decision, rejection_reason: live ? null : reason, reviewed_at: new Date().toISOString() });
      if (record.turf) record.turf.is_active = live;
      write(key, record);
      const catalog = read('apex_local_turfs');
      const entry = catalog.find((t) => t.id === record.turf?.id);
      if (entry) {
        Object.assign(entry, { is_active: live, isActive: live, _partnerStatus: decision });
        write('apex_local_turfs', catalog);
      }
      const notes = read('apex_partner_notifications');
      notes.unshift({ id: uid('notif'), user_id: id, type: `partner_${decision}`, title: `Venue ${decision}`, body: live ? 'Your venue is verified.' : reason, data: { partner_id: id, status: decision }, is_read: false, created_at: new Date().toISOString() });
      write('apex_partner_notifications', notes);
      audit(`partner.${decision}`, 'partner', id, reason, { status: before }, { status: decision });
    },

    async partnerDocUrl() {
      throw new Error('Documents can be viewed in live mode only.');
    },

    // ---------------- Admin team ----------------
    async listAdmins() {
      return [];
    },

    async upsertAdmin() {
      throw new Error('Admin accounts are managed in Supabase. In demo mode, switch roles from the sign-in screen.');
    },

    async health() {
      let bytes = 0;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('apex_')) bytes += (localStorage.getItem(k) || '').length * 2;
      }
      return [
        { name: 'Data source', status: 'warn', detail: 'Demo mode: this browser’s localStorage (no cloud database)' },
        { name: 'Local storage used', status: bytes > 4.5e6 ? 'warn' : 'ok', detail: `${(bytes / 1024).toFixed(0)} KB of ~5 MB` },
        { name: 'Authentication', status: 'warn', detail: 'Demo admin session (no password). Never use demo mode in production.' }
      ];
    }
  };
}
