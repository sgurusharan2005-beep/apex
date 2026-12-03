#!/usr/bin/env node
/**
 * One-shot maintenance run for cloud schedulers:
 *   AWS EventBridge → ECS RunTask / Lambda,  GCP Cloud Scheduler → Cloud Run job,
 *   or plain cron, every 5 minutes:  cd /app && node scripts/run-jobs.js
 *
 * Same code and the same advisory lock as the in-process scheduler, so running
 * both (or several at once) is harmless. Exit code 0 = ran or skipped (lock held).
 */
import { loadConfig } from '../src/config/index.js';
import { createDb } from '../src/db/pool.js';
import { createLogger } from '../src/lib/logger.js';
import { runJobsOnce } from '../src/modules/jobs/runner.js';

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
const logger = createLogger(config.logLevel, { service: 'apex-jobs' });
const db = createDb(config.db, logger);
try {
  const out = await runJobsOnce(db, logger);
  logger.info(out ? 'jobs complete' : 'jobs skipped: another instance is running them', out || {});
  process.exitCode = 0;
} catch (err) {
  logger.error('jobs failed', { err });
  process.exitCode = 1;
} finally {
  await db.end();
}
