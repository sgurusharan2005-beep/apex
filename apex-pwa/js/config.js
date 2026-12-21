/**
 * APEX Configuration Module
 * Loads the APEX backend API URL and runtime environment settings.
 * The client holds no database or vendor keys: everything goes through the backend.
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
  // Base URL of the APEX backend, e.g. https://api.apex.app (no trailing slash)
  apiUrl: ((typeof window !== 'undefined' ? window?.APEX_CONFIG?.apiUrl : '') || (typeof localStorage !== 'undefined' ? localStorage.getItem('apex_api_url') : '') || '').replace(/\/+$/, ''),
  
  // Demo OTP mode is OFF by default in production
  demoAuth: resolveDemoAuthFlag(),
  get testMode() { return this.demoAuth; },
  set testMode(v) { this.demoAuth = Boolean(v); },

  minAge: 18,
  dbTimeoutMs: 8000,
  pageSize: 20
};

/**
 * Check if the backend API URL is configured (otherwise: demo mode)
 */
export function isBackendConfigured() {
  return Boolean(config.apiUrl);
}

/**
 * Update and persist configuration
 */
export function updateConfig(newConfig) {
  if (newConfig.apiUrl !== undefined) {
    config.apiUrl = String(newConfig.apiUrl || '').replace(/\/+$/, '');
    try { localStorage.setItem('apex_api_url', config.apiUrl); } catch (e) {}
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
  if (!isBackendConfigured()) {
    console.warn(
      '[APEX Config] Backend API URL not provided: the app runs in demo mode (data stays in this browser). ' +
      'Set window.APEX_CONFIG = { apiUrl: "https://api.example.com" } in js/env.js.'
    );
  }
  if (config.demoAuth) {
    console.info('[APEX Config] DEMO AUTH MODE is active.');
  }
}
