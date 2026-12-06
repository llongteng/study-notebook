/* 离线优先 Service Worker：首次打开缓存壳资源，平时不开代理也能秒开；有新版本时绕过 HTTP 缓存更新。 */
const CACHE_NAME = 'study-notebook-shell-v8';
const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './src/ai.css',
  './src/storage.js',
  './src/cloud.js',
  './src/ai.js',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => Promise.all(
        SHELL_ASSETS.map(asset =>
          fetch(new Request(asset, { cache: 'reload' })).then(resp => {
            if (!resp.ok) throw new Error('Failed to fetch ' + asset);
            return cache.put(asset, resp);
          })
        )
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)));
    await self.clients.claim();
    const windowClients = await self.clients.matchAll({ type: 'window' });
    for (const client of windowClients) {
      try { await client.navigate(client.url); } catch (_) {}
    }
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/api/')) return;

  const isLocalDev = url.hostname === '127.0.0.1' || url.hostname === 'localhost';

  if (isLocalDev) {
    event.respondWith(
      fetch(req).then(resp => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then(c => c.put(req, copy));
        }
        return resp;
      }).catch(() => caches.match(req))
    );
    return;
  }

  // 线上静态站：缓存优先秒开，后台绕过浏览器缓存静默更新
  event.respondWith(
    caches.match(req).then(cached => {
      const networkFetch = fetch(new Request(req, { cache: 'no-cache' })).then(resp => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then(c => c.put(req, copy));
        }
        return resp;
      }).catch(() => cached);

      return cached || networkFetch;
    })
  );
});
