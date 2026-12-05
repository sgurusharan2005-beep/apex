import * as webPush from 'web-push';

const BATCH_SIZE = 20;
const MAX_ATTEMPTS = 8;
const LOCK_SECONDS = 120;
const POLL_MS = 3000;
const OUTBOX_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const OUTBOX_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

function routeFor(app, notification) {
  const data = notification.data && typeof notification.data === 'object' ? notification.data : {};
  if (app === 'partner') {
    return String(notification.type || '').startsWith('booking_') ? '#/bookings' : '#/today';
  }
  if (notification.type === 'account_notice' || String(notification.type || '').startsWith('booking_')) return '#/profile';
  if (typeof data.match_id === 'string' && /^[0-9a-f-]{36}$/i.test(data.match_id)) return `#/chat/${data.match_id}`;
  if (notification.type === 'new_request' || notification.type === 'request_declined') return '#/matches?tab=requests';
  return '#/matches';
}

function errorCode(error) {
  const status = Number(error?.statusCode);
  if (Number.isInteger(status) && status > 0) return `HTTP_${status}`;
  return 'NETWORK_ERROR';
}

function isRetryable(error) {
  const status = Number(error?.statusCode);
  return !status || status === 429 || status >= 500;
}

export function createPushService({ db, config, logger, transport = webPush }) {
  const settings = config.webPush;
  const enabled = Boolean(settings?.enabled && settings.publicKey && settings.privateKey);
  if (enabled) transport.setVapidDetails(settings.subject, settings.publicKey, settings.privateKey);

  let timer = null;
  let inFlight = null;
  let stopped = true;
  let lastCleanupAt = 0;

  async function processDelivery(delivery) {
    const result = await db.query(
      `SELECT s.id AS subscription_id, s.endpoint, s.p256dh, s.auth, s.app,
              n.id AS notification_id, n.type, n.title, n.body, n.data
         FROM public.push_outbox o
         JOIN public.push_subscriptions s ON s.id = o.subscription_id
         JOIN public.notifications n ON n.id = o.notification_id
        WHERE o.id = $1`,
      [delivery.id]
    );
    const row = result.rows[0];
    if (!row) {
      await db.query(
        'UPDATE public.push_outbox SET sent_at = NOW(), locked_until = NULL WHERE id = $1',
        [delivery.id]
      );
      return;
    }

    const payload = JSON.stringify({
      id: row.notification_id,
      title: String(row.title || 'APEX').slice(0, 120),
      body: String(row.body || '').slice(0, 300),
      url: routeFor(row.app, row),
      app: row.app
    });

    try {
      await transport.sendNotification(
        { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
        payload,
        { TTL: 3600, urgency: 'normal' }
      );
      await db.query(
        'UPDATE public.push_outbox SET sent_at = NOW(), locked_until = NULL, last_error = NULL WHERE id = $1',
        [delivery.id]
      );
    } catch (error) {
      const status = Number(error?.statusCode);
      if (status === 404 || status === 410) {
        await db.query('DELETE FROM public.push_subscriptions WHERE id = $1', [row.subscription_id]);
        logger.info('removed expired web push subscription', { subscriptionId: row.subscription_id, status });
        return;
      }

      const code = errorCode(error);
      if (isRetryable(error) && delivery.attempts < MAX_ATTEMPTS) {
        const delaySeconds = Math.min(3600, 15 * (2 ** Math.min(delivery.attempts - 1, 8)));
        await db.query(
          `UPDATE public.push_outbox
              SET locked_until = NULL,
                  next_attempt_at = NOW() + ($2 * INTERVAL '1 second'),
                  last_error = $3
            WHERE id = $1`,
          [delivery.id, delaySeconds, code]
        );
        logger.warn('web push delivery will retry', { subscriptionId: row.subscription_id, code });
        return;
      }

      await db.query(
        `UPDATE public.push_outbox
            SET failed_at = NOW(), locked_until = NULL, last_error = $2
          WHERE id = $1`,
        [delivery.id, code]
      );
      logger.error('web push delivery exhausted retries', { subscriptionId: row.subscription_id, code });
    }
  }

  async function processBatch() {
    if (!enabled) return 0;
    if (Date.now() - lastCleanupAt >= OUTBOX_CLEANUP_INTERVAL_MS) {
      await db.query(
        `DELETE FROM public.push_outbox
          WHERE created_at < NOW() - INTERVAL '30 days'
            AND (sent_at IS NOT NULL OR failed_at IS NOT NULL)`
      );
      lastCleanupAt = Date.now();
    }
    const claimed = await db.query(
      `WITH candidates AS (
         SELECT id
           FROM public.push_outbox
          WHERE sent_at IS NULL
            AND failed_at IS NULL
            AND next_attempt_at <= NOW()
            AND (locked_until IS NULL OR locked_until < NOW())
          ORDER BY created_at, id
          LIMIT $1
          FOR UPDATE SKIP LOCKED
       )
       UPDATE public.push_outbox AS o
          SET locked_until = NOW() + ($2 * INTERVAL '1 second'),
              attempts = o.attempts + 1
         FROM candidates
        WHERE o.id = candidates.id
       RETURNING o.id, o.attempts`,
      [BATCH_SIZE, LOCK_SECONDS]
    );
    await Promise.all(claimed.rows.map(processDelivery));
    return claimed.rows.length;
  }

  function schedule(delay = POLL_MS) {
    if (stopped) return;
    timer = setTimeout(() => {
      inFlight = processBatch()
        .catch((error) => logger.error('web push outbox batch failed', { code: error?.code || 'PUSH_WORKER_ERROR' }))
        .finally(() => {
          inFlight = null;
          schedule();
        });
    }, delay);
  }

  function start() {
    if (!enabled || !stopped) return;
    stopped = false;
    schedule(0);
  }

  async function stop() {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
    if (inFlight) await inFlight;
  }

  return {
    enabled,
    publicKey: settings?.publicKey || '',
    processBatch,
    start,
    stop
  };
}
