/**
 * APEX Configuration Module
 * Loads Supabase URL, Anon Key, and runtime environment settings.
 * NEVER puts elevated admin or secret keys on the client.
 */

// Production default: demoAuth is strictly FALSE.
function resolveDemoAuthFlag() {
  if (typeof window === 'undefined') return false;

  // 1. Explicit window config override
  if (window?.APEX_CONFIG?.demoAuth !== undefined) {
    return Boolean(window.APEX_CONFIG.demoAuth);
  }
  if (window?.APEX_CONFIG?.testMode !== undefined) {
    return Boolean(window.APEX_CONFIG.testMode);
  }

  // 2. Query param (?demo=true) for QA browser testing
  try {
    const params = new URLSearchParams(window.location?.search || '');
    if (params.get('demo') === 'true') return true;
    if (params.get('demo') === 'false') return false;
  } catch (e) {}

  // 3. LocalStorage switch (for local development sessions)
  try {
    const stored = localStorage.getItem('apex_demo_auth') ?? localStorage.getItem('apex_test_mode');
    if (stored !== null) {
      return stored === 'true';
    }
  } catch (e) {}

  // 4. Production default is strictly OFF (false)
  return false;
}

export const config = {
  supabaseUrl: (typeof window !== 'undefined' ? window?.APEX_CONFIG?.supabaseUrl : '') || (typeof localStorage !== 'undefined' ? localStorage.getItem('apex_supabase_url') : '') || '',
  supabaseAnonKey: (typeof window !== 'undefined' ? window?.APEX_CONFIG?.supabaseAnonKey : '') || (typeof localStorage !== 'undefined' ? localStorage.getItem('apex_supabase_anon_key') : '') || '',
  
  // 'onscreen': sign-in codes are issued by the onscreen-otp edge function and
  // shown in the app (no SMS provider needed). 'sms': Supabase phone OTP by SMS.
  otpMode: (typeof window !== 'undefined' && window?.APEX_CONFIG?.otpMode) || 'sms',

  // Demo OTP mode is OFF by default in production
  demoAuth: resolveDemoAuthFlag(),
  get testMode() { return this.demoAuth; },
  set testMode(v) { this.demoAuth = Boolean(v); },

  minAge: 18,
  dbTimeoutMs: 8000,
  pageSize: 20
};

/**
 * Check if Supabase keys are configured
 */
export function isSupabaseConfigured() {
  return Boolean(config.supabaseUrl && config.supabaseAnonKey);
}

/**
 * Update and persist configuration
 */
export function updateConfig(newConfig) {
  if (newConfig.supabaseUrl !== undefined) {
    config.supabaseUrl = newConfig.supabaseUrl;
    try { localStorage.setItem('apex_supabase_url', newConfig.supabaseUrl); } catch (e) {}
  }
  if (newConfig.supabaseAnonKey !== undefined) {
    config.supabaseAnonKey = newConfig.supabaseAnonKey;
    try { localStorage.setItem('apex_supabase_anon_key', newConfig.supabaseAnonKey); } catch (e) {}
  }
  if (newConfig.demoAuth !== undefined) {
    config.demoAuth = Boolean(newConfig.demoAuth);
    try { localStorage.setItem('apex_demo_auth', String(config.demoAuth)); } catch (e) {}
  }
  if (newConfig.testMode !== undefined) {
    config.testMode = Boolean(newConfig.testMode);
    try { localStorage.setItem('apex_test_mode', String(config.testMode)); } catch (e) {}
  }
}

/**
 * Log configuration status on boot
 */
export function checkConfigStatus() {
  if (!isSupabaseConfigured()) {
    console.warn(
      '[APEX Config] Supabase URL or Anon Key not yet provided. The app runs in offline/guest preview mode. ' +
      'Set window.APEX_CONFIG = { supabaseUrl: "...", supabaseAnonKey: "..." } or configure in settings.'
    );
  }
  if (config.demoAuth) {
    console.info('[APEX Config] DEMO AUTH MODE is active.');
  }
}
