const CACHE_NAME = 'quickexpense-pwa-v81';
const OCR_CACHE_NAME = 'quickexpense-ocr-v1';
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  'https://cdn.tailwindcss.com/3.4.17',
  'https://unpkg.com/lucide@0.460.0/dist/umd/lucide.min.js'
];

function isOcrAsset(url) {
  return url.includes('cdn.jsdelivr.net/npm/tesseract.js') ||
    url.includes('cdn.jsdelivr.net/npm/@tesseract.js-data') ||
    url.includes('tessdata.projectnaptha.com');
}

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      Promise.allSettled(CORE_ASSETS.map(url => cache.add(url)))
    )
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(k => k !== CACHE_NAME && k !== OCR_CACHE_NAME)
          .map(k => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = req.url;
  // Always bypass live Google Apps Script sync, FX rate API, and Gemini Vision API
  if (url.includes('api.deepseek.com') || url.includes('script.google.com') || url.includes('script.googleusercontent.com') || url.includes('open.er-api.com') || url.includes('generativelanguage.googleapis.com') || url.includes('aiplatform.googleapis.com')) {
    return;
  }

  // OCR engine, WASM core & traineddata: Immutable cache-first in persistent OCR cache
  if (isOcrAsset(url)) {
    event.respondWith(
      caches.open(OCR_CACHE_NAME).then(cache =>
        cache.match(req).then(cached => {
          if (cached) return cached;
          return fetch(req).then(res => {
            if (res && (res.status === 200 || res.type === 'opaque')) {
              cache.put(req, res.clone());
            }
            return res;
          });
        })
      )
    );
    return;
  }

  // HTML / Navigation: Network-first so updates apply immediately, fallback to cache offline
  if (req.mode === 'navigate' || url.endsWith('/index.html') || url.endsWith('/')) {
    event.respondWith(
      fetch(req).then(res => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req, copy));
        }
        return res;
      }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('./index.html')))
    );
    return;
  }

  // Static assets: Cache-first with background refresh
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then(cached => {
      const fetchPromise = fetch(req).then(res => {
        if (res && (res.status === 200 || res.type === 'opaque')) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req, copy));
        }
        return res;
      }).catch(() => cached);
      return cached || fetchPromise;
    })
  );
});

// Background Sync: kirim antrean begitu HP online, walau app ditutup
const openDb = () => new Promise((ok, fail) => {
  const r = indexedDB.open('qe-sync', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => fail(r.error);
});

async function saveOutbox(db, box, remaining) {
  return new Promise((ok, fail) => {
    const tx = db.transaction('kv', 'readwrite');
    const store = tx.objectStore('kv');
    if (remaining.length === 0) store.delete('outbox');
    else store.put({ ...box, items: remaining }, 'outbox');
    tx.oncomplete = () => ok();
    tx.onerror = () => fail(tx.error);
  });
}

async function flushOutbox() {
  const db = await openDb();
  try {
    const box = await new Promise((ok, fail) => {
      const r = db.transaction('kv').objectStore('kv').get('outbox');
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fail(r.error);
    });
    if (!box || !box.url || !Array.isArray(box.items) || box.items.length === 0) return;

    const remaining = [...box.items];
    while (remaining.length > 0) {
      const item = remaining[0];
      const res = await fetch(box.url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(item)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.status !== 'ok') throw new Error(data.message || 'Sync gagal');
      remaining.shift();
      await saveOutbox(db, box, remaining);
    }
  } finally {
    db.close();
  }
}

self.addEventListener('sync', event => {
  if (event.tag === 'qe-outbox') event.waitUntil(flushOutbox());
});
