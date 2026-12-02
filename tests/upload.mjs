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
ok('no page errors', errors.length === 0, errors.join(' | '));

await browser.close();
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
