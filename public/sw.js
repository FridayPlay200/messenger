/* Nest service worker: Web Push delivery, notification clicks, offline shell. */
const VERSION = 'nest-v3';
const SHELL = ['/', '/app.js', '/icon.svg', '/manifest.webmanifest', '/emoji-index.json'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(SHELL).catch(() => undefined)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* Network-first for navigation and API, cache-first only for the static shell, so a stale
   cache never blocks a fresh deploy while the app still opens offline. */
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/') || url.pathname.startsWith('/socket.io/')) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put('/', copy)).catch(() => undefined);
          return res;
        })
        .catch(() => caches.match('/').then((r) => r || fetch(req)))
    );
    return;
  }

  if (SHELL.includes(url.pathname)) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => undefined);
        return res;
      }))
    );
  }
});

/* Web Push: fired by the browser even when every tab is closed. */
self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (err) {
    payload = { title: 'Nest', body: event.data ? event.data.text() : 'New message' };
  }
  const title = payload.title || 'Nest';
  const data = {
    chatId: payload.chatId || null,
    messageId: payload.messageId || null,
    callId: payload.callId || null,
    kind: payload.kind || null,
    url: payload.chatId
      ? '/?chat=' + encodeURIComponent(payload.chatId) + (payload.callId ? '&call=' + encodeURIComponent(payload.callId) : '')
      : '/',
  };
  const options = {
    body: payload.body || '',
    tag: payload.tag || 'nest',
    renotify: payload.renotify !== false,
    icon: payload.icon || '/icon-192.png',
    badge: payload.badge || '/icon-192.png',
    data,
    requireInteraction: !!payload.callId,
    vibrate: payload.callId ? [400, 200, 400, 200, 400] : [80, 40, 80],
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

/* A push subscription can be invalidated by the browser (storage cleared, key rotation).
   Re-subscribe silently and hand the new subscription to every open window. */
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const old = event.oldSubscription || (await self.registration.pushManager.getSubscription());
        const appServerKey = old && old.options && old.options.applicationServerKey;
        if (!appServerKey) return;
        const fresh = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: appServerKey,
        });
        const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of clients) client.postMessage({ type: 'push-resubscribed', subscription: fresh.toJSON() });
      } catch (err) {
        /* nothing else we can do without the app open */
      }
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const target = data.url || (data.callId ? '/?call=' + encodeURIComponent(data.callId) : '/');
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.postMessage({ type: 'open-chat', chatId: data.chatId, callId: data.callId });
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    })
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'skip-waiting') self.skipWaiting();
  if (data.type === 'check-subscription' && self.registration.pushManager) {
    self.registration.pushManager.getSubscription().then((sub) => {
      if (event.source) {
        event.source.postMessage({ type: 'push-state', subscription: sub ? sub.toJSON() : null });
      }
    });
  }
});
