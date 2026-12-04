import { firefox } from 'playwright';

/* Russian interface: the dictionary translates chrome, dates and system text, but never the
 * words people typed. The language switcher also writes the choice to the account so push
 * notifications rendered on the server use the same language. */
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
const get = async (p, token) => {
  const r = await fetch(R + p, { headers: token ? { Authorization: 'Bearer ' + token } : {} });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};

const A = (await post('/api/register', { username: 'rua' + tag, displayName: 'Анна', password: 'test1234' })).d;
const B = (await post('/api/register', { username: 'rub' + tag, displayName: 'Борис', password: 'test1234' })).d;
const dm = (await post('/api/chats', { type: 'dm', username: 'rub' + tag }, A.token)).d.chat;
await post('/api/chats/' + dm.id + '/messages', { type: 'text', text: 'Delete' }, B.token);
await post('/api/chats/' + dm.id + '/messages', { type: 'text', text: 'Привет' }, B.token);
/* A chat can legitimately be called "Delete" or "Message"; those are names, not labels. */
const named = (await post('/api/chats', { type: 'group', title: 'Delete', usernames: ['rub' + tag] }, A.token)).d.chat;

const browser = await firefox.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'ru-RU' });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
await page.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.chat-item', { timeout: 15000 });
await page.waitForTimeout(400);

console.log('\n== automatic Russian ==');
ok('html lang is ru', (await page.evaluate(() => document.documentElement.lang)) === 'ru');
ok('no explicit preference was stored', (await page.evaluate(() => localStorage.getItem('nest_language'))) === null);
const tabs = await page.locator('#folderTabs').innerText();
ok('folder tabs translated', /Все/.test(tabs), JSON.stringify(tabs));
ok('new chat title translated', (await page.locator('#newChatBtn').getAttribute('title')) === 'Новый чат');
ok('composer placeholder translated', (await page.locator('#input').getAttribute('placeholder')) === 'Сообщение');
ok('empty state translated', /Выберите чат/.test(await page.locator('body').innerText()));
ok('the app\'s own "Saved Messages" title is translated', /Избранное/.test(await page.locator('#chatList').innerText()));
await page.waitForTimeout(500);
const early = await get('/api/me', A.token);
ok('a detected Russian phone also gets Russian pushes', early.d.user && early.d.user.language === 'ru', JSON.stringify(early.d.user && early.d.user.language));

console.log('\n== dynamic text ==');
const t = (s) => page.evaluate((v) => window.NestI18n.translateText(v), s);
ok('a chat preview keeps the words after "You:"', (await t('You: привет')) === 'Вы: привет');
ok('a poll preview keeps the question', (await t('Poll: Что дальше?')) === 'Опрос: Что дальше?');
ok('forwarding keeps the original author', (await t('Forwarded from Delete')) === 'Переслано от Delete');
ok('a voice message title keeps the sender name', (await t('Voice message · Delete')) === 'Голосовое сообщение · Delete');
ok('an attachment batch is pluralised', (await t('Sent 3 attachments')) === 'Отправлено 3 вложения');
ok('a call status is translated', (await t('Ringing…')) === 'Звоним…');
ok('folder types are translated', (await t('Types: dm, group')) === 'Типы: Личные, Группы');
ok('slow mode keeps the number and translates the unit', (await t('Slow mode: 30 s')) === 'Медленный режим: 30 с');
ok('self-destruct keeps the chosen interval', (await t('Self-destruct: 1 day')) === 'Самоуничтожение: 1 день');
ok('the app version banner is translated', (await t('New version 4.9.9 — reload')) === 'Новая версия 4.9.9 — перезагрузить');
ok('a missing preview says to download the file', /Скачайте файл/.test(await t('Could not load text preview. Download the file instead.')));
ok('sticker categories are translated', (await t('People & hands')) === 'Люди и руки');
ok('incoming-call notifications are translated', (await t('Incoming call')) === 'Входящий звонок' && (await t('Answer')) === 'Ответить' && (await t('Decline')) === 'Отклонить');
ok('a notification preview keeps the sender text', (await t('You: Delete')) === 'Вы: Delete');

console.log('\n== settings ==');
await page.click('#profileBtn');
await page.waitForTimeout(300);
const modal = await page.locator('#modalCard').innerText();
ok('profile heading translated', /Мой профиль/.test(modal), JSON.stringify(modal.slice(0, 80)));
ok('profile actions translated', /Оформление/.test(modal) && /Язык/.test(modal));
await page.evaluate(() => {
  const buttons = Array.from(document.querySelectorAll('#modalCard button'));
  const lang = buttons.find((b) => (b.textContent || '').trim() === 'Язык');
  if (lang) lang.click();
});
await page.waitForTimeout(250);
const langModal = await page.locator('#modalCard').innerText();
ok('language modal translated', /Выберите язык интерфейса/.test(langModal) && /Русский/.test(langModal));

console.log('\n== messages keep their words ==');
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
await page.evaluate((id) => {
  const row = document.querySelector('.chat-item[data-chat="' + id + '"]');
  if (row) row.click();
}, String(dm.id));
await page.waitForTimeout(700);
const day = await page.locator('#messagesInner .day').first().innerText().catch(() => '');
ok('day label translated', day === 'Сегодня', JSON.stringify(day));
const bubbles = await page.locator('#messagesInner .bubble').allInnerTexts();
ok('a message that says "Delete" is not translated', bubbles.some((t) => t.trim().startsWith('Delete')), JSON.stringify(bubbles));
ok('the Russian message is intact', bubbles.some((t) => t.trim().startsWith('Привет')));

console.log('\n== names are never translated ==');
await page.evaluate((id) => {
  const row = document.querySelector('.chat-item[data-chat="' + id + '"]');
  if (row) row.click();
}, String(named.id));
await page.waitForTimeout(700);
ok('a chat named "Delete" keeps its name', (await page.locator('#chatTitle').innerText()).trim() === 'Delete', JSON.stringify(await page.locator('#chatTitle').innerText()));
const listTitles = await page.locator('.chat-item .ci-title').allInnerTexts();
ok('the same name is intact in the chat list', listTitles.some((t) => t.trim() === 'Delete'), JSON.stringify(listTitles));

console.log('\n== the switch persists and reaches the account ==');
await page.click('#profileBtn');
await page.waitForTimeout(250);
await page.evaluate(() => {
  const buttons = Array.from(document.querySelectorAll('#modalCard button'));
  const lang = buttons.find((b) => (b.textContent || '').trim() === 'Язык');
  if (lang) lang.click();
});
await page.waitForTimeout(200);
await Promise.all([
  page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
  page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll('#modalCard button'));
    const en = buttons.find((b) => (b.textContent || '').trim() === 'English');
    if (en) en.click();
  }),
]);
await page.waitForSelector('.chat-item', { timeout: 15000 });
await page.waitForTimeout(300);
ok('the page reloaded in English', (await page.evaluate(() => document.documentElement.lang)) === 'en');
ok('the preference was stored', (await page.evaluate(() => localStorage.getItem('nest_language'))) === 'en');
ok('folder tabs are English again', /All/.test(await page.locator('#folderTabs').innerText()));
const me = await get('/api/me', A.token);
ok('the account remembers the push language', me.d.user && me.d.user.language === 'en', JSON.stringify(me.d.user && me.d.user.language));

ok('no page errors', errors.length === 0, errors.slice(0, 4).join(' | '));

await browser.close();
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
