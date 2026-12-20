'use strict';

/* Nest desktop shell.

   Two jobs only:
   - load the server in a window that behaves like an app (tray, single instance, deep links);
   - grant microphone/camera/notifications when the page asks, instead of letting Chromium
     deny them silently, which is what makes a freshly installed desktop build look broken.

   Everything else is the same web app the phone loads, so there is one UI to maintain. */

const { app, BrowserWindow, Menu, Tray, shell, ipcMain, nativeImage, session, globalShortcut, Notification, protocol, net } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');

/* The UI is bundled with the app, exactly like the Android build. `app://nest/` serves the
   files from `www/`; only Nest's own server paths are proxied to the configured address.
   Loading the tunnel directly (the old behaviour) meant a cold start showed a blank window
   whenever the server was asleep, and no part of the UI worked offline. */
const BUNDLE_DIR = path.join(__dirname, 'www');
const APP_ORIGIN = 'app://nest';

protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true,
  },
}]);

/* Paths that belong to the phone server. Everything else is a bundled file. Keep this list
   in sync with public/native-boot.js. */
function isServerPath(pathname) {
  return pathname === '/api' || pathname.startsWith('/api/') ||
    pathname === '/healthz' || pathname.startsWith('/healthz/') ||
    pathname === '/media' || pathname.startsWith('/media/') ||
    pathname.startsWith('/socket.io/') ||
    pathname.startsWith('/apps/') ||
    pathname.startsWith('/.well-known/');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

function mimeFor(filePath) {
  return MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

/* Serve the bundle and proxy only the API. `net.fetch` keeps Chromium's cookie jar and proxy
   settings, which a Node http request would bypass. */
function registerAppProtocol() {
  protocol.handle('app', async (request) => {
    let url;
    try { url = new URL(request.url); } catch (err) { return new Response('Bad request', { status: 400 }); }
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch (err) { pathname = url.pathname; }
    if (!pathname || pathname === '/') pathname = '/index.html';

    if (isServerPath(pathname)) {
      const server = readServer();
      if (!server) return new Response('Server not configured', { status: 503 });
      /* Tuna's browser-warning page must never appear inside the app, and the tunnel edge
         decides that from the request headers, not from the page's. */
      const headers = new Headers(request.headers);
      headers.set('tuna-skip-browser-warning', '1');
      headers.set('user-agent', APP_USER_AGENT);
      const init = {
        method: request.method,
        headers,
        redirect: 'follow',
      };
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        init.body = request.body;
        init.duplex = 'half';
      }
      try {
        return await net.fetch(server + pathname + url.search, init);
      } catch (err) {
        return new Response('Server unreachable', { status: 502 });
      }
    }

    const filePath = path.normalize(path.join(BUNDLE_DIR, pathname));
    /* `startsWith(BUNDLE_DIR)` would also accept a sibling such as `www-backup`. Compare the
       relative path instead, and reject anything that climbs out of the bundle. */
    const relative = path.relative(BUNDLE_DIR, filePath);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      return new Response('Forbidden', { status: 403 });
    }
    try {
      const data = await fs.promises.readFile(filePath);
      return new Response(data, {
        headers: { 'content-type': mimeFor(filePath), 'cache-control': 'no-cache' },
      });
    } catch (err) {
      /* A deep link such as /?chat=12 is a route, not a file. Hand it to index.html so the
         page's own parser decides what to open. */
      if (!path.extname(pathname)) {
        try {
          const html = await fs.promises.readFile(path.join(BUNDLE_DIR, 'index.html'));
          return new Response(html, { headers: { 'content-type': MIME['.html'] } });
        } catch (e) { /* bundle missing */ }
      }
      return new Response('Not found', { status: 404 });
    }
  });
}

/* The one address this build opens. It is not a placeholder: first start goes straight here,
   with no setup screen in between. server.json exists only so the address can be changed
   without rebuilding, and NEST_URL overrides both, which is how the dev server is tested. */
const DEFAULT_SERVER = 'https://merry-squid-2022.a.tuna.free';

const CONFIG_FILE = () => path.join(app.getPath('userData'), 'server.json');

/* What the user chose, if they chose anything. Kept apart from readServer() so the setup
   screen can tell "the built-in address" from "an address you set yourself". */
function readSaved() {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE(), 'utf8'));
    if (raw && typeof raw.url === 'string' && raw.url) return raw.url.replace(/\/+$/, '');
  } catch (err) { /* first run, or a corrupt file: fall through to the built-in address */ }
  return '';
}

function readServer() {
  if (process.env.NEST_URL) return String(process.env.NEST_URL).replace(/\/+$/, '');
  return readSaved() || DEFAULT_SERVER;
}

function writeServer(url) {
  fs.mkdirSync(path.dirname(CONFIG_FILE()), { recursive: true });
  fs.writeFileSync(CONFIG_FILE(), JSON.stringify({ url }, null, 2));
  /* Trust the new origin immediately: the window reloads into it, and the permission
     handlers must not deny the microphone there just because the list was built at start. */
  const origin = originOf(url);
  if (origin) ALLOWED_ORIGINS.add(origin);
  return url;
}

const APP_USER_AGENT = 'Nest/4.4.0 (Electron)';

function originOf(url) {
  try { return new URL(url).origin; } catch (err) { return ''; }
}

/* Permissions are tied to the origin the page actually runs on: here that is the configured
   address, plus any https origin reached by a redirect (a tunnel that forwards to another
   host). `NEST_ALLOW` can pin extra hosts (comma separated) for an unusual setup. */
const ALLOWED_ORIGINS = new Set();
const initialOrigin = originOf(readServer());
if (initialOrigin) ALLOWED_ORIGINS.add(initialOrigin);
for (const extra of String(process.env.NEST_ALLOW || '').split(',')) {
  const origin = originOf(extra.trim());
  if (origin) ALLOWED_ORIGINS.add(origin);
}

/* True when `url` belongs to the app: an allowed origin, or a new https origin reached by
   navigating from one. The second case is what makes the apex → tunnel redirect work. */
function isAppUrl(url, fromUrl) {
  if (url === APP_ORIGIN || String(url || '').startsWith(APP_ORIGIN + '/')) return true;
  const origin = originOf(url);
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  const from = originOf(fromUrl || '');
  if (!from || !ALLOWED_ORIGINS.has(from)) return false;
  const parsed = new URL(url);
  /* Only https in production: a redirect must never downgrade the app to plain http. A
     loopback hop is how the dev server is tested, and that one is allowed over http. */
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) return false;
  ALLOWED_ORIGINS.add(origin);
  return true;
}

/* A single instance is the rule, but a lock left behind by a killed process (a crash, a
   logout, the old AppImage) makes every later launch exit before it draws anything — which
   reads as "the application does not start". The lock is only trusted while its PID is
   alive and is this program, so a stale one is cleared instead of obeyed. */
function acquireSingleInstance() {
  if (app.requestSingleInstanceLock()) return true;
  try {
    const lockFile = path.join(app.getPath('userData'), 'SingletonLock');
    const target = fs.readlinkSync(lockFile);          // "<hostname>-<pid>"
    const pid = Number(target.split('-').pop());
    if (!pid || pid === process.pid) return false;
    process.kill(pid, 0);                              // throws when nothing is running
    return false;                                      // a live copy really is running
  } catch (err) {
    if (err && err.code === 'ESRCH') {
      for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
        try { fs.unlinkSync(path.join(app.getPath('userData'), name)); } catch (e) { /* gone */ }
      }
      return app.requestSingleInstanceLock();
    }
    return false;                                       // no lock file: not a stale one
  }
}

let win = null;
let tray = null;
let quitting = false;

if (!acquireSingleInstance()) {
  app.quit();
}
/* The `second-instance` handler lives further down, next to the deep-link router: it has to
   look at argv, because a second launch may carry a nest:// link rather than just asking for
   the window. Registering a focus-only handler here would win the race and swallow the link. */

/* The tray menu belongs to the operating system, not to the page, so it follows the OS
   locale rather than the in-app language switch. */
function osRussian() {
  return /^ru(?:[-_]|$)/i.test(app.getLocale() || '');
}

function buildTray() {
  /* A 1×1 transparent fallback keeps the app usable if tray.png is missing during dev. */
  let image = nativeImage.createFromPath(path.join(__dirname, 'tray.png'));
  if (image.isEmpty()) image = nativeImage.createEmpty();
  tray = new Tray(image);
  tray.setToolTip('Nest');
  const ru = osRussian();
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: ru ? 'Открыть Nest' : 'Open Nest', click: () => { if (win) { win.show(); win.focus(); } } },
    { type: 'separator' },
    {
      label: ru ? 'Запускать вместе с системой' : 'Start with the system',
      type: 'checkbox',
      checked: autostartEnabled(),
      click: (item) => setAutostart(item.checked),
    },
    { type: 'separator' },
    {
      label: ru ? 'Выход' : 'Quit',
      click: () => { quitting = true; app.quit(); },
    },
  ]));
  tray.on('click', () => {
    if (!win) return;
    if (win.isVisible() && !win.isMinimized()) win.hide();
    else { win.show(); win.focus(); }
  });
}

/* Autostart is a launcher entry on Linux, a login item on macOS and a registry value on
   Windows; Electron wraps all three in setLoginItemSettings. Reading it back per platform
   matters because the three answer differently (Linux reports the .desktop file's existence). */
function autostartEnabled() {
  try {
    if (process.platform === 'linux') {
      const entry = path.join(app.getPath('appData'), 'autostart', 'nest.desktop');
      return fs.existsSync(entry);
    }
    return app.getLoginItemSettings().openAtLogin;
  } catch (err) { return false; }
}

function setAutostart(enabled) {
  try {
    if (process.platform === 'linux') {
      /* Electron's setLoginItemSettings is a no-op on Linux, so the XDG entry is written by
         hand. Exec is quoted because an AppImage path can contain spaces. */
      const dir = path.join(app.getPath('appData'), 'autostart');
      const entry = path.join(dir, 'nest.desktop');
      if (!enabled) {
        try { fs.unlinkSync(entry); } catch (err) { /* not there */ }
        return true;
      }
      fs.mkdirSync(dir, { recursive: true });
      /* %U lets the desktop environment pass a URL, which is how a nest:// link reaches a
         cold launch. Hidden=false so it shows up in the usual autostart settings UI. */
      const exec = process.env.APPIMAGE || process.execPath;
      fs.writeFileSync(entry, [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Nest',
        'Comment=Family messenger',
        'Exec="' + exec + '" %U',
        'Terminal=false',
        'X-GNOME-Autostart-enabled=true',
        'StartupNotify=false',
        '',
      ].join('\n'));
      return true;
    }
    app.setLoginItemSettings({ openAtLogin: !!enabled, openAsHidden: true });
    return true;
  } catch (err) {
    return false;
  }
}

/* The tray icon is the badge: on Windows/Linux a tray has no count, so the tooltip carries
   it and the window title carries the number (the dock badge does the same on macOS). */
let unreadTotal = 0;
function setUnread(count) {
  unreadTotal = Math.max(0, Number(count) || 0);
  if (tray) {
    tray.setToolTip(unreadTotal
      ? (osRussian() ? 'Nest — непрочитанных: ' + unreadTotal : 'Nest — ' + unreadTotal + ' unread')
      : 'Nest');
    /* Linux tray icons cannot be overlaid with a number, so the title (shown by the window
       manager and Alt-Tab) is where the count is visible. */
    if (process.platform === 'linux' && win) win.setTitle(unreadTotal ? '(' + unreadTotal + ') Nest' : 'Nest');
  }
  if (process.platform === 'darwin' && app.dock) {
    app.dock.setBadge(unreadTotal ? String(unreadTotal) : '');
  }
  /* Windows taskbar overlay: draw the number onto the icon at runtime instead of shipping
     eleven PNGs. A 32×32 canvas is big enough for a two-digit count. */
  if (process.platform === 'win32' && win) {
    if (!unreadTotal) {
      win.setOverlayIcon(null, '');
    } else {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32">' +
        '<circle cx="16" cy="16" r="15" fill="#e5484d"/>' +
        '<text x="16" y="22" font-family="sans-serif" font-size="17" font-weight="700" ' +
        'fill="#fff" text-anchor="middle">' + (unreadTotal > 99 ? '99+' : unreadTotal) + '</text></svg>';
      try { win.setOverlayIcon(nativeImage.createFromDataURL(
        'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')),
        osRussian() ? 'Непрочитанных: ' + unreadTotal : unreadTotal + ' unread'); }
      catch (err) { /* an overlay is cosmetic */ }
    }
  }
}

/* Native notifications. The page's own Notification API works, but Electron's gives a click
   handler that can focus the window and route to the chat, which a bare web notification in
   a shell cannot. */
function nativeNotify(payload) {
  if (!Notification.isSupported()) return false;
  const note = new Notification({
    title: payload.title || 'Nest',
    body: payload.body || '',
    silent: !!payload.silent,
    urgency: payload.call ? 'critical' : 'normal',
  });
  note.on('click', () => {
    if (!win) return;
    win.show();
    win.focus();
    if (payload.chatId) win.webContents.send('nest:route', { chatId: payload.chatId, callId: payload.callId || null });
  });
  note.show();
  return true;
}

/* Global shortcuts: a messenger that needs the window focused to be reached is a messenger
   you stop using. Ctrl/Cmd+Shift+N toggles the window from anywhere; the search shortcut
   focuses it and asks the page to open the search box. */
function registerShortcuts() {
  const toggle = process.platform === 'darwin' ? 'Command+Shift+N' : 'Control+Shift+N';
  try {
    globalShortcut.register(toggle, () => {
      if (!win) return;
      if (win.isVisible() && !win.isMinimized() && win.isFocused()) win.hide();
      else { win.show(); win.focus(); }
    });
  } catch (err) { /* the combination is taken by the desktop environment */ }

  /* Search from anywhere: focus the window and ask the page to open its search field. */
  const search = process.platform === 'darwin' ? 'Command+Shift+F' : 'Control+Shift+F';
  try {
    globalShortcut.register(search, () => {
      if (!win) return;
      win.show();
      win.focus();
      win.webContents.send('nest:search');
    });
  } catch (err) { /* taken */ }
}

/* The setup screen, loaded from disk. It talks back through preload.js, so it can read the
   saved address, replace it, or forget it without any filesystem access of its own. */
function showSetup(errorCode) {
  if (!win) return;
  const q = errorCode ? '?error=' + encodeURIComponent(errorCode) : '';
  win.loadFile(path.join(__dirname, 'setup.html'), { search: q });
}

/* One handler for the session, registered once however many windows are opened. The header
   goes only to the app's own origin: sending it to a third-party host would be meaningless
   and would leak that this is the desktop shell. */
let tunnelHeaderInstalled = false;
function addTunnelHeader() {
  if (tunnelHeaderInstalled) return;
  tunnelHeaderInstalled = true;
  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    let origin = '';
    try { origin = new URL(details.url).origin; } catch (err) { origin = ''; }
    if (!origin || !ALLOWED_ORIGINS.has(origin)) return callback({ requestHeaders: details.requestHeaders });
    callback({ requestHeaders: Object.assign({}, details.requestHeaders, {
      'tuna-skip-browser-warning': '1',
    }) });
  });
}

/* Load the bundled UI. A query string is passed straight through, which is how a deep link
   reaches the page's own router on a cold start. */
function loadBundle(query) {
  if (!win) return;
  const suffix = query ? (query.charAt(0) === '?' ? query : '?' + query) : '';
  win.loadURL(APP_ORIGIN + '/index.html' + suffix);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 380,
    minHeight: 560,
    backgroundColor: '#0b1118',
    title: 'Nest',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'tray.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
      backgroundThrottling: false,
    },
  });

  /* Tuna puts an "are you sure?" page in front of free tunnels when the request looks like a
     browser. Its button stays disabled for five seconds and its stylesheet comes from
     fonts.cdnfonts.com, which can hang — that is what made the site look like it loaded
     forever. Tuna documents two ways past it: the header `tuna-skip-browser-warning`, or a
     User-Agent that is not a browser. This shell sends both, on every request. */
  win.webContents.setUserAgent(APP_USER_AGENT);
  addTunnelHeader();

  /* First start paints the bundled UI immediately. The chat list comes from IndexedDB, so the
     window is never an empty grey rectangle while a tunnel wakes up. */
  loadBundle();

  /* Only a failure to read the bundle itself is fatal enough to show the setup screen. A
     dead server is handled inside the page: it paints cached chats and the reconnect bar. */
  win.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame) return;
    /* -3 is ERR_ABORTED: a redirect or a reload, not a failure. */
    if (code === -3) return;
    if (!String(url || '').startsWith(APP_ORIGIN)) return;
    showSetup('BUNDLE::' + code);
  });

  /* External links open in the user's browser, never inside the app shell. */
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url, win.webContents.getURL())) return { action: 'allow' };
    shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (isAppUrl(url, win.webContents.getURL())) return;
    event.preventDefault();
    shell.openExternal(url);
  });

  /* A server redirect (the apex domain answering 308 to the tunnel) is not a navigation the
     page initiated, so `will-navigate` never sees it, and at this point the window may still
     report an empty URL. Any https hop (or a loopback one, for the dev server) is followed
     and the destination becomes a trusted origin, which is what lets the page ask for the
     microphone on the tunnel host instead of being denied. */
  win.webContents.on('will-redirect', (event, url) => {
    let parsed;
    try { parsed = new URL(url); } catch (err) { return; }
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
      event.preventDefault();
      shell.openExternal(url);
      return;
    }
    ALLOWED_ORIGINS.add(parsed.origin);
  });

  /* Closing hides to the tray instead of quitting, so a call or an upload is not killed by
     the window button. Quit is explicit (tray menu / Ctrl+Q). */
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
  });

  win.on('closed', () => { win = null; });
}

/* Permission policy: the server is the only origin allowed to use hardware, and only for
   the capabilities the app actually implements. */
function configurePermissions() {
  const allowed = new Set(['media', 'notifications', 'fullscreen', 'clipboard-sanitized-write']);
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const requestUrl = details.requestingUrl || webContents.getURL();
    if (!isAppUrl(requestUrl, webContents.getURL())) return callback(false);
    callback(allowed.has(permission));
  });

  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    /* An empty requestingOrigin means "the page itself" in Chromium's API. The page itself is
       now app://nest, which is not one of the server origins in ALLOWED_ORIGINS. */
    if (requestingOrigin &&
        !String(requestingOrigin).startsWith(APP_ORIGIN) &&
        !ALLOWED_ORIGINS.has(originOf(requestingOrigin))) return false;
    return allowed.has(permission);
  });

  /* Chromium refuses getUserMedia on a page it considers insecure. The app is served over
     HTTPS, but a local dev server on http://127.0.0.1 is exempt by spec and works too. */
  app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer');
}

app.whenReady().then(() => {
  registerAppProtocol();
  configurePermissions();
  createWindow();
  buildTray();
  registerShortcuts();
  /* A link that launched the process on Windows/Linux arrives as an argv entry, not an
     open-url event (which is macOS only). It is handled once the window exists, and by
     loading the address directly: the page may not have bound its IPC listener yet, so
     sending it a message here would race the boot. */
  const fromArgv = deepLinkFromArgv(process.argv);
  if (fromArgv && win) {
    win.webContents.once('did-finish-load', () => {
      const parsed = deepLinkToQuery(fromArgv);
      if (parsed) loadBundle(parsed);
    });
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else if (win) { win.show(); win.focus(); }
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  /* Keep running in the tray on both platforms; the tray menu is the way out. */
});

app.on('before-quit', () => { quitting = true; });

/* Deep links. The grammar is shared with the web app and the Android intent filter, so a
   link that works from a chat bubble works from the command line, a desktop shortcut and a
   notification. Only the browser's query-string form is translated here; everything else is
   handed to `nest://` and parsed by the page itself, which keeps one parser in charge. */
function deepLinkFromArgv(argv) {
  for (const arg of argv || []) {
    const value = String(arg || '');
    if (/^(?:nest|familytg):\/\//i.test(value)) return value;
    /* An https link is the form that survives a chat app and a text message, so it arrives
       here as either a path (`/folder/CODE`, which the server also redirects) or a query. The
       path is translated to the query instead of relying on the redirect, because a shortcut
       may point straight at the page URL. */
    const byPath = /^https?:\/\/[^/]+\/(folder|t|join)\/([A-Za-z0-9_-]+)\/?$/.exec(value);
    if (byPath) {
      const key = byPath[1] === 't' ? 't' : byPath[1];
      return '?' + key + '=' + encodeURIComponent(byPath[2]);
    }
    /* The same routes in their conversational form: /chat/12, /call/12, /story/7. */
    const byRoute = /^https?:\/\/[^/]+\/(chat|call|story)\/([^/?#]+)(?:\/([^/?#]+))?\/?$/.exec(value);
    if (byRoute) {
      const key = byRoute[1];
      let query = '?' + key + '=' + encodeURIComponent(byRoute[2]);
      if (key === 'chat' && byRoute[3]) query += '&message=' + encodeURIComponent(byRoute[3]);
      return query;
    }
    const m = /^https?:\/\/[^/]+\/(?:\?(.+))?$/.exec(value);
    if (m && m[1] && /(^|&)(chat|call|story|t|join|folder)=/.test(m[1])) return '?' + m[1];
  }
  return '';
}

/* The one translation from a shell-level link to the page's query form. Both the argv path
   and the running-window path use it, so a new link kind is added in exactly one place.
   Everything past this point is the page's parser: the shell only knows how to turn
   `nest://chat/12` into `/?chat=12`. */
function deepLinkToQuery(link) {
  const raw = String(link || '').trim();
  if (!raw) return '';
  if (raw.startsWith('?')) return raw;
  const body = raw.replace(/^(?:nest|familytg):\/\//i, '');
  const m = /^([a-z]+|@[a-z0-9_]+)\/?(.*)$/i.exec(body);
  if (!m) return '';
  const kind = m[1].toLowerCase();
  const rest = (m[2] || '').replace(/\/+$/, '');
  if (kind === 'chat') {
    const [chatId, messageId] = rest.split('/');
    if (!chatId) return '';
    return '?chat=' + encodeURIComponent(chatId) +
      (messageId ? '&message=' + encodeURIComponent(messageId) : '');
  }
  if (kind === 'call') return rest ? '?call=' + encodeURIComponent(rest) : '';
  if (kind === 'story') return rest ? '?story=' + encodeURIComponent(rest) : '';
  if (kind === 't') return rest ? '?t=' + encodeURIComponent(rest.replace(/^@/, '')) : '';
  if (kind === 'join') return rest ? '?join=' + encodeURIComponent(rest) : '';
  if (kind === 'folder') return rest ? '?folder=' + encodeURIComponent(rest) : '';
  /* `nest://@alex` is the same invitation to open a profile as `nest://t/alex`. */
  if (kind.startsWith('@')) {
    const username = kind.slice(1) + (rest ? '/' + rest : '');
    return '?t=' + encodeURIComponent(username.replace(/^@/, ''));
  }
  return '';
}

function routeDeepLink(link) {
  if (!win) return;
  const server = readServer();
  if (!server) return;
  const query = deepLinkToQuery(link);
  if (!query) return;
  win.show();
  win.focus();
  /* A loaded page routes the link itself (and keeps an open call alive); the setup screen or
     a cold start gets the bundled page with the query, which is what its router expects. */
  const current = win.webContents.getURL() || '';
  if (current.startsWith(APP_ORIGIN)) {
    win.webContents.send('nest:route', query);
  } else {
    loadBundle(query);
  }
}

app.setAsDefaultProtocolClient('nest');
app.setAsDefaultProtocolClient('familytg');
app.on('open-url', (event, url) => {
  event.preventDefault();
  routeDeepLink(url);
});

/* Windows/Linux: a second launch with a link reuses the running instance. */
app.on('second-instance', (_event, argv) => {
  const link = deepLinkFromArgv(argv);
  if (link) routeDeepLink(link);
  else if (win) { win.show(); win.focus(); }
});

ipcMain.handle('nest:version', () => app.getVersion());

/* Setup screen: read, write, forget the server address. Writing reloads the window into the
   new address straight away, so the button does what it says.
   `saved` is what the field starts with (the built-in address on a fresh install), and
   `canForget` hides the forget button when there is nothing of the user's own to forget. */
ipcMain.handle('nest:server:get', () => ({
  saved: readServer(),
  canForget: !!readSaved(),
  suggestion: DEFAULT_SERVER,
}));
ipcMain.handle('nest:server:set', (_event, url) => {
  const value = String(url || '').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(value)) return { ok: false, error: 'bad url' };
  writeServer(value);
  /* The bundle stays; only the proxied API origin changes. A reload re-runs the page with
     the new address without losing the local chat cache. */
  if (win) loadBundle();
  return { ok: true, url: value };
});
ipcMain.handle('nest:server:clear', () => {
  try { fs.unlinkSync(CONFIG_FILE()); } catch (err) { /* already gone */ }
  /* Back to the built-in address, not back to a blank form. */
  if (win) loadBundle();
  return { ok: true };
});
/* Read synchronously in preload, before the page runs, so native-boot.js knows the server
   origin on the very first fetch. */
ipcMain.on('nest:server:url', (event) => { event.returnValue = readServer(); });
ipcMain.handle('nest:platform', () => process.platform);

/* Health probe used by the LAN/tunnel failover. It runs here rather than in the page because
   an app:// window is a secure context and Chromium blocks a direct http:// request to the
   home address as mixed content. `net.fetch` also gets the tunnel's browser-warning header. */
ipcMain.handle('nest:ping', async (_event, url) => {
  const base = String(url || '').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await net.fetch(base + '/healthz', {
      method: 'GET',
      headers: { 'tuna-skip-browser-warning': '1', 'user-agent': APP_USER_AGENT },
      signal: controller.signal,
    });
    return res.ok || res.status === 204;
  } catch (err) {
    return false;
  } finally {
    clearTimeout(timer);
  }
});

/* The in-app updater.
 *
 * The page can only notice that the server has a newer UI; replacing a desktop package is a
 * main-process job: download the installer over the same connection, check the hash the
 * server published, then hand it to the OS and quit so Windows can replace the running files.
 *
 * The renderer only asks for an update; the main process asks the server which package belongs
 * to this build. Same-origin packages live under `/apps/`; an external release host is accepted
 * only when the server named that exact origin in the same answer. The SHA-256 check is still
 * the invariant that decides whether the bytes are installed. */
ipcMain.handle('nest:update', async (_event, payload) => {
  /* A portable build runs from a temporary extraction directory; replacing it while it runs
     would fight the extractor. Point the user at the portable file instead. */
  if (process.env.PORTABLE_EXECUTABLE_DIR) return { started: false, reason: 'portable' };

  const server = readServer();
  /* Ask the server itself what package belongs to this build. The page triggers the update
     but must not choose the bytes: with an external release host, an origin check against the
     configured server alone is no longer enough. The server's answer also carries the hash
     that is verified below. */
  let data = payload || {};
  let info = null;
  try {
    const platform = process.platform === 'win32' ? 'win32' : 'linux';
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const res = await net.fetch(server + '/api/update?platform=' + platform + '&arch=' + arch, {
      headers: { 'tuna-skip-browser-warning': '1', 'user-agent': APP_USER_AGENT },
    });
    if (res.ok) info = await res.json();
  } catch (err) { /* offline or an old server: fall back to what the page had */ }
  if (info && info.available) data = info;

  let target;
  try { target = new URL(String(data.url || ''), server + '/'); } catch (err) { return { started: false, error: 'bad url' }; }
  let base;
  try { base = new URL(server); } catch (err) { return { started: false, error: 'bad server' }; }
  /* Same-origin packages live under /apps/. A release host is allowed only when the server
     named that exact origin in the same response, which is what lets a git-only deployment
     serve the binaries without letting the renderer point at an arbitrary host. */
  let externalOrigin = '';
  if (info && info.available && info.url) {
    try { externalOrigin = new URL(String(info.url), server + '/').origin; } catch (err) { /* ignore */ }
  }
  const sameOrigin = target.origin === base.origin;
  const namedHost = !!externalOrigin && target.origin === externalOrigin;
  if (!sameOrigin && !namedHost) return { started: false, error: 'wrong origin' };
  if (sameOrigin && !target.pathname.startsWith('/apps/')) return { started: false, error: 'wrong path' };

  const name = path.basename(String(data.name || decodeURIComponent(target.pathname.split('/').pop() || 'Nest-update')));
  if (!/\.(exe|AppImage|tar\.gz)$/i.test(name)) return { started: false, error: 'bad package' };
  const file = path.join(app.getPath('temp'), name);

  try {
    const res = await net.fetch(target.href, {
      headers: { 'tuna-skip-browser-warning': '1', 'user-agent': APP_USER_AGENT },
      redirect: 'follow',
    });
    if (!res.ok) return { started: false, error: 'HTTP ' + res.status };
    const bytes = Buffer.from(await res.arrayBuffer());
    const digest = crypto.createHash('sha256').update(bytes).digest('hex');
    /* A package without a published hash is not a verifiable update. Refusing it is the
       whole point of the check: an empty string used to skip verification entirely. */
    if (!data.sha256 || String(data.sha256).toLowerCase() !== digest) {
      return { started: false, error: 'checksum' };
    }
    fs.writeFileSync(file, bytes);

    if (process.platform === 'win32') {
      if (!/\.exe$/i.test(file)) return { started: false, error: 'not an installer' };
      const failure = await shell.openPath(file);
      if (failure) return { started: false, error: failure };
      /* NSIS replaces the program files; it cannot while this process holds them open. */
      setTimeout(() => app.quit(), 1500);
      return { started: true, path: file };
    }

    if (process.platform === 'linux') {
      if (!/\.AppImage$/i.test(file)) {
        shell.showItemInFolder(file);
        return { started: false, reason: 'archive' };
      }
      fs.chmodSync(file, 0o755);
      const current = process.env.APPIMAGE;
      if (!current) {
        shell.showItemInFolder(file);
        return { started: false, reason: 'not-appimage' };
      }
      /* An AppImage is a single file the running process is executing. Wait for this process
         to exit, move the new file into place, then start it again. The script is quoted so a
         path with spaces or an apostrophe keeps working. */
      const quote = (value) => "'" + String(value).replace(/'/g, "'\\''") + "'";
      const script = path.join(app.getPath('temp'), 'nest-update.sh');
      fs.writeFileSync(script, [
        '#!/bin/sh',
        'while kill -0 ' + process.pid + ' 2>/dev/null; do sleep 1; done',
        'mv -f ' + quote(file) + ' ' + quote(current),
        'chmod +x ' + quote(current),
        quote(current) + ' >/dev/null 2>&1 &',
      ].join('\n') + '\n', { mode: 0o755 });
      spawn('/bin/sh', [script], { detached: true, stdio: 'ignore' }).unref();
      setTimeout(() => app.quit(), 400);
      return { started: true, path: file };
    }

    shell.showItemInFolder(file);
    return { started: false, reason: 'unsupported' };
  } catch (err) {
    return { started: false, error: String(err && err.message ? err.message : err) };
  }
});

/* The release page has cards and relative links, so it belongs in the user's browser rather
   than in an app:// window. Only ordinary web URLs are allowed through. */
ipcMain.handle('nest:open-external', async (_event, raw) => {
  let url;
  try { url = new URL(String(raw || '')); } catch (err) { return false; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  await shell.openExternal(url.href);
  return true;
});

/* Unread count, pushed by the page whenever the totals change. `send` (not `handle`) because
   the page must never wait on the shell to paint the chat list. */
ipcMain.on('nest:badge', (_event, count) => setUnread(count));

/* A native notification, requested by the page when a message arrives in the background.
   `false` means the shell could not post one and the page's own Notification fallback should
   take over. */
ipcMain.handle('nest:notify', (_event, payload) => nativeNotify(payload || {}));

/* Autostart, read and written from the settings screen. */
ipcMain.handle('nest:autostart:get', () => autostartEnabled());
ipcMain.handle('nest:autostart:set', (_event, enabled) => setAutostart(!!enabled));

/* The search shortcut needs the page to open the search box; the shell cannot draw it. */
ipcMain.handle('nest:focus', () => { if (win) { win.show(); win.focus(); } return true; });
