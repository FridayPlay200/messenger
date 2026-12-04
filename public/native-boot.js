'use strict';

/* Nest native runtime bootstrap.
 *
 * The web build is served by the same server that answers the API, so every request in
 * app.js is a relative path such as `/api/chats` or `/media/<id>`. The native builds are
 * different: the UI is bundled inside the app and boots from a local origin
 * (`https://localhost` on Android, `app://nest` on desktop). A relative `/api/chats` would
 * then ask the local bundle for data that only the phone server has.
 *
 * This file runs before app.js and installs one translation layer:
 *
 *   - it discovers the server address from the desktop bridge, the saved connection
 *     settings, or the built-in default;
 *   - it rewrites only Nest paths (`/api`, `/media`, `/socket.io`, ...) to that server;
 *   - it leaves local bundle assets (`app.js`, `index.html`, icons) on the local origin;
 *   - it exposes `nestResolveServer()` for the LAN/remote auto-failover and
 *     `nestApplyServer()` for the Server Connection screen.
 *
 * On the normal web build `NEST_NATIVE` is false and every function below is a no-op, so
 * the same app.js runs unchanged in a browser, an APK and an Electron window.
 */
(function () {
  var w = window;

  function normalise(value) {
    var v = String(value || '').trim().replace(/\/+$/, '');
    if (!v) return '';
    if (!/^https?:\/\//i.test(v)) {
      var host = v.replace(/^https?:\/\//i, '').split('/')[0].split(':')[0].toLowerCase();
      /* A bare home address is HTTP; a public tunnel is HTTPS. Guessing the other way round
         makes the LAN field fail with a TLS error that looks like "server down". */
      var local = host === 'localhost' || host === '[::1]' ||
        /^127\./.test(host) || /^10\./.test(host) ||
        /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
        /\.local$/.test(host);
      v = (local ? 'http://' : 'https://') + v;
    }
    try {
      var u = new URL(v);
      if (!u.hostname) return '';
      return u.origin;
    } catch (e) {
      return '';
    }
  }

  function isNative() {
    try {
      if (w.Capacitor && typeof w.Capacitor.isNativePlatform === 'function' && w.Capacitor.isNativePlatform()) return true;
      /* The bridge object exists even on the very first paint, before Capacitor's JS has
         finished loading its plugins. */
      if (w.androidBridge) return true;
      if (w.nestDesktop && w.nestDesktop.isDesktop) return true;
    } catch (e) { /* not a native shell */ }
    return false;
  }

  function saved(key, fallback) {
    try {
      var value = localStorage.getItem(key);
      return value ? value : (fallback || '');
    } catch (e) { return fallback || ''; }
  }

  /* The server a fresh APK talks to before the owner has opened Server Connection. Without
     this a bundled UI has no API host at all: every relative `/api/...` request would hit
     `https://localhost`, which serves the page, not the server. The address is also the one
     the Server Connection screen shows, so a fresh install and a configured one agree. */
  var DEFAULT_SERVER = 'https://merry-squid-2022.a.tuna.free';
  /* The old setup placeholder was never a live host. A phone that saved it (or a user who
     tapped the placeholder text) would otherwise keep trying a dead TLS name forever. */
  var STALE_SERVERS = { 'https://calm-otter-4821.a.tuna.am': DEFAULT_SERVER };

  var native = isNative();
  var configured = normalise(
    (w.nestDesktop && w.nestDesktop.serverUrl) ||
    saved('nest_remote') ||
    saved('nest_server') ||
    w.NEST_SERVER ||
    ''
  );
  if (native && STALE_SERVERS[configured]) configured = STALE_SERVERS[configured];
  var remote = configured || (native ? DEFAULT_SERVER : '');
  if (native && remote === DEFAULT_SERVER && configured !== w.NEST_SERVER) {
    try { localStorage.setItem('nest_server', DEFAULT_SERVER); } catch (e) { /* private mode */ }
  }
  var lan = normalise(saved('nest_lan', ''));

  /* These prefixes belong to the server, never to the local bundle. `manifest.webmanifest`
     and the icons stay local so the installed app has an icon even with no network. */
  var SERVER_PREFIXES = [
    '/api',
    '/media',
    '/socket.io',
    '/healthz',
    '/apps',
    '/.well-known'
  ];

  function isServerPath(path) {
    if (!path || path.charAt(0) !== '/') return false;
    for (var i = 0; i < SERVER_PREFIXES.length; i += 1) {
      if (path.indexOf(SERVER_PREFIXES[i]) === 0) return true;
    }
    return false;
  }

  function absolute(path) {
    var base = normalise(w.NEST_SERVER);
    if (!base || !isServerPath(path)) return path;
    /* Electron already forwards /api, /media and /socket.io through app://nest, which keeps
       the request same-origin and inside the shell's network stack. Staying on that origin
       avoids treating a LAN http:// server as mixed content in a secure app:// window. The
       Android WebView has no such proxy, so it gets the absolute server URL. */
    var desktop = !!(w.nestDesktop && w.nestDesktop.isDesktop);
    var url = desktop ? path : base + path;
    /* Media elements cannot send the bearer token. The server accepts `?token=` only on
       the two read-only image endpoints, /media and /api/gifs, which is what lets a bundled
       UI show an avatar, a sticker or a GIF at all. */
    if ((path.indexOf('/media/') === 0 || path.indexOf('/api/gifs/') === 0) &&
        !/[?&]token=/.test(url)) {
      var token = '';
      try {
        token = localStorage.getItem('nest_token') || sessionStorage.getItem('nest_token') || '';
      } catch (e) { token = ''; }
      if (token) url += (url.indexOf('?') >= 0 ? '&' : '?') + 'token=' + encodeURIComponent(token);
    }
    return url;
  }

  w.NEST_NATIVE = native;
  w.NEST_SERVER = remote || lan || '';
  w.nestUrl = absolute;
  w.nestIsNative = isNative;

  /* A web deployment uses its own origin; nothing is rewritten and the service worker keeps
     working exactly as before. `nestApplyServer` is deliberately not defined here: the Server
     connection screen then uses its localStorage fallback instead of calling a no-op. */
  if (!native) return;

  /* ---------------------------------------------------------------- */
  /* request rewriting                                                */
  /* ---------------------------------------------------------------- */
  var nativeFetch = w.fetch;
  if (typeof nativeFetch === 'function') {
    w.fetch = function (input, init) {
      try {
        if (typeof input === 'string') {
          input = absolute(input);
        } else if (input && typeof input === 'object' && input.url) {
          var rewritten = absolute(input.url);
          if (rewritten !== input.url) input = new Request(rewritten, input);
        }
      } catch (e) { /* leave the original request untouched */ }
      return nativeFetch.call(w, input, init);
    };
  }

  var NativeXHR = w.XMLHttpRequest;
  if (NativeXHR && NativeXHR.prototype && NativeXHR.prototype.open) {
    var nativeOpen = NativeXHR.prototype.open;
    NativeXHR.prototype.open = function (method, url) {
      try {
        if (typeof url === 'string') url = absolute(url);
      } catch (e) { /* ignore */ }
      return nativeOpen.apply(this, arguments.length > 2
        ? [method, url].concat(Array.prototype.slice.call(arguments, 2))
        : [method, url]);
    };
  }

  /* socket.io chooses ws:// or wss:// from `location` when no URI is passed. On a local
     origin that is the bundle, not the server, so the socket would never connect. app.js
     passes `NEST_SERVER` explicitly; this wrapper is the safety net for engine.io's
     internal reconnects and for any library that opens a WebSocket by itself. */
  var NativeWebSocket = w.WebSocket;
  if (typeof NativeWebSocket === 'function') {
    /* One failed optional wrapper used to abort the whole bootstrap: in Electron the global
       WebSocket is exposed through a getter, so `w.WebSocket = ...` throws in strict mode,
       and every line after it — the URL rewriter, the media token, the LAN failover — never
       ran. Images then requested `app://nest/media/...` without a token and the server
       answered 401. Guard the replacement, and use defineProperty where possible. */
    try {
      var WrappedWebSocket = function (url, protocols) {
        try {
          var base = normalise(w.NEST_SERVER);
          if (base) {
            var target = new URL(String(url), w.location.href);
            if (target.host === w.location.host) {
              var server = new URL(base);
              var scheme = server.protocol === 'https:' ? 'wss:' : 'ws:';
              target = new URL(target.pathname + target.search, scheme + '//' + server.host);
            }
            url = target.toString();
          }
        } catch (e) { /* keep the original URL */ }
        return protocols === undefined
          ? new NativeWebSocket(url)
          : new NativeWebSocket(url, protocols);
      };
      WrappedWebSocket.prototype = NativeWebSocket.prototype;
      try { Object.setPrototypeOf(WrappedWebSocket, NativeWebSocket); } catch (e) { /* older WebView */ }
      WrappedWebSocket.CONNECTING = NativeWebSocket.CONNECTING;
      WrappedWebSocket.OPEN = NativeWebSocket.OPEN;
      WrappedWebSocket.CLOSING = NativeWebSocket.CLOSING;
      WrappedWebSocket.CLOSED = NativeWebSocket.CLOSED;
      try {
        Object.defineProperty(w, 'WebSocket', {
          configurable: true,
          enumerable: false,
          writable: true,
          value: WrappedWebSocket
        });
      } catch (e) {
        /* A non-configurable global keeps the native constructor. app.js passes NEST_SERVER
           explicitly, so the socket still reaches the right host. */
      }
    } catch (e) { /* never let the socket wrapper stop the rest of the bootstrap */ }
  }

  /* Media and downloads are written as `/media/<id>` all over app.js. Rewriting the
     attribute at the moment it is set avoids a 404 flash on the local origin that a
     MutationObserver (which runs a microtask later) would allow. */
  function patchUrlProperty(proto, property) {
    if (!proto) return;
    try {
      var descriptor = Object.getOwnPropertyDescriptor(proto, property);
      if (!descriptor || typeof descriptor.set !== 'function') return;
      Object.defineProperty(proto, property, {
        configurable: true,
        enumerable: descriptor.enumerable,
        get: descriptor.get,
        set: function (value) {
          try {
            if (typeof value === 'string') value = absolute(value);
          } catch (e) { /* ignore */ }
          return descriptor.set.call(this, value);
        }
      });
    } catch (e) { /* a locked-down prototype must not stop the rest of the bootstrap */ }
  }

  patchUrlProperty(w.HTMLImageElement && w.HTMLImageElement.prototype, 'src');
  patchUrlProperty(w.HTMLMediaElement && w.HTMLMediaElement.prototype, 'src');
  patchUrlProperty(w.HTMLMediaElement && w.HTMLMediaElement.prototype, 'poster');
  patchUrlProperty(w.HTMLSourceElement && w.HTMLSourceElement.prototype, 'src');
  patchUrlProperty(w.HTMLTrackElement && w.HTMLTrackElement.prototype, 'src');
  /* A download is `<a href="/media/<id>" download>`; on a local origin that href points at
     the bundle, so the save button would download the HTML page. */
  patchUrlProperty(w.HTMLAnchorElement && w.HTMLAnchorElement.prototype, 'href');
  patchUrlProperty(w.HTMLAreaElement && w.HTMLAreaElement.prototype, 'href');

  var nativeSetAttribute = w.Element && w.Element.prototype && w.Element.prototype.setAttribute;
  if (nativeSetAttribute) {
    try {
      Object.defineProperty(w.Element.prototype, 'setAttribute', {
        configurable: true,
        enumerable: false,
        writable: true,
        value: function (name, value) {
          try {
            var key = String(name || '').toLowerCase();
            if ((key === 'src' || key === 'poster' || key === 'href') && typeof value === 'string') {
              /* `href="#i-icon"` is an inline SVG sprite reference and must stay local. */
              if (value.charAt(0) === '/' && value.charAt(1) !== '/') value = absolute(value);
            }
          } catch (e) { /* ignore */ }
          return nativeSetAttribute.call(this, name, value);
        }
      });
    } catch (e) { /* keep the native implementation */ }
  }

  /* ---------------------------------------------------------------- */
  /* dual-route connection manager                                    */
  /* ---------------------------------------------------------------- */
  function ping(url, timeout) {
    return new Promise(function (resolve, reject) {
      var started = Date.now();
      /* Electron's renderer is a secure app:// origin, so a direct http:// probe of a home
         LAN address is rejected as mixed content before it leaves the page. The desktop
         bridge performs the same check in the main process. */
      if (w.nestDesktop && typeof w.nestDesktop.ping === 'function') {
        Promise.resolve(w.nestDesktop.ping(url)).then(function (ok) {
          if (ok) resolve({ url: url, ms: Date.now() - started });
          else reject(new Error('unreachable'));
        }, reject);
        return;
      }
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = setTimeout(function () {
        if (controller) controller.abort();
        reject(new Error('timeout'));
      }, timeout || 1200);
      nativeFetch.call(w, url + '/healthz', {
        method: 'GET',
        cache: 'no-store',
        signal: controller ? controller.signal : undefined,
        headers: { 'tuna-skip-browser-warning': '1' }
      }).then(function (res) {
        clearTimeout(timer);
        if (!res.ok && res.status !== 204) throw new Error('HTTP ' + res.status);
        resolve({ url: url, ms: Date.now() - started });
      }).catch(function (err) {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  /* Race the LAN address (short deadline, because home Wi-Fi either answers at once or is
     not there) against the remote tunnel. Whichever answers first wins; if both fail the
     last saved address is kept so cached chats still render. */
  w.nestResolveServer = function () {
    var candidates = [];
    if (lan) candidates.push({ url: lan, timeout: 300 });
    if (remote) candidates.push({ url: remote, timeout: 1500 });
    if (!candidates.length) return Promise.resolve('');

    var probes = candidates.map(function (c) {
      return ping(c.url, c.timeout).catch(function () { return null; });
    });

    return Promise.all(probes).then(function (results) {
      var winner = null;
      for (var i = 0; i < results.length; i += 1) {
        var result = results[i];
        if (result && (!winner || result.ms < winner.ms)) winner = result;
      }
      if (!winner) return normalise(w.NEST_SERVER);
      w.NEST_SERVER = winner.url;
      try { localStorage.setItem('nest_server', winner.url); } catch (e) { /* private mode */ }
      return winner.url;
    });
  };

  /* Called by the Server Connection screen. Writing the address and reloading is deliberate:
     every cached URL, socket and upload in the running page belongs to the old origin. */
  w.nestApplyServer = function (url, options) {
    var value = normalise(url);
    if (!value) return false;
    var opts = options || {};
    /* A different server has different users, chats and tokens. Keeping the old cache would
       show one family's conversations on another family's server. */
    if (value !== normalise(w.NEST_SERVER)) {
      try {
        localStorage.removeItem('nest_token');
        sessionStorage.removeItem('nest_token');
        localStorage.removeItem('nest_cache_v1');
      } catch (e) { /* private mode */ }
      if (w.NestDB && typeof w.NestDB.wipe === 'function') w.NestDB.wipe().catch(function () {});
    }
    try {
      localStorage.setItem('nest_server', value);
      if (opts.remote) localStorage.setItem('nest_remote', normalise(opts.remote));
      if (opts.lan !== undefined) localStorage.setItem('nest_lan', normalise(opts.lan));
    } catch (e) { /* private mode: the reload below still uses the value */ }
    w.NEST_SERVER = value;
    if (w.nestDesktop && typeof w.nestDesktop.setServer === 'function') {
      w.nestDesktop.setServer(value).catch(function () { /* shell will reload anyway */ });
    }
    setTimeout(function () { w.location.reload(); }, 30);
    return true;
  };

  w.nestConnectionInfo = function () {
    return {
      native: native,
      remote: remote,
      lan: lan,
      active: normalise(w.NEST_SERVER),
      origin: w.location.origin
    };
  };
})();
