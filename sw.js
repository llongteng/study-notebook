/* 离线优先 Service Worker：首次打开缓存壳资源，平时不开代理/断网也能在手机与 iPad 秒开。 */
const CACHE_NAME = 'study-notebook-shell-v4';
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
      .then(cache => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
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

  // 线上静态站（如 GitHub Pages）：缓存优先秒开，后台静默更新，不开梯子也不卡白屏
  event.respondWith(
    caches.match(req).then(cached => {
      const networkFetch = fetch(req).then(resp => {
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
