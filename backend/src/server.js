/**
 * Process entry point: load config, start HTTP + realtime, shut down cleanly.
 *
 * Graceful shutdown matters on every container platform (ECS, EKS, Cloud Run,
 * GKE): on SIGTERM we stop accepting connections, end SSE streams so clients
 * reconnect to another instance, wait for in-flight requests, then close the
 * database pool.
 */
import { loadConfig } from './config/index.js';
import { createContainer } from './app.js';
import { startJobs } from './modules/jobs/runner.js';

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

const c = createContainer(config);
const { app, logger, hub, db, schemaCache, push } = c;

const server = app.listen(config.port, config.host, async () => {
  logger.info('apex-api listening', { port: config.port, env: config.env, sms: c.sms.name, storage: c.storage.name });
  try {
    await schemaCache.load();
  } catch (err) {
    logger.error('could not read database schema (did you run `npm run migrate`?)', { err });
  }
  hub.start();
  if (config.sms.provider === 'onscreen') {
    logger.warn('SMS_PROVIDER=onscreen: sign-in codes are shown in the app, not sent by SMS, so anyone can sign in as any number. Set up twilio/msg91/sns before launch.');
  }
  if (push.enabled) {
    push.start();
    logger.info('web push delivery enabled');
  } else {
    logger.warn('web push disabled; configure WEB_PUSH_PUBLIC_KEY, WEB_PUSH_PRIVATE_KEY and WEB_PUSH_SUBJECT');
  }
  try {
    await c.payments.syncPlatformSettings();
    logger.info('payments', c.payments.publicConfig());
  } catch (err) {
    logger.error('could not sync payment settings to the database (run migrations?)', { err });
  }
  jobs = startJobs({ db, logger, config });
});
let jobs = { stop: async () => {} };
server.keepAliveTimeout = 65_000; // longer than typical load balancer idle timeouts (ALB 60s)
server.headersTimeout = 66_000;

const sockets = new Set();
server.on('connection', (s) => {
  sockets.add(s);
  s.on('close', () => sockets.delete(s));
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('shutting down', { signal });
  server.close();
  await hub.stop();
  await push.stop();
  await jobs.stop();
  // SSE streams never finish on their own: end idle keep-alive + stream sockets after a grace period
  setTimeout(() => sockets.forEach((s) => s.destroy()), 8_000).unref();
  const deadline = setTimeout(() => process.exit(1), 15_000);
  deadline.unref();
  await new Promise((resolve) => (sockets.size ? server.on('close', resolve) : resolve()));
  await db.end().catch(() => {});
  logger.info('shutdown complete');
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (err) => logger.error('unhandled rejection', { err }));
