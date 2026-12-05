#!/usr/bin/env node
/**
 * Deployment check: "is THIS environment actually ready?"
 *
 *   npm run doctor                 uses backend/.env (or the platform's env vars)
 *   npm run doctor -- --env-file ./env/aws.env
 *
 * Checks, in order, and exits 1 if anything is broken:
 *   config        every env var valid (same rules the server uses at boot)
 *   database      reachable, TLS when required, Postgres version
 *   migrations    every file in db/migrations applied, none edited after applying
 *   schema        required tables, functions, roles, RLS on the money/auth tables
 *   buckets       storage.buckets rows exist (avatars, public)
 *   storage       write → read → delete a probe object on the configured driver/buckets
 *   admins        at least one active Super Admin
 *   sms/payments  provider readiness; prints the webhook URL to register
 *
 * Read-only except the storage probe (one temporary object, deleted at once).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';
import { loadConfig } from '../src/config/index.js';
import { clientOptions } from '../src/db/pool.js';
import { createStorage } from '../src/providers/storage.js';

const args = process.argv.slice(2);
const envFile = args.includes('--env-file') ? args[args.indexOf('--env-file') + 1] : null;
if (envFile) {
  if (!fs.existsSync(envFile)) {
    console.error(`No such env file: ${envFile}`);
    process.exit(1);
  }
  Object.assign(process.env, dotenv.parse(fs.readFileSync(envFile)));
} else {
  dotenv.config();
}

const MIGRATIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');
const results = [];
const ok = (area, msg) => results.push({ s: 'ok', area, msg });
const warn = (area, msg) => results.push({ s: 'warn', area, msg });
const bad = (area, msg) => results.push({ s: 'fail', area, msg });
const maskUrl = (u) => String(u).replace(/\/\/([^:@/]+):([^@]+)@/, '//$1:****@');

const REQUIRED_TABLES = [
  'auth.users', 'public.profiles', 'public.posts', 'public.requests', 'public.matches', 'public.messages', 'public.notifications',
  'public.reports', 'public.blocked_users', 'public.rating_history', 'public.turfs', 'public.turf_bookings',
  'public.admin_users', 'public.admin_roles', 'public.admin_audit_logs', 'public.matching_settings',
  'public.payments', 'public.payment_events', 'public.payment_refunds', 'public.platform_settings',
  'public.push_subscriptions', 'public.push_outbox',
  'storage.buckets', 'storage.objects', 'apex_auth.sessions', 'apex_auth.otp_challenges'
];
const RLS_TABLES = ['public.profiles', 'public.reports', 'public.payments', 'public.payment_events', 'public.payment_refunds', 'public.admin_audit_logs', 'public.turf_bookings', 'public.push_subscriptions', 'public.push_outbox', 'storage.objects'];
const REQUIRED_FUNCTIONS = [
  'public.rpc_book_turf(text,text,date,integer)', 'public.rpc_accept_match_request(uuid)', 'public.rpc_confirm_match_result(uuid)',
  'public.rpc_notify(uuid,text,text,text,jsonb)', 'public.admin_whoami()', 'public.apex_delete_my_account(text)',
  'public.apex_run_maintenance()', 'public.apex_payment_succeeded(uuid,text,integer)', 'public.apex_expire_payment_holds()'
];

async function main() {
  // ------------------------------------------------------------- config
  let config;
  try {
    config = loadConfig();
    ok('config', `valid · NODE_ENV=${config.env} · API ${config.publicApiUrl}`);
  } catch (e) {
    bad('config', e.message.replace(/\n/g, '\n            '));
    return;
  }
  if (config.isProd && !config.publicApiUrl.startsWith('https://')) warn('config', 'PUBLIC_API_URL should be https in production');
  if (!config.corsOrigins.length) warn('config', 'CORS_ORIGINS is empty: in development every origin is allowed; set the player + admin site origins');
  else ok('config', `CORS origins: ${config.corsOrigins.join(', ')}`);

  // ------------------------------------------------------------- database
  const client = new pg.Client(clientOptions(config.db));
  try {
    await client.connect();
  } catch (e) {
    bad('database', `cannot connect to ${maskUrl(config.db.url)}: ${e.message}`);
    return;
  }
  try {
    const v = (await client.query("SELECT current_setting('server_version') AS v, current_user AS u")).rows[0];
    // Check the client-to-endpoint socket; pg_stat_ssl can describe the pooler's upstream connection instead.
    const tls = client.connection.stream.encrypted === true;
    ok('database', `connected to ${maskUrl(config.db.url)} · Postgres ${v.v} · user ${v.u} · TLS ${tls ? 'on' : 'off'}`);
    if (config.isProd && !tls && !/localhost|127\.0\.0\.1|\/cloudsql\//.test(config.db.url)) bad('database', 'TLS is off for a remote production database (set DATABASE_SSL=require or verify-full)');

    // ----------------------------------------------------------- migrations
    const files = fs.readdirSync(MIGRATIONS).filter((f) => /^\d{3}_[\w-]+\.sql$/.test(f)).sort();
    const has = (await client.query("SELECT to_regclass('apex_meta.schema_migrations') IS NOT NULL AS ok")).rows[0].ok;
    if (!has) bad('migrations', 'none applied: run `npm run migrate`');
    else {
      const applied = new Map((await client.query('SELECT file, checksum FROM apex_meta.schema_migrations')).rows.map((r) => [r.file, r.checksum]));
      const pending = files.filter((f) => !applied.has(f));
      const edited = files.filter((f) => {
        const sum = crypto.createHash('sha256').update(fs.readFileSync(path.join(MIGRATIONS, f), 'utf8').replace(/\r\n/g, '\n')).digest('hex');
        return applied.has(f) && applied.get(f) !== sum;
      });
      if (pending.length) bad('migrations', `pending: ${pending.join(', ')} → run \`npm run migrate\``);
      else ok('migrations', `all ${files.length} applied (latest ${files.at(-1)})`);
      if (edited.length) bad('migrations', `edited after being applied: ${edited.join(', ')} (write a new migration instead)`);
    }

    // ----------------------------------------------------------- schema
    const missingT = [];
    for (const t of REQUIRED_TABLES) if (!(await client.query('SELECT to_regclass($1) IS NOT NULL AS ok', [t])).rows[0].ok) missingT.push(t);
    if (missingT.length) bad('schema', `missing tables: ${missingT.join(', ')}`);
    else ok('schema', `${REQUIRED_TABLES.length} required tables present`);
    const missingF = [];
    for (const f of REQUIRED_FUNCTIONS) if (!(await client.query('SELECT to_regprocedure($1) IS NOT NULL AS ok', [f])).rows[0].ok) missingF.push(f);
    if (missingF.length) bad('schema', `missing functions: ${missingF.join(', ')}`);
    else ok('schema', `${REQUIRED_FUNCTIONS.length} key functions present`);
    const noRls = [];
    for (const t of RLS_TABLES) {
      const r = (await client.query('SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass($1)', [t])).rows[0];
      if (r && !r.relrowsecurity) noRls.push(t);
    }
    if (noRls.length) bad('schema', `Row Level Security is OFF on: ${noRls.join(', ')}`);
    else ok('schema', 'Row Level Security on for every sensitive table');
    const roles = (await client.query("SELECT rolname, pg_has_role(current_user, rolname, 'MEMBER') AS member FROM pg_roles WHERE rolname IN ('anon', 'authenticated')")).rows;
    if (roles.length < 2) bad('schema', 'roles anon/authenticated missing (migration 000)');
    else if (roles.some((r) => !r.member)) bad('schema', `${'the API login role'} can't SET ROLE to anon/authenticated (GRANT anon, authenticated TO ${'<db user>'})`);
    else ok('schema', 'API roles anon/authenticated ready');

    // ----------------------------------------------------------- buckets (metadata)
    const bks = has && !missingT.includes('storage.buckets') ? (await client.query('SELECT id, public, file_size_limit FROM storage.buckets ORDER BY id')).rows : [];
    const avatars = bks.find((b) => b.id === 'avatars');
    if (!avatars) bad('buckets', 'storage bucket "avatars" missing (migration 001)');
    else ok('buckets', `app buckets: ${bks.map((b) => `${b.id}${b.public ? ' (public)' : ''}`).join(', ')}`);

    // ----------------------------------------------------------- storage driver
    const storage = createStorage(config.storage);
    const where = config.storage.driver === 's3'
      ? bks.map((b) => `${b.id} → s3://${storage.describe(`${b.id}/x`).Bucket}/${storage.describe(`${b.id}/x`).Key.slice(0, -1)}`).join(' · ') || `s3://${config.storage.s3.bucket}`
      : `${path.resolve(config.storage.localDir)}`;
    try {
      await storage.ping();
      const key = `avatars/_healthcheck/${crypto.randomUUID()}.txt`;
      const body = Buffer.from(`apex doctor ${new Date().toISOString()}`);
      await storage.put(key, body, 'text/plain');
      const got = await storage.get(key);
      const parts = [];
      for await (const c of got.stream) parts.push(Buffer.from(c));
      await storage.remove(key);
      if (!Buffer.concat(parts).equals(body)) throw new Error('read back different bytes');
      ok('storage', `${config.storage.driver}: write → read → delete OK · ${where}`);
    } catch (e) {
      bad('storage', `${config.storage.driver} (${where}): ${e.name || ''} ${e.message}`);
    }
    if (config.storage.driver === 'local' && config.isProd) warn('storage', 'local disk in production: files are lost when the container is replaced; use STORAGE_DRIVER=s3');

    // ----------------------------------------------------------- admins
    if (!missingT.includes('public.admin_users')) {
      const n = (await client.query("SELECT count(*)::int AS n FROM public.admin_users WHERE is_active AND role_id = 'super_admin'")).rows[0].n;
      if (n) ok('admins', `${n} active Super Admin(s)`);
      else warn('admins', 'no Super Admin yet: `npm run admin:create -- --email you@example.com --name "You" --role super_admin`');
    }

    // ----------------------------------------------------------- providers
    const sms = config.sms.provider;
    if (['console', 'memory'].includes(sms)) warn('sms', `${sms}: codes are printed, not sent (development only)`);
    else ok('sms', `${sms} configured`);
    if (config.otp.fixedCode) warn('sms', 'OTP_FIXED_CODE is set: every login accepts the same code (development only)');
    if (config.webPush.enabled) ok('push', 'VAPID configured; the API worker delivers queued notifications');
    else warn('push', 'disabled: configure WEB_PUSH_PUBLIC_KEY, WEB_PUSH_PRIVATE_KEY and WEB_PUSH_SUBJECT for closed-app delivery');

    const p = config.payments;
    if (!p.enabled) ok('payments', 'off (pay at venue)');
    else {
      (p.provider === 'mock' ? warn : ok)('payments', `${p.provider} · ${p.mode} mode · ${p.currency}${p.provider === 'mock' ? ' (development gateway, moves no money)' : ''}`);
      ok('payments', `webhook URL to register: ${config.publicApiUrl}/v1/payments/webhook/${p.provider}`);
      const synced = !missingT.includes('public.platform_settings') && (await client.query('SELECT payments_provider FROM public.platform_settings WHERE id = 1')).rows[0]?.payments_provider;
      if (synced !== p.provider) warn('payments', `database still says "${synced}"; it updates when the API starts`);
    }
    ok('jobs', config.jobs.enabled ? `in-process every ${config.jobs.intervalSeconds}s (one instance runs them)` : 'disabled here: schedule `npm run jobs`');
  } finally {
    await client.end().catch(() => {});
  }
}

await main().catch((e) => bad('doctor', e.stack || e.message));
const icon = { ok: '✓', warn: '!', fail: '✗' };
for (const r of results) console.log(`${icon[r.s]} ${r.area.padEnd(11)} ${r.msg}`);
const fails = results.filter((r) => r.s === 'fail').length;
const warns = results.filter((r) => r.s === 'warn').length;
console.log(fails ? `\n✗ ${fails} problem(s) to fix${warns ? `, ${warns} warning(s)` : ''}` : `\n✓ Ready${warns ? ` (${warns} warning(s))` : ''}`);
process.exit(fails ? 1 : 0);
