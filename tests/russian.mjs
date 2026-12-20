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
/* A reply whose target was deleted is marked on the wire so the client can translate the
   placeholder without ever touching a real message that happens to say the same words. */
const delChat = (await post('/api/chats', { type: 'group', title: 'Удалённые ' + tag, usernames: ['rub' + tag] }, A.token)).d.chat;
const origMsg = (await post('/api/chats/' + delChat.id + '/messages', { type: 'text', text: 'Исходное' }, A.token)).d.message;
await post('/api/chats/' + delChat.id + '/messages', { type: 'text', text: 'Ответ', replyTo: origMsg.id }, B.token);
await fetch(R + '/api/messages/' + origMsg.id, { method: 'DELETE', headers: { Authorization: 'Bearer ' + A.token } });
const delMsgs = await get('/api/chats/' + delChat.id + '/messages', A.token);
const delReply = (delMsgs.d.messages || []).find((m) => m.reply && m.reply.id === origMsg.id);
ok('a deleted reply is flagged for the interface', !!(delReply && delReply.reply.deleted === true && delReply.reply.text === 'Deleted message' && delReply.reply.type === 'text'), JSON.stringify(delReply && delReply.reply));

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
ok('the ongoing-call service title is translated', (await t('Nest call')) === 'Звонок Nest');
ok('a notification preview keeps the sender text', (await t('You: Delete')) === 'Вы: Delete');
ok('a story date label is translated', (await t('Story from 05.12.2026')) === 'История от 05.12.2026');
ok('the separate-threads option is translated', (await t('Topics (separate threads)')) === 'Темы (отдельные ветки)');
ok('a low-level server error is translated', (await t('Wrong username or password')) === 'Неверное имя пользователя или пароль');
ok('a rate-limit message is translated', (await t('Too many attempts, wait 10 minutes')) === 'Слишком много попыток, подождите 10 минут');
ok('a group call record is translated in full', (await t('Audio call · 2 people · 0:05')) === 'Аудиозвонок · 2 человека · 0:05');
ok('the calling status is translated with the right plural', (await t('Calling 3 people…')) === 'Вызов: 3 человека…');
ok('the storage summary keeps its numbers', (await t('12.3 MB of media, plus 1.2 MB of database.')) === '12.3 МБ медиа и 1.2 МБ базы данных.');
ok('a server upload limit keeps its size', (await t('File too large (max 50 MB)')) === 'Файл слишком большой (макс. 50 МБ)');
ok('a freed-space toast translates the unit', (await t('Freed 12.3 MB')) === 'Освобождено 12.3 МБ');
ok('the self-destruct toast translates its interval', (await t('Messages will self-destruct after 10 s')) === 'Сообщения исчезнут через 10 с');
ok('the audio route toast uses the same word as the menu', (await t('Audio: Speakers')) === 'Аудио: Speakers');
ok('long recorder hints are translated', (await t('Hold to record a video message; tap to switch to voice')) === 'Удерживайте для записи видеосообщения; нажмите, чтобы переключиться на голос' && (await t('Hold to record a voice message; tap to switch to video')) === 'Удерживайте для записи голосового сообщения; нажмите, чтобы переключиться на видео');
ok('audio output devices are translated', (await t('Headset')) === 'Гарнитура' && (await t('Phone')) === 'Телефон');
ok('photo edit and comments hints are translated', (await t('Only photos can be edited; videos go as they are')) === 'Редактировать можно только фото; видео отправляются как есть' && (await t('Create a group first; only groups you admin can hold comments.')) === 'Сначала создайте группу; комментарии могут быть только в группах, где вы администратор.');
ok('a single-story title keeps the name and pluralises', (await t('Alice — 1 story')) === 'Alice — 1 история' && (await t('Alice — 2 stories')) === 'Alice — 2 истории');
ok('server media and privacy errors are translated', (await t('Sending links is restricted for you in this group')) === 'Отправка ссылок ограничена для вас в этой группе' && (await t('Sending photo is restricted for you in this group')) === 'Отправка фото ограничена для вас в этой группе' && (await t('Unsupported photo type: image/heic')) === 'Неподдерживаемый тип фото: image/heic' && (await t('Unknown value for calls')) === 'Неизвестное значение для звонков');
ok('server upload and call limits are translated', (await t('File too large (max 52 MB)')) === 'Файл слишком большой (макс. 52 МБ)' && (await t('Sticker too large (max 5 MB)')) === 'Стикер слишком большой (макс. 5 МБ)' && (await t('Too many uploads. Try again in 5 min.')) === 'Слишком много загрузок. Повторите через 5 мин.' && (await t('A group video call is limited to 8 people on this server')) === 'В групповом видеозвонке может быть не более 8 человек на этом сервере');
ok('call system messages keep slow mode duration', (await t('Slow mode is on: one message every 30 s')) === 'Медленный режим включён: одно сообщение каждые 30 с');
ok('deleted replies and users are translated', (await t('Deleted message')) === 'Удалённое сообщение' && (await t('Deleted user')) === 'Удалённый пользователь' && (await t('Forwarded from a deleted user')) === 'Переслано от удалённого пользователя');
ok('a real user named Deleted is still preserved', (await t('Forwarded from Delete')) === 'Переслано от Delete' && (await t('Forwarded from Deleted')) === 'Переслано от Deleted');
ok('more server errors are translated', (await t('You are already in a call')) === 'Вы уже в звонке' && (await t('Someone is already in a call')) === 'Кто-то уже в звонке' && (await t('Forward failed')) === 'Не удалось переслать' && (await t('Server error')) === 'Ошибка сервера' && (await t('Forbidden')) === 'Доступ запрещён' && (await t('This account has a cloud password')) === 'У аккаунта установлен облачный пароль' && (await t('This message was opened once')) === 'Это сообщение можно открыть только один раз' && (await t('GIF unavailable')) === 'GIF недоступен');
ok('session device labels and builtin pack are translated', (await t('Unknown device')) === 'Неизвестное устройство' && (await t('Browser')) === 'Браузер' && (await t('Firefox on Android')) === 'Firefox на Android' && (await t('Nest Basics')) === 'Основы Nest');
ok('toast wrappers translate the inner server error', (await t('Reply failed: HTTP 500')) === 'Не удалось ответить: Ошибка HTTP 500' && (await t('A queued message could not be sent: Failed')) === 'Не удалось отправить отложенное сообщение: Не удалось');
ok('a combined last-seen line keeps the name and translates the time', (await t('Alice · last seen 5 min ago')) === 'Alice · был(а) в сети 5 мин назад');
ok('own profile music is translated, while a real user named You is not impersonated', (await t('You · profile music')) === 'Вы · музыка профиля' && (await t('Alex · profile music')) === 'Alex · музыка профиля' && (await t("You's profile")) === 'Профиль: You' && (await t("You's profile · 2 photos")) === 'Профиль: You · 2 фото' && (await t('You — 2 stories')) === 'You — 2 истории');
ok('profile badges, storage kinds and poll fallbacks are translated', (await t('Star')) === 'Звезда' && (await t('Crown')) === 'Корона' && (await t('Heart')) === 'Сердце' && (await t('Shield')) === 'Щит' && (await t('Spark')) === 'Искра' && (await t('Moon')) === 'Луна' && (await t('Photos')) === 'Фото' && (await t('Videos')) === 'Видео' && (await t('Video messages')) === 'Видеосообщения' && (await t('Option 3')) === 'Вариант 3');
ok('a file named Delete keeps its name in size and folder labels', (await t('Delete is too large (max 50 MB)')) === 'Delete слишком большой (макс. 50 МБ)' && (await t('Edit “Delete”')) === 'Изменить «Delete»' && (await t('Active: not configured')) === 'Активно: не настроено');
ok('audio device names and sharing names are never translated', (await t('Audio: Delete')) === 'Аудио: Delete' && (await t('Audio: Delete disconnected')) === 'Аудио: Delete отключён' && (await t('Audio: headset')) === 'Аудио: гарнитура' && (await t('Shared by Delete')) === 'Поделился(ась): Delete' && (await t('@delete · owner')) === '@delete · владелец');
ok('storage kinds, sizes, effects and session labels are translated', (await t('Voice')) === 'Голос' && (await t('Audio')) === 'Аудио' && (await t('Files')) === 'Файлы' && (await t('Stickers')) === 'Стикеры' && (await t('1.2 MB')) === '1.2 МБ' && (await t('Confetti effect — send now')) === 'Эффект «Конфетти» — отправить сейчас' && (await t('Fire effect — send now')) === 'Эффект «Огонь» — отправить сейчас' && (await t('Thumbs up effect — send now')) === 'Эффект «Большой палец вверх» — отправить сейчас' && (await t('Chrome on Windows · this device')) === 'Chrome on Windows · это устройство' && (await t('Scheduled for 12.03.2026, 10:00')) === 'Запланировано на 12.03.2026, 10:00');

console.log('\n== user content stays untouched in the DOM ==');
await page.evaluate(() => {
  const host = document.createElement('div');
  host.id = 'i18nProbe';
  host.innerHTML = '<div class="bubble">Photo</div>' +
    '<div class="li-title">Photo</div>' +
    '<div class="msg-name">Delete</div>' +
    '<div class="call-name">Photo</div>' +
    '<div class="transcribe-out">Photo</div>' +
    '<div id="replyText">Photo</div>' +
    '<div class="profile-name">Photo</div>' +
    '<div class="tile-name">Photo</div>' +
    '<div class="discussion-text">Photo</div>' +
    '<div data-no-i18n><span>Photo</span></div>' +
    '<textarea id="i18nProbeTa" placeholder="Message">Photo</textarea>' +
    '<div id="i18nProbeControl">Photo</div>';
  document.body.appendChild(host);
});
await page.waitForTimeout(250);
const probe = await page.evaluate(() => {
  const q = (sel) => document.querySelector('#i18nProbe ' + sel).textContent.trim();
  const ta = document.querySelector('#i18nProbeTa');
  const out = {
    bubble: q('.bubble'), title: q('.li-title'), msgName: q('.msg-name'),
    callName: q('.call-name'), transcribe: q('.transcribe-out'), replyText: q('#replyText'),
    profileName: q('.profile-name'), tileName: q('.tile-name'), discussion: q('.discussion-text'),
    noI18n: q('[data-no-i18n] span'), control: q('#i18nProbeControl'),
    taValue: ta.value, taPlaceholder: ta.getAttribute('placeholder'),
  };
  document.getElementById('i18nProbe').remove();
  return out;
});
ok('bubbles, previews, names and transcripts are never translated', probe.bubble === 'Photo' && probe.title === 'Photo' && probe.msgName === 'Delete' && probe.callName === 'Photo' && probe.transcribe === 'Photo' && probe.replyText === 'Photo' && probe.profileName === 'Photo' && probe.tileName === 'Photo' && probe.discussion === 'Photo' && probe.noI18n === 'Photo', JSON.stringify(probe));
ok('protected controls translate only their placeholder', probe.taValue === 'Photo' && probe.taPlaceholder === 'Сообщение', JSON.stringify(probe));
ok('ordinary interface labels still translate', probe.control === 'Фото', JSON.stringify(probe.control));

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
ok('language modal translated', /Выберите язык интерфейса/.test(langModal) && /Русский/.test(langModal) && /English/.test(langModal));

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
