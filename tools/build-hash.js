'use strict';

/* One build id for the UI, computed identically by the server and by the two native
 * sync scripts.
 *
 * The web build uses a hash of every file the shell loads before the first paint, service
 * worker included. The native shells bundle the same files but deliberately leave the service
 * worker out (there is nothing to precache locally), so they need a hash over the subset that
 * really is inside the package. If the two sides disagreed, every native launch would either
 * offer an update it already has or never notice one.
 *
 * `build-files.json` is the single list, read by both this module and anything that wants to
 * know which bytes make up the UI.
 *
 * Usage:
 *   node tools/build-hash.js            # hash ./public
 *   node tools/build-hash.js desktop/www
 *   node tools/build-hash.js desktop/www --json
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FILES = JSON.parse(fs.readFileSync(path.join(ROOT, 'build-files.json'), 'utf8'));

/* The server caches file hashes by mtime and size elsewhere; this helper is used at build
 * time and on the update endpoint, where the files are read once. */
function hashFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/* `directory` is a folder that contains the files named in build-files.json. The hash is the
 * same construction the server has used since the update bar: hash every file, join with a
 * colon, hash that string, keep twelve hex characters. */
function compute(directory) {
  const dir = path.resolve(directory);
  const parts = FILES.map((name) => {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) throw new Error('build-hash: missing ' + file);
    return hashFile(file);
  });
  return crypto.createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 12);
}

module.exports = { FILES, compute, hashFile };

if (require.main === module) {
  const args = process.argv.slice(2).filter((arg) => arg !== '--json');
  const directory = args[0] || path.join(ROOT, 'public');
  const asJson = process.argv.includes('--json');
  try {
    const build = compute(directory);
    if (asJson) process.stdout.write(JSON.stringify({ build, directory: path.resolve(directory) }) + '\n');
    else process.stdout.write(build + '\n');
  } catch (err) {
    process.stderr.write(String(err && err.message ? err.message : err) + '\n');
    process.exit(1);
  }
}
