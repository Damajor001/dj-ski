const CACHE = 'djski-v7';
const SHELL = ['./', 'index.html', 'css/app.css', 'manifest.webmanifest', 'js/app.js', 'js/dj.js', 'js/engine.js', 'js/analyzer.js', 'js/audius.js', 'js/genres.js', 'js/intents.js', 'js/persona.js', 'capacitor.js', 'js/native.js', 'js/sources.js', 'js/catalog.js', 'js/taste.js', 'js/ytdeck.js', 'icons/icon-192.png', 'icons/icon-512.png', 'fonts/BricolageGrotesque-500-latin-ext.woff2', 'fonts/BricolageGrotesque-500-latin.woff2', 'fonts/BricolageGrotesque-700-latin-ext.woff2', 'fonts/BricolageGrotesque-700-latin.woff2', 'fonts/BricolageGrotesque-800-latin-ext.woff2', 'fonts/BricolageGrotesque-800-latin.woff2', 'fonts/InstrumentSans-400-latin-ext.woff2', 'fonts/InstrumentSans-400-latin.woff2', 'fonts/InstrumentSans-500-latin-ext.woff2', 'fonts/InstrumentSans-500-latin.woff2', 'fonts/InstrumentSans-600-latin-ext.woff2', 'fonts/InstrumentSans-600-latin.woff2', 'fonts/fonts.css'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // app shell: network first so updates land, cache as fallback for offline open
  if (u.origin === location.origin) {
    e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html'))));
    return;
  }
  // fonts: cache first
  if (u.hostname.endsWith('fonts.googleapis.com') || u.hostname.endsWith('fonts.gstatic.com')) {
    e.respondWith(caches.match(e.request).then(r => r || fetch(e.request).then(res => { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return res; })));
  }
  // everything else (Audius API, audio streams) goes straight to the network
});
