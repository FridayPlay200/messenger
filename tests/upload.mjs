import { firefox } from 'playwright';

/* The chunked uploader must survive a dropped connection, not only an HTTP 5xx. A phone on
   a tunnel sees the request itself rejected (the browser reports a network error, there is no
   response), and the old loop threw away the resumable session at that point. This test
   aborts the first PUT at the browser's request layer and checks that the page re-reads the
   cursor and sends the same file to completion. */

const R = process.env.R || 'http://127.0.0.1:4010';
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };
const call = async (method, p, body, token) => {
  const r = await fetch(R + p, {
    method,
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  return { s: r.status, d };
};

const tag = String(Date.now()).slice(-7);
const A = (await call('POST', '/api/register', { username: 'ua' + tag, displayName: 'Uploader', password: 'test1234' })).d;
const B = (await call('POST', '/api/register', { username: 'ub' + tag, displayName: 'Receiver', password: 'test1234' })).d;
const dm = (await call('POST', '/api/chats', { type: 'dm', username: 'ub' + tag }, A.token)).d.chat;

/* One byte over the 4 MB slice size, so the transfer is a first full slice plus a tail. */
const TOTAL = 4 * 1024 * 1024 + 12345;
const browser = await firefox.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

let puts = 0;
let aborted = 0;
await page.route('**/api/uploads/**', async (route) => {
  if (route.request().method() === 'PUT') {
    puts += 1;
    if (puts === 1) {
      aborted += 1;
      await route.abort('failed');
      return;
    }
  }
  await route.continue();
});

await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
await page.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.chat-item', { timeout: 20000 });
await page.click('#chatList .chat-item[data-chat="' + dm.id + '"]');
await page.waitForSelector('#chat:not([hidden])', { timeout: 10000 });

console.log('\n== a dropped chunk resumes instead of failing ==');
await page.setInputFiles('#fileInput', {
  name: 'big.bin',
  mimeType: 'application/octet-stream',
  buffer: Buffer.alloc(TOTAL, 7),
});
await page.waitForSelector('.preview-actions button.primary', { timeout: 10000 });
ok('the attachment preview opens for a 4 MB file', true);
await page.click('.preview-actions button.primary');

let sent = null;
const deadline = Date.now() + 30000;
while (!sent && Date.now() < deadline) {
  const hist = await call('GET', '/api/chats/' + dm.id + '/messages?limit=10', undefined, A.token);
  sent = (hist.d.messages || []).find((m) => m.type === 'file');
  if (!sent) await page.waitForTimeout(400);
}
ok('the upload survives the aborted request and sends', !!sent, sent ? 'media=' + (sent.media && sent.media.id) : 'no message');
ok('the stored file has every byte', sent && sent.media && sent.media.size === TOTAL,
  sent && sent.media ? sent.media.size + ' / ' + TOTAL : 'no media');
ok('the first request really was aborted', aborted === 1, 'aborted=' + aborted);
ok('the page retried the slice', puts >= 3, 'PUTs=' + puts);

const seenByPeer = (await call('GET', '/api/chats/' + dm.id + '/messages?limit=10', undefined, B.token)).d.messages || [];
ok('the peer receives the file message', seenByPeer.some((m) => m.id === (sent && sent.id)),
  'messages=' + seenByPeer.length);

const history = async () => (await call('GET', '/api/chats/' + dm.id + '/messages?limit=50', undefined, A.token)).d.messages || [];
const waitForFile = async (name, timeout = 15000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const found = (await history()).find((m) => m.type === 'file' && m.media && m.media.name === name);
    if (found) return found;
    await page.waitForTimeout(250);
  }
  return null;
};
const sendFromPreview = async (file) => {
  await page.setInputFiles('#fileInput', file);
  await page.waitForSelector('.preview-actions button.primary', { timeout: 5000 });
  await page.click('.preview-actions button.primary');
};

console.log('\n== ordinary small and generic files send ==');
await sendFromPreview({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello file') });
const tiny = await waitForFile('notes.txt');
ok('a 10-byte text file uploads and is stored', !!tiny && tiny.media.size === 10,
  tiny ? 'size=' + tiny.media.size + ' mime=' + tiny.media.mime : 'no message');
ok('the file card shows its name without translating it',
  await page.locator('.file-name', { hasText: 'notes.txt' }).count() > 0);

await sendFromPreview({ name: 'data.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([1, 2, 3]) });
const generic = await waitForFile('data.bin');
ok('an application/octet-stream file is accepted', !!generic && generic.media.size === 3,
  generic ? 'size=' + generic.media.size + ' mime=' + generic.media.mime : 'no message');

await sendFromPreview({ name: 'empty.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) });
const empty = await waitForFile('empty.txt');
ok('an empty document is accepted as a file', !!empty && empty.media.size === 0,
  empty ? 'size=' + empty.media.size : 'no message');

console.log('\n== removing the last attachment closes the preview ==');
await page.setInputFiles('#fileInput', {
  name: 'solo.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('solo attachment'),
});
await page.waitForSelector('.preview-remove', { timeout: 5000 });
await page.click('.preview-remove');
await page.waitForTimeout(300);
const afterRemove = await page.evaluate(() => ({
  hidden: document.getElementById('modal').hidden,
  items: document.querySelectorAll('.preview-item').length,
}));
ok('the preview modal closes when the last item is removed',
  afterRemove.hidden && afterRemove.items === 0, JSON.stringify(afterRemove));
ok('the removed file was not sent', !(await history()).some((m) => m.media && m.media.name === 'solo.txt'));

console.log('\n== a failed upload reports the failure and can be retried ==');
let failOnce = true;
await page.route('**/api/chats/*/upload*', async (route) => {
  if (failOnce && decodeURIComponent(route.request().url()).includes('name=fail.txt')) {
    failOnce = false;
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Upload failed' }),
    });
    return;
  }
  await route.continue();
});
await page.setInputFiles('#fileInput', {
  name: 'fail.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('this one fails once'),
});
await page.waitForSelector('.preview-actions button.primary', { timeout: 5000 });
await page.fill('#previewCaption', 'keep this caption');
await page.waitForTimeout(100);
await page.click('.preview-actions button.primary');
await page.waitForFunction(() => {
  const modal = document.getElementById('modal');
  const names = Array.from(document.querySelectorAll('.preview-name')).map((el) => el.textContent);
  return !modal.hidden && names.includes('fail.txt');
}, null, { timeout: 8000 });
const failedState = await page.evaluate(() => ({
  toast: document.getElementById('toast').textContent,
  caption: document.getElementById('previewCaption') ? document.getElementById('previewCaption').value : '',
  placeholders: document.querySelectorAll('.pending-upload').length,
}));
ok('the failure toast names the file and does not claim it was sent',
  failedState.toast.includes('fail.txt') && failedState.toast !== 'Sent' && failedState.toast !== 'Отправлено',
  failedState.toast);
ok('the failed attachment returns to the preview with its caption',
  failedState.caption === 'keep this caption', JSON.stringify(failedState));
ok('the failed upload left no message behind',
  !(await history()).some((m) => m.media && m.media.name === 'fail.txt'));
await page.click('.preview-actions button.primary');
const retried = await waitForFile('fail.txt');
ok('retrying the same attachment succeeds', !!retried, retried ? 'id=' + retried.id : 'no message');
await page.unroute('**/api/chats/*/upload*');

ok('no page errors', errors.length === 0, errors.join(' | '));

await browser.close();
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
