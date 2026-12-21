import { loadConfig } from '../src/config/index.js';
import { createDb } from '../src/db/pool.js';
import { createLogger } from '../src/lib/logger.js';
import { createPushService } from '../src/modules/push/service.js';

let config;
try {
  config = loadConfig();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

if (!config.webPush.enabled) {
  console.error('Configure WEB_PUSH_PUBLIC_KEY, WEB_PUSH_PRIVATE_KEY and WEB_PUSH_SUBJECT before starting the push worker.');
  process.exit(1);
}

const logger = createLogger(config.logLevel, { service: 'apex-push-worker' });
const db = createDb(config.db, logger);
const push = createPushService({ db, config, logger });
push.start();
logger.info('web push worker started');

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  logger.info('web push worker stopping', { signal });
  try {
    await push.stop();
  } catch (error) {
    logger.error('web push worker did not drain cleanly', { code: error?.code || 'PUSH_SHUTDOWN_ERROR' });
  }
  try {
    await db.end();
  } catch (error) {
    logger.error('web push worker database shutdown failed', { code: error?.code || 'DATABASE_SHUTDOWN_ERROR' });
  }
  logger.info('web push worker stopped');
}

process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('SIGINT', () => { void shutdown('SIGINT'); });
