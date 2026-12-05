import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { generateVAPIDKeys } from 'web-push';
import { loadConfig } from '../src/config/index.js';
import { createPushService } from '../src/modules/push/service.js';

const config = {
  webPush: {
    enabled: true,
    publicKey: 'P'.repeat(87),
    privateKey: 'S'.repeat(43),
    subject: 'mailto:tests@example.com'
  }
};

test('VAPID configuration is optional but must be complete when enabled', () => {
  const base = {
    DATABASE_URL: 'postgres://apex:apex@localhost:5432/apex',
    JWT_SECRET: 'test-secret-test-secret-test-secret-1234'
  };
  assert.equal(loadConfig(base).webPush.enabled, false);

  const keys = generateVAPIDKeys();
  const configured = loadConfig({
    ...base,
    WEB_PUSH_PUBLIC_KEY: keys.publicKey,
    WEB_PUSH_PRIVATE_KEY: keys.privateKey,
    WEB_PUSH_SUBJECT: 'mailto:tests@example.com'
  });
  assert.equal(configured.webPush.enabled, true);
  assert.throws(() => loadConfig({ ...base, WEB_PUSH_PUBLIC_KEY: keys.publicKey }), /must be configured together/);
});

function createHarness(sendNotification) {
  const calls = [];
  const db = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes('WITH candidates')) return { rows: [{ id: 8, attempts: 1 }] };
      if (sql.includes('SELECT s.id AS subscription_id')) {
        return {
          rows: [{
            subscription_id: 'subscription-1',
            endpoint: 'https://fcm.googleapis.com/fcm/send/test',
            p256dh: 'public-key',
            auth: 'auth-key',
            app: 'player',
            notification_id: 'notification-1',
            type: 'new_request',
            title: 'New match request',
            body: 'A player wants to play.',
            data: {}
          }]
        };
      }
      return { rows: [] };
    }
  };
  const logger = { info() {}, warn() {}, error() {} };
  const transport = {
    setVapidDetails(subject, publicKey, privateKey) {
      calls.push({ subject, publicKey, privateKey });
    },
    sendNotification
  };
  return { service: createPushService({ db, config, logger, transport }), calls };
}

test('Web Push worker sends a queued notification and marks it sent', async () => {
  let sent;
  const { service, calls } = createHarness(async (...args) => { sent = args; });
  assert.equal(await service.processBatch(), 1);
  assert.equal(sent[0].endpoint, 'https://fcm.googleapis.com/fcm/send/test');
  assert.equal(JSON.parse(sent[1]).url, '#/matches?tab=requests');
  assert.ok(calls.some((call) => call.sql?.includes('SET sent_at = NOW()')));
});

test('Web Push worker removes expired subscriptions', async () => {
  const { service, calls } = createHarness(async () => { throw { statusCode: 410 }; });
  await service.processBatch();
  assert.ok(calls.some((call) => call.sql?.startsWith('DELETE FROM public.push_subscriptions')));
});

test('Web Push worker schedules transient delivery failures for retry', async () => {
  const { service, calls } = createHarness(async () => { throw { statusCode: 503 }; });
  await service.processBatch();
  const retry = calls.find((call) => call.sql?.includes('next_attempt_at = NOW()'));
  assert.ok(retry);
  assert.equal(retry.params[2], 'HTTP_503');
});

test('Web Push worker stays inactive without VAPID configuration', async () => {
  const { service } = createHarness(async () => assert.fail('transport must not run'));
  const disabled = createPushService({
    db: { query: async () => assert.fail('database must not be queried') },
    config: { webPush: { enabled: false } },
    logger: { info() {}, warn() {}, error() {} }
  });
  assert.equal(disabled.enabled, false);
  assert.equal(await disabled.processBatch(), 0);
  assert.equal(service.enabled, true);
});

test('Web Push worker polls while running and stops cleanly', async () => {
  let polls = 0;
  const service = createPushService({
    db: {
      async query(sql) {
        if (sql.includes('WITH candidates')) polls += 1;
        return { rows: [] };
      }
    },
    config,
    logger: { info() {}, warn() {}, error() {} },
    transport: { setVapidDetails() {}, async sendNotification() {} }
  });
  service.start();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await service.stop();
  assert.ok(polls > 0);
});

function loadServiceWorker(relativePath, scope, { clients = [] } = {}) {
  const handlers = new Map();
  const shown = [];
  const opened = [];
  const self = {
    registration: {
      scope,
      showNotification: async (title, options) => { shown.push({ title, options }); }
    },
    clients: {
      matchAll: async () => clients,
      openWindow: async (url) => { opened.push(url); }
    },
    addEventListener: (name, handler) => handlers.set(name, handler)
  };
  const source = fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  vm.runInNewContext(source, { self, URL, location: new URL(scope), console });
  return { handlers, shown, opened };
}

for (const [label, workerPath, scope] of [
  ['Player', '../../apex-pwa/sw.js', 'https://apex.test/'],
  ['Partner', '../../apex-partner/sw.js', 'https://apex.test/apex-partner/']
]) {
  test(`${label} service worker displays closed-app pushes and opens an in-scope route`, async () => {
    const { handlers, shown, opened } = loadServiceWorker(workerPath, scope);
    let pushDone;
    handlers.get('push')({
      data: { json: () => ({ id: 'notice-1', title: 'APEX alert', body: 'A new update', url: '#/today' }) },
      waitUntil: (promise) => { pushDone = promise; }
    });
    await pushDone;
    assert.equal(shown[0].title, 'APEX alert');

    let clickDone;
    handlers.get('notificationclick')({
      notification: { data: { url: '#/today' }, close() {} },
      waitUntil: (promise) => { clickDone = promise; }
    });
    await clickDone;
    assert.equal(opened[0], new URL('#/today', scope).href);
  });

  test(`${label} service worker does not show a system alert for a visible app window`, async () => {
    const { handlers, shown } = loadServiceWorker(workerPath, scope, {
      clients: [{ url: `${scope}index.html`, visibilityState: 'visible' }]
    });
    let pushDone;
    handlers.get('push')({
      data: { json: () => ({ title: 'APEX alert' }) },
      waitUntil: (promise) => { pushDone = promise; }
    });
    await pushDone;
    assert.equal(shown.length, 0);
  });
}
