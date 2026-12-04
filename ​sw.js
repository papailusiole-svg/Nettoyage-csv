const PREFIX = 'nettoyeur-';
const CACHE = `${PREFIX}v1`;
const ASSETS = [
  './',
  'index.html',
  'style.css',
  'brain.js',
  'cleaner.js',
  'app.js',
  'manifest.json',
  'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js'
].map(path => new URL(path, self.location).href);

async function store(cache, url) {
  let response;
  try {
    response = await fetch(url, { cache: 'reload' });
  } catch (error) {
    if (new URL(url).origin === self.location.origin) throw error;
    response = await fetch(url, { mode: 'no-cors', cache: 'reload' });
  }
  if (!response.ok && response.type !== 'opaque') throw new Error(`${response.status} ${url}`);
  if (response.redirected) response = new Response(await response.blob(), response);
  await cache.put(url, response);
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => Promise.all(ASSETS.map(url => store(cache, url))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith(PREFIX) && key !== CACHE)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  url.search = '';
  url.hash = '';
  if (!ASSETS.includes(url.href)) return;
  event.respondWith(
    caches.open(CACHE)
      .then(cache => cache.match(url.href, { ignoreVary: true }))
      .then(cached => cached || fetch(event.request))
  );
});
