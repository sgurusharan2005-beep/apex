/**
 * Admin application state: signed-in admin, active data adapter and a short
 * snapshot cache shared by all modules (invalidated after every mutation).
 */

import { hasPermission } from './rbac.js';
import { createLocalAdapter } from '../api/local-adapter.js';
import { createSupabaseAdapter } from '../api/supabase-adapter.js';
import { getClient, getMode } from './session.js';

const CACHE_MS = 20000;

const state = {
  admin: null,
  api: null,
  snapshot: null,
  snapshotAt: 0,
  inflight: null
};

export function setAdmin(admin) {
  state.admin = admin;
  state.snapshot = null;
  state.api = admin
    ? getMode() === 'supabase'
      ? createSupabaseAdapter(getClient(), (p) => hasPermission(state.admin, p))
      : createLocalAdapter(() => state.admin)
    : null;
}

export const getAdmin = () => state.admin;
export const api = () => state.api;
export const can = (perm) => hasPermission(state.admin, perm);

export async function snapshot({ force = false } = {}) {
  if (!state.api) throw new Error('Not signed in');
  if (!force && state.snapshot && Date.now() - state.snapshotAt < CACHE_MS) return state.snapshot;
  if (state.inflight) return state.inflight;
  state.inflight = state.api
    .snapshot()
    .then((snap) => {
      snap.profileById = Object.fromEntries(snap.profiles.map((p) => [p.id, p]));
      state.snapshot = snap;
      state.snapshotAt = Date.now();
      return snap;
    })
    .finally(() => {
      state.inflight = null;
    });
  return state.inflight;
}

export function invalidate() {
  state.snapshot = null;
}

/** Run a mutation, then drop the cache so the next render sees fresh data */
export async function mutate(fn) {
  try {
    return await fn(state.api);
  } finally {
    invalidate();
  }
}

/** Display name for any user id (falls back to names cached on rows) */
export function playerName(snap, id, fallback) {
  if (!id) return '—';
  return snap.profileById[id]?.full_name || fallback || `Player ${String(id).slice(-4)}`;
}
