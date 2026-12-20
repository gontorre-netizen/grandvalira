// Service worker: la app y los datos funcionan sin conexion; las teselas del mapa se guardan segun se ven.
const VERSION = 'gv-v1';
const APP = ['./', 'index.html', 'styles.css', 'app.js', 'router.js', 'data/grandvalira.json',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];
const TILES = 'gv-tiles';
const MAX_TILES = 4000;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(APP)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION && k !== TILES).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.hostname.endsWith('tile.openstreetmap.org')) { e.respondWith(tile(e.request)); return; }
  if (url.origin !== location.origin) return; // API de estado: siempre a red (la app guarda la ultima respuesta)
  // App: red primero (para recibir actualizaciones), cache si no hay conexion
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});

async function tile(req) {
  const cache = await caches.open(TILES);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const r = await fetch(req);
    if (r.ok || r.type === 'opaque') {
      cache.put(req, r.clone());
      cache.keys().then(ks => { if (ks.length > MAX_TILES) for (const k of ks.slice(0, ks.length - MAX_TILES)) cache.delete(k); });
    }
    return r;
  } catch {
    return new Response('', { status: 504 });
  }
}
