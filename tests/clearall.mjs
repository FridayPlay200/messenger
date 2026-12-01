import { firefox } from 'playwright';

const R = process.env.R || 'http://127.0.0.1:4010';
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };
const call = async (method, p, body, token) => {
  const r = await fetch(R + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};

const tag = String(Date.now()).slice(-7);
const A = (await call('POST', '/api/register', { username: 'da' + tag, displayName: 'Ann', password: 'test1234' })).d;
const B = (await call('POST', '/api/register', { username: 'db' + tag, displayName: 'Bob', password: 'test1234' })).d;
const C = (await call('POST', '/api/register', { username: 'dc' + tag, displayName: 'Cleo', password: 'test1234' })).d;
const dm = (await call('POST', '/api/chats', { type: 'dm', username: 'db' + tag }, A.token)).d.chat;
const grp = (await call('POST', '/api/chats', { type: 'group', title: 'Clear Club', usernames: ['db' + tag, 'dc' + tag] }, A.token)).d.chat;

const send = (chatId, text, token) => call('POST', '/api/chats/' + chatId + '/messages', { text }, token);
const history = async (chatId, token) => {
  const r = await call('GET', '/api/chats/' + chatId + '/messages?limit=50', undefined, token);
  return (r.d.messages || []).filter((m) => m.type !== 'system');
};

console.log('\n== clear for me leaves the other side intact ==');
await send(dm.id, 'hello from A', A.token);
await send(dm.id, 'hello from B', B.token);
let aList = await history(dm.id, A.token);
ok('A has both messages before clearing', aList.length === 2, 'count=' + aList.length);

const meOut = await call('DELETE', '/api/chats/' + dm.id + '/messages', undefined, A.token);
ok('clear-for-me returns 200', meOut.s === 200, JSON.stringify(meOut.d));
ok('clear-for-me reports its scope', meOut.d.scope === 'me', meOut.d.scope);
aList = await history(dm.id, A.token);
ok('A sees nothing after clearing for me', aList.length === 0, 'count=' + aList.length);
const bList = await history(dm.id, B.token);
ok('B still has the full history', bList.length === 2, 'count=' + bList.length);

console.log('\n== clear for everyone removes it for both ==');
await send(dm.id, 'second round', A.token);
const allOut = await call('DELETE', '/api/chats/' + dm.id + '/messages?scope=all', undefined, A.token);
ok('clear-for-all returns 200', allOut.s === 200, JSON.stringify(allOut.d));
ok('clear-for-all reports its scope', allOut.d.scope === 'all', allOut.d.scope);
const aAfter = await history(dm.id, A.token);
const bAfter = await history(dm.id, B.token);
ok('A has no messages afterwards', aAfter.length === 0, 'count=' + aAfter.length);
ok('B has no messages either', bAfter.length === 0, 'count=' + bAfter.length);

console.log('\n== the other participant may clear a direct chat ==');
await send(dm.id, 'from A again', A.token);
const byB = await call('DELETE', '/api/chats/' + dm.id + '/messages?scope=all', undefined, B.token);
ok('B can clear the DM for both', byB.s === 200, JSON.stringify(byB.d));
ok('and A sees the result', (await history(dm.id, A.token)).length === 0);

console.log('\n== a group needs an admin ==');
await send(grp.id, 'group message 1', A.token);
await send(grp.id, 'group message 2', B.token);
const byMember = await call('DELETE', '/api/chats/' + grp.id + '/messages?scope=all', undefined, B.token);
ok('a plain member is refused', byMember.s === 403, 'status=' + byMember.s + ' ' + JSON.stringify(byMember.d));
const memberList = await history(grp.id, B.token);
ok('nothing was deleted by the refused call', memberList.length === 2, 'count=' + memberList.length);

const byOwner = await call('DELETE', '/api/chats/' + grp.id + '/messages?scope=all', undefined, A.token);
ok('the owner can clear the group', byOwner.s === 200, JSON.stringify(byOwner.d));
ok('the group is empty for the member too', (await history(grp.id, B.token)).length === 0);
ok('the group is empty for a silent third member', (await history(grp.id, C.token)).length === 0);

console.log('\n== the other device drops the messages live ==');
await send(grp.id, 'live message', A.token);
await send(grp.id, 'live message 2', B.token);

const browser = await firefox.launch({ headless: true });
async function openAs(account, name) {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(name + ': ' + e.message));
  await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => localStorage.setItem('nest_token', t), account.token);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.chat-item', { timeout: 20000 });
  await page.waitForTimeout(500);
  return { page, ctx, errors };
}
const a = await openAs(A, 'A');
const b = await openAs(B, 'B');

const openChat = async (page, id) => {
  await page.evaluate((cid) => {
    Array.from(document.querySelectorAll('#chatList > .chat-item'))
      .find((r) => r.dataset.chat === String(cid)).click();
  }, id);
  await page.waitForTimeout(700);
};
await openChat(a.page, grp.id);
await openChat(b.page, grp.id);

const rowsBefore = await b.page.evaluate(() => document.querySelectorAll('#messagesInner .msg').length);
ok('B has the live messages on screen', rowsBefore >= 2, 'rows=' + rowsBefore);

/* B's own menu offers the action, but this is A's admin right being exercised — the point is
   that B's open window reacts. */
await call('DELETE', '/api/chats/' + grp.id + '/messages?scope=all', undefined, A.token);
await b.page.waitForTimeout(1500);
const rowsAfter = await b.page.evaluate(() => document.querySelectorAll('#messagesInner .msg').length);
ok('B\'s window empties without a reload', rowsAfter === 0, 'rows=' + rowsAfter);
const dayAfter = await b.page.evaluate(() => document.querySelectorAll('#messagesInner .day').length);
ok('no stale date pill is left behind', dayAfter === 0, 'pills=' + dayAfter);

console.log('\n== the menu offers both scopes ==');
await openChat(a.page, grp.id);
const labels = await a.page.evaluate(() => {
  document.getElementById('chatMenuBtn').click();
  return Array.from(document.querySelectorAll('.menu-pop button'))
    .map((b) => (b.textContent || '').trim())
    .join(' | ');
});
ok('a "Clear for me" item exists', /Clear for me/.test(labels), labels.slice(0, 120));
ok('a "Clear for everyone" item exists', /Clear for everyone/.test(labels));

console.log('\n== errors ==');
const errs = a.errors.concat(b.errors);
ok('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));

await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
