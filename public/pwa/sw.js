const CACHE_NAME = 'spending-static-v1';
const STATIC_PRECACHE = [
  '/offline.html',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/fonts/ibm-plex-sans-400.woff2',
  '/fonts/ibm-plex-sans-600.woff2',
  '/fonts/ibm-plex-mono-400.woff2',
  '/fonts/ibm-plex-mono-600.woff2',
];

function isCacheableStatic(url) {
  const p = url.pathname;
  return (
    p.startsWith('/css/') ||
    p.startsWith('/fonts/') ||
    p.startsWith('/vendor/') ||
    p.startsWith('/icons/') ||
    p === '/offline.html'
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache API calls, SSE streams, auth, or report HTML
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/auth/') ||
    url.pathname === '/login' ||
    url.pathname.startsWith('/reports/')
  ) {
    return;
  }

  // Navigation requests: always network-first, fall back to offline shell (never cache auth HTML)
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match('/offline.html')),
    );
    return;
  }

  // Static assets (CSS/fonts/vendor/icons): stale-while-revalidate
  if (isCacheableStatic(url)) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(req).then((cached) => {
          const network = fetch(req)
            .then((res) => {
              if (res && res.status === 200 && res.type === 'basic') {
                cache.put(req, res.clone());
              }
              return res;
            })
            .catch(() => cached);
          return cached || network;
        }),
      ),
    );
  }
});
