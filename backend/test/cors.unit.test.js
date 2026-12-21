/**
 * CORS_ORIGINS is pasted by hand into hosting dashboards. Trailing slashes,
 * quotes and capitals must still match what browsers send; a value with a path
 * must stop the API at startup instead of silently blocking every request.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, normalizeOrigin } from '../src/config/index.js';
import { createContainer } from '../src/app.js';
import { createLogger } from '../src/lib/logger.js';

const base = { NODE_ENV: 'development', DATABASE_URL: 'postgres://u:p@127.0.0.1:1/x', JWT_SECRET: 'cors-test-secret-cors-test-secret-123456', LOG_LEVEL: 'error' };

test('normalizeOrigin: what people paste → what browsers send', () => {
  assert.equal(normalizeOrigin('https://apex-apex-admin.vercel.app/'), 'https://apex-apex-admin.vercel.app');
  assert.equal(normalizeOrigin(' "https://Apex-Apex-PWA.vercel.app" '), 'https://apex-apex-pwa.vercel.app');
  assert.equal(normalizeOrigin('http://localhost:8080'), 'http://localhost:8080');
  assert.equal(normalizeOrigin('https://apex.app/admin'), null, 'a path is not an origin');
  assert.equal(normalizeOrigin('apex.vercel.app'), null, 'scheme required');
});

test('config: CORS_ORIGINS with trailing slashes still allows the sites', () => {
  const c = loadConfig({ ...base, CORS_ORIGINS: 'https://apex-apex-pwa.vercel.app/, https://apex-apex-partner-ten.vercel.app/,https://apex-apex-admin.vercel.app/' });
  assert.deepEqual(c.corsOrigins, ['https://apex-apex-pwa.vercel.app', 'https://apex-apex-partner-ten.vercel.app', 'https://apex-apex-admin.vercel.app']);
  assert.throws(() => loadConfig({ ...base, CORS_ORIGINS: 'https://apex.app/admin' }), /CORS_ORIGINS/);
});

test('API: allowed origins get Access-Control-Allow-Origin, others do not', async () => {
  const config = loadConfig({ ...base, CORS_ORIGINS: 'https://apex-apex-admin.vercel.app/' });
  const c = createContainer(config, { logger: createLogger('error') });
  const server = c.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${server.address().port}/health/live`;
  try {
    const preflight = (origin) => fetch(url, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' } });
    assert.equal((await preflight('https://apex-apex-admin.vercel.app')).headers.get('access-control-allow-origin'), 'https://apex-apex-admin.vercel.app');
    assert.equal((await preflight('https://evil.example')).headers.get('access-control-allow-origin'), null);
  } finally {
    server.close();
    await c.db.end();
  }
});
