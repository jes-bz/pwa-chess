const cacheName = 'pocket-chess-v15';
const appUrl = self.registration.scope;
const shellUrl = new URL(appUrl);
const indexPath = new URL('index.html', shellUrl).pathname;
const appEntry = './app.mjs';
const assetNames = [
  './style.css',
  appEntry,
  './game.mjs',
  './chess.mjs',
  './engine.mjs',
  './engine/stockfish-19-lite-single.js',
  './engine/stockfish-19-lite-single.wasm',
  './engine/COPYING.txt',
  './manifest.webmanifest',
  './apple-touch-icon.png',
  './favicon.ico',
  './knight-192.png',
  './knight-512.png',
  ...['w', 'b'].flatMap((color) => [...'pnbrqk'].map((piece) => './pieces/' + color + piece + '.png'))
];
const assetUrls = new Set(assetNames.map((name) => new URL(name, appUrl).href));

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    // The host redirects /index.html. Safari rejects redirected service-worker
    // responses for navigations, so cache the canonical app URL directly.
    const shell = await fetch(appUrl, { cache: 'reload', redirect: 'error' });
    if (!shell.ok || !(await shell.clone().text()).includes(appEntry)) {
      throw new Error('PWA Chess must be accessible online before it can be saved for offline use.');
    }
    const cache = await caches.open(cacheName);
    await cache.addAll([...assetUrls].map((url) => new Request(url, { cache: 'reload', redirect: 'error' })));
    await cache.put(appUrl, shell);
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('pocket-chess-') && key !== cacheName).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'pocket-chess:check-offline') {
    event.waitUntil(caches.match(appUrl, { cacheName }).then((shell) => {
      if (shell && !shell.redirected) event.source?.postMessage('pocket-chess:offline-ready');
    }));
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const isLaunch = request.mode === 'navigate' && url.origin === shellUrl.origin
    && (url.pathname === shellUrl.pathname || url.pathname === indexPath);
  const isAsset = assetUrls.has(request.url);
  if (!isLaunch && !isAsset) return;

  event.respondWith((async () => {
    const cached = await caches.match(isLaunch ? appUrl : request.url, { cacheName });
    return cached && !cached.redirected ? cached : fetch(request);
  })());
});
