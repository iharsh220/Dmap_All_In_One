/* D-Map service worker (item 163, PWA).
 * - makes D-Map installable (home screen / desktop app)
 * - page loads always come from the server (no old data): only when there is no internet the "offline" page is shown
 * - push alerts: shows the alert; a click opens the right page in D-Map (an open D-Map window is reused)
 * Nothing else is cached; API calls are never touched.
 */
/* eslint-env serviceworker */
const CACHE = 'dmap-offline-v1';
const OFFLINE = 'offline.html';
const ICON = 'assets/img/icon-192.png';
const BADGE = 'assets/img/badge-96.png';
const scoped = (p) => new URL(String(p || '').replace(/^\/+/, ''), self.registration.scope).href;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll([new Request(OFFLINE, { cache: 'reload' }), ICON])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('dmap-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate' || e.request.method !== 'GET') return; // everything else: normal browser behaviour
  e.respondWith(fetch(e.request).catch(() => caches.match(scoped(OFFLINE)).then((r) => r || Response.error())));
});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { body: e.data ? e.data.text() : '' }; }
  const title = d.title || 'D-Map';
  const done = self.registration.showNotification(title, {
    body: d.body || '', icon: ICON, badge: BADGE, tag: d.tag || undefined, timestamp: Date.now(),
    data: { id: d.id || null, path: d.path || '/' },
  }).then(() => self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
    .then((list) => list.forEach((c) => c.postMessage({ type: 'dmap:push', id: d.id || null }))); // open D-Map windows refresh the bell
  e.waitUntil(done);
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const data = e.notification.data || {};
  const path = data.path || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const win = list.find((c) => c.url.startsWith(self.registration.scope));
    if (win) {
      win.postMessage({ type: 'dmap:open', path, id: data.id });
      return win.focus();
    }
    return self.clients.openWindow(scoped(path) + (data.id ? `${path.includes('?') ? '&' : '?'}from_push=${data.id}` : ''));
  }));
});
