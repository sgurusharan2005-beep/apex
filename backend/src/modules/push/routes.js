import express from 'express';
import { ApiError, badRequest } from '../../lib/errors.js';
import { requireUser, wrap, limiter } from '../../middleware/index.js';

const PUSH_HOSTS = new Set(['fcm.googleapis.com', 'web.push.apple.com']);

function isAllowedEndpoint(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      (!url.port || url.port === '443') &&
      (PUSH_HOSTS.has(url.hostname.toLowerCase()) ||
        url.hostname.toLowerCase().endsWith('.push.services.mozilla.com') ||
        url.hostname.toLowerCase().endsWith('.notify.windows.com'));
  } catch {
    return false;
  }
}

function validateSubscription(body) {
  const { app, endpoint, p256dh, auth } = body || {};
  if (!['player', 'partner'].includes(app)) throw badRequest('app must be player or partner');
  if (typeof endpoint !== 'string' || endpoint.length > 4096 || !isAllowedEndpoint(endpoint)) {
    throw badRequest('Invalid push service endpoint');
  }
  if (typeof p256dh !== 'string' || !/^[A-Za-z0-9_-]{80,120}$/.test(p256dh)) {
    throw badRequest('Invalid push encryption key');
  }
  if (typeof auth !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(auth)) {
    throw badRequest('Invalid push authentication key');
  }
  return { app, endpoint, p256dh, auth };
}

export function pushRoutes({ db, push }) {
  const r = express.Router();

  r.get('/public-key', (req, res) => {
    res.json({ enabled: push.enabled, publicKey: push.enabled ? push.publicKey : null });
  });

  r.post(
    '/subscriptions',
    requireUser,
    limiter({ windowSeconds: 60, max: 20, keyPrefix: 'push-sub:' }),
    wrap(async (req, res) => {
      if (!push.enabled) throw new ApiError(503, 'Background notifications are not configured', 'PUSH_DISABLED');
      const { app, endpoint, p256dh, auth } = validateSubscription(req.body);
      const saved = await db.query(
        `INSERT INTO public.push_subscriptions (user_id, app, endpoint, p256dh, auth, user_agent)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (endpoint) DO UPDATE
           SET user_id = EXCLUDED.user_id,
               app = EXCLUDED.app,
               p256dh = EXCLUDED.p256dh,
               auth = EXCLUDED.auth,
               user_agent = EXCLUDED.user_agent,
               updated_at = NOW()
           WHERE public.push_subscriptions.user_id = EXCLUDED.user_id
         RETURNING id`,
        [req.claims.sub, app, endpoint, p256dh, auth, String(req.get('user-agent') || '').slice(0, 256)]
      );
      if (!saved.rows.length) {
        throw new ApiError(409, 'This browser subscription belongs to another account', 'PUSH_SUBSCRIPTION_IN_USE');
      }
      res.status(200).json({ success: true });
    })
  );

  r.delete(
    '/subscriptions',
    requireUser,
    limiter({ windowSeconds: 60, max: 30, keyPrefix: 'push-sub:' }),
    wrap(async (req, res) => {
      const endpoint = req.body?.endpoint;
      if (typeof endpoint !== 'string' || endpoint.length > 4096 || !isAllowedEndpoint(endpoint)) {
        throw badRequest('Invalid push service endpoint');
      }
      await db.query(
        'DELETE FROM public.push_subscriptions WHERE user_id = $1 AND endpoint = $2',
        [req.claims.sub, endpoint]
      );
      res.status(204).end();
    })
  );

  return r;
}
