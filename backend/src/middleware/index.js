/**
 * Cross-cutting HTTP middleware.
 */
import crypto from 'node:crypto';
import rateLimit from 'express-rate-limit';
import { toHttpError, unauthorized, tooMany } from '../lib/errors.js';

/** Express 4 does not catch rejected promises: wrap async handlers */
export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function requestId() {
  return (req, res, next) => {
    const incoming = req.get('x-request-id');
    req.id = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
    res.set('X-Request-Id', req.id);
    next();
  };
}

export function accessLog(logger) {
  return (req, res, next) => {
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      if (req.path.startsWith('/health')) return;
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      const lvl = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
      logger[lvl]('request', {
        id: req.id,
        method: req.method,
        path: req.baseUrl + req.path,
        status: res.statusCode,
        ms: Math.round(ms),
        user: req.claims?.sub || undefined
      });
    });
    next();
  };
}

/**
 * Reads `Authorization: Bearer <jwt>`. Sets req.claims to the verified claims,
 * or { role: 'anon' } when there is no token. A present-but-invalid token is a
 * 401 so the client knows to refresh, rather than silently acting as anon.
 */
export function authenticate(tokens) {
  return wrap(async (req, res, next) => {
    const header = req.get('authorization') || '';
    const m = /^Bearer\s+(.+)$/i.exec(header);
    req.claims = m ? await tokens.verify(m[1].trim()) : { role: 'anon' };
    next();
  });
}

export const requireUser = (req, res, next) => (req.claims?.sub ? next() : next(unauthorized()));

export function limiter({ windowSeconds, max, keyPrefix = '' }) {
  return rateLimit({
    windowMs: windowSeconds * 1000,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => keyPrefix + (req.claims?.sub || req.ip),
    handler: (req, res, next) => next(tooMany())
  });
}

export function notFoundHandler() {
  return (req, res) => res.status(404).json({ error: { message: 'Not found', code: 'NOT_FOUND' } });
}

export function errorHandler(logger) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    const { status, body } = toHttpError(err);
    if (status >= 500) logger.error('request failed', { id: req.id, path: req.originalUrl, err });
    if (res.headersSent) return res.end();
    res.status(status).json(body);
  };
}
