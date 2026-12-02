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
  // Public anon key (safe in the browser; RLS protects the data)
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNmdnVjZW1oam1uaWtudWJ2emNrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYxMTM2ODQsImV4cCI6MjExMTY4OTY4NH0.WyrVU3wQURI1At6K5U0_RB37j3h2gQ7BMJHaWfZ4Vbc'
};
