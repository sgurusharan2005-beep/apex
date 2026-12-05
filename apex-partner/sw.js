// APEX Partner Portal Service Worker (scoped to ./ within Partner Portal)
// Caches partner shell + shared design system/modules, excluding demo-only modules.
const CACHE_NAME = 'apex-partner-shell-v3';

const APP_SHELL = [
  './',
  './index.html',
  './offline.html',
  './manifest.json',
  './css/partner.css',
  './js/app.js',
  './js/partner-auth.js',
  './js/services/partner-venues.js',
  './js/services/partner-bookings.js',
  './js/services/partner-notifications.js',
  './js/views/landing.js',
  './js/views/register-wizard.js',
  './js/views/status-banner.js',
  './js/views/today.js',
  './js/views/bookings.js',
  './js/views/schedule.js',
  './js/views/venue.js',
  './js/views/account.js',
  '../apex-pwa/css/styles.css',
  '../apex-pwa/fonts/space-grotesk-400.woff2',
  '../apex-pwa/fonts/space-grotesk-600.woff2',
  '../apex-pwa/fonts/space-grotesk-700.woff2',
  '../apex-pwa/assets/logo.png',
  '../apex-pwa/icons/favicon-32.png',
  '../apex-pwa/icons/icon-192.png',
  '../apex-pwa/js/env.js',
  '../apex-pwa/js/config.js',
  '../apex-pwa/js/db.js',
  '../apex-pwa/js/auth.js',
  '../apex-pwa/js/auth/adapter.js',
  '../apex-pwa/js/auth/backend-adapter.js',
  '../apex-pwa/js/api/apex-client.js',
  '../apex-pwa/js/auth/login-sheet.js',
  '../apex-pwa/js/icons.js',
  '../apex-pwa/js/sports.js',
  '../apex-pwa/js/components.js',
  '../apex-pwa/js/services/notifications.js',
  '../apex-pwa/js/services/web-push.js',
  '../apex-pwa/js/services/turfs.js',
  '../apex-pwa/js/views/notifications-panel.js',
  '../apex-pwa/js/views/turf-booking.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let payload = {};
    try {
      payload = event.data?.json() || {};
    } catch {
      payload = { body: event.data?.text() || '' };
    }

    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (windows.some((client) =>
      client.url.startsWith(self.registration.scope) && client.visibilityState === 'visible'
    )) return;

    const icon = new URL('../apex-pwa/icons/icon-192.png', self.registration.scope).href;
    await self.registration.showNotification(String(payload.title || 'APEX Partner').slice(0, 120), {
      body: String(payload.body || '').slice(0, 300),
      icon,
      badge: icon,
      tag: payload.id ? `apex-${payload.id}` : undefined,
      data: { url: payload.url || './' }
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const scope = new URL(self.registration.scope);
    let target = new URL(event.notification.data?.url || './', scope);
    if (target.origin !== scope.origin || !target.pathname.startsWith(scope.pathname)) target = new URL('./', scope);

    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const client = windows.find((item) => item.url.startsWith(scope.href));
    if (client && typeof client.navigate === 'function') {
      try {
        await client.navigate(target.href);
      } catch {
        // Opening a fresh window is the fallback for browsers without navigate support.
      }
      return client.focus();
    }
    return self.clients.openWindow(target.href);
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match('./index.html').then((m) => m || caches.match('./offline.html')))
    );
    return;
  }

  if (url.origin === location.origin) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (!res || res.status !== 200 || res.type !== 'basic') return res;
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          return res;
        })
        .catch(() =>
          caches.match(req).then((cached) => {
            if (cached) return cached;
            if (req.headers.get('accept')?.includes('text/html')) return caches.match('./offline.html');
          })
        )
    );
  }
});
