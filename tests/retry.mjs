import { firefox } from 'playwright';

const R = process.env.R || 'http://127.0.0.1:4010';
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };
const post = async (p, body, token) => {
  const r = await fetch(R + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};
const get = async (p, token) => {
  const r = await fetch(R + p, { headers: { Authorization: 'Bearer ' + token } });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};

const tag = String(Date.now()).slice(-7);
const A = (await post('/api/register', { username: 'fa' + tag, displayName: 'Ann', password: 'test1234' })).d;
const B = (await post('/api/register', { username: 'fb' + tag, displayName: 'Bob', password: 'test1234' })).d;
const dm = (await post('/api/chats', { type: 'dm', username: 'fb' + tag }, A.token)).d.chat;

const b = await firefox.launch();
const ctx = await b.newContext({ viewport: { width: 420, height: 800 } });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
await page.goto(R + '/');
await page.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
await page.reload();
await page.waitForSelector('#chatList > .chat-item');
await page.evaluate(() => document.querySelector('#chatList > .chat-item').click());
await page.waitForTimeout(800);

console.log('\n== a send that cannot leave the phone ==');
await ctx.setOffline(true);
await page.evaluate(() => {
  const i = document.getElementById('input');
  i.value = 'retry me';
  i.dispatchEvent(new Event('input', { bubbles: true }));
  document.getElementById('sendBtn').click();
});
await page.waitForTimeout(2000);
const failed = await page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('.msg.out'));
  const last = rows[rows.length - 1];
  const ticks = last && last.querySelector('.ticks');
  return {
    text: last ? (last.querySelector('.bubble').textContent || '') : '',
    failed: !!(ticks && ticks.classList.contains('failed')),
    icon: ticks ? ticks.querySelector('use').getAttribute('href') : '',
    title: ticks ? ticks.title : '',
  };
});
ok('the bubble stays in the chat', /retry me/.test(failed.text), JSON.stringify(failed.text.trim().slice(0, 30)));
ok('it is marked as not sent', failed.failed, 'failed=' + failed.failed);
ok('the marker is a retry button, not a clock', failed.icon === '#i-refresh' && /retry/i.test(failed.title), failed.icon + ' / ' + failed.title);

const serverBefore = (await get('/api/chats/' + dm.id + '/messages?limit=10', A.token)).d.messages;
ok('nothing reached the server', serverBefore.filter((m) => m.text === 'retry me').length === 0, 'count ' + serverBefore.length);

console.log('\n== back online, tap the marker ==');
await ctx.setOffline(false);
await page.waitForTimeout(3000);
await page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('.msg.out'));
  const last = rows[rows.length - 1];
  last.querySelector('.ticks').click();
});
await page.waitForTimeout(2500);
const after = await page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('.msg.out'));
  const texts = rows.map((r) => (r.querySelector('.bubble').textContent || '').trim());
  const last = rows[rows.length - 1];
  const ticks = last && last.querySelector('.ticks');
  return {
    copies: texts.filter((t) => /retry me/.test(t)).length,
    failed: !!(ticks && ticks.classList.contains('failed')),
    icon: ticks ? ticks.querySelector('use').getAttribute('href') : '',
  };
});
ok('exactly one copy in the chat', after.copies === 1, 'copies ' + after.copies);
ok('the marker is no longer a failure', !after.failed && after.icon !== '#i-refresh', after.icon);

const serverAfter = (await get('/api/chats/' + dm.id + '/messages?limit=10', A.token)).d.messages;
ok('exactly one copy on the server', serverAfter.filter((m) => m.text === 'retry me').length === 1,
  'count ' + serverAfter.filter((m) => m.text === 'retry me').length);

console.log('\n== errors ==');
ok('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log(`\n${pass} passed, ${fail} failed`);
await b.close();
process.exit(fail ? 1 : 0);
