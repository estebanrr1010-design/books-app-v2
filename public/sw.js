const SHELL_CACHE = 'shelf-nav-shell-v10';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  // Skip shell caching on localhost so Vite dev HMR is never cached
  const host = self.location.hostname;
  if (host === 'localhost' || host === '127.0.0.1') return;

  const accept = req.headers.get('accept') || '';
  if (req.mode === 'navigate' || accept.includes('text/html')) {
    event.respondWith(
      (async () => {
        const canonicalUrl = new URL('./', self.registration.scope).href;
        try {
          // Force HTTP cache revalidation ('no-cache') so GitHub Pages max-age=600 never serves stale HTML
          const fresh = await fetch(canonicalUrl, {
            cache: 'no-cache',
            headers: { 'Cache-Control': 'no-cache' }
          });
          if (fresh && fresh.ok) {
            const cache = await caches.open(SHELL_CACHE);
            cache.put(canonicalUrl, fresh.clone()).catch(() => {});
            return fresh;
          }
        } catch {
          // Offline fallback below
        }
        const cache = await caches.open(SHELL_CACHE);
        const cached = (await cache.match(canonicalUrl)) || (await cache.match(req));
        if (cached) return cached;
        return fetch(req);
      })()
    );
  }
});

// Incoming Web Push notification from Shelf Smart Push Cloudflare Worker
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Shelf Reading Reminder',
    body: 'Open Shelf for a quiet reading session.',
    tag: 'shelf-daily-streak',
    url: './'
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = { ...payload, ...parsed };
      }
    } catch {
      const txt = event.data.text();
      if (txt) payload.body = txt;
    }
  }

  const iconUrl = new URL('./icon-192.png?v=2.8.4', self.registration.scope).href;
  const uniqueTag = payload.tag || `shelf-push-${Date.now()}`;

  event.waitUntil(
    self.registration.showNotification(payload.title || 'Shelf', {
      body: payload.body || 'Open Shelf for a quiet reading session.',
      icon: iconUrl,
      tag: uniqueTag,
      data: { url: payload.url || './' }
    })
  );
});

// Tapping any Shelf push or timer notification focuses or launches the app
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const relUrl = (event.notification.data && event.notification.data.url) || './';
  const targetUrl = new URL(relUrl, self.registration.scope).href;

  event.waitUntil(
    (async () => {
      const clientList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true
      });
      for (const client of clientList) {
        if ('focus' in client) {
          await client.focus();
          return;
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    })()
  );
});
