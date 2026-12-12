/**
 * Admin authentication + session lifecycle, through the APEX API.
 *
 * Email + password → POST /v1/auth/token (via the APEX client SDK), then
 * admin_whoami() must succeed (an active row in admin_users), then two-step
 * verification: a 6-digit code from an authenticator app (set up on the first
 * sign-in) or a one-time backup code. Only then does the database grant admin
 * powers (migration 021 requires an aal2 session). The access token
 * is short-lived and refreshed by the SDK; refresh tokens rotate on every use.
 * The admin session uses its own storage key, so it never mixes with a player
 * session in the same browser.
 *
 * The console never talks to the database or a cloud provider directly: the
 * API's own env decides Supabase / AWS / GCP. Without apiUrl in js/env.js the
 * console shows a setup screen and nothing else.
 */

const IDLE_LIMIT_MS = 30 * 60 * 1000;
const ADMIN_AUTH_STORAGE_KEY = 'apex-admin-auth';

let client = null;
let idleTimer = null;
let lastActivity = Date.now();
let endedHandler = null;

function apiUrl() {
  const url = String(window.APEX_CONFIG?.apiUrl || '').trim().replace(/\/+$/, '');
  return /^https?:\/\//.test(url) ? url : '';
}

/** 'api' when an API URL is configured, otherwise 'unconfigured' */
export function getMode() {
  return apiUrl() ? 'api' : 'unconfigured';
}

/** The client created by ensureClient() (null before sign-in / without apiUrl) */
export function getClient() {
  return client;
}

/**
 * Load the APEX API client on demand: the setup screen must render even when
 * no apiUrl is configured or the SDK file is missing from this deploy.
 */
async function ensureClient() {
  if (client || getMode() !== 'api') return client;
  let createClient;
  try {
    ({ createClient } = await import('../vendor/apex-client.js'));
  } catch (e) {
    throw new Error('The APEX API client is missing from this deploy (js/vendor/apex-client.js). Run npm run admin:sync and redeploy.');
  }
  client = createClient(apiUrl(), { auth: { storageKey: ADMIN_AUTH_STORAGE_KEY, persistSession: true, autoRefreshToken: true } });
  // The API can end a session on its own (refresh token revoked or reused,
  // account removed). Tell the shell so it returns to the login screen.
  client.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT' && endedHandler) endedHandler();
  });
  return client;
}

/** Called when the API ends the session without the admin pressing "Sign out" */
export function onSessionEnded(fn) {
  endedHandler = fn;
}

/** Restore an existing session (page reload). Returns admin or null. */
export async function restoreSession() {
  const sb = await ensureClient();
  if (!sb) return null;
  const { data } = await sb.auth.getSession();
  if (!data?.session) return null;
  try {
    const admin = await whoami(sb);
    // A reload in the middle of the code step: start again from the password
    if (!admin.two_step_verified) throw new Error('two-step not finished');
    return admin;
  } catch (e) {
    await quietSignOut(sb);
    return null;
  }
}

async function whoami(sb) {
  const { data, error } = await sb.rpc('admin_whoami');
  if (error || !data) throw new Error('This account is not an active APEX admin.');
  return { ...data, permissions: data.permissions || [] };
}

async function quietSignOut(sb) {
  const handler = endedHandler;
  endedHandler = null; // a deliberate sign-out is not "session ended"
  try {
    await sb.auth.signOut();
  } catch (e) {
    /* ignore: local state is dropped either way */
  } finally {
    endedHandler = handler;
  }
}

export async function signInWithPassword(email, password) {
  const sb = await ensureClient();
  if (!sb) throw new Error('The APEX API is not configured.');
  const { error } = await sb.auth.signInWithPassword({ email: String(email).trim(), password });
  if (error) {
    const bad = error.code === 'INVALID_CREDENTIALS' || /invalid login credentials/i.test(error.message || '');
    if (bad) throw new Error('Incorrect email or password.');
    if (error.code === 'RATE_LIMITED') throw new Error('Too many sign-in attempts. Wait a minute and try again.');
    throw new Error(error.message || 'Sign-in failed.');
  }
  try {
    const admin = await whoami(sb);
    const { data: mfa, error: mfaError } = await sb.auth.mfa.status();
    if (mfaError) throw new Error(mfaError.message || 'Could not check two-step verification.');
    return { admin, enrolled: Boolean(mfa?.enrolled) };
  } catch (e) {
    await quietSignOut(sb);
    throw e;
  }
}

/** First sign-in: a new authenticator secret + QR code ({ secret, otpauth_url, qr_code }) */
export async function startTwoStepSetup() {
  const { data, error } = await client.auth.mfa.enroll();
  if (error) throw new Error(error.message || 'Could not start two-step setup.');
  return data;
}

/**
 * Check the app code (or a backup code). Returns { admin, recoveryCodes, usedRecoveryCode, recoveryCodesLeft };
 * recoveryCodes is set only right after first setup, to show once.
 */
export async function verifyTwoStep(code) {
  const { data, error } = await client.auth.mfa.verify({ code: String(code || '').trim() });
  if (error) {
    if (error.code === 'MFA_LOCKED' || error.code === 'MFA_CODE_INVALID' || error.code === 'MFA_CODE_REQUIRED') throw new Error(error.message);
    if (error.status === 401) throw new Error('Your sign-in expired. Start again.');
    throw new Error(error.message || 'Could not check the code.');
  }
  const admin = await whoami(client);
  await client.rpc('admin_record_login');
  return { admin, recoveryCodes: data.recovery_codes, usedRecoveryCode: data.used_recovery_code, recoveryCodesLeft: data.recovery_codes_left };
}

export async function signOut() {
  stopIdleWatch();
  if (client) await quietSignOut(client);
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
