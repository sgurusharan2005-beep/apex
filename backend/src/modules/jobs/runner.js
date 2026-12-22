/**
 * Scheduled maintenance, safe with any number of API instances.
 *
 * Every JOBS_INTERVAL_SECONDS each instance tries pg_try_advisory_lock; only
 * the one that gets it runs public.apex_run_maintenance() (and the payment
 * hold expiry, when payments exist). Nothing to deploy separately on a VM or
 * container platform. On scale-to-zero platforms (Cloud Run without min
 * instances, Lambda) disable it with JOBS_ENABLED=false and call
 * `npm run jobs` from Cloud Scheduler / EventBridge instead: same code path.
 */

const LOCK_KEY = 74_657_202; // constant, distinct from the migration lock

/** Run all jobs once. Returns the summary, or null if another instance holds the lock. */
export async function runJobsOnce(db, logger) {
  const client = await db.pool.connect();
  try {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY]);
    if (!rows[0].ok) return null;
    try {
      const out = {};
      out.maintenance = (await client.query('SELECT public.apex_run_maintenance() AS r')).rows[0].r;
      const hasPayments = (await client.query("SELECT to_regprocedure('public.apex_expire_payment_holds()') IS NOT NULL AS ok")).rows[0].ok;
      if (hasPayments) out.payments = (await client.query('SELECT public.apex_expire_payment_holds() AS r')).rows[0].r;
      // Migration 032: confirm unanswered results after 48 h, close matches nobody finished
      const hasMatchClose = (await client.query("SELECT to_regprocedure('public.apex_close_stale_matches(interval, integer)') IS NOT NULL AS ok")).rows[0].ok;
      if (hasMatchClose) out.matches = (await client.query('SELECT public.apex_close_stale_matches() AS r')).rows[0].r;
      const touched = Object.values(out).some((r) => r && Object.entries(r).some(([k, v]) => k !== 'ran_at' && Number(v) > 0));
      (touched ? logger.info : logger.debug)('jobs ran', out);
      return out;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    }
  } finally {
    client.release();
  }
}

/** Start the in-process scheduler. Returns { stop }. */
export function startJobs({ db, logger, config }) {
  if (!config.jobs.enabled) {
    logger.info('jobs disabled (JOBS_ENABLED=false): run `npm run jobs` from a scheduler');
    return { stop: async () => {} };
  }
  let running = null;
  const tick = () => {
    if (running) return;
    running = runJobsOnce(db, logger)
      .catch((err) => logger.error('jobs failed', { err }))
      .finally(() => {
        running = null;
      });
  };
  // First run shortly after boot (so a fresh deploy cleans up), then on the interval
  const first = setTimeout(tick, Math.min(15_000, config.jobs.intervalSeconds * 1000));
  const timer = setInterval(tick, config.jobs.intervalSeconds * 1000);
  first.unref();
  timer.unref();
  return {
    async stop() {
      clearTimeout(first);
      clearInterval(timer);
      await running;
    }
  };
}
