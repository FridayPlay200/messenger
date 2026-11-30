'use strict';

/* The renderer is an ordinary web page with contextIsolation on and no Node access.
   This bridge exposes exactly the facts and actions the UI needs: three read-only ones
   (how to adapt the UI, for example hiding "Add to home screen" inside the desktop app)
   and the server address, which the setup screen reads and writes. Nothing here can touch
   the filesystem, the shell or IPC outside these channels. */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nestDesktop', {
  isDesktop: true,
  platform: process.platform,
  version: () => ipcRenderer.invoke('nest:version'),
  getServer: () => ipcRenderer.invoke('nest:server:get'),
  setServer: (url) => ipcRenderer.invoke('nest:server:set', url),
  clearServer: () => ipcRenderer.invoke('nest:server:clear'),
});
