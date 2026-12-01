/**
 * Realtime hub: Postgres LISTEN → Server-Sent Events.
 *
 * Migration 010 makes every relevant row change publish on `apex_realtime`
 * with an audience list ("aud"). This hub keeps ONE dedicated connection that
 * LISTENs, and forwards each event only to SSE connections whose user is in
 * the audience (or to everyone for ["*"]).
 *
 * Horizontal scaling: each API instance runs its own hub and serves its own
 * clients; Postgres delivers every NOTIFY to every listener, so no Redis or
 * extra service is needed on AWS (ECS/EKS) or GCP (Cloud Run/GKE).
 *
 * Note: LISTEN needs a session connection. If DATABASE_URL is a transaction
 * pooler (Supabase :6543, PgBouncer, RDS Proxy pinned), set
 * DATABASE_LISTEN_URL to the direct/session endpoint.
 */
import pg from 'pg';
import { clientOptions } from '../../db/pool.js';

const CHANNEL = 'apex_realtime';

export function createRealtimeHub({ config, logger }) {
  const byUser = new Map(); // userId -> Set<conn>
  const all = new Set(); // every conn (anon + users)
  let client = null;
  let stopped = false;
  let connected = false;
  let retry = 0;
  let retryTimer = null;

  function deliver(raw) {
    let evt;
    try {
      evt = JSON.parse(raw);
    } catch (e) {
      return;
    }
    const aud = Array.isArray(evt.aud) ? evt.aud : [];
    const message = JSON.stringify({
      schema: 'public',
      table: evt.table,
      eventType: evt.type,
      new: evt.new || {},
      old: evt.old || {},
      truncated: Boolean(evt.truncated),
      commit_timestamp: evt.ts
    });
    const targets = aud.includes('*') ? all : new Set(aud.flatMap((id) => [...(byUser.get(id) || [])]));
    for (const conn of targets) conn.send('change', message);
  }

  async function connect() {
    if (stopped) return;
    const c = new pg.Client(clientOptions(config.db, config.db.listenUrl));
    c.on('notification', (n) => n.channel === CHANNEL && deliver(n.payload));
    c.on('error', (err) => {
      logger.warn('realtime listener error', { err });
      scheduleReconnect(c);
    });
    c.on('end', () => scheduleReconnect(c));
    try {
      await c.connect();
      await c.query(`LISTEN ${CHANNEL}`);
      client = c;
      connected = true;
      retry = 0;
      logger.info('realtime listener connected');
      // Clients may have missed events while we were down: tell them to re-fetch.
      for (const conn of all) conn.send('resync', '{}');
    } catch (err) {
      logger.warn('realtime listener connect failed', { err });
      scheduleReconnect(c);
    }
  }

  function scheduleReconnect(c) {
    if (c !== client && client) return; // stale client
    connected = false;
    client = null;
    c.removeAllListeners();
    c.end().catch(() => {});
    if (stopped || retryTimer) return;
    const delay = Math.min(30_000, 500 * 2 ** retry++);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
  }

  /** Register an SSE response. Returns an unregister function. */
  function attach({ userId, res }) {
    if (userId && (byUser.get(userId)?.size || 0) >= config.limits.realtimePerUser) return null;
    const conn = {
      userId,
      send(event, data) {
        res.write(`event: ${event}\ndata: ${data}\n\n`);
      }
    };
    all.add(conn);
    if (userId) {
      if (!byUser.has(userId)) byUser.set(userId, new Set());
      byUser.get(userId).add(conn);
    }
    return () => {
      all.delete(conn);
      const set = userId && byUser.get(userId);
      if (set) {
        set.delete(conn);
        if (!set.size) byUser.delete(userId);
      }
    };
  }

  return {
    start: connect,
    attach,
    status: () => ({ connected, connections: all.size }),
    async stop() {
      stopped = true;
      clearTimeout(retryTimer);
      if (client) await client.end().catch(() => {});
    }
  };
}
