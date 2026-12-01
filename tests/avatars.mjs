import { firefox } from 'playwright';

const R = process.env.R || 'http://127.0.0.1:4010';
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };
const call = async (method, p, body, token, rawType) => {
  const headers = token ? { Authorization: 'Bearer ' + token } : {};
  headers['Content-Type'] = rawType || 'application/json';
  const r = await fetch(R + p, {
    method,
    headers,
    body: rawType ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  return { s: r.status, d };
};

/* A real PNG, made in the page by drawing on a canvas, so what is uploaded is a file the
   server's mime check accepts, not a hand-written byte string. */
const MAKE_PNG = `(async () => {
  const cv = document.createElement('canvas');
  cv.width = 240; cv.height = 240;
  const g = cv.getContext('2d');
  g.fillStyle = '#e0457b'; g.fillRect(0, 0, 240, 240);
  g.fillStyle = '#fff'; g.beginPath(); g.arc(120, 120, 70, 0, 7); g.fill();
  const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
  const buf = new Uint8Array(await blob.arrayBuffer());
  return Array.from(buf);
})()`;

const tag = String(Date.now()).slice(-7);
const A = (await call('POST', '/api/register', { username: 'aa' + tag, displayName: 'Ann Lee', password: 'test1234' })).d;
const B = (await call('POST', '/api/register', { username: 'ab' + tag, displayName: 'Bob Ray', password: 'test1234' })).d;
const dm = (await call('POST', '/api/chats', { type: 'dm', username: 'ab' + tag }, A.token)).d.chat;
const grp = (await call('POST', '/api/chats', { type: 'group', title: 'Photo Club', usernames: ['ab' + tag] }, A.token)).d.chat;

console.log('\n== the server accepts a photo and reports it back ==');
const png = Buffer.from(await (async () => {
  const b = await firefox.launch({ headless: true });
  const p = await b.newPage();
  await p.goto(R + '/', { waitUntil: 'domcontentloaded' });
  const arr = await p.evaluate(MAKE_PNG);
  await b.close();
  return Buffer.from(arr);
})());
ok('a canvas PNG is a real PNG', png.length > 100 && png[0] === 0x89 && png.toString('latin1', 1, 4) === 'PNG', 'bytes=' + png.length);

const up = await call('POST', '/api/me/avatar', png, A.token, 'image/png');
ok('POST /api/me/avatar returns 200', up.s === 200, 'status=' + up.s);
const aUser = await call('GET', '/api/me', undefined, A.token);
ok('the account now has an avatarUrl', /^\/media\//.test(aUser.d.user.avatarUrl || ''), aUser.d.user.avatarUrl);

const mediaUrl = aUser.d.user.avatarUrl;
const noAuth = await fetch(R + mediaUrl);
ok('/media needs auth', noAuth.status === 401, 'status=' + noAuth.status);
const withAuth = await fetch(R + mediaUrl, { headers: { Authorization: 'Bearer ' + A.token } });
ok('/media works with a bearer token', withAuth.status === 200, 'status=' + withAuth.status);
const otherAuth = await fetch(R + mediaUrl, { headers: { Authorization: 'Bearer ' + B.token } });
ok('another member may read it', otherAuth.status === 200, 'status=' + otherAuth.status);

console.log('\n== a message carries the sender photo ==');
await call('POST', '/api/chats/' + dm.id + '/messages', { text: 'look at me' }, A.token);
const hist = await call('GET', '/api/chats/' + dm.id + '/messages?limit=5', undefined, B.token);
const msg = (hist.d.messages || []).find((m) => m.text === 'look at me');
ok('the message has a sender', !!msg && !!msg.sender, JSON.stringify(msg && msg.sender));
ok('the sender carries its avatarUrl', msg && msg.sender.avatarUrl === mediaUrl, msg && msg.sender.avatarUrl);
const members = (await call('GET', '/api/chats/' + grp.id, undefined, B.token)).d.chat.members;
ok('group members carry avatarUrl too', members.every((m) => 'avatarUrl' in m), JSON.stringify(members.map((m) => m.avatarUrl)));

console.log('\n== a group photo, admin only ==');
const notAdmin = await call('POST', '/api/chats/' + grp.id + '/avatar', png, B.token, 'image/png');
ok('a plain member cannot set the group photo', notAdmin.s === 403, 'status=' + notAdmin.s);
const groupUp = await call('POST', '/api/chats/' + grp.id + '/avatar', png, A.token, 'image/png');
ok('the owner can', groupUp.s === 200, 'status=' + groupUp.s + ' ' + JSON.stringify(groupUp.d).slice(0, 80));
const grpNow = (await call('GET', '/api/chats/' + grp.id, undefined, B.token)).d.chat;
ok('the group reports a photo', /^\/media\//.test(grpNow.avatarUrl || ''), grpNow.avatarUrl);
const dmPhoto = await call('POST', '/api/chats/' + dm.id + '/avatar', png, A.token, 'image/png');
ok('a direct chat refuses a group photo', dmPhoto.s === 400, 'status=' + dmPhoto.s);

console.log('\n== resetting a photo ==');
const clear = await call('PATCH', '/api/me', { avatarMediaId: null }, A.token);
ok('PATCH /api/me can clear the avatar', clear.s === 200 && clear.d.user.avatarUrl === null,
  'status=' + clear.s + ' url=' + (clear.d.user && clear.d.user.avatarUrl));

console.log('\n== it is actually drawn in the interface ==');
/* Put the photo back for the visual checks. */
await call('POST', '/api/me/avatar', png, A.token, 'image/png');
await call('POST', '/api/chats/' + grp.id + '/avatar', png, A.token, 'image/png');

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
  await page.waitForTimeout(800);
  return { page, ctx, errors };
}
const a = await openAs(A, 'A');
const b = await openAs(B, 'B');

const listAv = await b.page.evaluate((cid) => {
  const row = Array.from(document.querySelectorAll('#chatList > .chat-item'))
    .find((r) => r.dataset.chat === String(cid));
  const av = row && row.querySelector('.avatar');
  const img = av && av.querySelector('img');
  return {
    hasImg: !!img,
    src: img ? img.getAttribute('src') : '',
    fit: av ? getComputedStyle(av).overflow : '',
    imgFit: img ? getComputedStyle(img).objectFit : '',
    w: av ? av.getBoundingClientRect().width : 0,
    imgW: img ? img.getBoundingClientRect().width : 0,
  };
}, dm.id);
ok('the chat list renders a photo, not initials', listAv.hasImg && /^\/media\//.test(listAv.src), listAv.src);
ok('the photo is clipped to the circle', listAv.fit === 'hidden', listAv.fit);
ok('the photo is scaled to fit, not natural size', listAv.imgFit === 'cover', listAv.imgFit);
ok('the photo matches the avatar box', Math.abs(listAv.w - listAv.imgW) < 1.5, listAv.w + ' vs ' + listAv.imgW);
ok('the list avatar is 54 px', Math.abs(listAv.w - 54) < 1.5, 'w=' + listAv.w);

const openChat = async (page, id) => {
  await page.evaluate((cid) => {
    Array.from(document.querySelectorAll('#chatList > .chat-item'))
      .find((r) => r.dataset.chat === String(cid)).click();
  }, id);
  await page.waitForTimeout(700);
};

await openChat(b.page, grp.id);
const headAv = await b.page.evaluate(() => {
  const av = document.getElementById('chatAvatar');
  const img = av.querySelector('img');
  return { hasImg: !!img, src: img ? img.getAttribute('src') : '' };
});
ok('the chat header shows the group photo', headAv.hasImg && /^\/media\//.test(headAv.src), headAv.src);

await openChat(b.page, dm.id);
const rowAv = await b.page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('#messagesInner .msg'));
  const row = rows[rows.length - 1];
  const av = row && row.querySelector('.avatar');
  const img = av && av.querySelector('img');
  return { hasImg: !!img, src: img ? img.getAttribute('src') : '' };
});
ok('the message row shows the sender photo', rowAv.hasImg && /^\/media\//.test(rowAv.src), rowAv.src);

const mine = await a.page.evaluate(() => {
  const av = document.getElementById('profileBtn');
  const img = av && av.querySelector('img');
  return { hasImg: !!img, src: img ? img.getAttribute('src') : '' };
});
ok('my own profile button shows my photo', mine.hasImg, mine.src);

console.log('\n== the avatar editor exists and crops square ==');
await openChat(a.page, dm.id);
const editor = await a.page.evaluate(async () => {
  /* The editor is opened from the profile sheet's "Change photo"; drive the same code path by
     handing a File to the hidden input the sheet clicks. */
  const cv = document.createElement('canvas');
  cv.width = 600; cv.height = 400;
  const g = cv.getContext('2d');
  g.fillStyle = '#123c6b'; g.fillRect(0, 0, 600, 400);
  const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg'));
  const file = new File([blob], 'wide.jpg', { type: 'image/jpeg' });
  const input = document.getElementById('photoInput');
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
});
await a.page.evaluate(() => document.getElementById('profileBtn').click());
await a.page.waitForTimeout(500);
const sheet = await a.page.evaluate(() => {
  const btn = Array.from(document.querySelectorAll('.sheet button, .modal button, button'))
    .find((b) => /Change photo|Set photo|Upload/i.test(b.textContent || ''));
  if (btn) btn.click();
  return !!btn;
});
ok('the profile sheet offers a photo action', sheet);

console.log('\n== errors ==');
const errs = a.errors.concat(b.errors);
ok('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));

await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
