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
const ORIGIN = (() => {
  try { return new URL(APP_URL).origin; } catch (err) { return APP_URL; }
})();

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
    try {
      if (new URL(url).origin === ORIGIN) return { action: 'allow' };
    } catch (err) { /* malformed */ }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    try {
      if (new URL(url).origin === ORIGIN) return;
    } catch (err) { /* malformed */ }
    event.preventDefault();
    shell.openExternal(url);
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
    let origin = '';
    try { origin = new URL(details.requestingUrl || webContents.getURL()).origin; } catch (err) { origin = ''; }
    if (origin !== ORIGIN) return callback(false);
    callback(allowed.has(permission));
  });

  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (requestingOrigin && requestingOrigin !== ORIGIN) return false;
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
