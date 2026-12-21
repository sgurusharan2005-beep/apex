/**
 * Postgres access. The ONLY module that knows how to reach the database.
 * Works with any Postgres 14+; only DATABASE_URL / DATABASE_SSL change:
 *   Supabase   postgres://postgres.<ref>:<pw>@aws-0-<region>.pooler.supabase.com:5432/postgres   (DATABASE_SSL=require)
 *   AWS RDS    postgres://apex:<pw>@apex.xxxx.<region>.rds.amazonaws.com:5432/apex             (DATABASE_SSL=verify-full + RDS CA)
 *   Cloud SQL  postgres://apex:<pw>@/apex?host=/cloudsql/<project>:<region>:<instance>       (unix socket)
 *
 * Every API request runs in its own transaction as the API role with the
 * caller's JWT claims set locally — the same contract as Supabase/PostgREST:
 *
 *   BEGIN; SET LOCAL ROLE authenticated|anon;
 *   set_config('request.jwt.claims', <json>, true); statement_timeout ...
 *   <query>            -- RLS policies see auth.uid()
 *   COMMIT
 *
 * So the Row Level Security policies in the migrations stay the single source
 * of truth for who may read or write what, on every cloud.
 */
import fs from 'node:fs';
import pg from 'pg';

// DATE as 'YYYY-MM-DD' (not a JS Date shifted by timezone); BIGINT counts as numbers
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(20, (v) => Number(v));

export function sslOptions(dbConfig) {
  if (dbConfig.ssl === 'disable') return false;
  if (dbConfig.ssl === 'require') return { rejectUnauthorized: false };
  const ca = dbConfig.sslCa && !dbConfig.sslCa.includes('BEGIN CERTIFICATE') ? fs.readFileSync(dbConfig.sslCa, 'utf8') : dbConfig.sslCa;
  return { rejectUnauthorized: true, ...(ca ? { ca } : {}) };
}

/** Strip sslmode from the URL so the explicit ssl option wins (node-postgres would otherwise override it) */
export function connectionString(url) {
  try {
    const u = new URL(url);
    u.searchParams.delete('sslmode');
    return u.toString();
  } catch (e) {
    return url; // e.g. unix-socket style URLs: pass through untouched
  }
}

/** Options for a standalone pg.Client (migrations, LISTEN connection) */
export function clientOptions(dbConfig, url = dbConfig.url) {
  return { connectionString: connectionString(url), ssl: sslOptions(dbConfig), application_name: 'apex-api' };
}

export function createDb(dbConfig, logger) {
  const pool = new pg.Pool({
    ...clientOptions(dbConfig),
    max: dbConfig.poolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    keepAlive: true
  });
  pool.on('error', (err) => logger.error('db pool error', { err }));

  /**
   * Run fn(client) in a transaction as the API caller.
   * claims.role 'authenticated' (with a sub) → role authenticated; otherwise anon.
   * Claims are ALWAYS set, so the database can tell API traffic from operator
   * sessions (see public.apex_is_trusted_caller in migration 009).
   */
  async function asUser(claims, fn, { timeoutMs = dbConfig.statementTimeoutMs, readOnly = false } = {}) {
    const role = claims?.role === 'authenticated' && claims?.sub ? 'authenticated' : 'anon';
    const client = await pool.connect();
    try {
      await client.query(readOnly ? 'BEGIN READ ONLY' : 'BEGIN');
      await client.query(`SET LOCAL ROLE ${role}`); // one of two literals, never user input
      await client.query(
        `SELECT set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true),
                set_config('request.jwt.claim.role', $3, true), set_config('statement_timeout', $4, true)`,
        [JSON.stringify({ ...claims, role }), role === 'authenticated' ? claims.sub : '', role, String(timeoutMs)]
      );
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /** Privileged transaction for the backend's own bookkeeping (auth tables). Never runs user-supplied SQL. */
  async function asService(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  const query = (text, params) => pool.query(text, params);

  return { pool, asUser, asService, query, end: () => pool.end() };
}
