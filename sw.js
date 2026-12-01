const CACHE_VERSION = 'azad-map-v2';
const STATIC_CACHE = `static-${CACHE_VERSION}`;
const TILE_CACHE = `tiles-${CACHE_VERSION}`;

const CORE_ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './data.js',
  './bounds.js',
  './manifest.webmanifest',
  './lib/leaflet.css',
  './lib/leaflet.js',
  './lib/leaflet-rotate.js',
  './icons/icon-192.png',
  './icons/icon-512.png'  
];

// استخراج آدرس عکس‌های یکتا از داخل فایل data.js برای کش کردن خودکار
async function getPhotoUrlsFromData() {
  try {
    const res = await fetch('./data.js', { cache: 'no-store' });
    if (!res.ok) return [];
    const text = await res.text();

    // استخراج آرایه‌ی DATA بدون اجرای مستقیم کد در محیط Service Worker
    const match = text.match(/const\s+DATA\s*=\s*(\[[\s\S]*?\]);/);
    if (!match) return [];

    const items = JSON.parse(match[1]);
    const photos = items
      .map(it => it && it.photo)
      .filter(p => typeof p === 'string' && p.trim().length > 0);

    // حذف تکراری‌ها و نرمال‌سازی مسیر نسبی
    return [...new Set(photos.map(p => (p.startsWith('./') ? p : `./${p}`)))];
  } catch (_) {
    return [];
  }
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(STATIC_CACHE);

    // ابتدا فایل‌های اصلی برنامه را کش می‌کنیم
    await cache.addAll(CORE_ASSETS);

    // سپس عکس‌های موجود در data.js را به‌صورت تکی کش می‌کنیم تا اگر یکی نبود، بقیه کش شوند
    const photoUrls = await getPhotoUrlsFromData();
    await Promise.allSettled(
      photoUrls.map(async url => {
        const existing = await cache.match(url);
        if (!existing) await cache.add(url);
      })
    );

    // فعال‌سازی سریع Service Worker جدید
    self.skipWaiting();
  })());
});

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(STATIC_CACHE);
    await cache.addAll(CORE_ASSETS);
    self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter(k => k !== STATIC_CACHE && k !== TILE_CACHE)
        .map(k => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

function isTileRequest(url) {
  return (
    url.hostname.includes('arcgisonline.com') ||
    /mt\d*\.google\.com/.test(url.hostname)
  );
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Cache-first for map tiles seen while online
  if (isTileRequest(url)) {
    event.respondWith((async () => {
      const cache = await caches.open(TILE_CACHE);
      const cached = await cache.match(req);
      if (cached) return cached;
      try {
        const res = await fetch(req);
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      } catch (_) {
        return cached || Response.error();
      }
    })());
    return;
  }

  // Same-origin assets & photos: cache-first, network fallback + opportunistic cache
  if (url.origin === self.location.origin) {
    event.respondWith((async () => {
      const cache = await caches.open(STATIC_CACHE);
      const cached = await cache.match(req);
      if (cached) return cached;
      try {
        const res = await fetch(req);
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      } catch (_) {
        if (req.mode === 'navigate') {
          return (await cache.match('./index.html')) || Response.error();
        }
        return Response.error();
      }
    })());
  }
});