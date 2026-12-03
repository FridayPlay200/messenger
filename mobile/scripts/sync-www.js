'use strict';

/* Copy the web UI into mobile/www before `cap sync`.
 *
 * Capacitor used to be pointed at the tunnel with `server.url`, which meant the APK was an
 * empty shell: no UI without a network, and every launch waited for the tunnel. The bundle is
 * now part of the APK; only /api, /media and /socket.io are sent to the server chosen in
 * Server connection (public/native-boot.js rewrites those paths at runtime). */

const fs = require('fs');
const path = require('path');
const { compute } = require('../../tools/build-hash');

const source = path.resolve(__dirname, '..', '..', 'public');
const target = path.resolve(__dirname, '..', 'www');
const pkg = require('../package.json');

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    /* The service worker is redundant inside the APK and can cache the local origin in ways
       that survive an app update. */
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

/* The APK's own identity, next to the files it describes. A native page has no `app.js?v=`
 * query, so this is what the update check compares with the server's `/api/version.shell`.
 * See desktop/scripts/sync-www.js and tools/build-hash.js. */
const build = compute(target);
fs.writeFileSync(path.join(target, 'build.json'), JSON.stringify({
  version: pkg.version,
  build,
  builtAt: new Date().toISOString(),
}, null, 2) + '\n');
console.log('sync-www: copied ' + source + ' -> ' + target + ' (build ' + build + ')');
