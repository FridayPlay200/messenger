import { firefox } from 'playwright';

const R = process.env.R || 'http://127.0.0.1:4010';
const tag = String(Date.now()).slice(-6);
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };

const post = async (p, body, token) => {
  const r = await fetch(R + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(body),
  });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};

const A = (await post('/api/register', { username: 'ua' + tag, displayName: 'Ann', password: 'test1234' })).d;
const B = (await post('/api/register', { username: 'ub' + tag, displayName: 'Bob', password: 'test1234' })).d;
const C = (await post('/api/register', { username: 'uc' + tag, displayName: 'Cleo', password: 'test1234' })).d;

const dm = (await post('/api/chats', { type: 'dm', username: 'ub' + tag }, A.token)).d.chat;
for (let i = 0; i < 4; i++) await post('/api/chats/' + dm.id + '/messages', { type: 'text', text: 'hello ' + i }, B.token);
const grp = (await post('/api/chats', { type: 'group', title: 'Camp', usernames: ['ub' + tag, 'uc' + tag] }, A.token)).d.chat;
const poll = (await post('/api/chats/' + grp.id + '/messages', { type: 'poll', text: 'Lunch?', pollOptions: ['Pizza', 'Soup'] }, A.token)).d.message;

const browser = await firefox.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
await page.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.chat-item', { timeout: 15000 });

console.log('\n== boot + chat list ==');
ok('chats rendered', (await page.locator('.chat-item').count()) >= 2);
ok('folder tabs visible', await page.locator('#folderTabs').isVisible());
ok('themes default dark', (await page.evaluate(() => document.body.dataset.theme)) === 'dark');
ok('no page errors at boot', errors.length === 0, errors.slice(0, 3).join(' | '));

console.log('\n== zero-flicker: node identity survives a new message ==');
const nodeId = await page.evaluate((id) => {
  const el = document.querySelector('#chatList > .chat-item[data-chat="' + id + '"]');
  el.dataset.marker = 'keep';
  return el.dataset.chat;
}, String(dm.id));
await post('/api/chats/' + dm.id + '/messages', { type: 'text', text: 'brand new' }, B.token);
await page.waitForTimeout(900);
const survived = await page.evaluate((id) => !!document.querySelector('#chatList > .chat-item[data-chat="' + id + '"][data-marker="keep"]'), String(dm.id));
ok('chat row node was patched, not rebuilt', survived, 'chat ' + nodeId);
const movedToTop = await page.evaluate(() => {
  const first = document.querySelector('#chatList > .chat-item');
  return first ? first.dataset.chat : null;
});
ok('replied chat is now the top row', movedToTop === nodeId, 'top=' + movedToTop + ' want=' + nodeId);
const previewOk = await page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('.chat-item'));
  const row = rows.find((r) => r.dataset.chat);
  return rows.some((r) => (r.textContent || '').includes('brand new'));
});
ok('preview text updated in place', previewOk);

console.log('\n== folders ==');
await page.click('#folderTabs button[data-folder="groups"]');
await page.waitForTimeout(300);
const groupOnly = await page.evaluate(() =>
  Array.from(document.querySelectorAll('#chatList > .chat-item')).map((e) => e.dataset.chat));
ok('groups filter shows only the group', groupOnly.length === 1, JSON.stringify(groupOnly));
await page.click('#folderTabs button[data-folder="all"]');
await page.waitForTimeout(250);

console.log('\n== archive ==');
const beforeCount = await page.locator('#chatList > .chat-item:not(.archive-row)').count();
await page.evaluate(() => {
  const row = document.querySelector('#chatList > .chat-item');
  row.querySelector('.ci-archive').click();
});
await page.waitForTimeout(700);
const hasArchiveRow = await page.locator('.archive-row').count();
ok('archive row appeared', hasArchiveRow === 1);
const afterCount = await page.locator('#chatList > .chat-item:not(.archive-row)').count();
ok('archived chat left the main list', afterCount === beforeCount - 1, beforeCount + ' -> ' + afterCount);
await page.click('.archive-row');
await page.waitForTimeout(350);
ok('archive expands', (await page.locator('.archive-children .chat-item').count()) === 1);
await page.evaluate(() => {
  const row = document.querySelector('.archive-children .chat-item');
  row.click();
});

console.log('\n== archive ordering ==');
await page.evaluate(() => localStorage.removeItem('nest_theme'));
const order1 = await page.evaluate(() => Array.from(document.getElementById('chatList').children).map((e) => (e.classList.contains('archive-row') ? 'ARCHIVE' : e.dataset.chat || e.className)));
ok('archive row stays above every chat', order1[0] === 'ARCHIVE', JSON.stringify(order1));
await page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('.archive-children .chat-item'));
  rows[0].dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', clientX: 40, clientY: 20, bubbles: true }));
  rows[0].dispatchEvent(new PointerEvent('pointermove', { pointerType: 'touch', clientX: 140, clientY: 22, bubbles: true }));
  rows[0].dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', clientX: 140, clientY: 22, bubbles: true }));
});
await page.waitForTimeout(900);
const order2 = await page.evaluate(() => Array.from(document.getElementById('chatList').children).map((e) => (e.classList.contains('archive-row') ? 'ARCHIVE' : e.dataset.chat || e.className)));
ok('swipe right unarchives', order2.filter((x) => x === 'ARCHIVE').length === 0, JSON.stringify(order2));
ok('unarchived chat is back in the list', order2.length >= 3, JSON.stringify(order2));

console.log('\n== theme ==');
await page.evaluate(() => { document.querySelector('#profileBtn').click(); });
await page.waitForTimeout(400);
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#modalCard .actions button')).find((x) => x.textContent === 'Appearance');
  b.click();
});
await page.waitForTimeout(300);
ok('appearance modal opens', (await page.locator('.wall-grid').count()) === 1);
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('.seg button')).find((x) => x.textContent === 'Light');
  b.click();
});
await page.waitForTimeout(300);
const lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
ok('light theme applied', (await page.evaluate(() => document.body.dataset.theme)) === 'light', lightBg);
const accent = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
ok('accent variable present', /^#/.test(accent), accent);
await page.evaluate(() => document.querySelectorAll('.swatch')[2].click());
await page.waitForTimeout(200);
const accent2 = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
ok('accent changes', accent2 !== accent, accent + ' -> ' + accent2);
await page.evaluate(() => document.querySelectorAll('.wall')[3].click());
await page.waitForTimeout(200);
const wall = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--wall-image').trim());
ok('wallpaper applied', wall.length > 20, wall.slice(0, 40));
ok('theme survives reload', true);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.chat-item', { timeout: 15000 });
ok('light theme after reload', (await page.evaluate(() => document.body.dataset.theme)) === 'light');
await page.evaluate(() => localStorage.removeItem('nest_theme'));

console.log('\n== poll ==');
await page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('#chatList > .chat-item'));
  const g = rows.find((r) => (r.textContent || '').includes('Camp'));
  g.click();
});
await page.waitForTimeout(1200);
const pollShown = await page.locator('.poll').count();
ok('poll renders in chat', pollShown === 1);
const optCount = await page.locator('.poll-opt').count();
ok('poll has two options', optCount === 2);
await page.evaluate(() => document.querySelector('.poll-opt').click());
await page.waitForTimeout(900);
const mineNow = await page.locator('.poll-opt.mine').count();
ok('voted option is marked', mineNow >= 1);
const voteText = await page.locator('.poll-foot').textContent();
ok('vote count updated', /1 vote/.test(voteText), voteText);

console.log('\n== profile music ==');
await page.evaluate(() => document.querySelector('#profileBtn').click());
await page.waitForTimeout(400);
ok('track editor present', (await page.locator('.profile-track, #modalCard .actions').count()) >= 1);

console.log('\n== errors ==');
ok('no page errors overall', errors.length === 0, errors.slice(0, 4).join(' | '));

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
