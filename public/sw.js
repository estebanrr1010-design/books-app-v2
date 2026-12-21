const SHELL_CACHE = 'shelf-nav-shell-v2';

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
