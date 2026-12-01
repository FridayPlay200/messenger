import { firefox } from 'playwright';

const R = process.env.R || 'http://127.0.0.1:4010';
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };
const post = async (p, body, token) => {
  const r = await fetch(R + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};
const tag = String(Date.now()).slice(-7);
const A = (await post('/api/register', { username: 'sa' + tag, displayName: 'Ann', password: 'test1234' })).d;

/* The self-chat is created at registration. */
const chats = await fetch(R + '/api/chats', { headers: { Authorization: 'Bearer ' + A.token } }).then((r) => r.json());
const selfChat = (chats.chats || []).find((c) => c.isSelf);
ok('registration created a Saved Messages chat', !!selfChat, selfChat ? 'id ' + selfChat.id : 'none');
ok('self-chat is titled Saved Messages', selfChat && selfChat.title === 'Saved Messages', selfChat && selfChat.title);

/* A partner chat with enough history to need more than one page. */
const B = (await post('/api/register', { username: 'sb' + tag, displayName: 'Bob', password: 'test1234' })).d;
const dm = (await post('/api/chats', { type: 'dm', username: 'sb' + tag }, A.token)).d.chat;
for (let i = 0; i < 60; i++) {
  await post('/api/chats/' + dm.id + '/messages', { type: 'text', text: 'line ' + i }, B.token);
}
/* Sending to yourself must work like any other chat. */
const selfMsg = await post('/api/chats/' + selfChat.id + '/messages', { type: 'text', text: 'note to self' }, A.token);
ok('you can send to Saved Messages', selfMsg.s === 200 && selfMsg.d.message.text === 'note to self', 'status ' + selfMsg.s);

const browser = await firefox.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 420, height: 780 }, hasTouch: true, isMobile: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
await page.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.chat-item', { timeout: 20000 });
await page.waitForTimeout(700);

console.log('\n== Saved Messages in the client ==');
const selfRow = await page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('#chatList > .chat-item'));
  const r = rows.find((x) => (x.textContent || '').includes('Saved Messages'));
  return r ? { found: true, preview: (r.querySelector('.ci-text') || {}).textContent } : { found: false };
});
ok('Saved Messages is in the list', selfRow.found, JSON.stringify(selfRow));
ok('its preview shows the message', /note to self/.test(selfRow.preview || ''), selfRow.preview);

console.log('\n== opening it ==');
await page.evaluate(() => {
  Array.from(document.querySelectorAll('#chatList > .chat-item'))
    .find((x) => (x.textContent || '').includes('Saved Messages')).click();
});
await page.waitForTimeout(1200);
const selfOpen = await page.evaluate(() => ({
  open: !document.getElementById('chat').hidden,
  title: (document.getElementById('chatTitle') || {}).textContent,
  bubbles: document.querySelectorAll('.msg').length,
}));
ok('Saved Messages chat opens', selfOpen.open, JSON.stringify(selfOpen));
ok('it renders your message', selfOpen.bubbles >= 1, 'bubbles ' + selfOpen.bubbles);

console.log('\n== infinite history does not jump ==');
await page.evaluate(() => {
  Array.from(document.querySelectorAll('#chatList > .chat-item'))
    .find((x) => (x.textContent || '').includes('Bob')).click();
});
await page.waitForTimeout(1400);
const start = await page.evaluate(() => ({
  count: document.querySelectorAll('.msg').length,
  top: document.getElementById('messages').scrollTop,
  h: document.getElementById('messages').scrollHeight,
  ch: document.getElementById('messages').clientHeight,
}));
ok('the chat opens filled past one screen', start.h > start.ch, JSON.stringify(start));

/* Scroll to the very top to trigger loadOlder. */
/* Remember which message is at the top of the viewport, then jump to the top. */
const anchorBefore = await page.evaluate(() => {
  document.getElementById('messages').scrollTop = 0;
  const box = document.getElementById('messages').getBoundingClientRect();
  const msgs = Array.from(document.querySelectorAll('.msg'));
  const first = msgs.find((m) => m.getBoundingClientRect().bottom > box.top);
  return first ? first.dataset.id : null;
});
await page.waitForTimeout(1600);
const after = await page.evaluate((id) => {
  const el = document.getElementById('messages');
  const box = el.getBoundingClientRect();
  const node = document.querySelector('.msg[data-id="' + id + '"]');
  const r = node && node.getBoundingClientRect();
  return {
    count: document.querySelectorAll('.msg').length,
    top: el.scrollTop,
    h: el.scrollHeight,
    anchorTop: r ? Math.round(r.top - box.top) : null,
  };
}, anchorBefore);
ok('scrolling to the top loaded older messages', after.count > start.count, start.count + ' -> ' + after.count);
/* Anchoring to the bottom means the message that was at the top is still at the top, not that
   scrollTop stays zero. */
ok('the same message stayed under the reader', after.anchorTop !== null && Math.abs(after.anchorTop) < 60,
  'anchor offset ' + after.anchorTop + 'px, scrollTop ' + after.top);

console.log('\n== swipe a bubble to reply ==');
const firstBubble = await page.evaluate(() => {
  const b = document.querySelector('.msg');
  const r = b.getBoundingClientRect();
  return { x: Math.round(r.left + 60), y: Math.round(r.top + 10) };
});
await page.evaluate(({ x, y }) => {
  const b = document.querySelector('.msg');
  const fire = (type, cx) => b.dispatchEvent(new PointerEvent(type, {
    pointerType: 'touch', pointerId: 7, isPrimary: true, bubbles: true, cancelable: true,
    clientX: cx, clientY: y,
  }));
  fire('pointerdown', x);
  fire('pointermove', x + 20);
  fire('pointermove', x + 45);
  fire('pointermove', x + 70);
  fire('pointerup', x + 70);
}, firstBubble);
await page.waitForTimeout(400);
const replyBar = await page.evaluate(() => {
  const bar = document.getElementById('replyBar');
  return bar ? { hidden: bar.hidden, text: (bar.textContent || '').slice(0, 60) } : null;
});
ok('swiping right opened the reply bar', replyBar && !replyBar.hidden, JSON.stringify(replyBar));
await page.evaluate(() => {
  const c = document.querySelector('#replyBar .reply-cancel, #replyBar button');
  if (c) c.click();
});

console.log('\n== errors ==');
ok('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
