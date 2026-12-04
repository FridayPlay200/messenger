import { firefox } from 'playwright';
const R = process.env.R || 'http://127.0.0.1:4010';
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };
const post = async (p, body, token) => {
  const r = await fetch(R + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};
const tag = String(Date.now()).slice(-7);
const A = (await post('/api/register', { username: 'off' + tag, displayName: 'Ann', password: 'test1234' })).d;
const B = (await post('/api/register', { username: 'ofg' + tag, displayName: 'Bob', password: 'test1234' })).d;
const dm = (await post('/api/chats', { type: 'dm', username: 'ofg' + tag }, A.token)).d.chat;
await post('/api/chats/' + dm.id + '/messages', { type: 'text', text: 'stays visible' }, B.token);

const b = await firefox.launch();
const ctx = await b.newContext({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(e.message));
await p.goto(R + '/', { waitUntil: 'domcontentloaded' });
await p.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
await p.goto(R + '/', { waitUntil: 'load' });
await p.waitForSelector('#app:not([hidden])', { timeout: 20000 });
await p.waitForTimeout(2500);

console.log('\n== offline reload ==');
const cached = await p.evaluate(async () => {
  const paths = [];
  for (const name of await caches.keys()) {
    const cache = await caches.open(name);
    for (const req of await cache.keys()) paths.push(new URL(req.url).pathname);
  }
  return paths;
});
const needs = ['/app.js', '/i18n.js', '/local-db.js', '/qrcode.js', '/native-boot.js'];
ok('every script the shell loads is cached', needs.every((x) => cached.includes(x)), JSON.stringify(cached.sort()));
await ctx.setOffline(true);
await p.reload({ waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2500);
const off = await p.evaluate(() => ({
  app: !document.getElementById('app').hidden,
  auth: !document.getElementById('auth').hidden,
  token: !!localStorage.getItem('nest_token'),
  chats: document.querySelectorAll('#chatList > .chat-item').length,
  bar: !document.getElementById('connBar').hidden,
  barText: document.getElementById('connBar').textContent,
  offlineClass: /saved chats/i.test(document.getElementById('connBar').textContent || ''),
}));
ok('the session survives an offline reload', off.token, 'token ' + off.token);
ok('the app is shown, not the login screen', off.app && !off.auth, JSON.stringify({ app: off.app, auth: off.auth }));
ok('cached chats are still listed', off.chats >= 1, 'rows ' + off.chats);
ok('the bar says it is offline', off.bar && /saved chats/i.test(off.barText), off.barText);
ok('the bar stays up while offline', off.offlineClass);

console.log('\n== back online ==');
await ctx.setOffline(false);
await p.waitForTimeout(7000);
const on = await p.evaluate(() => ({
  bar: !document.getElementById('connBar').hidden,
  barText: document.getElementById('connBar').textContent,
  offlineClass: /saved chats/i.test(document.getElementById('connBar').textContent || ''),
  token: !!localStorage.getItem('nest_token'),
}));
ok('the bar clears when the server answers', !on.bar || !/saved chats/i.test(on.barText), JSON.stringify(on));
ok('the offline wording is gone', !on.offlineClass);

console.log('\n== a real 401 still signs you out ==');
await p.evaluate(() => localStorage.setItem('nest_token', 'not-a-real-token'));
await p.reload({ waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2500);
const out = await p.evaluate(() => ({
  auth: !document.getElementById('auth').hidden,
  app: !document.getElementById('app').hidden,
  token: !!localStorage.getItem('nest_token'),
}));
ok('an invalid token shows the login screen', out.auth && !out.app, JSON.stringify(out));
ok('and the bad token is dropped', !out.token);

console.log('\n== errors ==');
ok('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log(`\n${pass} passed, ${fail} failed`);
await b.close();
process.exit(fail ? 1 : 0);
