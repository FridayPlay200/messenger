'use strict';

/* Copy the web UI into desktop/www so the packaged app has the page on disk.
 *
 * The desktop shell no longer loads the tunnel address: app://nest serves this folder, and
 * only /api, /media and /socket.io are proxied to the phone server. Running this before
 * `electron .` and before electron-builder keeps the bundle and the source in step. */

const fs = require('fs');
const path = require('path');

const source = path.resolve(__dirname, '..', '..', 'public');
const target = path.resolve(__dirname, '..', 'www');

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    /* The service worker is pointless in a bundle that is already local, and a stale copy
       can shadow the freshly copied files. */
    if (entry.name === 'sw.js') continue;
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else if (entry.isFile()) fs.copyFileSync(src, dst);
  }
}

if (!fs.existsSync(source)) {
  console.error('sync-www: missing source directory ' + source);
  process.exit(1);
}

fs.rmSync(target, { recursive: true, force: true });
copyDir(source, target);
console.log('sync-www: copied ' + source + ' -> ' + target);
