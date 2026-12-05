/**
 * APEX Admin runtime configuration — edit this file per deployment.
 *
 * apiUrl: base URL of the APEX API (backend/), the same one the player app uses,
 * e.g. https://api.apex.example. The API decides where data lives (Supabase,
 * AWS or GCP Postgres; S3/GCS buckets) through its own env, so this file never
 * changes when the cloud does. No keys or secrets belong here.
 * Admin power comes from the signed-in admin's role in the database.
 *
 * Required: the console has no demo mode and shows a setup screen until it is set.
 */
window.APEX_CONFIG = window.APEX_CONFIG || {
  apiUrl: 'https://apex-vmqc.onrender.com'
};
