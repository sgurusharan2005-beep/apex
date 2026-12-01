/**
 * APEX runtime configuration — edit this file per deployment.
 *
 * apiUrl: base URL of the APEX backend (backend/), e.g. https://api.apex.app
 *
 * Leave it empty to run in DEMO MODE:
 *   - Login with any 10-digit number + the demo OTP shown on the login sheet
 *   - All data is stored in this browser (localStorage)
 *
 * The app only ever talks to the APEX backend. Which database, SMS provider
 * or file storage the backend uses (Supabase, AWS, GCP...) is configured on
 * the backend, so moving clouds never requires a change here. No secret ever
 * belongs in this file.
 */
window.APEX_CONFIG = window.APEX_CONFIG || {
  apiUrl: ''
};
