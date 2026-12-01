#!/usr/bin/env node
/**
 * Database migrations: applies backend/db/migrations/*.sql in order, once.
 *
 *   npm run migrate                       apply pending migrations
 *   npm run migrate -- --status           list applied / pending
 *   npm run migrate -- --baseline 007     mark 000..007 as applied WITHOUT running them
 *                                         (for a Supabase project where that SQL was
 *                                          already pasted into the SQL editor by hand)
 *
 * Uses MIGRATION_DATABASE_URL if set (schema-owner credentials), else
 * DATABASE_URL. Safe to run from several deploy jobs at once (advisory lock).
 * Each file runs in its own transaction. An applied file whose contents change
 * is reported and refused: write a new migration instead.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { clientOptions } from '../src/db/pool.js';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');
const LOCK_KEY = 74_657_201; // arbitrary, constant

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);

// Line endings are normalised so a Windows checkout and a Linux CI agree on checksums
const checksum = (sql) => crypto.createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');

function listFiles() {
  return fs
    .readdirSync(DIR)
    .filter((f) => /^\d{3}_[\w-]+\.sql$/.test(f))
    .sort()
    .map((file) => {
      const sql = fs.readFileSync(path.join(DIR, file), 'utf8');
      return { version: file.slice(0, 3), file, sql, checksum: checksum(sql) };
    });
}

async function main() {
  const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL (or MIGRATION_DATABASE_URL)');
  const dbConfig = { ssl: process.env.DATABASE_SSL || 'disable', sslCa: process.env.DATABASE_SSL_CA || '' };
  const client = new pg.Client({ ...clientOptions(dbConfig, url), application_name: 'apex-migrate' });
  await client.connect();

  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query(`CREATE SCHEMA IF NOT EXISTS apex_meta`);
    await client.query(`REVOKE ALL ON SCHEMA apex_meta FROM PUBLIC`);
    await client.query(`CREATE TABLE IF NOT EXISTS apex_meta.schema_migrations (
      version TEXT PRIMARY KEY, file TEXT NOT NULL, checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), baseline BOOLEAN NOT NULL DEFAULT FALSE)`);

    const applied = new Map((await client.query('SELECT * FROM apex_meta.schema_migrations')).rows.map((r) => [r.version, r]));
    const files = listFiles();

    if (flag('--status')) {
      for (const f of files) {
        const a = applied.get(f.version);
        const state = !a ? 'pending' : a.checksum !== f.checksum && !a.baseline ? 'CHANGED after apply' : a.baseline ? 'baseline' : 'applied';
        console.log(`${f.file.padEnd(48)} ${state}${a ? `  ${a.applied_at.toISOString()}` : ''}`);
      }
      return;
    }

    const baseline = option('--baseline');
    if (baseline) {
      for (const f of files.filter((x) => x.version <= baseline && !applied.has(x.version))) {
        await client.query('INSERT INTO apex_meta.schema_migrations (version, file, checksum, baseline) VALUES ($1, $2, $3, TRUE)', [f.version, f.file, f.checksum]);
        console.log(`baseline  ${f.file}`);
      }
      return;
    }

    const changed = files.filter((f) => applied.has(f.version) && !applied.get(f.version).baseline && applied.get(f.version).checksum !== f.checksum);
    if (changed.length) {
      throw new Error(`Already-applied migrations were edited: ${changed.map((f) => f.file).join(', ')}. Revert them and add a new migration instead.`);
    }

    const pending = files.filter((f) => !applied.has(f.version));
    if (!pending.length) {
      console.log('Database is up to date.');
      return;
    }
    for (const f of pending) {
      const t0 = Date.now();
      try {
        await client.query('BEGIN');
        await client.query(f.sql);
        await client.query('INSERT INTO apex_meta.schema_migrations (version, file, checksum) VALUES ($1, $2, $3)', [f.version, f.file, f.checksum]);
        await client.query('COMMIT');
        console.log(`applied   ${f.file}  (${Date.now() - t0} ms)`);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        err.message = `${f.file}: ${err.message}`;
        throw err;
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    await client.end();
  }
}

main().catch((err) => {
  console.error(`Migration failed: ${err.message}`);
  process.exit(1);
});
