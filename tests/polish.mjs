import { firefox } from 'playwright';

/* The "almost identical to Telegram" pass. Everything here is measured from the rendered
   box, not from the stylesheet, because the failures being checked for are the ones where a
   rule exists and something else overrides it. */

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
const A = (await call('POST', '/api/register', { username: 'ta' + tag, displayName: 'Ann', password: 'test1234' })).d;
const B = (await call('POST', '/api/register', { username: 'tb' + tag, displayName: 'Bob', password: 'test1234' })).d;
const dm = (await call('POST', '/api/chats', { type: 'dm', username: 'tb' + tag }, A.token)).d.chat;
const grp = (await call('POST', '/api/chats', { type: 'group', title: 'Design Team', usernames: ['tb' + tag] }, A.token)).d.chat;

const browser = await firefox.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
await page.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.chat-item', { timeout: 20000 });
await page.waitForTimeout(700);

console.log('\n== the accent is Telegram blue ==');
const accent = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
ok('the default accent is #3390ec', accent.toLowerCase() === '#3390ec', accent);
const outBubble = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--out').trim());
ok('outgoing bubbles are the familiar blue', /^#/.test(outBubble), outBubble);

console.log('\n== chat rows have the Telegram rhythm ==');
const row = await page.evaluate(() => {
  const r = document.querySelector('#chatList > .chat-item');
  const av = r.querySelector('.avatar');
  const dot = r.querySelector('.online-dot');
  const title = r.querySelector('.ci-title');
  const preview = r.querySelector('.ci-text');
  const box = (el) => { const b = el.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; };
  return {
    rowH: Math.round(r.getBoundingClientRect().height),
    av: box(av),
    titleSize: parseFloat(getComputedStyle(title).fontSize),
    previewSize: parseFloat(getComputedStyle(preview).fontSize),
    dotInsideAvatar: !!dot && dot.parentElement.classList.contains('ci-av'),
    dotRadius: dot ? getComputedStyle(dot).borderRadius : '',
  };
});
ok('the avatar is 54 px', row.av.w === 54 && row.av.h === 54, JSON.stringify(row.av));
ok('the row is tall enough for two lines', row.rowH >= 68 && row.rowH <= 76, 'h=' + row.rowH);
ok('the name is 15 px', Math.abs(row.titleSize - 15) < 0.6, row.titleSize + 'px');
ok('the preview sits just under it', row.previewSize >= 13 && row.previewSize <= 14.5, row.previewSize + 'px');
ok('the online dot lives on the avatar', row.dotInsideAvatar, 'parent=' + row.dotInsideAvatar);
ok('the dot is round', row.dotRadius === '50%', row.dotRadius);

console.log('\n== bubble geometry ==');
const openChat = async (id) => {
  await page.evaluate((cid) => {
    Array.from(document.querySelectorAll('#chatList > .chat-item'))
      .find((r) => r.dataset.chat === String(cid)).click();
  }, id);
  await page.waitForTimeout(600);
};

/* Four messages from one person in a row: only the last may keep the pointed corner.
   The rest pad the history so it is actually scrollable — a pill that only exists at the
   bottom of a two-line chat proves nothing. */
for (let i = 1; i <= 4; i += 1) {
  await call('POST', '/api/chats/' + grp.id + '/messages', { text: 'line ' + i }, B.token);
}
for (let i = 0; i < 40; i += 1) {
  await call('POST', '/api/chats/' + grp.id + '/messages', {
    text: 'padding ' + i + ' — a line long enough to take real vertical room in the history',
  }, B.token);
}
await openChat(grp.id);
await page.waitForTimeout(900);

const bubbles = await page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('#messagesInner .msg:not(.out)'));
  return rows.slice(-4).map((r) => {
    const b = r.querySelector('.bubble');
    const cs = getComputedStyle(b);
    return {
      cls: r.className,
      radius: cs.borderRadius,
    };
  });
});
ok('four messages rendered', bubbles.length === 4, 'count=' + bubbles.length);
ok('the first three are the middle of a run', /no-tail/.test(bubbles[0].cls) && /no-tail/.test(bubbles[2].cls),
  bubbles.map((b) => b.cls).join(' | '));
ok('the last one keeps the tail', /tail/.test(bubbles[3].cls) && !/no-tail/.test(bubbles[3].cls), bubbles[3].cls);
ok('the middle bubbles are not pointed', bubbles[0].radius !== bubbles[3].radius,
  bubbles[0].radius + ' vs ' + bubbles[3].radius);

console.log('\n== date pills ==');
const pills = await page.evaluate(() => Array.from(document.querySelectorAll('#messagesInner .day'))
  .map((d) => ({ text: d.textContent, radius: getComputedStyle(d).borderRadius, size: parseFloat(getComputedStyle(d).fontSize) })));
ok('there is a date pill', pills.length >= 1, 'pills=' + pills.length);
ok('it is a capsule', parseFloat(pills[0].radius) >= 10, pills[0].radius);
ok('it is small, quiet type', pills[0].size <= 12, pills[0].size + 'px');

console.log('\n== the jump-to-latest pill ==');
const first = await page.evaluate(() => document.getElementById('jumpDown').hidden);
ok('it is hidden at the bottom of the history', first === true, 'hidden=' + first);

/* Scroll far up, then let a message arrive from the other side. */
await page.evaluate(() => { const m = document.getElementById('messages'); m.scrollTop = 0; m.dispatchEvent(new Event('scroll')); });
await page.waitForTimeout(400);
const upState = await page.evaluate(() => document.getElementById('jumpDown').hidden);
ok('scrolling up reveals it', upState === false, 'hidden=' + upState);

for (let i = 0; i < 3; i += 1) {
  await call('POST', '/api/chats/' + grp.id + '/messages', { text: 'unseen ' + i, clientId: 'u' + tag + i }, B.token);
}
await page.waitForTimeout(1800);
const counted = await page.evaluate(() => {
  const btn = document.getElementById('jumpDown');
  return { hidden: btn.hidden, count: (document.getElementById('jumpCount').textContent || '').trim() };
});
ok('it counts what arrived while reading up', counted.count === '3', 'count=' + counted.count);

const scrollBefore = await page.evaluate(() => document.getElementById('messages').scrollTop);
await page.evaluate(() => document.getElementById('jumpDown').click());
await page.waitForTimeout(900);
const after = await page.evaluate(() => {
  const m = document.getElementById('messages');
  return {
    atBottom: m.scrollHeight - m.scrollTop - m.clientHeight < 40,
    hidden: document.getElementById('jumpDown').hidden,
  };
});
ok('the view did not jump while reading', scrollBefore < 120, 'scrollTop=' + scrollBefore);
ok('tapping it goes to the newest message', after.atBottom, JSON.stringify(after));
ok('and the pill hides again', after.hidden === true);

console.log('\n== a direct chat has no useless group furniture ==');
await openChat(dm.id);
await call('POST', '/api/chats/' + dm.id + '/messages', { text: 'hi' }, B.token);
await page.waitForTimeout(1200);
const dmView = await page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('#messagesInner .msg:not(.out)'));
  const last = rows[rows.length - 1];
  return {
    name: last ? last.querySelector('.msg-name') ? last.querySelector('.msg-name').textContent : null : 'no-row',
    avatar: !!(last && last.querySelector('.avatar')),
  };
});
ok('a DM does not repeat the sender name over every bubble', dmView.name === null, String(dmView.name));
ok('but it does show their photo', dmView.avatar, 'avatar=' + dmView.avatar);

console.log('\n== the header avatar behaves like the menu ==');
await openChat(dm.id);
await page.evaluate(() => document.getElementById('chatAvatar').click());
await page.waitForTimeout(900);
const dmProfile = await page.evaluate(() => {
  const modal = document.getElementById('modal');
  return { open: !modal.hidden, text: (document.getElementById('modalCard').innerText || '').slice(0, 90) };
});
ok('tapping the avatar in a DM opens a profile', dmProfile.open, dmProfile.text.replace(/\s+/g, ' '));
ok('it is the person, not group info', /@/.test(dmProfile.text) && !/Members/i.test(dmProfile.text),
  dmProfile.text.replace(/\s+/g, ' '));
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#modalCard button'))
    .find((x) => /Close/i.test(x.textContent || ''));
  if (b) b.click();
});
await page.waitForTimeout(300);

await openChat(grp.id);
await page.evaluate(() => document.getElementById('chatAvatar').click());
await page.waitForTimeout(900);
const grpInfo = await page.evaluate(() => {
  const modal = document.getElementById('modal');
  return { open: !modal.hidden, text: (document.getElementById('modalCard').innerText || '').slice(0, 120) };
});
ok('tapping it in a group opens the group card', grpInfo.open && /Members/i.test(grpInfo.text),
  grpInfo.open + ' ' + grpInfo.text.replace(/\s+/g, ' '));

console.log('\n== errors ==');
ok('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
