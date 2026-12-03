/**
 * Service Worker – LDRRMO Diplahan Emergency Response System
 * Provides an offline fallback for the SPA shell and cache-first static assets.
 */

const CACHE_NAME = 'ldrrmo-v3';

const STATIC_URLS = [
  '/',
  '/manifest.json',
  '/favicon.png',
  '/icons/app-icon-192.png',
  '/icons/app-icon-512.png',
];

// ── Install: pre-cache the app shell ─────────────────────────
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_URLS))
  );
  self.skipWaiting();
});

// ── Activate: purge old caches ───────────────────────────────
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// ── Fetch: network-first for pages, cache-first for statics ──
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() =>
        caches.match('/').then((cached) =>
          cached || new Response('', { status: 503 })
        )
      )
    );
    return;
  }

  // Cache-first for same-origin static assets
  if (request.method === 'GET') {
    event.respondWith(
      caches.match(request).then((cached) =>
        cached ||
        fetch(request).then((response) => {
          // Cache successful GET responses for static assets
          if (response.ok && (url.pathname.match(/\.(js|css|png|jpg|svg|woff2?)$/))) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        }).catch(() =>
          // Offline fallback: return cached index.html for navigation requests
          request.destination === 'document'
            ? caches.match('/')
            : new Response('', { status: 503 })
        )
      )
    );
  }
});

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data?.json() ?? {};
  } catch {
    payload = { body: event.data?.text() ?? '' };
  }
  const title = typeof payload.title === 'string' ? payload.title : 'LDRRMO Emergency Alert';
  const body = typeof payload.body === 'string' ? payload.body : 'A new emergency broadcast is available.';
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: '/icons/app-icon-192.png',
    badge: '/icons/app-icon-192.png',
    vibrate: [300, 100, 300, 100, 500],
    silent: false,
    tag: `broadcast-${payload.notification_id ?? Date.now()}`,
    data: { url: '/dashboard' },
    renotify: true,
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = new URL(event.notification.data?.url ?? '/dashboard', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windowClients) => {
      const client = windowClients[0];
      if (client) {
        const navigatedClient = await client.navigate(targetUrl);
        return (navigatedClient ?? client).focus();
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});
