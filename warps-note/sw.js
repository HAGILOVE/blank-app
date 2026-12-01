// Offline-first service worker: app shell cached, network for Google APIs.
const CACHE = 'warps-note-v5';
const SHELL = ['./', 'index.html', 'css/app.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'js/app.js', 'js/util.js', 'js/db.js', 'js/crypto.js', 'js/md5.js', 'js/colornote.js', 'js/sketch.js', 'js/editor.js', 'js/ui.js', 'js/calendar.js', 'js/gdrive.js', 'js/themes.js',
  'js/platform.js', 'js/recognize.js', 'js/markdown.js', 'vendor/anthropic.js', 'vendor/katex.js', 'vendor/katex.min.css'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || /googleapis\.com$|accounts\.google\.com$/.test(u.hostname) && !u.hostname.startsWith('fonts')) return;
  if (u.origin === location.origin) {
    // stale-while-revalidate for app files
    e.respondWith(caches.open(CACHE).then(async (c) => {
      const hit = await c.match(e.request, { ignoreSearch: u.pathname.endsWith('/') || u.pathname.endsWith('index.html') });
      const net = fetch(e.request).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => hit);
      return hit || net;
    }));
  } else if (/fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) {
    e.respondWith(caches.open(CACHE).then(async (c) => (await c.match(e.request)) || fetch(e.request).then((r) => { c.put(e.request, r.clone()); return r; })));
  }
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close(); const id = e.notification.data?.id;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    if (cs.length) { cs[0].focus(); cs[0].postMessage({ openNote: id }); return; }
    return self.clients.openWindow(`./?note=${encodeURIComponent(id || '')}`);
  }));
});
