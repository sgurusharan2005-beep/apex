/**
 * APEX Configuration Module
 * Loads Supabase URL and Anon Key.
 * NEVER puts elevated admin keys on the client.
 */

// Default configuration (can be populated directly or via window.APEX_CONFIG / localStorage)
const DEFAULT_CONFIG = {
  supabaseUrl: window?.APEX_CONFIG?.supabaseUrl || localStorage.getItem('apex_supabase_url') || '',
  supabaseAnonKey: window?.APEX_CONFIG?.supabaseAnonKey || localStorage.getItem('apex_supabase_anon_key') || '',
  // Development test mode (Supabase test phone numbers with fixed OTP)
  // Temporarily set to true by default for demo OTPs
  testMode: localStorage.getItem('apex_test_mode') === 'false' ? false : true,
  minAge: 18,
  dbTimeoutMs: 8000,
  pageSize: 20
};

export const config = { ...DEFAULT_CONFIG };

/**
 * Check if Supabase keys are configured
 */
export function isSupabaseConfigured() {
  return Boolean(config.supabaseUrl && config.supabaseAnonKey);
}

/**
 * Update and persist configuration (e.g. from dev tools or admin setting)
 */
export function updateConfig(newConfig) {
  if (newConfig.supabaseUrl) {
    config.supabaseUrl = newConfig.supabaseUrl;
    localStorage.setItem('apex_supabase_url', newConfig.supabaseUrl);
  }
  if (newConfig.supabaseAnonKey) {
    config.supabaseAnonKey = newConfig.supabaseAnonKey;
    localStorage.setItem('apex_supabase_anon_key', newConfig.supabaseAnonKey);
  }
  if (newConfig.testMode !== undefined) {
    config.testMode = Boolean(newConfig.testMode);
    localStorage.setItem('apex_test_mode', String(config.testMode));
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
}
