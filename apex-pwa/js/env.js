/**
 * APEX runtime configuration — edit this file per deployment.
 *
 * Leave both keys empty to run in DEMO MODE:
 *   - Login with any 10-digit number + the demo OTP shown on the login sheet
 *   - All data is stored in this browser (localStorage)
 *
 * Fill both keys (Supabase project → Settings → API) to switch to real
 * SMS OTP + cloud database. NEVER put the secret (admin) key here.
 */
window.APEX_CONFIG = window.APEX_CONFIG || {
  supabaseUrl: 'https://sfvucemhjmniknubvzck.supabase.co',
  supabaseAnonKey: 'sb_publishable_SvgT62rAVCK5mqq8MbBNpw_zPP6TQko',
};
