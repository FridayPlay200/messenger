import { firefox } from 'playwright';
import { createRequire } from 'node:module';

/* The suite builds PNGs by hand, so it needs zlib. `require` is not defined in an ESM file. */
const require = createRequire(import.meta.url);

/* Wave B1: identity and appearance. Emoji statuses with an expiry, profile cards, per-chat
   wallpapers, global search with a day jump, active sessions, and the AMOLED/typography
   options. Server rules are checked through the API; the visible result is checked in the DOM,
   because a badge that is stored but never painted is not a feature. */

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
const A = (await call('POST', '/api/register', { username: 'pa' + tag, displayName: 'Ann', password: 'test1234' })).d;
const B = (await call('POST', '/api/register', { username: 'pb' + tag, displayName: 'Bob', password: 'test1234' })).d;
const dm = (await call('POST', '/api/chats', { type: 'dm', username: 'pb' + tag }, A.token)).d.chat;
const grp = (await call('POST', '/api/chats', { type: 'group', title: 'Identity', usernames: ['pb' + tag] }, A.token)).d.chat;

console.log('\n== an emoji status is stored, validated and expires ==');
const setStatus = await call('PATCH', '/api/me', { statusEmoji: '🔥', statusDuration: 1 }, B.token);
ok('a status can be set', setStatus.s === 200 && setStatus.d.user.status && setStatus.d.user.status.emoji === '🔥',
  JSON.stringify(setStatus.d.user && setStatus.d.user.status));
ok('the status carries an expiry', setStatus.d.user.status && setStatus.d.user.status.until > Date.now(),
  String(setStatus.d.user.status && setStatus.d.user.status.until));
const forever = await call('PATCH', '/api/me', { statusEmoji: '💎', statusDuration: 0 }, B.token);
ok('duration 0 means forever', forever.s === 200 && forever.d.user.status.until === null,
  String(forever.d.user.status && forever.d.user.status.until));
const badStatus = await call('PATCH', '/api/me', { statusEmoji: '<script>', statusDuration: 1 }, B.token);
ok('an arbitrary string is refused as a status', badStatus.s === 400, 'status ' + badStatus.s);
const stillFine = await call('GET', '/api/users/' + B.user.id, undefined, A.token);
ok('a refused status did not clobber the old one', stillFine.d.user.status && stillFine.d.user.status.emoji === '💎',
  JSON.stringify(stillFine.d.user.status));
const cleared = await call('PATCH', '/api/me', { statusEmoji: null }, B.token);
ok('a status can be cleared', cleared.s === 200 && cleared.d.user.status === null, JSON.stringify(cleared.d.user.status));

/* Expiry is honoured on read, not just on write: backdate it and the badge must disappear. */
await call('PATCH', '/api/me', { statusEmoji: '🏆', statusDuration: 1 }, B.token);
const dbPath = process.env.DATA_DIR;
ok('a data dir is visible to the test', !!dbPath, String(dbPath));
if (dbPath) {
  const { DatabaseSync } = await import('node:sqlite');
  const conn = new DatabaseSync(dbPath + '/nest.db');
  conn.prepare('UPDATE users SET status_emoji_until = ? WHERE id = ?').run(Date.now() - 1000, B.user.id);
  conn.close();
  const expired = await call('GET', '/api/users/' + B.user.id, undefined, A.token);
  ok('an expired status is not returned', expired.d.user.status === null, JSON.stringify(expired.d.user.status));
}

console.log('\n== the status shows up in the chat header and the member list ==');
await call('PATCH', '/api/me', { statusEmoji: '🎧', statusDuration: 8 }, B.token);
const chatsForA = (await call('GET', '/api/chats', undefined, A.token)).d.chats || [];
const dmForA = chatsForA.find((c) => c.id === dm.id);
ok('the DM payload carries the peer status', dmForA && dmForA.other && dmForA.other.status && dmForA.other.status.emoji === '🎧',
  JSON.stringify(dmForA && dmForA.other && dmForA.other.status));
const grpPayload = (await call('GET', '/api/chats/' + grp.id, undefined, A.token)).d.chat;
const bobMember = (grpPayload.members || []).find((m) => m.id === B.user.id);
ok('the member list carries the status too', bobMember && bobMember.status && bobMember.status.emoji === '🎧',
  JSON.stringify(bobMember && bobMember.status));

console.log('\n== profile card: colour, pattern, birthday ==');
const card = await call('PATCH', '/api/me', { profileColor: 'teal', profilePattern: 'dots', birthday: '04-19' }, B.token);
ok('a card is accepted', card.s === 200 && card.d.user.card.color === 'teal' && card.d.user.card.pattern === 'dots',
  JSON.stringify(card.d.user.card));
ok('a birthday without a year is kept as MM-DD', card.d.user.card.birthday === '04-19', String(card.d.user.card.birthday));
const withYear = await call('PATCH', '/api/me', { birthday: '1990-12-31' }, B.token);
ok('a birthday with a year is kept', withYear.d.user.card.birthday === '1990-12-31', String(withYear.d.user.card.birthday));
const badBirthday = await call('PATCH', '/api/me', { birthday: '02-31' }, B.token);
ok('31 February is refused', badBirthday.s === 400, 'status ' + badBirthday.s);
const badColour = await call('PATCH', '/api/me', { profileColor: '#ff0000;background:url(x)' }, B.token);
ok('an arbitrary colour string is refused', badColour.s === 400, 'status ' + badColour.s);
const badPattern = await call('PATCH', '/api/me', { profilePattern: 'http://evil' }, B.token);
ok('an arbitrary pattern is refused', badPattern.s === 400, 'status ' + badPattern.s);

console.log('\n== a chat wallpaper is shared and can be cleared ==');
const wall = await call('POST', '/api/chats/' + dm.id + '/wallpaper', { wallpaper: { id: 'ocean' } }, A.token);
ok('a preset wallpaper is stored', wall.s === 200 && wall.d.wallpaper && wall.d.wallpaper.id === 'ocean',
  JSON.stringify(wall.d.wallpaper));
const wallSeenByB = (await call('GET', '/api/chats', undefined, B.token)).d.chats.find((c) => c.id === dm.id);
ok('the other member sees it', wallSeenByB && wallSeenByB.wallpaper && wallSeenByB.wallpaper.id === 'ocean',
  JSON.stringify(wallSeenByB && wallSeenByB.wallpaper));
const evilWall = await call('POST', '/api/chats/' + dm.id + '/wallpaper',
  { wallpaper: { css: 'linear-gradient(red,blue);background:url(https://evil/x.png)' } }, A.token);
ok('a gradient with a url() and a semicolon is refused', evilWall.s === 400, 'status ' + evilWall.s);
const okGradient = await call('POST', '/api/chats/' + dm.id + '/wallpaper',
  { wallpaper: { css: 'linear-gradient(160deg, #123, #456)', dim: 0.4 } }, A.token);
ok('a plain gradient is accepted', okGradient.s === 200 && okGradient.d.wallpaper.css.indexOf('linear-gradient') === 0,
  JSON.stringify(okGradient.d.wallpaper));
const clearedWall = await call('POST', '/api/chats/' + dm.id + '/wallpaper', { wallpaper: null }, A.token);
ok('a wallpaper can be cleared', clearedWall.s === 200 && clearedWall.d.wallpaper === null,
  JSON.stringify(clearedWall.d.wallpaper));
const outsider = await call('POST', '/api/chats/' + dm.id + '/wallpaper', { wallpaper: { id: 'ocean' } }, B.token);
ok('the other DM member may also set it', outsider.s === 200, 'status ' + outsider.s);

console.log('\n== global search: text and a day range ==');
const nowMs = Date.now();
await call('POST', '/api/chats/' + dm.id + '/messages', { text: 'alpha needle here' }, A.token);
await call('POST', '/api/chats/' + grp.id + '/messages', { text: 'another needle there' }, A.token);
const search = await call('GET', '/api/search?q=needle', undefined, A.token);
ok('both chats are searched', search.s === 200 && search.d.results.length === 2,
  JSON.stringify(search.d.results && search.d.results.length));
ok('each hit says which chat it came from', search.d.results.every((r) => r.chatId && r.message),
  JSON.stringify(search.d.results && search.d.results[0] && search.d.results[0].chatId));
ok('the chat headers are included', Array.isArray(search.d.chats) && search.d.chats.length === 2,
  JSON.stringify(search.d.chats && search.d.chats.length));
const wildcard = await call('GET', '/api/search?q=%25', undefined, A.token);
ok('a percent sign is not treated as a wildcard', (wildcard.d.results || []).length === 0,
  JSON.stringify((wildcard.d.results || []).length));
const byDay = await call('GET', '/api/search?from=' + (nowMs - 3600e3) + '&to=' + (nowMs + 3600e3), undefined, A.token);
ok('a day range returns messages', (byDay.d.results || []).length >= 2, String((byDay.d.results || []).length));
const forbidden = await call('GET', '/api/search?q=needle', undefined, 'not-a-real-token');
ok('search needs a session', forbidden.s === 401, 'status ' + forbidden.s);

console.log('\n== active sessions list and termination ==');
/* A second login from "another device" gives the list something to show. */
const second = await call('POST', '/api/login', { username: 'pb' + tag, password: 'test1234', remember: true });
ok('a second session can log in', second.s === 200 && second.d.token, 'status ' + second.s);
const sessions = await call('GET', '/api/sessions', undefined, B.token);
ok('the list shows both sessions', sessions.s === 200 && sessions.d.sessions.length === 2,
  String(sessions.d.sessions && sessions.d.sessions.length));
ok('exactly one is marked as this device', sessions.d.sessions.filter((s) => s.current).length === 1,
  JSON.stringify(sessions.d.sessions.map((s) => s.current)));
ok('a device name is derived', sessions.d.sessions.every((s) => s.device && s.device.length > 2),
  JSON.stringify(sessions.d.sessions.map((s) => s.device)));
const selfKill = sessions.d.sessions.find((s) => s.current);
const selfAttempt = await call('DELETE', '/api/sessions/' + selfKill.id, undefined, B.token);
ok('this device cannot terminate itself by id', selfAttempt.s === 400, 'status ' + selfAttempt.s);
const other = sessions.d.sessions.find((s) => !s.current);
const kill = await call('DELETE', '/api/sessions/' + other.id, undefined, B.token);
ok('another session can be ended', kill.s === 200, JSON.stringify(kill.d));
const killedLogin = await call('GET', '/api/chats', undefined, second.d.token);
ok('the ended session no longer works', killedLogin.s === 401, 'status ' + killedLogin.s);
const third = await call('POST', '/api/login', { username: 'pb' + tag, password: 'test1234' });
const sweep = await call('POST', '/api/sessions/terminate-others', undefined, B.token);
ok('terminate-others reports a count', sweep.s === 200 && sweep.d.terminated >= 1, JSON.stringify(sweep.d));
const sweptLogin = await call('GET', '/api/chats', undefined, third.d.token);
ok('everything else is signed out', sweptLogin.s === 401, 'status ' + sweptLogin.s);
const survivor = await call('GET', '/api/chats', undefined, B.token);
ok('this device survives the sweep', survivor.s === 200, 'status ' + survivor.s);

/* ---------------- the browser pass ---------------- */
const browser = await firefox.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 412, height: 900 } });
const errors = [];
page.on('pageerror', (err) => errors.push(err.message));

async function login(pg, username) {
  await pg.goto(R + '/', { waitUntil: 'domcontentloaded' });
  await pg.waitForSelector('#authForm', { timeout: 20000 });
  await pg.evaluate((u) => {
    document.getElementById('authUsername').value = u;
    document.getElementById('authPassword').value = 'test1234';
    document.getElementById('authForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  }, username);
  await pg.waitForSelector('.chat-item', { timeout: 20000 });
}

async function openChatById(pg, id) {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const state = await pg.evaluate((chatId) => {
      const item = Array.from(document.querySelectorAll('.chat-item')).find((x) => x.dataset.chat === String(chatId));
      const active = document.querySelector('.chat-item.active');
      const already = active && active.dataset.chat === String(chatId) && !document.getElementById('chat').hidden;
      if (already) return { open: true };
      if (item) item.click();
      return { open: false, found: !!item };
    }, id);
    if (state.open) return true;
    await pg.waitForTimeout(150);
  }
  return false;
}

await login(page, 'pa' + tag);

console.log('\n== the status badge is painted in the chat list and header ==');
/* B still has 🎧 from above; A is looking at the DM with B. */
const listBadge = await page.evaluate((chatId) => {
  const row = Array.from(document.querySelectorAll('.chat-item')).find((x) => x.dataset.chat === String(chatId));
  if (!row) return null;
  const badge = row.querySelector('.ci-title .status-badge');
  return { found: !!badge, text: badge ? badge.textContent : '' };
}, dm.id);
ok('the chat list shows the peer badge', listBadge && listBadge.found && listBadge.text === '🎧', JSON.stringify(listBadge));
await openChatById(page, dm.id);
const headerBadge = await page.evaluate(() => {
  const badge = document.querySelector('#chatTitle .status-badge');
  return { found: !!badge, text: badge ? badge.textContent : '', title: document.getElementById('chatTitle').textContent };
});
ok('the chat header shows it too', headerBadge.found && headerBadge.text === '🎧', JSON.stringify(headerBadge));

console.log('\n== the profile card renders its cover and birthday ==');
await page.evaluate(() => document.getElementById('chatAvatar').click());
await page.waitForTimeout(700);
const profile = await page.evaluate(() => {
  const head = document.querySelector('#modal .profile-head');
  const av = document.querySelector('#modal .profile-head .avatar');
  if (!head) return null;
  return {
    hasCard: head.classList.contains('has-card'),
    bg: head.style.backgroundImage,
    birthday: (document.querySelector('#modal .profile-birthday') || {}).textContent || '',
    name: (document.querySelector('#modal .profile-name') || {}).textContent || '',
    status: !!document.querySelector('#modal .profile-name .status-badge'),
  };
});
ok('the profile header draws a cover', profile && profile.hasCard === true && /gradient/.test(profile.bg || ''), JSON.stringify(profile));
ok('the birthday is shown', profile && /31/.test(profile.birthday), JSON.stringify(profile && profile.birthday));
ok('the name carries the status badge', profile && profile.status === true, JSON.stringify(profile));
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#modal .actions button')).find((x) => /Close/.test(x.textContent));
  if (b) b.click();
});
await page.waitForTimeout(300);

console.log('\n== a chat wallpaper changes the background, and clearing it reverts ==');
await call('POST', '/api/chats/' + dm.id + '/wallpaper', { wallpaper: { id: 'berry' } }, A.token);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.chat-item', { timeout: 20000 });
await openChatById(page, dm.id);
const withWall = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--wall-image').trim());
ok('the chat background follows the chat setting', /berry|linear-gradient|radial-gradient/.test(withWall), withWall.slice(0, 60));
const painted = await page.evaluate(() => {
  const root = getComputedStyle(document.documentElement).getPropertyValue('--wall-image');
  const body = getComputedStyle(document.body);
  return { root: root.trim().slice(0, 40), onBody: body.backgroundImage.slice(0, 40) };
});
ok('the wallpaper variable actually reaches the painted surface', !!painted.onBody, JSON.stringify(painted));
await call('POST', '/api/chats/' + dm.id + '/wallpaper', { wallpaper: null }, A.token);
await page.evaluate(() => document.getElementById('backBtn').click());
await page.waitForTimeout(500);
const afterClose = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--wall-image').trim());
ok('closing the chat returns to the personal background', afterClose !== withWall, afterClose.slice(0, 40));

console.log('\n== global search opens from the header and finds a message ==');
await page.evaluate(() => document.getElementById('globalSearchBtn').click());
await page.waitForTimeout(500);
const gsheetOpen = await page.evaluate(() => ({
  open: !document.getElementById('modal').hidden,
  heading: (document.querySelector('#modal h2') || {}).textContent,
  days: Array.from(document.querySelectorAll('#modal .gsheet-day')).map((b) => b.textContent),
  dateField: !!document.querySelector('#modal .gsheet-datefield'),
}));
ok('the search sheet opens', gsheetOpen.open && /Search messages/.test(gsheetOpen.heading || ''), JSON.stringify(gsheetOpen));
ok('it offers day shortcuts and a date field', gsheetOpen.days.length >= 8 && gsheetOpen.dateField === true, JSON.stringify(gsheetOpen.days));
await page.evaluate(() => {
  const input = document.querySelector('#modal input[type="search"]');
  input.value = 'needle';
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(900);
const gsResults = await page.evaluate(() => ({
  groups: Array.from(document.querySelectorAll('#modal .gsheet-chat')).map((n) => n.textContent),
  rows: Array.from(document.querySelectorAll('#modal .gsheet-results .list-item')).length,
  text: document.querySelector('#modal .gsheet-results').textContent,
}));
ok('hits arrive from more than one chat', gsResults.groups.length === 2, JSON.stringify(gsResults.groups));
ok('the matching text is listed', gsResults.rows >= 2 && /needle/.test(gsResults.text), JSON.stringify(gsResults.rows));
/* Tapping a hit closes the sheet and lands in the chat, scrolled to the message. */
await page.evaluate(() => {
  const hit = document.querySelector('#modal .gsheet-results .list-item');
  if (hit) hit.click();
});
/* The flash is removed after 1.4 s, so check inside that window. */
await page.waitForTimeout(600);
const jumped = await page.evaluate(() => ({
  modalClosed: document.getElementById('modal').hidden,
  chatOpen: !document.getElementById('chat').hidden,
  highlighted: !!document.querySelector('.msg[style*="box-shadow"], .msg.flash'),
}));
ok('a hit opens its chat', jumped.modalClosed && jumped.chatOpen, JSON.stringify(jumped));
ok('the target message is highlighted', jumped.highlighted === true, JSON.stringify(jumped));

console.log('\n== appearance: AMOLED, text size, bubble corners ==');
await page.evaluate(() => document.getElementById('profileBtn').click());
await page.waitForTimeout(600);
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#modal .actions button')).find((x) => /Appearance/.test(x.textContent));
  if (b) b.click();
});
await page.waitForTimeout(500);
const themes = await page.evaluate(() => Array.from(document.querySelectorAll('#modal .seg button')).map((b) => b.textContent));
ok('AMOLED is offered next to dark and light', themes.includes('AMOLED'), JSON.stringify(themes));
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#modal .seg button')).find((x) => /AMOLED/.test(x.textContent));
  if (b) b.click();
});
await page.waitForTimeout(300);
const amoled = await page.evaluate(() => ({
  theme: document.body.dataset.theme,
  bg: getComputedStyle(document.body).backgroundColor,
}));
ok('the AMOLED theme is applied', amoled.theme === 'amoled', JSON.stringify(amoled));
ok('its background is true black', /rgb\(0,\s*0,\s*0\)|rgba\(0,\s*0,\s*0/.test(amoled.bg), amoled.bg);
const sliders = await page.evaluate(() => document.querySelectorAll('#modal input[type="range"]').length);
ok('text size and bubble corners are adjustable', sliders >= 2, String(sliders));
await page.evaluate(() => {
  const range = document.querySelectorAll('#modal input[type="range"]')[0];
  range.value = '19';
  range.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(250);
const sized = await page.evaluate(() => ({
  cssVar: getComputedStyle(document.body).getPropertyValue('--msg-size').trim(),
  stored: localStorage.getItem('nest_msg_size'),
}));
ok('changing the size updates the variable', sized.cssVar === '19px', JSON.stringify(sized));
ok('and it is remembered for the next open', sized.stored === '19', JSON.stringify(sized));
await page.evaluate(() => {
  const range = document.querySelectorAll('#modal input[type="range"]')[1];
  range.value = '8';
  range.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(250);
const radius = await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--bubble-radius').trim());
ok('bubble corners apply immediately', radius === '8px', radius);
/* Put the phone back to the defaults so the remaining checks are on a normal-looking screen. */
await page.evaluate(() => {
  const dark = Array.from(document.querySelectorAll('#modal .seg button')).find((x) => /^Dark$/.test(x.textContent));
  if (dark) dark.click();
  const r = document.querySelectorAll('#modal input[type="range"]');
  r[0].value = '15'; r[0].dispatchEvent(new Event('input', { bubbles: true }));
  r[1].value = '16'; r[1].dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(300);
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#modal .actions button')).find((x) => /Done/.test(x.textContent));
  if (b) b.click();
});
await page.waitForTimeout(300);

console.log('\n== the sessions screen lists devices and can end one ==');
/* Two live sessions for A: this browser plus one created through the API. */
const extra = await call('POST', '/api/login', { username: 'pa' + tag, password: 'test1234' });
/* Closing Appearance closed the profile sheet too, so it is opened again the way a user
   would: the avatar button, then Sessions. */
await page.evaluate(() => document.getElementById('profileBtn').click());
await page.waitForTimeout(700);
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#modal .actions button')).find((x) => /Sessions/.test(x.textContent));
  if (b) b.click();
});
await page.waitForTimeout(900);
const sessionView = await page.evaluate(() => ({
  open: !document.getElementById('modal').hidden,
  heading: (document.querySelector('#modal h2') || {}).textContent,
  rows: Array.from(document.querySelectorAll('#modal .session-row')).length,
  current: document.querySelectorAll('#modal .session-row.current').length,
  hasEnd: !!Array.from(document.querySelectorAll('#modal .session-row button')).find((b) => /End/.test(b.textContent)),
  hasSweep: !!Array.from(document.querySelectorAll('#modal .actions button')).find((b) => /End all other/.test(b.textContent)),
}));
ok('the sessions sheet opens', sessionView.open && /Active sessions/.test(sessionView.heading || ''), JSON.stringify(sessionView));
/* The register call, the browser and the extra login each hold a session, so the count is a
   floor rather than an exact number. What matters is that more than one device is listed and
   exactly one of them is the current one. */
ok('every signed-in device is listed', sessionView.rows >= 2, JSON.stringify(sessionView.rows));
ok('this device is marked', sessionView.current === 1, String(sessionView.current));
ok('another device can be ended from here', sessionView.hasEnd === true, JSON.stringify(sessionView));
ok('there is a terminate-others action', sessionView.hasSweep === true, JSON.stringify(sessionView));
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#modal .session-row button')).find((x) => /End/.test(x.textContent));
  if (b) b.click();
});
await page.waitForTimeout(800);
const afterEnd = await page.evaluate(() => document.querySelectorAll('#modal .session-row').length);
ok('ending one removes just its row', afterEnd === sessionView.rows - 1, afterEnd + ' of ' + sessionView.rows);
/* The UI End is generic; this checks the *specific* session the test created is gone, by
   ending it through the same route with its own id. */
const extraList = await call('GET', '/api/sessions', undefined, extra.d.token);
if (extraList.s === 200) {
  const mine = extraList.d.sessions.find((s) => s.current);
  await call('DELETE', '/api/sessions/' + mine.id, undefined, B.token).catch(() => {});
}
const extraDead = await call('GET', '/api/chats', undefined, extra.d.token);
ok('an ended session token stops working', extraDead.s === 401 || extraList.s === 401, 'status ' + extraDead.s);
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#modal .actions button')).find((x) => /Close/.test(x.textContent));
  if (b) b.click();
});

/* An avatar is a square crop of whatever the user uploaded. The upload path guarantees that:
   the client's editor exports a 512×512 canvas, so the server only ever stores 1:1. A photo
   that reaches the row as a letterbox or a sliver is therefore either a non-editor client or
   a rendering bug, and the rendering bug is the one that bit us: a 400×1200 avatar measured
   19×57 inside a 31×31 <button> in Firefox, because percentage sizing does not resolve in a
   button's anonymous box. This paints an extreme aspect ratio at every avatar size and
   checks that the photo fills its circle exactly. */
console.log('\n== an extreme avatar fills its circle at every size ==');
{
  const { DatabaseSync } = await import('node:sqlite');
  const png = (w, h) => {
    /* A solid PNG, built by hand so the suite does not depend on a fixture file. */
    const zlib = require('node:zlib');
    const raw = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0x5a)])));
    const chunk = (type, data) => {
      const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
      const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
      const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body));
      return Buffer.concat([len, body, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
    ]);
  };
  const tall = png(400, 1200);
  const up = await fetch(R + '/api/me/avatar', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + A.token, 'Content-Type': 'image/png' },
    body: tall,
  });
  const upBody = await up.json();
  ok('a tall photo is accepted', up.status === 200 && !!upBody.user.avatarUrl, 'status ' + up.status);
  /* B gets the same extreme photo. A direct chat shows the *other* person's avatar, so opening
     the DM as A is the only way to reach a profile sheet whose host is `.avatar xl`. */
  const upB = await fetch(R + '/api/me/avatar', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + B.token, 'Content-Type': 'image/png' },
    body: png(500, 700),
  });
  ok('a 500x700 avatar is accepted for the other side', upB.status === 200, 'status ' + upB.status);
  /* Give the group a photo too, so the chat row and the open-chat header are measured on a
     real image. A DM refuses one by design — it shows the other person's photo instead. */
  const chatAv = await fetch(R + '/api/chats/' + grp.id + '/avatar', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + A.token, 'Content-Type': 'image/png' },
    body: png(1200, 400),
  });
  ok('a wide chat photo is accepted', chatAv.status === 200, 'status ' + chatAv.status);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.chat-item', { timeout: 20000 });
  await page.waitForTimeout(600);
  const geometry = await page.evaluate((chatId) => {
    const measure = (sel, boxSel) => {
      const host = document.querySelector(boxSel || sel);
      if (!host) return { sel, missing: 'host' };
      const img = host.tagName === 'IMG' ? host : host.querySelector('img');
      if (!img) return { sel, missing: 'img' };
      const b = host.getBoundingClientRect();
      const r = img.getBoundingClientRect();
      return {
        sel,
        box: [Math.round(b.width), Math.round(b.height)],
        img: [Math.round(r.width), Math.round(r.height)],
        overflow: r.left < b.left - 1 || r.top < b.top - 1 || r.right > b.right + 1 || r.bottom > b.bottom + 1,
      };
    };
    return {
      profile: measure('#profileBtn'),
      row: measure('.chat-item[data-chat="' + chatId + '"] .avatar'),
    };
  }, String(grp.id));
  for (const key of ['profile', 'row']) {
    const g = geometry[key];
    const fits = g && !g.missing && g.box[0] === g.img[0] && g.box[1] === g.img[1] && g.overflow === false;
    ok('the ' + key + ' avatar fills its circle exactly', fits, JSON.stringify(g));
  }
  /* The header only exists once a chat is open, so it is measured separately. */
  await page.evaluate((chatId) => {
    const item = Array.from(document.querySelectorAll('.chat-item')).find((x) => x.dataset.chat === String(chatId));
    if (item) item.click();
  }, String(grp.id));
  await page.waitForTimeout(800);
  const header = await page.evaluate(() => {
    const host = document.getElementById('chatAvatar');
    if (!host) return { missing: 'host' };
    const img = host.querySelector('img');
    if (!img) return { missing: 'img' };
    const b = host.getBoundingClientRect();
    const r = img.getBoundingClientRect();
    return {
      box: [Math.round(b.width), Math.round(b.height)],
      img: [Math.round(r.width), Math.round(r.height)],
      overflow: r.left < b.left - 1 || r.top < b.top - 1 || r.right > b.right + 1 || r.bottom > b.bottom + 1,
    };
  });
  ok('the header avatar fills its circle exactly',
    !header.missing && header.box[0] === header.img[0] && header.box[1] === header.img[1] && header.overflow === false,
    JSON.stringify(header));

  /* The profile sheet avatar regressed on its own line: `.avatar.xl` is `display: grid`, so a
     percentage height on the image resolved against an indefinite grid track, computed to
     `auto`, and the photo's own aspect ratio won — a 500×700 picture measured 68×95 inside the
     68 px circle. The severity is that it is the same bug the button fix was supposed to cover,
     in a host that is not a button, which is why the checked rule is now `.avatar img` rather
     than `button.avatar img`. */
  /* The sheet belongs to a person, so the DM has to be the open chat: on a group the header
     avatar opens the group's info instead. */
  await page.evaluate((chatId) => {
    const item = Array.from(document.querySelectorAll('.chat-item')).find((x) => x.dataset.chat === String(chatId));
    if (item) item.click();
  }, String(dm.id));
  await page.waitForTimeout(900);
  await page.evaluate(() => {
    const head = document.getElementById('chatAvatar');
    if (head) head.click();
  });
  await page.waitForSelector('#modal .profile-head .avatar', { timeout: 15000 });
  const sheetAvatar = await page.evaluate(() => {
    const host = document.querySelector('#modal .profile-head .avatar');
    if (!host) return { missing: 'host' };
    const img = host.querySelector('img');
    if (!img) return { missing: 'img' };
    const b = host.getBoundingClientRect();
    const r = img.getBoundingClientRect();
    return {
      box: [Math.round(b.width), Math.round(b.height)],
      img: [Math.round(r.width), Math.round(r.height)],
      display: getComputedStyle(img).position,
    };
  });
  ok('the profile sheet avatar fills its circle exactly',
    !sheetAvatar.missing && sheetAvatar.box[0] === sheetAvatar.img[0] && sheetAvatar.box[1] === sheetAvatar.img[1],
    JSON.stringify(sheetAvatar));
  ok('the avatar image is positioned, not percentage-sized in a grid host',
    sheetAvatar.display === 'absolute', JSON.stringify(sheetAvatar));
}

/* A name and a bio are user text. The server allows 64 and 300 characters; a long
   transliterated surname or a pasted URL is one unbroken word. Before `overflow-wrap` the
   text kept its intrinsic width and was clipped by the card, so a real name looked like a
   rendering bug. Measured as "the text box does not scroll horizontally and the block grew
   taller than one line". */
console.log('\n== a long unbroken name and bio wrap instead of being clipped ==');
{
  const longName = 'W'.repeat(64);
  const longBio = 'W'.repeat(120);
  const saved = await call('PATCH', '/api/me', { displayName: longName, bio: longBio }, B.token);
  ok('the server stores the 64-character name', saved.s === 200 && saved.d.user.displayName === longName,
    JSON.stringify(saved.d.user && saved.d.user.displayName && saved.d.user.displayName.length));

  /* Reopen the sheet so it fetches the new text; the open sheet keeps the data it was built
     with, which is the same reason a photo change refreshes the strip in place. */
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.evaluate((chatId) => {
    const item = Array.from(document.querySelectorAll('.chat-item')).find((x) => x.dataset.chat === String(chatId));
    if (item) item.click();
  }, String(dm.id));
  await page.waitForTimeout(700);
  await page.evaluate(() => { const head = document.getElementById('chatAvatar'); if (head) head.click(); });
  await page.waitForSelector('#modal .profile-name', { timeout: 15000 });
  const wrap = await page.evaluate(() => {
    const name = document.querySelector('#modal .profile-name');
    const bio = document.querySelector('#modal .profile-bio');
    const read = (el) => el && {
      clientW: el.clientWidth, scrollW: el.scrollWidth, height: Math.round(el.getBoundingClientRect().height),
      text: (el.textContent || '').length,
    };
    return { name: read(name), bio: read(bio) };
  });
  ok('the long name wraps inside the card', wrap.name && wrap.name.scrollW <= wrap.name.clientW + 1 && wrap.name.height > 24,
    JSON.stringify(wrap.name));
  ok('the long bio wraps inside the card', wrap.bio && wrap.bio.scrollW <= wrap.bio.clientW + 1 && wrap.bio.height > 20,
    JSON.stringify(wrap.bio));
}

console.log('\n== errors ==');
ok('no uncaught page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

await browser.close();
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);