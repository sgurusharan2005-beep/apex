/**
 * Production data adapter (Supabase).
 *
 * - Uses ONLY the public anon key + the signed-in admin's JWT.
 * - Reads are allowed by admin RLS policies (has_admin_permission()).
 * - Every write calls an admin_* SECURITY DEFINER RPC that re-checks the
 *   permission server-side and writes the audit row in the same transaction.
 *
 * Contract: sql/migrations/02_admin_panel.sql
 */

import { DEFAULT_MATCHING_SETTINGS } from './local-adapter.js';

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

export function createSupabaseAdapter(client, can) {
  const rpc = async (fn, args, context) => unwrap(await client.rpc(fn, args), context || fn);

  return {
    mode: 'supabase',

    async snapshot() {
      const w = [];
      const [profiles, posts, requests, matches, reports, blocks, bookings, turfs, ratingHistory, corrections, resolutions, settingsRows] =
        await Promise.all([
          can('players.read') ? softList(client.rpc('admin_list_profiles', { p_limit: ROW_CAP }), 'players', w) : [],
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
          can('matchmaking.read') ? softList(client.from('matching_settings').select('*').eq('id', 1), 'matching settings', w) : []
        ]);

      const turfNames = Object.fromEntries(turfs.map((t) => [t.id, t.name]));
      return {
        profiles,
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

    async broadcast({ title, body, sport, userIds }) {
      const res = await rpc('admin_broadcast', { p_title: title, p_body: body, p_sport: sport || null, p_user_ids: userIds || null });
      return res?.recipients ?? 0;
    },

    async listPartners() {
      const res = await rpc('admin_list_partners', { p_status: null, p_search: '', p_limit: 200, p_offset: 0 }, 'partners');
      return (res?.rows || []).map((r) => ({ ...r, venues: r.venue_name ? [{ name: r.venue_name, area: r.area, city: r.city }] : [] }));
    },
    reviewPartner: (id, decision, reason) => rpc('admin_review_partner', { p_partner_id: id, p_decision: decision, p_reason: reason }),
    async partnerDocUrl(partner) {
      const path = (await rpc('admin_get_partner', { p_partner_id: partner.id }, 'partner'))?.partner?.proof_doc_path;
      if (!path) throw new Error('This partner has not uploaded a proof document.');
      return unwrap(await client.storage.from('partner-docs').createSignedUrl(path, 60), 'proof document').signedUrl;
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
      const { data: aal } = (await client.auth.mfa?.getAuthenticatorAssuranceLevel?.()) || {};
      checks.push({
        name: 'Two-factor (MFA)',
        status: aal?.currentLevel === 'aal2' ? 'ok' : 'warn',
        detail: aal?.currentLevel === 'aal2' ? 'Session verified with a second factor' : 'Single-factor session. Enable TOTP MFA in Supabase Auth.'
      });
      return checks;
    }
  };
}
