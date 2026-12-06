'use strict';

/* Nettoyeur : service worker v3
   - un seul fichier à mettre en cache : la page (index.html contient tout le code)
   - réseau d'abord quand il répond vite, cache sinon : les mises à jour arrivent seules,
     et sans connexion l'appli s'ouvre depuis le cache. */

const VERSION = 'v3.0.0';
const PREFIX = 'nettoyeur-';
const CACHE = `${PREFIX}${VERSION}`;
const ROOT = new URL('./', self.registration.scope).href;
const PAGE = new URL('index.html', self.registration.scope).href;
const NETWORK_WAIT = 3500;

async function tidy(response) {
  if (!response.redirected) return response;
  return new Response(await response.blob(), { status: response.status, statusText: response.statusText, headers: response.headers });
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const results = await Promise.allSettled([ROOT, PAGE].map(async url => {
      const response = await fetch(url, { cache: 'reload' });
      if (!response.ok) throw new Error(`${response.status} ${url}`);
      await cache.put(url, await tidy(response));
    }));
    if (results.every(r => r.status === 'rejected')) throw results[0].reason;
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(PREFIX) && key !== CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.href.startsWith(ROOT)) return;
  event.respondWith(answer(event, request, url));
});

async function answer(event, request, url) {
  url.hash = '';
  const page = request.mode === 'navigate';
  if (!page) url.search = '';
  const key = page ? ROOT : url.href;
  const cache = await caches.open(CACHE);
  const cached = (await cache.match(key)) || (page ? await cache.match(PAGE) : undefined);

  const refresh = (async () => {
    const response = await fetch(page ? url.href : request, { cache: 'no-cache' });
    if (response.ok) {
      const clean = await tidy(response.clone());
      await cache.put(key, clean).catch(() => {});
      return page ? tidy(response) : response;
    }
    return response;
  })();
  event.waitUntil(refresh.catch(() => {}));

  if (!cached) return refresh;
  try {
    const response = await Promise.race([
      refresh,
      new Promise((_, reject) => setTimeout(() => reject(new Error('réseau trop lent')), NETWORK_WAIT))
    ]);
    return response.ok ? response : cached;
  } catch {
    return cached;
  }
}
