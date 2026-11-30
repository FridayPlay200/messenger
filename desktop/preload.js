'use strict';

/* The renderer is an ordinary web page with contextIsolation on and no Node access.
   This bridge exposes exactly three read-only facts the UI can use to adapt (for example
   hiding "Add to home screen" inside the desktop app). Nothing here can touch the
   filesystem, the shell or IPC outside these channels. */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nestDesktop', {
  isDesktop: true,
  platform: process.platform,
  version: () => ipcRenderer.invoke('nest:version'),
});
