'use strict';

/* Nest desktop shell.

   Two jobs only:
   - load the server in a window that behaves like an app (tray, single instance, deep links);
   - grant microphone/camera/notifications when the page asks, instead of letting Chromium
     deny them silently, which is what makes a freshly installed desktop build look broken.

   Everything else is the same web app the phone loads, so there is one UI to maintain. */

const { app, BrowserWindow, Menu, Tray, shell, ipcMain, nativeImage, session } = require('electron');
const path = require('path');

/* Override with NEST_URL when testing against a local server. */
const APP_URL = String(process.env.NEST_URL || 'https://newvisual.ru').replace(/\/+$/, '');

function originOf(url) {
  try { return new URL(url).origin; } catch (err) { return ''; }
}

/* The page may legitimately live on more than one origin: `newvisual.ru` is an HTTP
   redirect to the tunnel (`*.tuna.am`), and the WebView follows it. Permissions are tied to
   the origin the page finally runs on, so the allow-list starts with the configured address
   and grows only when the app itself navigates onwards. `NEST_ALLOW` can pin extra hosts
   (comma separated) for a setup whose redirect lands somewhere unexpected. */
const ALLOWED_ORIGINS = new Set([originOf(APP_URL)]);
for (const extra of String(process.env.NEST_ALLOW || '').split(',')) {
  const origin = originOf(extra.trim());
  if (origin) ALLOWED_ORIGINS.add(origin);
}

/* True when `url` belongs to the app: an allowed origin, or a new https origin reached by
   navigating from one. The second case is what makes the apex → tunnel redirect work. */
function isAppUrl(url, fromUrl) {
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

let win = null;
let tray = null;
let quitting = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
}

function buildTray() {
  /* A 1×1 transparent fallback keeps the app usable if tray.png is missing during dev. */
  let image = nativeImage.createFromPath(path.join(__dirname, 'tray.png'));
  if (image.isEmpty()) image = nativeImage.createEmpty();
  tray = new Tray(image);
  tray.setToolTip('Nest');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Nest', click: () => { if (win) { win.show(); win.focus(); } } },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => { quitting = true; app.quit(); },
    },
  ]));
  tray.on('click', () => {
    if (!win) return;
    if (win.isVisible() && !win.isMinimized()) win.hide();
    else { win.show(); win.focus(); }
  });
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

  win.loadURL(APP_URL);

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
    /* An empty requestingOrigin means "the page itself" in Chromium's API. */
    if (requestingOrigin && !ALLOWED_ORIGINS.has(originOf(requestingOrigin))) return false;
    return allowed.has(permission);
  });

  /* Chromium refuses getUserMedia on a page it considers insecure. The app is served over
     HTTPS, but a local dev server on http://127.0.0.1 is exempt by spec and works too. */
  app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer');
}

app.whenReady().then(() => {
  configurePermissions();
  createWindow();
  buildTray();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else if (win) { win.show(); win.focus(); }
  });
});

app.on('window-all-closed', () => {
  /* Keep running in the tray on both platforms; the tray menu is the way out. */
});

app.on('before-quit', () => { quitting = true; });

/* Deep links: nest://chat/12 → /?chat=12 */
app.setAsDefaultProtocolClient('nest');
app.on('open-url', (event, url) => {
  event.preventDefault();
  const m = /^nest:\/\/chat\/(\d+)/.exec(url);
  if (m && win) {
    win.show();
    win.loadURL(APP_URL + '/?chat=' + m[1]);
  }
});

ipcMain.handle('nest:version', () => app.getVersion());
ipcMain.handle('nest:platform', () => process.platform);
