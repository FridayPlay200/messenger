/* Nest service worker: Web Push delivery, notification clicks, offline shell. */
const VERSION = 'nest-v4.1';
/* Only the offline fallback shell is precached. app.js and index.html are fetched
   network-first: a cache-first app.js is how a deploy keeps running old code on a phone
   for days, which is exactly the bug this version fixes. */
const SHELL = ['/', '/icon.svg', '/manifest.webmanifest', '/emoji-index.json'];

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

/* Network first, but not forever. A phone on a weak signal can take ten seconds to fail a
   request; waiting that long makes the app feel broken even though a perfectly good copy is
   in the cache. So the network gets a short head start, and if it has not answered by then
   the cached copy is served while the request finishes in the background and refreshes the
   cache for next time. Fast network wins, slow network falls back — no 8 s blank screen. */
const NET_GRACE = 2200;

function networkOrCache(req, grace, fallbackKey) {
  const network = fetch(req).then((res) => {
    if (res && res.ok) {
      const copy = res.clone();
      const key = fallbackKey || req;
      caches.open(VERSION).then((c) => c.put(key, copy)).catch(() => undefined);
    }
    return res;
  });
  return (async () => {
    const timed = new Promise((resolve) => setTimeout(() => resolve(null), grace));
    const first = await Promise.race([network.catch(() => null), timed]);
    if (first) return first;
    /* A navigation to `/?chat=5` has no cache entry of its own; the precached shell is the
       right thing to show, and the page reads the query string after it loads anyway. */
    const hit = await caches.match(req);
    if (hit) return hit;
    if (fallbackKey) {
      const shell = await caches.match(fallbackKey);
      if (shell) return shell;
    }
    return network;
  })();
}

/* Network-first for navigation and API, cache-first only for the static shell, so a stale
   cache never blocks a fresh deploy while the app still opens offline. */
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/') || url.pathname.startsWith('/socket.io/')) return;

  if (req.mode === 'navigate') {
    /* Always cache the shell under `/`, so a later `/?chat=5` navigation finds it. */
    event.respondWith(networkOrCache(req, NET_GRACE, '/'));
    return;
  }

  /* Same rule for the code bundle: a short network head start, then whatever is cached, so a
     flaky radio cannot leave the page waiting on a request that may never finish. */
  if (SHELL.includes(url.pathname) || url.pathname === '/app.js' || url.pathname === '/styles.css') {
    event.respondWith(networkOrCache(req, NET_GRACE));
    return;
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
