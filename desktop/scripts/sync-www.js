'use strict';

/* Copy the web UI into desktop/www so the packaged app has the page on disk.
 *
 * The desktop shell no longer loads the tunnel address: app://nest serves this folder, and
 * only /api, /media and /socket.io are proxied to the phone server. Running this before
 * `electron .` and before electron-builder keeps the bundle and the source in step. */

const fs = require('fs');
const path = require('path');
const { compute } = require('../../tools/build-hash');

const source = path.resolve(__dirname, '..', '..', 'public');
const target = path.resolve(__dirname, '..', 'www');
const pkg = require('../package.json');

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

/* The shell's own identity, baked next to the files it describes. The packaged app reads
 * this instead of the `app.js?v=` query a browser sees: a native page has no query at all,
 * and even if it did, the bytes came from the package rather than the server. Comparing
 * this value with `/api/version.shell` is what lets the app notice that the server has a
 * newer UI and offer the matching package. */
const build = compute(target);
fs.writeFileSync(path.join(target, 'build.json'), JSON.stringify({
  version: pkg.version,
  build,
  builtAt: new Date().toISOString(),
}, null, 2) + '\n');
console.log('sync-www: copied ' + source + ' -> ' + target + ' (build ' + build + ')');
