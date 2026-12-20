/* Nest service worker: Web Push delivery, notification clicks, offline shell. */
const VERSION = 'nest-v6.5';
/* Everything the page needs before it can paint is precached, including the local scripts:
   without them a cold offline start would load the shell but lose the Russian dictionary,
   the offline database helper and the QR renderer. They are still fetched network-first —
   a cache-first app.js is how a deploy keeps running old code on a phone for days, which is
   exactly the bug this version fixes — but the cached copy is what makes offline work. */
const SHELL = [
  '/', '/icon.svg', '/manifest.webmanifest', '/emoji-index.json', '/apple-touch-icon.png',
  '/app.js', '/i18n.js', '/local-db.js', '/qrcode.js', '/native-boot.js'
];

/* The tunnel in front of the server sometimes answers a browser with its own HTML page — an
   "are you sure you want to visit" interstitial, a rate-limit page, a maintenance notice —
   and it does so with status 200. Caching that as the app shell is worse than any slow load:
   the next visit is served the tunnel's page from the cache and the app can never start,
   even after the tunnel recovers. So a response is only stored when it really is our app. */
function isOurShell(res) {
  if (!res || !res.ok) return false;
  const type = res.headers.get('content-type') || '';
  return type.includes('text/html');
}
async function looksLikeOurPage(res) {
  if (!isOurShell(res)) return false;
  try {
    /* A copy, so the body is still available to the caller. The app's own shell always
       contains its script tag and the Nest title; the tunnel's page contains neither. */
    const html = await res.clone().text();
    return html.indexOf('/app.js') !== -1;
  } catch (err) {
    return false;
  }
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  /* Precache the shell only if the tunnel actually handed over the app; see looksLikeOurPage. */
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    try {
      const res = await tunnelFetch(new Request('/'));
      if (await looksLikeOurPage(res)) await cache.put('/', res.clone());
    } catch (err) { /* offline install: the next successful visit fills the cache */ }
    for (const path of SHELL.filter((p) => p !== '/')) {
      try { await cache.add(path); } catch (err) { /* a missing asset is not fatal */ }
    }
  })());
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

/* Tuna (the tunnel in front of the server) puts an "are you sure?" page in front of free
   accounts, and documents one way past it: the request header `tuna-skip-browser-warning`.
   A page cannot set a header, but a service worker can, so every navigation this worker
   forwards carries it. From the second visit on — i.e. as soon as the worker is installed —
   the interstitial is never shown again, even after Tuna's own one-week cookie expires.
   The very first visit cannot benefit, because no worker exists until a page has loaded. */
const TUNNEL_SKIP = { 'tuna-skip-browser-warning': '1' };

function tunnelFetch(req) {
  try {
    const headers = new Headers(req.headers);
    for (const name of Object.keys(TUNNEL_SKIP)) headers.set(name, TUNNEL_SKIP[name]);
    return fetch(new Request(req, { headers }));
  } catch (err) {
    return fetch(req);
  }
}

function networkOrCache(req, grace, fallbackKey) {
  const network = tunnelFetch(req).then(async (res) => {
    const key = fallbackKey || req;
    let cacheable = res && res.ok;
    if (cacheable && req.mode === 'navigate') cacheable = await looksLikeOurPage(res);
    if (cacheable) {
      const copy = res.clone();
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
  if (SHELL.includes(url.pathname)) {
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
  const ru = payload.lang === 'ru';
  const isCall = !!payload.callId;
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
    body: payload.body || (ru ? 'Новое сообщение' : 'New message'),
    tag: payload.tag || 'nest',
    renotify: payload.renotify !== false,
    icon: payload.icon || '/icon-192.png',
    badge: payload.badge || '/icon-192.png',
    data,
    /* A call has to stay on screen until the person acts on it, the way a phone call does. */
    requireInteraction: isCall || payload.requireInteraction === true,
    vibrate: isCall ? [400, 200, 400, 200, 400] : [80, 40, 80],
    timestamp: payload.timestamp || Date.now(),
    silent: payload.silent === true,
    /* A push for a chat message offers inline reply; a call offers Answer and Decline. */
    actions: isCall
      ? [
        { action: 'accept', title: payload.acceptLabel || (ru ? 'Ответить' : 'Answer') },
        { action: 'decline', title: payload.declineLabel || (ru ? 'Отклонить' : 'Decline') },
      ]
      : (data.chatId ? [{ action: 'reply', title: payload.replyLabel || (ru ? 'Ответить' : 'Reply'), type: 'text', placeholder: payload.replyPlaceholder || (ru ? 'Сообщение' : 'Message') }] : []),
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
  const data = event.notification.data || {};
  event.notification.close();
  /* Inline reply: the text is sent straight from the notification, without opening a window.
     The token is picked up from any open client; if there is none, the user is taken to the
     chat and their text is kept in the notification so they can paste it. */
  if (event.action === 'reply' && data.chatId) {
    const text = (event.reply || '').trim();
    event.waitUntil((async () => {
      if (!text) return;
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clients) {
        if ('focus' in client) {
          client.postMessage({ type: 'quick-reply', chatId: data.chatId, text });
          return;
        }
      }
      /* No open client to borrow a token from: open the chat with the text prefilled via the
         query string, which app.js reads into the composer. */
      await self.clients.openWindow('/?chat=' + encodeURIComponent(data.chatId) +
        '&text=' + encodeURIComponent(text));
    })());
    return;
  }
  const chatId = data.chatId;
  const action = event.action === 'accept' || event.action === 'decline' ? event.action : '';
  const callAction = action ? '&action=' + encodeURIComponent(action) : '';
  const target = data.url
    ? data.url + (data.callId && action ? '&action=' + encodeURIComponent(action) : '')
    : (chatId
      ? '/?chat=' + encodeURIComponent(chatId) + (data.callId ? '&call=' + encodeURIComponent(data.callId) + callAction : '')
      : (data.callId ? '/?call=' + encodeURIComponent(data.callId) + callAction : '/'));
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.postMessage({
            type: 'open-chat',
            chatId,
            callId: data.callId,
            messageId: data.messageId,
            action,
          });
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
  /* A notification was tapped while this tab was open (the click handler posts `open-chat`).
     The page owns the routing, so nothing to do here beyond letting it listen. */
});
