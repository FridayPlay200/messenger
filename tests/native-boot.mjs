import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import vm from 'node:vm';

/* Regression test for the native bootstrap. It caught a real outage: in Electron the global
   WebSocket is exposed through a getter, so `w.WebSocket = wrapped` throws in strict mode.
   That exception used to abort the rest of native-boot.js, leaving the URL rewriter, the
   media token and the failover helpers undefined. Avatars, stickers and GIFs then requested
   the local bundle origin and the server answered 401.

   The test runs the real file in a VM with exactly that shape, so a future wrapper that can
   throw again fails here instead of on a user's phone. */

const root = resolve(import.meta.dirname, '..');
const source = readFileSync(join(root, 'public/native-boot.js'), 'utf8');

let pass = 0, fail = 0;
const ok = (n, c, e) => {
  if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); }
  else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); }
};

function FakeWebSocket() {}

function makeContext({ desktop }) {
  const values = new Map([
    ['nest_token', 'tok123'],
    ['nest_server', 'https://server.test'],
  ]);
  const storage = {
    getItem: (key) => (values.has(String(key)) ? values.get(String(key)) : null),
    setItem: (key, value) => values.set(String(key), String(value)),
    removeItem: (key) => values.delete(String(key)),
  };
  const calls = [];
  const sandbox = {
    console,
    URL,
    setTimeout,
    clearTimeout,
    localStorage: storage,
    sessionStorage: storage,
    fetch: (input, init) => {
      calls.push(String(input));
      return Promise.resolve({ ok: true, status: 200 });
    },
    XMLHttpRequest: function XMLHttpRequest() {},
  };
  sandbox.XMLHttpRequest.prototype.open = function open() {};
  sandbox.window = sandbox;
  sandbox.calls = calls;
  if (desktop) {
    sandbox.nestDesktop = {
      isDesktop: true,
      serverUrl: 'https://server.test',
      ping: async () => true,
    };
  } else {
    /* The Android WebView exposes androidBridge before Capacitor's JS finishes loading. */
    sandbox.androidBridge = {};
  }
  /* The exact trap: a global constructor with a getter and no setter, not configurable.
     Assignment throws in strict mode; defineProperty throws too. */
  Object.defineProperty(sandbox, 'WebSocket', {
    configurable: false,
    enumerable: true,
    get() { return FakeWebSocket; },
  });
  vm.createContext(sandbox);
  return sandbox;
}

console.log('\n== native bootstrap survives a locked WebSocket global ==');

const desktop = makeContext({ desktop: true });
vm.runInContext(source, desktop, { filename: 'native-boot.js' });

ok('bootstrap marks the desktop shell native', desktop.NEST_NATIVE === true);
ok('the failover helper is installed', typeof desktop.nestResolveServer === 'function');
ok('the server-switch helper is installed', typeof desktop.nestApplyServer === 'function');
ok('the connection info helper is installed', typeof desktop.nestConnectionInfo === 'function');
ok('the request wrapper is installed', desktop.fetch !== undefined && desktop.fetch.name !== 'fetch',
  'fetch name: ' + String(desktop.fetch && desktop.fetch.name));
ok('an avatar URL gets the session token', desktop.nestUrl('/media/abc') === '/media/abc?token=tok123',
  desktop.nestUrl('/media/abc'));
ok('a GIF URL gets the session token', desktop.nestUrl('/api/gifs/hello?x=1') === '/api/gifs/hello?x=1&token=tok123',
  desktop.nestUrl('/api/gifs/hello?x=1'));
ok('a bundle asset stays local and untokenised', desktop.nestUrl('/app.js') === '/app.js',
  desktop.nestUrl('/app.js'));

const android = makeContext({ desktop: false });
vm.runInContext(source, android, { filename: 'native-boot.js' });

ok('bootstrap marks the Android shell native', android.NEST_NATIVE === true);
ok('Android media points at the server', android.nestUrl('/media/abc') === 'https://server.test/media/abc?token=tok123',
  android.nestUrl('/media/abc'));
ok('Android GIFs point at the server', android.nestUrl('/api/gifs/hello') === 'https://server.test/api/gifs/hello?token=tok123',
  android.nestUrl('/api/gifs/hello'));

const rewritten = await android.fetch('/api/chats');
ok('the fetch wrapper rewrites a server path', rewritten.ok === true && android.calls.includes('https://server.test/api/chats'),
  android.calls.join(', '));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
