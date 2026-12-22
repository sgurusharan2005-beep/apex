// APEX Service Worker
// Cache-first for offline app shell, network-first for dynamic requests with fallback to offline.html
const CACHE_NAME = 'apex-shell-v29';
// Every module the app imports at boot must be listed, otherwise an offline
// cold start fails. Demo-only modules (auth/demo-adapter.js, demo-seed.js) are
// NOT listed because they are stripped from production builds; they are cached
// at runtime by the network-first handler below.
const APP_SHELL = [
  './',
  './index.html',
  './offline.html',
  './manifest.json',
  './manifest.webmanifest',
  './css/styles.css',
  './fonts/space-grotesk-400.woff2',
  './fonts/space-grotesk-600.woff2',
  './fonts/space-grotesk-700.woff2',
  './assets/logo.png',
  './assets/sports/badminton.gif',
  './assets/sports/tennis.gif',
  './assets/sports/pickleball.gif',
  './assets/sports/bowling.gif',
  './assets/sports/tabletennis.gif',
  './assets/sports/snooker.gif',
  './icons/favicon-32.png',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './js/env.js',
  './js/api/apex-client.js',
  './js/services/payments.js',
  './js/config.js',
  './js/db.js',
  './js/auth.js',
  './js/auth/adapter.js',
  './js/auth/backend-adapter.js',
  './js/auth/login-sheet.js',
  './js/auth/profile-setup.js',
  './js/services/posts.js',
  './js/services/elo.js',
  './js/services/notifications.js',
  './js/services/web-push.js',
  './js/services/matches.js',
  './js/services/chat.js',
  './js/services/chat-store.js',
  './js/services/safety.js',
  './js/icons.js',
  './js/sports.js',
  './js/components.js',
  './js/app.js',
  './js/views/home.js',
  './js/views/matches.js',
  './js/views/chat.js',
  './js/views/chat-detail.js',
  './js/views/profile.js',
  './js/views/sport-discovery.js',
  './js/views/post-game.js',
  './js/views/add-sport-prompt.js',
  './js/views/result-prompt.js',
  './js/views/notifications-panel.js',
  './js/views/turf-booking.js',
  './js/services/turfs.js',
  './js/turf-catalog.js',
  './js/price-bands.js',
  './js/competition-core.js',
  './js/services/optional-feature.js',
  './js/services/compete.js',
  './js/views/compete.js',
  './js/chat-grouping.js',
  './js/turf-art.js',
  './js/profile-locks.js',
  './js/presence-core.js',
  './js/services/presence.js',
  './js/services/account.js',
  './js/views/account-banner.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log('[APEX SW] Caching app shell assets');
      return cache.addAll(APP_SHELL);
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => {
          console.log('[APEX SW] Removing outdated cache:', key);
          return caches.delete(key);
        })
      );
    }).then(() => self.clients.claim())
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

    const title = String(payload.title || 'APEX').slice(0, 120);
    const icon = new URL('./icons/icon-192.png', self.registration.scope).href;
    await self.registration.showNotification(title, {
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

  // The admin console and partner portal are separate apps. When served from one origin,
  // never cache them or answer them with the player shell.
  // Resolve against the SW scope so this also works when hosted under a
  // sub-path (e.g. GitHub Pages serves the app at /<repo>/).
  const scopePath = new URL(self.registration.scope).pathname;
  if (url.origin === location.origin && (
    url.pathname.startsWith('/admin') || url.pathname.startsWith(scopePath + 'admin') ||
    url.pathname.startsWith('/apex-partner') || url.pathname.startsWith(scopePath + 'apex-partner'))) return;

  // For app navigation requests (HTML pages)
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req, { cache: 'no-cache' }).catch(() => {
        return caches.match('./index.html').then((match) => {
          return match || caches.match('./offline.html');
        });
      })
    );
    return;
  }

  // Same-origin static assets: Network-first, fallback to cache.
  // cache: 'no-cache' revalidates with the server every time, so a new
  // deploy shows up on the next load instead of after the host's HTTP
  // cache (10 min on GitHub Pages) expires.
  if (url.origin === location.origin) {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((networkResponse) => {
          if (!networkResponse || networkResponse.status !== 200 || networkResponse.type !== 'basic') {
            return networkResponse;
          }
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(req, responseToCache);
          });
          return networkResponse;
        })
        .catch(() => {
          return caches.match(req).then((cachedResponse) => {
            if (cachedResponse) return cachedResponse;
            if (req.headers.get('accept')?.includes('text/html')) {
              return caches.match('./offline.html');
            }
          });
        })
    );
  }
});
