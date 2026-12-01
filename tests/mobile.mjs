import { firefox } from 'playwright';

const R = process.env.R || 'http://127.0.0.1:4010';
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };
const post = async (p, body, token) => {
  const r = await fetch(R + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};
const tag = String(Date.now()).slice(-7);
const A = (await post('/api/register', { username: 'ma' + tag, displayName: 'Ann', password: 'test1234' })).d;
const B = (await post('/api/register', { username: 'mb' + tag, displayName: 'Bob', password: 'test1234' })).d;
const dm = (await post('/api/chats', { type: 'dm', username: 'mb' + tag }, A.token)).d.chat;
await post('/api/chats/' + dm.id + '/messages', { type: 'text', text: 'mobile check' }, B.token);

const browser = await firefox.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
await page.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.chat-item', { timeout: 15000 });
await page.waitForTimeout(700);

console.log('\n== phone layout ==');
const layout = await page.evaluate(() => ({
  w: window.innerWidth,
  sw: document.documentElement.scrollWidth,
  tabs: !!document.getElementById('folderTabs'),
  tabsScroll: document.getElementById('folderTabs').scrollWidth,
  tabsClient: document.getElementById('folderTabs').clientWidth,
}));
ok('no horizontal overflow', layout.sw <= layout.w, JSON.stringify(layout));
ok('folder tabs fit or scroll horizontally', layout.tabs && layout.tabsScroll >= layout.tabsClient);
ok('archive button hidden on touch', await page.evaluate(() => {
  const b = document.querySelector('.ci-archive');
  return !b || getComputedStyle(b).display === 'none';
}));

console.log('\n== chat opens, composer sits at the bottom ==');
await page.evaluate(() => document.querySelector('#chatList > .chat-item').click());
await page.waitForTimeout(1000);
const chatOk = await page.evaluate(() => {
  const c = document.getElementById('chat');
  const comp = document.getElementById('composer');
  const r = comp.getBoundingClientRect();
  return {
    open: !c.hidden,
    body: document.body.classList.contains('chat-open'),
    composerBottom: Math.round(r.bottom),
    vh: window.innerHeight,
    bubbles: document.querySelectorAll('.msg').length,
  };
});
ok('chat opens on a phone', chatOk.open && chatOk.body, JSON.stringify(chatOk));
ok('composer is visible at the bottom', Math.abs(chatOk.composerBottom - chatOk.vh) < 4, chatOk.composerBottom + '/' + chatOk.vh);
ok('message rendered', chatOk.bubbles >= 1);

console.log('\n== edge swipe back ==');
await page.evaluate(() => {
  const chat = document.getElementById('chat');
  const touch = (type, x, y) => {
    const t = new Touch({ identifier: 1, target: chat, clientX: x, clientY: y });
    chat.dispatchEvent(new TouchEvent(type, {
      bubbles: true, cancelable: true,
      touches: type === 'touchend' ? [] : [t],
      targetTouches: type === 'touchend' ? [] : [t],
      changedTouches: [t],
    }));
  };
  touch('touchstart', 6, 300);
  touch('touchmove', 60, 305);
  touch('touchmove', 130, 308);
  touch('touchend', 150, 310);
});
await page.waitForTimeout(500);
const back = await page.evaluate(() => ({
  chatHidden: document.getElementById('chat').hidden,
  transform: document.getElementById('chat').style.transform,
}));
ok('edge swipe returns to the list', back.chatHidden, JSON.stringify(back));

console.log('\n== light theme on a phone ==');
await page.evaluate(() => {
  localStorage.setItem('nest_theme', 'light');
  document.body.dataset.theme = 'light';
});
await page.waitForTimeout(200);
const light = await page.evaluate(() => {
  const sb = document.querySelector('.sidebar');
  const bg = getComputedStyle(document.body).backgroundColor;
  const sidebar = getComputedStyle(sb).backgroundColor;
  return { bg, sidebar };
});
ok('light theme has a light background', light.bg === 'rgb(244, 246, 249)', light.bg);
ok('sidebar follows the theme', light.sidebar === 'rgb(255, 255, 255)', light.sidebar);
await page.evaluate(() => localStorage.removeItem('nest_theme'));

console.log('\n== errors ==');
ok('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
