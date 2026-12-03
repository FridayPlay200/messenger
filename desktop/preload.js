'use strict';

/* The renderer is an ordinary web page with contextIsolation on and no Node access.
   This bridge exposes exactly the facts and actions the UI needs: three read-only ones
   (how to adapt the UI, for example hiding "Add to home screen" inside the desktop app)
   and the server address, which the setup screen reads and writes. Nothing here can touch
   the filesystem, the shell or IPC outside these channels.

   Two of these are one-way: `badge` and `notify` push a fact to the shell and never wait
   for an answer, so a message arriving never blocks on the main process. */

const { contextBridge, ipcRenderer } = require('electron');

/* Listeners are wrapped so the page receives only the payload, never the Electron event
   object (which carries a `sender` that can IPC back into the shell). */
function on(channel) {
  return (handler) => {
    if (typeof handler !== 'function') return () => {};
    const wrapped = (_event, payload) => handler(payload);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  };
}

contextBridge.exposeInMainWorld('nestDesktop', {
  isDesktop: true,
  platform: process.platform,
  arch: process.arch,
  /* Read before the page's scripts run. native-boot.js uses it to point /api, /media and
     /socket.io at the phone server while the UI itself is served from app://nest. */
  serverUrl: ipcRenderer.sendSync('nest:server:url'),
  version: () => ipcRenderer.invoke('nest:version'),
  getServer: () => ipcRenderer.invoke('nest:server:get'),
  setServer: (url) => ipcRenderer.invoke('nest:server:set', url),
  clearServer: () => ipcRenderer.invoke('nest:server:clear'),
  /* The page runs on a secure app:// origin, so Chromium refuses a direct http:// probe of
     the home LAN address as mixed content. The main process has no such restriction and can
     check both routes for the LAN/tunnel failover. */
  ping: (url) => ipcRenderer.invoke('nest:ping', url),

  /* A native package update: the page asks the main process to download and launch the
     installer that matches the server's build. Resolves to `{ started, reason?, error? }`. */
  installUpdate: (payload) => ipcRenderer.invoke('nest:update', payload),
  /* The release page is a normal web page; open it in the user's browser. */
  openExternal: (url) => ipcRenderer.invoke('nest:open-external', url),

  /* Unread badge on the dock/taskbar/tray. One-way on purpose. */
  badge: (count) => ipcRenderer.send('nest:badge', Number(count) || 0),

  /* A native notification with a click handler that focuses the window and opens the chat.
     Resolves `true` when the shell posted it, `false` when the page should fall back. */
  notify: (payload) => ipcRenderer.invoke('nest:notify', payload),

  /* Start with the system. */
  getAutostart: () => ipcRenderer.invoke('nest:autostart:get'),
  setAutostart: (enabled) => ipcRenderer.invoke('nest:autostart:set', enabled),

  /* Window focus, for the page's own "bring to front" paths. */
  focus: () => ipcRenderer.invoke('nest:focus'),

  /* A deep link that launched the shell or arrived while it was running. The page routes it
     through the same parser it uses for Android and the browser. */
  onRoute: on('nest:route'),
  /* The global search shortcut was pressed. */
  onSearch: on('nest:search'),
});
