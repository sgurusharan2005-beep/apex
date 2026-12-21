#!/usr/bin/env node
/**
 * Copy every stored file from one storage setup to another, e.g. moving
 * Supabase Storage → AWS S3, or local disk → GCS. The DATABASE is the list of
 * files (storage.objects); bytes are read from the SOURCE env's driver and
 * written to the TARGET env's driver with the same app keys, so nothing in the
 * database or the apps changes.
 *
 *   npm run storage:copy -- --from ./env/supabase.env                 # target = backend/.env
 *   npm run storage:copy -- --from ./env/supabase.env --to ./env/aws.env
 *   npm run storage:copy -- --from ... --dry-run                       # list only
 *
 * Safe to re-run: objects already present at the target are skipped
 * (--overwrite to copy anyway). Exit code 1 if any object failed.
 * Order for a cloud move: migrate the database first (pg_dump/restore incl.
 * the auth and storage schemas), then copy files, then switch the API's env.
 */
import fs from 'node:fs';
import dotenv from 'dotenv';
import pg from 'pg';
import { loadConfig } from '../src/config/index.js';
import { clientOptions } from '../src/db/pool.js';
import { createStorage } from '../src/providers/storage.js';

const args = process.argv.slice(2);
const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
const fromFile = opt('--from');
const toFile = opt('--to');
const dryRun = args.includes('--dry-run');
const overwrite = args.includes('--overwrite');

if (!fromFile) {
  console.error('Usage: npm run storage:copy -- --from <source.env> [--to <target.env>] [--dry-run] [--overwrite]');
  process.exit(1);
}
const readEnv = (file) => {
  if (!fs.existsSync(file)) throw new Error(`No such env file: ${file}`);
  return dotenv.parse(fs.readFileSync(file));
};
const targetEnv = toFile ? readEnv(toFile) : (dotenv.config(), process.env);
const sourceEnv = readEnv(fromFile);
// Storage settings come from each file; the database (list of objects) from the TARGET
const source = loadConfig({ ...targetEnv, ...sourceEnv, DATABASE_URL: targetEnv.DATABASE_URL, JWT_SECRET: targetEnv.JWT_SECRET });
const target = loadConfig(targetEnv);
const src = createStorage(source.storage);
const dst = createStorage(target.storage);
const label = (c) => (c.storage.driver === 's3' ? `s3 ${c.storage.s3.endpoint || 'AWS'} ${c.storage.s3.bucket || ''} ${JSON.stringify(c.storage.s3.bucketMap)}` : `local ${c.storage.localDir}`);

console.log(`from: ${label(source)}\nto:   ${label(target)}${dryRun ? '\n(dry run: nothing is written)' : ''}`);
await src.ping();
await dst.ping();

const db = new pg.Client(clientOptions(target.db));
await db.connect();
const objects = (await db.query("SELECT bucket_id || '/' || name AS key, metadata->>'mimetype' AS type FROM storage.objects ORDER BY created_at")).rows;
await db.end();

let copied = 0;
let skipped = 0;
let missing = 0;
const failed = [];
for (const o of objects) {
  try {
    if (!overwrite && (await dst.get(o.key))) {
      skipped++;
      continue;
    }
    const got = await src.get(o.key);
    if (!got) {
      missing++;
      console.warn(`! missing at source: ${o.key}`);
      continue;
    }
    if (dryRun) {
      console.log(`would copy ${o.key}`);
      copied++;
      continue;
    }
    const parts = [];
    for await (const c of got.stream) parts.push(Buffer.from(c));
    await dst.put(o.key, Buffer.concat(parts), o.type || got.contentType);
    copied++;
  } catch (e) {
    failed.push(o.key);
    console.error(`✗ ${o.key}: ${e.message}`);
  }
}
console.log(`\n${objects.length} objects · ${copied} ${dryRun ? 'to copy' : 'copied'} · ${skipped} already there · ${missing} missing at source · ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
