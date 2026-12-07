/**
 * Builds the Express app from already-created dependencies (dependency
 * injection), so tests can run it in-process with a memory SMS provider and a
 * throwaway database, and server.js owns process lifecycle only.
 */
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { createDb } from './db/pool.js';
import { createSchemaCache } from './db/schema-cache.js';
import { createLogger } from './lib/logger.js';
import { createTokenService } from './lib/tokens.js';
import { createSmsProvider } from './providers/sms.js';
import { createStorage } from './providers/storage.js';
import { createAuthService } from './modules/auth/service.js';
import { createDataService } from './modules/data/service.js';
import { createRealtimeHub } from './modules/realtime/hub.js';
import { authRoutes } from './modules/auth/routes.js';
import { dataRoutes } from './modules/data/routes.js';
import { storageRoutes } from './modules/storage/routes.js';
import { realtimeRoutes } from './modules/realtime/routes.js';
import { accountRoutes } from './modules/account/routes.js';
import { createPaymentGateway } from './providers/payments.js';
import { createPaymentService } from './modules/payments/service.js';
import { paymentRoutes } from './modules/payments/routes.js';
import { createPushService } from './modules/push/service.js';
import { pushRoutes } from './modules/push/routes.js';
import { requestId, accessLog, authenticate, limiter, notFoundHandler, errorHandler, wrap } from './middleware/index.js';

/** Wire every dependency from config. Returns the app plus handles for lifecycle/tests. */
export function createContainer(config, overrides = {}) {
  const logger = overrides.logger || createLogger(config.logLevel, { service: 'apex-api' });
  const db = overrides.db || createDb(config.db, logger);
  const schemaCache = createSchemaCache(db, config.api, logger);
  const tokens = createTokenService(config.jwt);
  const sms = overrides.sms || createSmsProvider(config.sms, logger);
  const storage = overrides.storage || createStorage(config.storage);
  const auth = createAuthService({ db, sms, tokens, config, logger });
  const data = createDataService({ db, schemaCache, config });
  const hub = createRealtimeHub({ config, logger });
  const gateway = overrides.gateway !== undefined ? overrides.gateway : createPaymentGateway(config.payments, { jwtSecret: config.jwt.secret });
  const payments = createPaymentService({ db, gateway, config, logger });
  const push = createPushService({ db, config, logger, transport: overrides.pushTransport });
  const deps = { config, logger, db, schemaCache, tokens, sms, storage, auth, data, hub, payments, push, gateway };
  return { ...deps, app: createApp(deps) };
}

function corsAllowList(origins, logger) {
  const allowed = new Set(origins);
  const refused = new Set();
  logger.info('CORS allowed origins', { origins });
  return (origin, cb) => {
    // No Origin header: same-origin, curl, server-to-server, payment webhooks
    if (!origin) return cb(null, true);
    const o = origin.toLowerCase();
    if (allowed.has(o)) return cb(null, true);
    if (!refused.has(o) && refused.size < 100) {
      refused.add(o);
      logger.warn('CORS refused origin; add it to CORS_ORIGINS if it is one of your apps', { origin: o, allowed: origins });
    }
    return cb(null, false);
  };
}

export function createApp({ config, logger, db, tokens, auth, data, storage, hub, schemaCache, payments, push }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use(requestId());
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } }, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(
    cors({
      // Production: explicit allow-list. Development with no list: reflect any origin.
      // A refused origin is logged once, so a typo in CORS_ORIGINS shows up in the logs.
      origin: config.corsOrigins.length ? corsAllowList(config.corsOrigins, logger) : !config.isProd,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Authorization', 'Content-Type', 'X-Upsert', 'X-Request-Id', 'X-Client-Info'],
      exposedHeaders: ['X-Request-Id'],
      maxAge: 600
    })
  );

  // ---------------------------------------------------------------- health (no auth, no rate limit)
  app.get('/health/live', (req, res) => res.json({ status: 'ok' }));
  app.get('/health/ready', wrap(async (req, res) => {
    const checks = {};
    try {
      await db.query('SELECT 1');
      checks.database = 'ok';
    } catch (e) {
      checks.database = 'down';
    }
    checks.realtime = hub.status().connected ? 'ok' : 'degraded';
    const ok = checks.database === 'ok';
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'unavailable', checks });
  }));

  // ---------------------------------------------------------------- API v1
  const v1 = express.Router();
  v1.use(authenticate(tokens));
  v1.use(accessLog(logger));
  v1.use(limiter({ windowSeconds: config.limits.windowSeconds, max: config.limits.max }));
  // Raw upload body is parsed by the storage route itself
  v1.use('/storage', storageRoutes({ db, storage, config, tokens }));
  v1.use('/realtime', realtimeRoutes({ hub, config }));
  // Webhooks need the raw body: mounted before the JSON parser (parses JSON itself for other routes)
  v1.use('/payments', paymentRoutes({ payments }));
  v1.use(express.json({ limit: '1mb' }));
  v1.use('/push', pushRoutes({ db, push }));
  v1.use('/auth', authRoutes({ auth, db, config }));
  v1.use('/account', accountRoutes({ db, storage, logger }));
  v1.use('/', dataRoutes({ data }));

  app.use('/v1', v1);
  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  app.locals.schemaCache = schemaCache;
  return app;
}
