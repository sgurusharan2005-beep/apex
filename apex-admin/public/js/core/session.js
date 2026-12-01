/**
 * Admin authentication + session lifecycle.
 *
 * Production (Supabase configured): email + password via Supabase Auth, then
 * admin_whoami() must succeed (active row in admin_users). The admin session
 * uses its own storage key so it never mixes with a player session in the
 * same browser.
 *
 * Demo (no Supabase keys): a clearly labelled, password-less demo console
 * that acts on this browser's demo data only. Session is per tab.
 */

import { ROLES } from './rbac.js';

const IDLE_LIMIT_MS = 30 * 60 * 1000;
const DEMO_SESSION_KEY = 'apex_admin_demo_session';
const ADMIN_AUTH_STORAGE_KEY = 'apex-admin-auth';

let client = null;
let idleTimer = null;
let lastActivity = Date.now();

function readConfig() {
  const cfg = window.APEX_CONFIG || {};
  const url = cfg.supabaseUrl || localStorage.getItem('apex_supabase_url') || '';
  const key = cfg.supabaseAnonKey || localStorage.getItem('apex_supabase_anon_key') || '';
  return { url, key };
}

export function getMode() {
  const { url, key } = readConfig();
  return url && key && window.supabase ? 'supabase' : 'demo';
}

export function getClient() {
  if (client || getMode() !== 'supabase') return client;
  const { url, key } = readConfig();
  client = window.supabase.createClient(url, key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: ADMIN_AUTH_STORAGE_KEY }
  });
  return client;
}

function demoAdmin(roleId) {
  const role = ROLES[roleId];
  if (!role) throw new Error('Unknown role');
  return {
    user_id: `demo-admin-${roleId}`,
    email: `${roleId.replace(/_/g, '.')}@demo.apex`,
    full_name: `Demo ${role.name}`,
    role_id: roleId,
    role_name: role.name,
    permissions: role.permissions,
    demo: true
  };
}

/** Restore an existing session (page reload). Returns admin or null. */
export async function restoreSession() {
  if (getMode() === 'demo') {
    try {
      const saved = JSON.parse(sessionStorage.getItem(DEMO_SESSION_KEY) || 'null');
      return saved?.role_id ? demoAdmin(saved.role_id) : null;
    } catch (e) {
      return null;
    }
  }
  const sb = getClient();
  const { data } = await sb.auth.getSession();
  if (!data?.session) return null;
  try {
    return await whoami(sb);
  } catch (e) {
    await sb.auth.signOut();
    return null;
  }
}

async function whoami(sb) {
  const { data, error } = await sb.rpc('admin_whoami');
  if (error || !data) throw new Error('This account is not an active APEX admin.');
  return { ...data, permissions: data.permissions || [], demo: false };
}

export async function signInWithPassword(email, password) {
  const sb = getClient();
  const { error } = await sb.auth.signInWithPassword({ email: String(email).trim(), password });
  if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Incorrect email or password.' : error.message);
  try {
    const admin = await whoami(sb);
    await sb.rpc('admin_record_login');
    return admin;
  } catch (e) {
    await sb.auth.signOut();
    throw e;
  }
}

export function signInDemo(roleId) {
  const admin = demoAdmin(roleId);
  sessionStorage.setItem(DEMO_SESSION_KEY, JSON.stringify({ role_id: roleId, at: Date.now() }));
  return admin;
}

export async function signOut() {
  stopIdleWatch();
  sessionStorage.removeItem(DEMO_SESSION_KEY);
  if (getMode() === 'supabase' && client) {
    try {
      await client.auth.signOut();
    } catch (e) {
      /* ignore: we still drop local state */
    }
  }
}

/** Sign out automatically after 30 minutes without interaction */
export function startIdleWatch(onExpire) {
  stopIdleWatch();
  lastActivity = Date.now();
  const bump = () => (lastActivity = Date.now());
  ['pointerdown', 'keydown', 'scroll', 'visibilitychange'].forEach((ev) => window.addEventListener(ev, bump, { passive: true }));
  idleTimer = setInterval(() => {
    if (Date.now() - lastActivity > IDLE_LIMIT_MS) {
      stopIdleWatch();
      onExpire();
    }
  }, 30000);
}

function stopIdleWatch() {
  if (idleTimer) clearInterval(idleTimer);
  idleTimer = null;
}
