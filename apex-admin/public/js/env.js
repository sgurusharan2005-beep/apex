/**
 * APEX Admin runtime configuration — edit this file per deployment.
 *
 * Use the SAME Supabase project URL and anon (public) key as the player app.
 * Admin power comes from the signed-in admin's role in the database, never
 * from a key. NEVER put the service_role (secret) key here.
 *
 * Leave both keys empty to run in DEMO MODE: data lives in this browser's
 * localStorage, so it only sees player-app demo data when both apps are
 * served from the same origin (see README).
 */
window.APEX_CONFIG = window.APEX_CONFIG || {
  supabaseUrl: '',
  supabaseAnonKey: ''
};
