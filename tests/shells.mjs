import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/* The shells cannot be driven from a browser suite, but their source can still be checked:
   every JavaScript entry point is parsed by the same engine that will run it, and the three
   Java files are compiled against the platform android.jar with the small Capacitor stubs in
   tests/java-stubs. That catches the class of mistake a web test cannot see — a typo in a
   method name, a missing import, an API used below its level. */

const root = resolve(import.meta.dirname, '..');
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };

console.log('\n== JavaScript entry points parse ==');
for (const file of ['server.js', 'public/app.js', 'public/sw.js', 'desktop/main.js', 'desktop/preload.js']) {
  let error = null;
  try { execFileSync(process.execPath, ['--check', join(root, file)], { stdio: 'pipe' }); }
  catch (err) { error = String(err.stderr || err.message).trim().split('\n')[0]; }
  ok(file + ' parses', !error, error || '');
}

/* The bootstrap is plain browser code, so it is exercised in a VM with a deliberately hostile
   global (a getter-only WebSocket) by its own test. Running it here keeps one command covering
   every shell entry point. */
console.log('\n== bundle identity ==');
const publicBuild = execFileSync(process.execPath, [join(root, 'tools/build-hash.js'), join(root, 'public')])
  .toString().trim();
for (const dir of ['desktop/www', 'mobile/www']) {
  const file = join(root, dir, 'build.json');
  let build = null;
  try { build = JSON.parse(readFileSync(file, 'utf8')).build; } catch (err) { /* missing or corrupt */ }
  ok(dir + ' carries a build stamp', !!build, build || 'missing build.json');
  ok(dir + ' matches public/ (run sync:www after editing public/)', build === publicBuild,
    'bundle=' + build + ' public=' + publicBuild);
}

console.log('\n== the native bootstrap ==');
let bootstrapError = null;
try { execFileSync(process.execPath, [join(root, 'tests/native-boot.mjs')], { stdio: 'pipe' }); }
catch (err) {
  bootstrapError = String(err.stdout || err.stderr || err.message).trim().split('\n').slice(-1)[0];
}
ok('survives a locked-down WebSocket and still rewrites media URLs', !bootstrapError, bootstrapError || '');

/* Android's SDK is not part of the repository, so look where it actually is: the environment,
   the generated project's local.properties, and the SDK bundled with Unity on this machine. */
function androidJar() {
  const candidates = [];
  for (const key of ['ANDROID_HOME', 'ANDROID_SDK_ROOT']) {
    if (process.env[key]) candidates.push(process.env[key]);
  }
  const local = join(root, 'mobile/android/local.properties');
  if (existsSync(local)) {
    const line = readFileSync(local, 'utf8').split('\n').find((l) => /^sdk\.dir=/.test(l));
    if (line) candidates.push(line.slice('sdk.dir='.length).trim());
  }
  candidates.push('/home/alexandr/Unity/Hub/Editor/6000.5.7f1/Editor/Data/PlaybackEngines/AndroidPlayer/SDK');
  for (const sdk of candidates) {
    const platforms = join(sdk, 'platforms');
    if (!existsSync(platforms)) continue;
    const versions = readdirSync(platforms).filter((v) => /^android-\d+/.test(v)).sort((a, b) => {
      const n = (v) => Number(v.replace(/^android-/, '').split('.')[0]);
      return n(b) - n(a);
    });
    for (const v of versions) {
      const jar = join(platforms, v, 'android.jar');
      if (existsSync(jar)) return jar;
    }
  }
  return null;
}

console.log('\n== the native bridge compiles ==');
const jar = androidJar();
if (!jar) {
  /* Honest skip rather than a false pass: without android.jar there is nothing to compile
     against, and the README says the build happens on a machine with the SDK. */
  console.log('  skip no android.jar (set ANDROID_HOME to enable the Java check)');
} else {
  const out = mkdtempSync(join(tmpdir(), 'nest-javac-'));
  try {
    const stubs = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.java')) stubs.push(full);
      }
    };
    walk(join(root, 'tests/java-stubs'));
    const sources = readdirSync(join(root, 'mobile/native/android/java/ru/newvisual/nest'))
      .filter((f) => f.endsWith('.java'))
      .map((f) => join(root, 'mobile/native/android/java/ru/newvisual/nest', f));
    let error = null;
    try {
      execFileSync('javac', ['-source', '17', '-target', '17', '-Xlint:-options', '-classpath', jar, '-d', out, ...stubs, ...sources], { stdio: 'pipe' });
    } catch (err) {
      error = String(err.stderr || err.message).trim().split('\n').slice(0, 8).join('\n');
    }
    ok('every native Android source compiles', !error, error || ('android.jar=' + jar));
    /* PiP is a manifest declaration as well as code: the activity must opt in or Android
       refuses the window even though the Java calls succeed. */
    const manifest = readFileSync(join(root, 'mobile/AndroidManifest.template.xml'), 'utf8');
    ok('the manifest declares Picture-in-Picture', /android:supportsPictureInPicture="true"/.test(manifest));
    ok('the activity is resizable for the small window', /android:resizeableActivity="true"/.test(manifest));
    /* The updater is three declarations deep: the permission that makes the "unknown apps"
       switch appear, the provider that turns the downloaded file into a content:// URI, and
       the paths entry that lets the provider serve it. A missing one fails only on a phone. */
    ok('the manifest allows installing the downloaded update',
      /android\.permission\.REQUEST_INSTALL_PACKAGES/.test(manifest) &&
      /androidx\.core\.content\.FileProvider/.test(manifest));
    const paths = readFileSync(join(root, 'mobile/native/android/res/xml/file_paths.xml'), 'utf8');
    ok('FileProvider can read the updater download directory',
      /external-files-path[^>]*path="Download\/"/.test(paths));
    /* A closed app can only ring when the foreground watcher is both allowed and declared. */
    ok('the background call watcher is declared',
      /android\.permission\.FOREGROUND_SERVICE_REMOTE_MESSAGING/.test(manifest) &&
      /android:name="\.CallWatchService"/.test(manifest) &&
      /android:foregroundServiceType="remoteMessaging"/.test(manifest));
    /* A reboot stops sticky services until something starts them again. */
    ok('the background call watcher restarts after boot',
      /android\.permission\.RECEIVE_BOOT_COMPLETED/.test(manifest) &&
      /android:name="\.CallWatchBootReceiver"/.test(manifest) &&
      /android\.intent\.action\.BOOT_COMPLETED/.test(manifest));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
