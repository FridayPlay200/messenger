import { firefox } from 'playwright';

/* The update path has three parts and only the first is easy to fake:
   1. /api/version answers with a build id and no caching,
   2. a page whose baked id differs shows the reload banner,
   3. pressing it reloads into the served build.

   Step 2 is driven by intercepting /api/version in the browser, because the running server
   obviously serves the same bytes it is serving this page. That is exactly the situation a
   phone sees after `git pull` while a tab was left open. */

const R = process.env.R || 'http://127.0.0.1:4010';
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };

const post = async (p, body) => {
  const r = await fetch(R + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};

console.log('\n== the endpoint ==');
const vres = await fetch(R + '/api/version');
const version = await vres.json();
ok('/api/version is reachable', vres.status === 200, 'status=' + vres.status);
ok('the response is never cached', /no-store/.test(vres.headers.get('cache-control') || ''), vres.headers.get('cache-control'));
ok('it carries a build id', typeof version.build === 'string' && version.build.length >= 6, version.build);
ok('it carries the package version', /^\d+\.\d+/.test(version.version || ''), version.version);

const again = await (await fetch(R + '/api/version')).json();
ok('two calls agree while nothing changed', again.build === version.build, version.build + ' / ' + again.build);

/* Thumbnails are the one capability that fails silently by design: without ffmpeg everything
   still works, just slower and with bigger downloads. That made "why are there no thumbnails?"
   undiagnosable from a phone, and the old probe made it worse — `execFileSync(..., {stdio:
   'ignore'})` returns null, so `null && true` reported "not found" even on a working install
   and re-probed on every single request. The status object is what turns that into an answer. */
console.log('\n== the thumbnail capability is reported ==');
ok('the version payload carries a thumbs status', !!version.thumbs && typeof version.thumbs.available === 'boolean',
  JSON.stringify(version.thumbs));
ok('a missing or working ffmpeg is explained, not just denied',
  version.thumbs.available === true || (typeof version.thumbs.reason === 'string' && version.thumbs.reason.length > 0),
  JSON.stringify(version.thumbs));
/* This machine has ffmpeg, so the positive branch has to be the one exercised: a probe that
   always says "no" would pass the check above. */
if (version.thumbs.available) {
  ok('the reported state survives a second request', (await (await fetch(R + '/api/version')).json()).thumbs.available === true);
}

console.log('\n== the page knows its own build ==');
const tag = String(Date.now()).slice(-7);
const A = (await post('/api/register', { username: 'ua' + tag, displayName: 'Ann', password: 'test1234' })).d;
await post('/api/chats', { type: 'dm', username: 'ua' + tag }, A.token);

const browser = await firefox.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
await page.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.chat-item', { timeout: 20000 });

const baked = await page.evaluate(() => {
  const s = document.querySelector('script[src*="/app.js"]');
  const m = /[?&]v=([a-z0-9]+)/i.exec(s.getAttribute('src') || '');
  return { src: s.getAttribute('src'), hash: m ? m[1] : null };
});
ok('the shell versions app.js', !!baked.hash, baked.src);
ok('that hash is the build the server reports', baked.hash === version.build, baked.hash + ' vs ' + version.build);

/* The update check compares `/api/version`'s build against the `?v=` the page was served with.
   If the build is a hash of app.js alone, a deploy that only changes index.html (where all the
   CSS lives) leaves both values untouched and every open tab says "up to date" while the page
   it renders is old. The hash therefore has to cover the shell too. This checks the property
   rather than the implementation: the reported build must be a function of the shell as well
   as the bundle, which is observable as "not simply the app.js hash". */
const appHash = await (async () => {
  const res = await fetch(R + '/app.js');
  const bytes = Buffer.from(await res.arrayBuffer());
  return (await import('node:crypto')).createHash('sha256').update(bytes).digest('hex').slice(0, 12);
})();
ok('the build covers index.html, not just app.js', version.build !== appHash,
  'build ' + version.build + ' vs app.js-only ' + appHash);

const hiddenFirst = await page.evaluate(() => document.getElementById('updateBanner').hidden);
ok('the banner is hidden while the build matches', hiddenFirst === true, 'hidden=' + hiddenFirst);

console.log('\n== a stale tab is told to reload ==');
/* Pretend the phone was redeployed: the endpoint now answers with different bytes. */
await page.route('**/api/version', (route) => route.fulfill({
  status: 200,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify({ build: 'deadbeefcafe', version: '4.9.9' }),
}));
/* The check runs on a visibility flip, so do the cheapest thing a returning user does. */
await page.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
});
await page.waitForTimeout(1200);

const banner = await page.evaluate(() => {
  const el = document.getElementById('updateBanner');
  return {
    hidden: el.hidden,
    text: (el.querySelector('span') || {}).textContent || '',
    icon: (el.querySelector('use') || {}).getAttribute ? el.querySelector('use').getAttribute('href') : '',
  };
});
ok('the banner appears for a different build', banner.hidden === false, 'hidden=' + banner.hidden);
ok('it shows the new version number', /4\.9\.9/.test(banner.text), banner.text);
ok('it says reload, not download', /reload/i.test(banner.text), banner.text);
ok('it uses the refresh icon', banner.icon === '#i-refresh', banner.icon);

console.log('\n== same build again is silent ==');
await page.unroute('**/api/version');
await page.evaluate(() => document.getElementById('updateBanner').hidden = true);
await page.route('**/api/version', (route) => route.fulfill({
  status: 200,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify({ build: baked.hash, version: '4.1.0' }),
}));
await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
await page.waitForTimeout(1200);
const quiet = await page.evaluate(() => document.getElementById('updateBanner').hidden);
ok('an unchanged build does not nag', quiet === true, 'hidden=' + quiet);

console.log('\n== the service worker is ready to hand over ==');
const sw = await page.evaluate(async () => {
  const reg = await navigator.serviceWorker.getRegistration();
  return { hasReg: !!reg, controller: !!navigator.serviceWorker.controller };
});
ok('a service worker is registered', sw.hasReg, JSON.stringify(sw));

const swSource = await (await fetch(R + '/sw.js')).text();
ok('sw.js handles skip-waiting', /skip-waiting/.test(swSource));
ok('sw.js reloads clients on activate', /clients\.claim|controllerchange/.test(swSource));

console.log('\n== errors ==');
ok('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
