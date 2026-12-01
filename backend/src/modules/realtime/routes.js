/**
 * GET /v1/realtime   Server-Sent Events stream of row changes for the caller.
 *
 * Auth: optional Bearer token (anonymous callers receive public events only).
 * The stream closes when the access token expires; the client reconnects with
 * its refreshed token. Events:
 *   ready   {}                                    connected
 *   change  { table, eventType, new, old, ... }   same shape as Supabase payloads
 *   resync  {}                                    events may have been missed: re-fetch
 */
import express from 'express';
import { tooMany } from '../../lib/errors.js';

export function realtimeRoutes({ hub, config }) {
  const r = express.Router();

  r.get('/', (req, res, next) => {
    const userId = req.claims?.sub || null;
    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no' // nginx / some load balancers: don't buffer
    });
    const detach = hub.attach({ userId, res });
    if (!detach) {
      res.removeHeader('Content-Type');
      return next(tooMany('Too many realtime connections for this account', 'REALTIME_LIMIT'));
    }
    res.flushHeaders();
    res.write(`retry: 3000\nevent: ready\ndata: {}\n\n`);

    const heartbeat = setInterval(() => res.write(': ping\n\n'), config.limits.heartbeatSeconds * 1000);
    const expMs = req.claims?.exp ? req.claims.exp * 1000 - Date.now() : null;
    const expiry = expMs ? setTimeout(() => res.end(), Math.max(0, expMs)) : null;

    const close = () => {
      clearInterval(heartbeat);
      clearTimeout(expiry);
      detach();
    };
    req.on('close', close);
    res.on('error', close);
  });

  return r;
}
