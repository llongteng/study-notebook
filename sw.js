/* 离线优先 Service Worker：平时免代理秒开；更新激活时通过 postMessage 通知 iOS/iPadOS 页面自动刷新。 */
const CACHE_NAME = 'study-notebook-shell-v10';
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
    const hadOldCache = keys.some(k => k !== CACHE_NAME);
    await Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)));
    await self.clients.claim();
    if (hadOldCache) {
      const windowClients = await self.clients.matchAll({ type: 'window' });
      for (const client of windowClients) {
        try { client.postMessage('SW_UPDATED'); } catch (_) {}
      }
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

  // 忽略 ?v= 强刷参数匹配缓存，并在联网时静默刷新缓存
  const cacheKey = url.search.startsWith('?v=') ? new Request(url.origin + url.pathname) : req;

  event.respondWith(
    caches.match(cacheKey).then(cached => {
      const networkFetch = fetch(new Request(url.origin + url.pathname, { cache: 'no-cache' })).then(resp => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then(c => c.put(cacheKey, copy));
        }
        return resp;
      }).catch(() => cached);

      return url.search.startsWith('?v=') ? networkFetch : (cached || networkFetch);
    })
  );
});
