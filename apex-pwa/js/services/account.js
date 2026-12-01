/**
 * APEX account standing & platform rules: the customer side of the admin console.
 *
 * Admins decide a player's account status (active / suspended / banned),
 * verification and some matchmaking rules. This module is how the player app
 * reads those decisions and enforces them in the UI.
 *
 * Live (Supabase): reads the player's own `profiles` row (RLS: own row only)
 *   and the `matching_settings` singleton. The database enforces the same rules
 *   with triggers (migration 03), so this module only gives a friendly, early
 *   message; it is not the security boundary.
 * Demo: reads the admin console's demo keys in this browser
 *   (`apex_admin_profile_meta`, `apex_admin_matching_settings`). They only exist
 *   when the admin console is served from the same origin (npm run dev).
 */

import { getSupabase } from '../db.js';
import { getCurrentUser } from '../auth.js';

export const DEFAULT_RULES = {
  max_pending_requests: 30,
  request_expiry_hours: 48
};

const CACHE_MS = 30000;
let standingCache = null; // { userId, at, value }
let rulesCache = null; // { at, value }

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (e) {
    return fallback;
  }
}

const ACTIVE = { status: 'active', verified: false, reason: null };

/**
 * { status: 'active'|'suspended'|'banned', verified: boolean, reason: string|null }
 * Fails open to "active" if the columns don't exist yet (migration 02 not run):
 * the database is the real gate.
 */
export async function getAccountStanding({ force = false } = {}) {
  const user = await getCurrentUser();
  if (!user) return ACTIVE;
  if (!force && standingCache && standingCache.userId === user.id && Date.now() - standingCache.at < CACHE_MS) {
    return standingCache.value;
  }

  let value = ACTIVE;
  const sb = getSupabase();
  if (sb) {
    try {
      const { data, error } = await sb.from('profiles').select('account_status, is_verified, status_reason').eq('id', user.id).maybeSingle();
      if (!error && data) {
        value = { status: data.account_status || 'active', verified: Boolean(data.is_verified), reason: data.status_reason || null };
      }
    } catch (e) {
      /* fail open: see above */
    }
  } else {
    const meta = readJson('apex_admin_profile_meta', {})[user.id] || {};
    value = { status: meta.account_status || 'active', verified: Boolean(meta.is_verified), reason: meta.status_reason || null };
  }

  standingCache = { userId: user.id, at: Date.now(), value };
  return value;
}

/** Forget cached standing (after an account notice arrives, or on sign-out) */
export function invalidateAccountStanding() {
  standingCache = null;
  rulesCache = null;
}

/**
 * Throws a clear, player-friendly error if the account can't take part.
 * `action` completes the sentence "You can't … right now".
 */
export async function assertCanPlay(action = 'do this') {
  const s = await getAccountStanding();
  if (s.status === 'banned') {
    throw new Error(`Your account has been banned, so you can't ${action}. Contact APEX support if you think this is a mistake.`);
  }
  if (s.status === 'suspended') {
    throw new Error(`Your account is suspended, so you can't ${action} right now.${s.reason ? ` Reason: ${s.reason}` : ''}`);
  }
}

/** Matchmaking rules an admin controls in Matchmaking → Engine settings */
export async function getPlatformRules({ force = false } = {}) {
  if (!force && rulesCache && Date.now() - rulesCache.at < CACHE_MS) return rulesCache.value;
  let value = { ...DEFAULT_RULES };
  const sb = getSupabase();
  if (sb) {
    try {
      const { data, error } = await sb.from('matching_settings').select('max_pending_requests, request_expiry_hours').eq('id', 1).maybeSingle();
      if (!error && data) value = { ...value, ...pickRules(data) };
    } catch (e) {
      /* defaults */
    }
  } else {
    value = { ...value, ...pickRules(readJson('apex_admin_matching_settings', {})) };
  }
  rulesCache = { at: Date.now(), value };
  return value;
}

/**
 * True when Postgres rejected a write with RAISE EXCEPTION (SQLSTATE P0001):
 * a business rule such as "account restricted", not a network problem.
 * Those must reach the player instead of being swallowed by the offline fallback.
 */
export function isRuleRejection(err) {
  return err?.code === 'P0001';
}

function pickRules(src) {
  const out = {};
  const n = (v, min, max) => (Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : undefined);
  const pending = n(src.max_pending_requests, 1, 500);
  const expiry = n(src.request_expiry_hours, 1, 720);
  if (pending !== undefined) out.max_pending_requests = pending;
  if (expiry !== undefined) out.request_expiry_hours = expiry;
  return out;
}
