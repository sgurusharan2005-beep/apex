/**
 * Data adapter: everything the console reads or changes, through the APEX API.
 *
 * - The client is the APEX SDK (supabase-js-compatible surface): table reads go
 *   to POST /v1/db/query and functions to POST /v1/rpc/:fn, with the admin's
 *   access token. The API runs each call as `authenticated` under RLS.
 * - Reads are allowed by admin RLS policies (has_admin_permission()).
 * - Every write calls an admin_* SECURITY DEFINER function that re-checks the
 *   permission and writes the audit row in the same transaction.
 *
 * Contract: backend/db/migrations/006_admin_panel.sql (+ 007)
 */

// Same defaults as the matching_settings table (006_admin_panel.sql), used if the row is unreadable
const DEFAULT_MATCHING_SETTINGS = {
  skill_weight: 50,
  distance_weight: 30,
  schedule_weight: 20,
  max_distance_km: 15,
  rating_tolerance: 400,
  request_expiry_hours: 48,
  max_pending_requests: 30,
  min_match_score: 0
};

const ROW_CAP = 5000; // Phase 1: client-side aggregation. Move to aggregate RPCs past this size.

function unwrap({ data, error }, context) {
  if (error) {
    const msg = error.message || String(error);
    const friendly = /permission|forbidden|42501/i.test(msg + (error.code || ''))
      ? `You don't have permission for this (${context}).`
      : msg;
    const err = new Error(friendly);
    err.cause = error;
    throw err;
  }
  return data;
}

/** Non-fatal read: a missing permission/table yields [] plus a warning */
async function softList(promise, label, warnings) {
  try {
    const { data, error } = await promise;
    if (error) {
      warnings.push(`${label}: ${error.message}`);
      return [];
    }
    return data || [];
  } catch (e) {
    warnings.push(`${label}: ${e.message}`);
    return [];
  }
}

export function createApiAdapter(client, can) {
  const rpc = async (fn, args, context) => unwrap(await client.rpc(fn, args), context || fn);

  return {
    mode: 'api',

    async snapshot() {
      const w = [];
      const [allProfiles, posts, requests, matches, reports, blocks, bookings, turfs, ratingHistory, corrections, resolutions, settingsRows, payments] =
        await Promise.all([
          can('players.read') ? softList(client.rpc('admin_list_profiles', { p_limit: ROW_CAP, p_include_deleted: true }), 'players', w) : [],
          can('matchmaking.read') ? softList(client.from('posts').select('*').order('created_at', { ascending: false }).limit(ROW_CAP), 'posts', w) : [],
          can('matchmaking.read') ? softList(client.from('requests').select('*').order('created_at', { ascending: false }).limit(ROW_CAP), 'requests', w) : [],
          can('matches.read') ? softList(client.from('matches').select('*').order('created_at', { ascending: false }).limit(ROW_CAP), 'matches', w) : [],
          can('safety.read') ? softList(client.from('reports').select('*').order('created_at', { ascending: false }).limit(ROW_CAP), 'reports', w) : [],
          can('safety.read') ? softList(client.from('blocked_users').select('*').limit(ROW_CAP), 'blocks', w) : [],
          can('turfs.read') ? softList(client.from('turf_bookings').select('*').order('created_at', { ascending: false }).limit(ROW_CAP), 'bookings', w) : [],
          can('turfs.read') ? softList(client.from('turfs').select('*').order('name'), 'turfs', w) : [],
          can('ratings.read') ? softList(client.from('rating_history').select('*').order('recorded_at', { ascending: false }).limit(ROW_CAP), 'rating history', w) : [],
          can('ratings.read') ? softList(client.from('rating_corrections').select('*').order('created_at', { ascending: false }).limit(500), 'rating corrections', w) : [],
          can('matches.read') ? softList(client.from('match_resolutions').select('*').order('created_at', { ascending: false }).limit(1000), 'match resolutions', w) : [],
          can('matchmaking.read') ? softList(client.from('matching_settings').select('*').eq('id', 1), 'matching settings', w) : [],
          can('finance.read') ? softList(client.from('payments').select('id, status, amount_minor, refunded_minor, currency, created_at').order('created_at', { ascending: false }).limit(ROW_CAP), 'payments', w) : []
        ]);

      const turfNames = Object.fromEntries(turfs.map((t) => [t.id, t.name]));
      // Deleted accounts only name people in history (matches, requests, ratings); they are not players
      const profiles = allProfiles.filter((p) => !p.deleted_at);
      return {
        profiles,
        allProfiles,
        posts,
        requests,
        matches,
        reports,
        blocks,
        bookings: bookings.map((b) => ({ ...b, turf_name: turfNames[b.turf_id] || b.turf_id })),
        turfs,
        ratingHistory,
        corrections,
        resolutions,
        settings: { ...DEFAULT_MATCHING_SETTINGS, ...(settingsRows[0] || {}) },
        payments,
        notificationsCount: null,
        warnings: w,
        fetchedAt: new Date().toISOString(),
        capabilities: { turfWrite: true }
      };
    },

    async listAudit() {
      return unwrap(await client.from('admin_audit_logs').select('*').order('created_at', { ascending: false }).limit(2000), 'audit log');
    },
    async listPlayerNotes(userId) {
      return unwrap(await client.from('admin_player_notes').select('*').eq('user_id', userId).order('created_at', { ascending: false }), 'notes');
    },
    async listReportNotes(reportId) {
      return unwrap(await client.from('report_notes').select('*').eq('report_id', reportId).order('created_at', { ascending: false }), 'case notes');
    },
    async matchChatMeta(matchId) {
      return rpc('admin_match_chat_meta', { p_match_id: matchId });
    },

    setPlayerStatus: (id, status, reason) => rpc('admin_set_player_status', { p_user_id: id, p_status: status, p_reason: reason }),
    setPlayerVerified: (id, v, reason) => rpc('admin_set_player_verified', { p_user_id: id, p_verified: v, p_reason: reason }),
    addPlayerNote: (id, note) => rpc('admin_add_player_note', { p_user_id: id, p_note: note }),
    warnPlayer: (id, message) => rpc('admin_warn_player', { p_user_id: id, p_message: message }),
    // Name and age are locked for players after setup (028); support fixes them here (030, audited)
    correctPlayerProfile: (id, fullName, age, reason) =>
      rpc('admin_correct_player_profile', { p_user_id: id, p_full_name: fullName, p_age: age, p_reason: reason }),

    cancelPost: (id, reason) => rpc('admin_cancel_post', { p_post_id: id, p_reason: reason }),
    async expirePosts() {
      const res = await rpc('admin_expire_posts', {});
      return res?.expired ?? 0;
    },
    saveMatchingSettings: (settings, reason) => rpc('admin_save_matching_settings', { p_settings: settings, p_reason: reason }),

    cancelMatch: (id, reason) => rpc('admin_cancel_match', { p_match_id: id, p_reason: reason }),
    resolveMatch: (id, action, winnerId, reason) =>
      rpc('admin_resolve_match', { p_match_id: id, p_action: action, p_winner_id: winnerId || null, p_reason: reason }),

    adjustRating: (userId, sport, delta, reason) => rpc('admin_adjust_rating', { p_user_id: userId, p_sport: sport, p_delta: delta, p_reason: reason }),

    requestRatingCorrection: (userId, sport, rating, reason) =>
      rpc('admin_request_rating_correction', { p_user_id: userId, p_sport: sport, p_new_rating: Math.round(Number(rating)), p_reason: reason }),
    decideRatingCorrection: (id, approve, note) => rpc('admin_decide_rating_correction', { p_id: id, p_approve: approve, p_note: note }),

    updateReport: (id, patch, note) => rpc('admin_update_report', { p_id: id, p_patch: patch, p_note: note || null }),

    upsertTurf: (turf, reason) => rpc('admin_upsert_turf', { p_turf: turf, p_reason: reason }),
    cancelBooking: (id, reason) => rpc('admin_cancel_booking', { p_booking_id: id, p_reason: reason }),

    // ---------------- Venue partners (015_partner_portal.sql)
    listPartners: ({ status = 'all', search = '', limit = 200, offset = 0 } = {}) =>
      rpc('admin_list_partners', { p_status: status, p_search: search, p_limit: limit, p_offset: offset }, 'partners'),
    getPartner: (id) => rpc('admin_get_partner', { p_partner_id: id }, 'partner'),
    reviewPartner: (id, decision, reason) => rpc('admin_review_partner', { p_partner_id: id, p_decision: decision, p_reason: reason }),
    async partnerDocUrl(path) {
      // Private bucket: the API checks partners.read and returns a short-lived link
      const { data, error } = await client.storage.from('partner-docs').createSignedUrl(path, 300);
      if (error) throw new Error(error.message || String(error));
      return data?.signedUrl || null;
    },

    async broadcast({ title, body, sport, userIds }) {
      const res = await rpc('admin_broadcast', { p_title: title, p_body: body, p_sport: sport || null, p_user_ids: userIds || null });
      return res?.recipients ?? 0;
    },

    // ---------------- Payments (money moves only through the API's gateway code)
    async listPayments() {
      return unwrap(await client.from('payments').select('*').order('created_at', { ascending: false }).limit(ROW_CAP), 'payments');
    },
    async listRefunds() {
      return unwrap(await client.from('payment_refunds').select('*').order('created_at', { ascending: false }).limit(ROW_CAP), 'refunds');
    },
    async paymentsConfig() {
      const { data, error } = await client.request('/v1/payments/config', { method: 'GET' });
      if (error) throw new Error(error.message);
      return data;
    },
    async refundPayment(paymentId, amountMinor, reason) {
      const { data, error } = await client.request(`/v1/payments/${encodeURIComponent(paymentId)}/refund`, { body: { amount_minor: amountMinor, reason } });
      if (error) throw new Error(error.message);
      return data;
    },

    async listAdmins() {
      return unwrap(await client.from('admin_users').select('*').order('created_at'), 'admin team');
    },
    upsertAdmin: ({ email, role, active, fullName }) =>
      rpc('admin_upsert_admin', { p_email: email, p_role: role, p_active: active, p_full_name: fullName || null }),

    async health() {
      const checks = [];
      const t0 = performance.now();
      const { error } = await client.from('admin_roles').select('id', { head: true, count: 'exact' });
      const ms = Math.round(performance.now() - t0);
      checks.push({ name: 'Database', status: error ? 'fail' : ms > 1500 ? 'warn' : 'ok', detail: error ? error.message : `Responded in ${ms} ms` });
      const { data: s } = await client.auth.getSession();
      const exp = s?.session?.expires_at ? new Date(s.session.expires_at * 1000) : null;
      checks.push({ name: 'Admin session', status: s?.session ? 'ok' : 'fail', detail: exp ? `Token valid until ${exp.toLocaleTimeString()}` : 'No session' });
      // The APEX API has no second factor yet (no client.auth.mfa): say so instead of guessing
      const aal = client.auth.mfa ? (await client.auth.mfa.getAuthenticatorAssuranceLevel?.())?.data : null;
      checks.push({
        name: 'Two-factor (MFA)',
        status: aal?.currentLevel === 'aal2' ? 'ok' : 'warn',
        detail: aal?.currentLevel === 'aal2' ? 'Session verified with a second factor' : client.auth.mfa ? 'Single-factor session' : 'MFA not available on the APEX API yet. Use strong, unique admin passwords.'
      });
      return checks;
    }
  };
}
