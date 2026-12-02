import { firefox } from 'playwright';

/* Wave A: the messaging mechanics that make Nest read like Telegram — rich text, replies to a
   selection, forwards without a name, silent and scheduled sends, view-once media, cloud
   drafts, folders, and the three-reaction cap. Most checks are made against rendered DOM
   because a parser that is right in the console and wrong on screen is still broken. */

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
const A = (await call('POST', '/api/register', { username: 'ma' + tag, displayName: 'Ann', password: 'test1234' })).d;
const B = (await call('POST', '/api/register', { username: 'mb' + tag, displayName: 'Bob', password: 'test1234' })).d;
const dm = (await call('POST', '/api/chats', { type: 'dm', username: 'mb' + tag }, A.token)).d.chat;
const grp = (await call('POST', '/api/chats', { type: 'group', title: 'Wave A', usernames: ['mb' + tag] }, A.token)).d.chat;

const send = (chatId, body, token) => call('POST', '/api/chats/' + chatId + '/messages', body, token || A.token);
const history = async (chatId, token) => {
  const r = await call('GET', '/api/chats/' + chatId + '/messages?limit=100', undefined, token || A.token);
  return (r.d.messages || []).filter((m) => m.type !== 'system');
};

console.log('\n== rich formatting is stored as spans, not markup ==');
/* The client parses markdown into plain text + spans before it sends; the server's only job is
   to validate and store them. Sending raw markers without spans must therefore round-trip as
   plain text — the server is not a markdown parser and never injects HTML. */
const rawMd = await send(dm.id, { text: 'Hello **bold**' });
ok('a message without spans stays plain', rawMd.d.message.entities === null, JSON.stringify(rawMd.d.message.entities));
const md = await send(dm.id, {
  text: 'Hello bold and it',
  entities: [
    { type: 'bold', offset: 6, length: 4 },
    { type: 'italic', offset: 15, length: 2 },
  ],
});
ok('send returns 200', md.s === 200, JSON.stringify(md.d).slice(0, 120));
const mdMsg = md.d.message;
ok('spans came back', Array.isArray(mdMsg.entities) && mdMsg.entities.length === 2, JSON.stringify(mdMsg.entities));
const boldSpan = (mdMsg.entities || []).find((e) => e.type === 'bold');
ok('the bold span covers exactly the word', boldSpan && mdMsg.text.slice(boldSpan.offset, boldSpan.offset + boldSpan.length) === 'bold', boldSpan && mdMsg.text.slice(boldSpan.offset, boldSpan.offset + boldSpan.length));

const spoof = await send(dm.id, {
  text: 'plain',
  entities: [
    { type: 'not-a-tag', offset: 0, length: 5 },
    { type: 'bold', offset: 3, length: 900 },
    { type: 'link', offset: 0, length: 5, url: 'javascript:alert(1)' },
  ],
});
const spoofed = spoof.d.message.entities || [];
ok('an unknown span type is dropped', !spoofed.some((e) => e.type === 'not-a-tag'), JSON.stringify(spoofed));
ok('an overlong span is clamped to the text', spoofed.every((e) => e.offset + e.length <= 'plain'.length), JSON.stringify(spoofed));
ok('a javascript: link is refused', !spoofed.some((e) => e.type === 'link'), JSON.stringify(spoofed));

console.log('\n== silent sends and effects ==');
const silent = await send(dm.id, { text: 'quietly', silent: true });
ok('a silent message is accepted', silent.s === 200, silent.s);
ok('the server reports it as silent', silent.d.message.silent === true, String(silent.d.message.silent));
const effect = await send(dm.id, { text: 'party!', effect: 'party' });
ok('a known effect is kept', effect.d.message.effect === 'party', effect.d.message.effect);
const badEffect = await send(dm.id, { text: 'nope', effect: 'javascript' });
ok('an unknown effect is dropped', badEffect.d.message.effect === null, String(badEffect.d.message.effect));

console.log('\n== replies quote a selection ==');
const original = (await send(dm.id, { text: 'The quick brown fox jumps' })).d.message;
const quoted = await send(dm.id, { text: 'Indeed.', replyTo: original.id, quoteText: 'brown fox' });
ok('the quote is stored on the reply', quoted.d.message.quoteText === 'brown fox', quoted.d.message.quoteText);
ok('the reply still points at the original', quoted.d.message.reply && quoted.d.message.reply.id === original.id, JSON.stringify(quoted.d.message.reply));

console.log('\n== forwarding can hide the author ==');
const fwd = await call('POST', '/api/messages/' + original.id + '/forward', { chatId: grp.id }, A.token);
ok('forward succeeds', fwd.s === 200, fwd.s);
ok('a normal forward keeps the author', fwd.d.message && fwd.d.message.forwardedFrom === 'Ann',
  JSON.stringify(fwd.d.message && fwd.d.message.forwardedFrom));
const fwdHidden = await call('POST', '/api/messages/' + original.id + '/forward', { chatId: grp.id, hideSender: true }, A.token);
ok('a hidden forward ships no name', fwdHidden.d.message.forwardedFrom === null, String(fwdHidden.d.message.forwardedFrom));
ok('a hidden forward is flagged', fwdHidden.d.message.hiddenSender === true, String(fwdHidden.d.message.hiddenSender));
const mediaFwd = await (async () => {
  const png2 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  const up2 = await fetch(R + '/api/chats/' + grp.id + '/upload?kind=image&name=cap.png', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + A.token, 'Content-Type': 'image/png' },
    body: png2,
  });
  const d2 = await up2.json();
  return (await send(grp.id, { type: 'image', mediaId: d2.media.id, text: 'a caption' })).d.message;
})();
const stripped = await call('POST', '/api/messages/' + mediaFwd.id + '/forward', { chatId: grp.id, stripCaption: true }, A.token);
ok('strip caption removes the words but keeps the photo', stripped.d.message.text === null && stripped.d.message.media && stripped.d.message.media.id === mediaFwd.media.id,
  JSON.stringify({ text: stripped.d.message.text, media: stripped.d.message.media && stripped.d.message.media.kind }));
const kept = await call('POST', '/api/messages/' + mediaFwd.id + '/forward', { chatId: grp.id }, A.token);
ok('without the switch the caption survives', kept.d.message.text === 'a caption', String(kept.d.message.text));

console.log('\n== ten pins per chat ==');
const pinChat = (await call('POST', '/api/chats', { type: 'group', title: 'Pin board', usernames: ['mb' + tag] }, A.token)).d.chat;
const pinIds = [];
for (let i = 0; i < 12; i += 1) {
  const made2 = (await send(pinChat.id, { text: 'note ' + i })).d.message;
  pinIds.push(made2.id);
  await call('POST', '/api/messages/' + made2.id + '/pin', {}, A.token);
}
const pinState = await call('GET', '/api/chats/' + pinChat.id + '/messages?limit=100', undefined, A.token);
const pinnedNow = (pinState.d.messages || []).filter((m) => m.pinned).map((m) => m.text);
ok('at most ten messages stay pinned', pinnedNow.length === 10, String(pinnedNow.length));
ok('the newest pin is kept', pinnedNow.includes('note 11'), JSON.stringify(pinnedNow));
ok('the oldest pins were evicted', !pinnedNow.includes('note 0') && !pinnedNow.includes('note 1'), JSON.stringify(pinnedNow));
await call('POST', '/api/messages/' + pinIds[11] + '/pin', {}, A.token);
const unpinState = await call('GET', '/api/chats/' + pinChat.id + '/messages?limit=100', undefined, A.token);
ok('a tap on a pinned message unpins it', (unpinState.d.messages || []).filter((m) => m.pinned).length === 9,
  String((unpinState.d.messages || []).filter((m) => m.pinned).length));

console.log('\n== the three-reaction cap ==');
const reactTarget = (await send(dm.id, { text: 'react to me' })).d.message;
for (const emoji of ['👍', '🔥', '🎉', '👀']) {
  await call('POST', '/api/messages/' + reactTarget.id + '/react', { emoji }, A.token);
}
let reacted = (await history(dm.id)).find((m) => m.id === reactTarget.id);
let mine = [];
for (const r of reacted.reactions || []) if (r.users.includes(A.user.id)) mine.push(r.emoji);
ok('a fourth reaction replaces the oldest instead of being ignored', mine.length === 3, JSON.stringify(mine));
ok('the oldest emoji is the one that went', !mine.includes('👍'), JSON.stringify(mine));

console.log('\n== view-once media is consumed once ==');
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);
const up = await fetch(R + '/api/chats/' + dm.id + '/upload?kind=image&name=once.png', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + A.token, 'Content-Type': 'image/png' },
  body: png,
});
const upData = await up.json();
ok('the photo uploaded', up.status === 200, JSON.stringify(upData).slice(0, 100));
const onceMsg = (await send(dm.id, { type: 'image', mediaId: upData.media.id, viewOnce: true })).d.message;
const viewed1 = await call('POST', '/api/messages/' + onceMsg.id + '/viewed', {}, B.token);
ok('the first open is allowed', viewed1.s === 200, JSON.stringify(viewed1.d));
const viewed2 = await call('POST', '/api/messages/' + onceMsg.id + '/viewed', {}, B.token);
const bView = (await history(dm.id, B.token)).find((m) => m.id === onceMsg.id);
ok('B now sees it as consumed', bView.viewOnce === 'consumed', String(bView.viewOnce));
const aView = (await history(dm.id, A.token)).find((m) => m.id === onceMsg.id);
ok('the sender is not burned by their own upload', aView.viewOnce === true, String(aView.viewOnce));

/* The media URL itself must stop serving the bytes after the view. This is checked by
   backdating the view record past the grace window rather than sleeping two minutes. */
const mediaKey = upData.media.id;
const fetchMedia = async (token) => {
  const r = await fetch(R + '/media/' + mediaKey, { headers: { Authorization: 'Bearer ' + token } });
  return r.status;
};
ok('the bytes are still fetched inside the grace window', (await fetchMedia(B.token)) === 200, 'status ' + (await fetchMedia(B.token)));
const dbPath = process.env.DATA_DIR;
ok('a data dir is visible to the test', !!dbPath, String(dbPath));
if (dbPath) {
  const { DatabaseSync } = await import('node:sqlite');
  const conn = new DatabaseSync(dbPath + '/nest.db');
  conn.prepare('UPDATE media_views SET viewed_at = ? WHERE media_id = ? AND user_id = ?')
    .run(Date.now() - 3600e3, mediaKey, B.user.id);
  conn.close();
  ok('after the grace window the URL refuses the bytes', (await fetchMedia(B.token)) === 410, 'status ' + (await fetchMedia(B.token)));
  ok('the sender can still fetch their own upload', (await fetchMedia(A.token)) === 200, 'status ' + (await fetchMedia(A.token)));
}

console.log('\n== cloud drafts ==');
await call('PUT', '/api/chats/' + dm.id + '/draft', { text: 'half-written idea' }, A.token);
const drafts = await call('GET', '/api/drafts', undefined, A.token);
const savedDraft = (drafts.d.drafts || []).find((d) => d.chatId === dm.id);
ok('the draft is stored server-side', savedDraft && savedDraft.text === 'half-written idea', JSON.stringify(savedDraft));
await call('PUT', '/api/chats/' + dm.id + '/draft', { text: '' }, A.token);
const afterClear = await call('GET', '/api/drafts', undefined, A.token);
ok('clearing the text removes the draft', !(afterClear.d.drafts || []).some((d) => d.chatId === dm.id), JSON.stringify(afterClear.d.drafts));

console.log('\n== folders ==');
const made = await call('POST', '/api/folders', { title: 'Family', filter: { types: ['group'], unread: true, junk: 1 } }, A.token);
ok('a folder is created', made.s === 200, JSON.stringify(made.d));
ok('unknown filter keys are dropped', made.d.folder.filter.junk === undefined, JSON.stringify(made.d.folder.filter));
const listed = await call('GET', '/api/folders', undefined, A.token);
ok('the folder is listed for its owner only', listed.d.folders.length === 1, String(listed.d.folders.length));
const otherFolders = await call('GET', '/api/folders', undefined, B.token);
ok('another user sees none of them', otherFolders.d.folders.length === 0, String(otherFolders.d.folders.length));
const patched = await call('PATCH', '/api/folders/' + made.d.folder.id, { title: 'Close family' }, A.token);
ok('a folder can be renamed', patched.d.folder.title === 'Close family', patched.d.folder.title);
let folderCap = null;
for (let i = 0; i < 19; i += 1) {
  folderCap = await call("POST", "/api/folders", { title: "F" + i }, A.token);
}
ok("the twentieth folder is accepted", folderCap.s === 200, folderCap.s);
const overCap = await call('POST', '/api/folders', { title: 'too many' }, A.token);
ok('the twenty-first is refused', overCap.s === 400, overCap.s + ' ' + overCap.d.error);

console.log('\n== scheduled messages deliver themselves ==');
const dueAt = Date.now() + 6500;
const scheduled = await send(dm.id, { text: 'from the future', scheduledAt: dueAt });
ok('scheduling returns a scheduled row', scheduled.d.scheduled && scheduled.d.scheduled.id > 0, JSON.stringify(scheduled.d).slice(0, 120));
const beforeDue = await history(dm.id);
ok('it is not in the chat yet', !beforeDue.some((m) => m.text === 'from the future'), String(beforeDue.length));
let appeared = false;
for (let i = 0; i < 30; i += 1) {
  await new Promise((r) => setTimeout(r, 1000));
  const list = await history(dm.id);
  if (list.some((m) => m.text === 'from the future')) { appeared = true; break; }
}
ok('the ticker delivered it when due', appeared);
const pendingList = await call('GET', '/api/scheduled', undefined, A.token);
ok('the outbox is empty again', (pendingList.d.scheduled || []).length === 0, JSON.stringify(pendingList.d.scheduled));

console.log('\n== a scheduled message keeps its formatting, quote and silence ==');
/* The row is parked as data, not markup, so the ticker has to hand the spans back to
   createMessage. A scheduled bold + silent + quoted message must arrive exactly like an
   immediate one, otherwise "send later" quietly degrades every rich message to plain text. */
const richSchedule = await send(dm.id, {
  text: 'bold and quiet',
  entities: [{ type: 'bold', offset: 0, length: 4 }],
  silent: true,
  effect: 'hearts',
  quoteText: 'a quoted phrase',
  scheduledAt: Date.now() + 6000,
});
ok('the rich row is parked', !!richSchedule.d.scheduled, JSON.stringify(richSchedule.d).slice(0, 160));
const parked = richSchedule.d.scheduled;
ok('the parked row remembers its spans', Array.isArray(parked.entities) && parked.entities[0].type === 'bold', JSON.stringify(parked.entities));
ok('the parked row remembers the quote', parked.quoteText === 'a quoted phrase', String(parked.quoteText));
ok('the parked row remembers silence and effect', parked.silent === true && parked.effect === 'hearts', JSON.stringify({ s: parked.silent, e: parked.effect }));
let richArrived = null;
for (let i = 0; i < 30; i += 1) {
  await new Promise((r) => setTimeout(r, 1000));
  const list = await history(dm.id);
  richArrived = list.find((m) => m.text === 'bold and quiet');
  if (richArrived) break;
}
ok('the ticker delivered the rich message', !!richArrived);
ok('its formatting survived the wait', richArrived && Array.isArray(richArrived.entities) && richArrived.entities[0].type === 'bold', JSON.stringify(richArrived && richArrived.entities));
ok('its quote survived the wait', richArrived && richArrived.quoteText === 'a quoted phrase', String(richArrived && richArrived.quoteText));
ok('its silence survived the wait', richArrived && richArrived.silent === true, String(richArrived && richArrived.silent));
ok('its effect survived the wait', richArrived && richArrived.effect === 'hearts', String(richArrived && richArrived.effect));

/* ---------------- the browser pass ---------------- */
const browser = await firefox.launch({ headless: true });
/* Clicking a chat row is asynchronous on the server side, and a re-render can replace the
   row between the click and the history paint. Retry until the chat pane is actually open. */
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
    if (state.open) {
      await pg.waitForTimeout(700);
      return true;
    }
    await pg.waitForTimeout(400);
  }
  return false;
}
const ctx = await browser.newContext({ viewport: { width: 1180, height: 860 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
await page.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.chat-item', { timeout: 20000 });
ok('the direct chat opens after the reload', await openChatById(page, dm.id), '');

console.log('\n== the parser turns markers into elements ==');
await page.evaluate(() => {
  document.getElementById('input').value = 'a **bold** b *it* c `code` d ||hide||';
  document.getElementById('composer').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
});
await page.waitForTimeout(1200);
const domRich = await page.evaluate(() => {
  const bubbles = Array.from(document.querySelectorAll('.msg.out .msg-text'));
  const last = bubbles[bubbles.length - 1];
  if (!last) return null;
  return {
    textContent: last.textContent,
    bold: !!last.querySelector('b'),
    italic: !!last.querySelector('i'),
    code: !!last.querySelector('code.ic-code'),
    spoiler: !!last.querySelector('.spoiler'),
    spoilerHidden: last.querySelector('.spoiler') ? !last.querySelector('.spoiler').classList.contains('revealed') : null,
  };
});
ok('a bubble was produced', !!domRich, JSON.stringify(domRich));
ok('markers are not shown as literal asterisks', domRich && !/\*\*/.test(domRich.textContent), domRich && domRich.textContent);
ok('bold renders as <b>', domRich && domRich.bold);
ok('italic renders as <i>', domRich && domRich.italic);
ok('inline code renders as <code>', domRich && domRich.code);
ok('spoiler renders hidden', domRich && domRich.spoiler && domRich.spoilerHidden);

console.log('\n== mention highlighting survives formatting ==');
await page.evaluate(() => {
  document.getElementById('input').value = 'ping @somebody_here in **this** text';
  document.getElementById('composer').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
});
await page.waitForTimeout(1200);
const mention = await page.evaluate(() => {
  const last = Array.from(document.querySelectorAll('.msg.out .msg-text')).pop();
  if (!last) return null;
  return {
    mentions: Array.from(last.querySelectorAll('.mention')).map((n) => n.textContent),
    bold: !!last.querySelector('b'),
    text: last.textContent,
  };
});
ok('an @mention is still highlighted next to formatting', mention && mention.mentions.includes('@somebody_here'), JSON.stringify(mention));
ok('the formatting in the same message still applies', mention && mention.bold === true, JSON.stringify(mention));

const spoilerReveal = await page.evaluate(() => {
  const sp = document.querySelector('.msg.out .spoiler');
  if (!sp) return null;
  sp.click();
  return sp.classList.contains('revealed');
});
ok('tapping a spoiler reveals it', spoilerReveal === true, String(spoilerReveal));

console.log('\n== a code block gets a language label and a copy button ==');
await page.evaluate(() => {
  document.getElementById('input').value = '```js\nconst x = 1;\n```';
  document.getElementById('composer').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
});
await page.waitForTimeout(900);
const block = await page.evaluate(() => {
  const pre = Array.from(document.querySelectorAll('.msg.out .code-block')).pop();
  if (!pre) return null;
  return {
    lang: pre.dataset.lang,
    copy: !!pre.querySelector('.code-copy'),
    code: pre.querySelector('code') ? pre.querySelector('code').textContent : '',
  };
});
ok('a fenced block renders', !!block, JSON.stringify(block));
ok('the language label is kept', block && block.lang === 'js', block && block.lang);
ok('the block has a copy button', block && block.copy);
ok('the block body is preserved', block && block.code.indexOf('const x = 1;') >= 0, block && block.code);

console.log('\n== effects play on arrival ==');
const fx = await page.evaluate(async () => {
  const before = document.querySelectorAll('.msg-effect').length;
  const input = document.getElementById('input');
  input.value = 'boom';
  /* Pick the effect through the dialog the send button opens. */
  document.getElementById('sendBtn').dispatchEvent(new Event('pointerdown', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 500));
  const btn = Array.from(document.querySelectorAll('.effect-btn')).find((b) => /Fireworks/.test(b.textContent));
  if (btn) btn.click();
  await new Promise((r) => setTimeout(r, 400));
  return { before, after: document.querySelectorAll('.msg-effect').length };
});
ok('an effect canvas is drawn', fx.after > fx.before, JSON.stringify(fx));

console.log('\n== the draft survives a reload ==');
await page.evaluate(() => {
  const input = document.getElementById('input');
  input.value = 'unsent thought';
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(1200);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.chat-item', { timeout: 20000 });
await openChatById(page, dm.id);
const restored = await page.evaluate(() => document.getElementById('input').value);
ok('the half-written message is restored', restored === 'unsent thought', JSON.stringify(restored));

console.log('\n== each chat keeps its own draft, and switching does not leak text ==');
/* Two chats: type in one, switch, type in the other, switch back. The text must follow the
   chat, not the window. */
await page.evaluate(async (id) => {
  const input = document.getElementById('input');
  input.value = 'draft for the first chat';
  input.dispatchEvent(new Event('input', { bubbles: true }));
}, dm.id);
await page.waitForTimeout(400);
const secondId = await page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('.chat-item'));
  const active = document.querySelector('.chat-item.active');
  const other = rows.find((r) => r !== active && !r.classList.contains('archive-row'));
  return other ? Number(other.dataset.chat) : null;
});
ok('there is a second chat to switch to', !!secondId, String(secondId));
if (secondId) {
  await openChatById(page, secondId);
  const leaked = await page.evaluate(() => ({ value: document.getElementById('input').value, draft: null }));
  ok('switching chats does not carry the old text over', leaked.value === '' || !/first chat/.test(leaked.value), JSON.stringify(leaked));
  await page.evaluate(() => {
    const input = document.getElementById('input');
    input.value = 'draft for the second chat';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(1000);
  await openChatById(page, dm.id);
  const back = await page.evaluate(() => document.getElementById('input').value);
  ok('the first chat gets its own draft back', back === 'draft for the first chat', JSON.stringify(back));
  const draftsNow = await call('GET', '/api/drafts', undefined, A.token);
  const texts = (draftsNow.d.drafts || []).map((d) => d.text).sort();
  ok('both drafts are stored server-side', texts.length === 2 && texts[0] === 'draft for the first chat', JSON.stringify(texts));
  await page.evaluate((ids) => {
    ids.forEach((id) => {
      fetch('/api/chats/' + id + '/draft', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('nest_token') },
        body: JSON.stringify({ text: '' }),
      });
    });
  }, [dm.id, secondId]);
  await page.waitForTimeout(400);
}

console.log('\n== the folder tab appears in the list ==');
const tabs = await page.evaluate(() => Array.from(document.querySelectorAll('#folderTabs button')).map((b) => b.textContent.trim()));
ok('a custom folder shows as a tab', tabs.some((t) => /Close family/.test(t)), JSON.stringify(tabs));
const editedTab = await page.evaluate(async () => {
  const tab = Array.from(document.querySelectorAll('#folderTabs button')).find((b) => /Close family/.test(b.textContent));
  if (!tab) return { open: false, why: 'no tab' };
  const r = tab.getBoundingClientRect();
  tab.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.x + 6, clientY: r.y + 6 }));
  await new Promise((res) => setTimeout(res, 800));
  tab.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  return {
    open: !document.getElementById('modal').hidden,
    heading: (document.querySelector('#modal h2') || {}).textContent,
  };
});
ok('a long press on a custom tab opens its editor', editedTab.open && /Edit folder/.test(editedTab.heading || ''), JSON.stringify(editedTab));
await page.evaluate(() => {
  const btns = Array.from(document.querySelectorAll('#modal .actions button'));
  const cancel = btns.find((b) => /Cancel/.test(b.textContent));
  if (cancel) cancel.click();
});
await page.waitForTimeout(300);
const filtered = await page.evaluate(async () => {
  const tab = Array.from(document.querySelectorAll('#folderTabs button')).find((b) => /Close family/.test(b.textContent));
  if (!tab) return null;
  tab.click();
  await new Promise((res) => setTimeout(res, 500));
  return {
    active: !!document.querySelector('#folderTabs button.active[data-custom]'),
    rows: Array.from(document.querySelectorAll('.chat-item:not(.archive-row)')).length,
    titles: Array.from(document.querySelectorAll('.chat-item:not(.archive-row) .ci-title')).map((n) => n.textContent),
  };
});
ok('the folder tab filters the list', filtered && filtered.active && filtered.rows === 0, JSON.stringify(filtered));
await page.evaluate(() => {
  const all = document.querySelector('#folderTabs button[data-folder="all"]');
  if (all) all.click();
});
await page.waitForTimeout(400);

console.log('\n== the forward and schedule dialogs offer their switches ==');
/* A long press is pointerdown + 460 ms; a contextmenu event alone does nothing, because the
   phone has no right-click. Driving the real gesture is also what proves the timing. */
const fwdBox = await page.evaluate(async () => {
  const el = Array.from(document.querySelectorAll('.msg')).pop();
  if (!el) return { open: false, checks: [], why: 'no message' };
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.x + 18, clientY: r.y + 8 }));
  await new Promise((res) => setTimeout(res, 700));
  const sheetOpen = !document.getElementById('sheet').hidden;
  const fwd = document.querySelector('#sheetBody [data-act="forward"]');
  if (fwd) fwd.click();
  await new Promise((res) => setTimeout(res, 500));
  return {
    open: !document.getElementById('modal').hidden,
    sheetOpen,
    checks: Array.from(document.querySelectorAll('#modal .check')).map((l) => l.textContent.trim()),
  };
});
ok('a long press opens the message sheet', fwdBox.sheetOpen === true, JSON.stringify(fwdBox));
ok('forward offers "hide sender" and "remove caption"', fwdBox.open && fwdBox.checks.some((c) => /Hide sender/.test(c)) && fwdBox.checks.some((c) => /Remove caption/.test(c)),
  JSON.stringify(fwdBox));
await page.evaluate(() => { const c = document.querySelector('#modal .actions button'); if (c) c.click(); });
await page.waitForTimeout(400);

await page.evaluate(() => { document.getElementById('attachBtn').click(); });
await page.waitForTimeout(400);
const attachOpts = await page.evaluate(() => Array.from(document.querySelectorAll('#attachSheet [data-attach]')).map((b) => b.dataset.attach));
ok('the attach sheet lists schedule and silent', attachOpts.includes('schedule') && attachOpts.includes('silent'), JSON.stringify(attachOpts));
await page.evaluate(() => { const b = document.querySelector('#attachSheet [data-attach="schedule"]'); if (b) b.click(); });
await page.waitForTimeout(600);
const schedBox = await page.evaluate(() => ({
  open: !document.getElementById('modal').hidden,
  hasDate: !!document.querySelector('#modal input[type="datetime-local"]'),
  presets: Array.from(document.querySelectorAll('#modal .effect-btn')).length,
}));
ok('the schedule dialog has presets and a date field', schedBox.open && schedBox.hasDate && schedBox.presets === 4, JSON.stringify(schedBox));
/* Cancel by name, not by position: "Schedule" is the first action and with text left in the
   box it would park that text, which is correct behaviour and not what this step tests. */
await page.evaluate(() => {
  const cancel = Array.from(document.querySelectorAll('#modal .actions button')).find((b) => /Cancel/.test(b.textContent));
  if (cancel) cancel.click();
});
await page.waitForTimeout(400);

console.log('\n== an empty composer cannot arm a schedule ==');
/* The dangerous variant: pick a time with nothing typed. The dialog must refuse rather than
   leave a timer armed that would silently park the next thing typed. */
await page.evaluate(() => {
  const input = document.getElementById('input');
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(300);
await page.evaluate(() => { document.getElementById('attachBtn').click(); });
await page.waitForTimeout(400);
await page.evaluate(() => { const b = document.querySelector('#attachSheet [data-attach="schedule"]'); if (b) b.click(); });
await page.waitForTimeout(600);
await page.evaluate(() => {
  const first = document.querySelector('#modal .effect-btn');
  if (first) first.click();
});
await page.waitForTimeout(700);
const armed = await page.evaluate(() => ({
  modalOpen: !document.getElementById('modal').hidden,
  toastText: (document.getElementById('toast') || {}).textContent || '',
}));
ok('scheduling with no text is refused', armed.modalOpen === true || /Type the message first/.test(armed.toastText), JSON.stringify(armed));
await page.evaluate(() => {
  const cancel = Array.from(document.querySelectorAll('#modal .actions button')).find((b) => /Cancel/.test(b.textContent));
  if (cancel) cancel.click();
});
await page.waitForTimeout(400);
/* Type something ordinary and send it: it must arrive immediately, not sit in the outbox. */
await page.evaluate(() => {
  const input = document.getElementById('input');
  input.value = 'not scheduled after all';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  document.getElementById('composer').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
});
await page.waitForTimeout(1500);
const notParked = await call('GET', '/api/scheduled', undefined, A.token);
ok('a message typed after a refused schedule is not parked', (notParked.d.scheduled || []).every((s) => s.text !== 'not scheduled after all'), JSON.stringify(notParked.d.scheduled));
const arrivedNow = await history(dm.id);
ok('it is in the chat instead', arrivedNow.some((m) => m.text === 'not scheduled after all'), String(arrivedNow.length));

console.log('\n== the outbox lists what is parked, with its badges ==');
/* Park one message through the API, then open the outbox the way a user would and check the
   row says both what will arrive and why it will be quiet. */
const parkMe = await send(dm.id, { text: 'outbox preview', silent: true, effect: 'fire', quoteText: 'earlier words', scheduledAt: Date.now() + 3600e3 });
ok('a message is parked for the outbox', !!parkMe.d.scheduled, JSON.stringify(parkMe.d).slice(0, 120));
const outbox = await page.evaluate(async () => {
  const modal = document.getElementById('modal');
  const openers = Array.from(document.querySelectorAll('button'));
  const target = openers.find((b) => /Scheduled messages/.test(b.textContent) && b.offsetParent !== null);
  if (target) { target.click(); return { via: 'button' }; }
  return { via: null };
});
/* The profile modal holds the button; open it directly if the sidebar is showing the chat. */
if (!outbox.via) {
  await page.evaluate(() => {
    const btn = document.getElementById('profileBtn');
    if (btn) btn.click();
  });
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const target = Array.from(document.querySelectorAll('#modal button, #modal .actions button'))
      .find((b) => /Scheduled messages/.test(b.textContent));
    if (target) target.click();
  });
}
await page.waitForTimeout(600);
const outboxView = await page.evaluate(() => {
  const row = document.querySelector('.sched-row');
  if (!row) return null;
  return {
    text: row.textContent,
    marks: Array.from(row.querySelectorAll('.sched-marks span')).map((n) => n.textContent),
    bell: !!row.querySelector('.sched-marks .ic'),
    hasCancel: Array.from(row.querySelectorAll('button')).some((b) => /Cancel/.test(b.textContent)),
  };
});
ok('the outbox shows the parked message', outboxView && /outbox preview/.test(outboxView.text), JSON.stringify(outboxView));
ok('the outbox marks it silent with a bell', outboxView && outboxView.bell === true, JSON.stringify(outboxView));
ok('the outbox names the chosen effect', outboxView && outboxView.marks.some((m) => /Fire/.test(m)), JSON.stringify(outboxView));
ok('the outbox shows the quoted phrase', outboxView && /earlier words/.test(outboxView.text), JSON.stringify(outboxView));
ok('the outbox offers a cancel', outboxView && outboxView.hasCancel === true, JSON.stringify(outboxView));
await page.evaluate(async () => {
  const row = document.querySelector('.sched-row');
  if (row) {
    const cancel = Array.from(row.querySelectorAll('button')).find((b) => /Cancel/.test(b.textContent));
    if (cancel) cancel.click();
  }
});
await page.waitForTimeout(700);
const afterCancel = await call('GET', '/api/scheduled', undefined, A.token);
ok('cancelling from the outbox removes it', (afterCancel.d.scheduled || []).every((s) => s.text !== 'outbox preview'), JSON.stringify(afterCancel.d.scheduled));
await page.evaluate(() => { const c = document.querySelector('#modal .actions button'); if (c) c.click(); });
await page.waitForTimeout(300);

console.log('\n== a silent send shows the mark but does not ring ==');
const silentMark = await page.evaluate(async () => {
  document.getElementById('attachBtn').click();
  await new Promise((r) => setTimeout(r, 300));
  const b = document.querySelector('#attachSheet [data-attach="silent"]');
  if (!b) return { ok: false, why: 'no silent entry' };
  b.click();
  await new Promise((r) => setTimeout(r, 200));
  const on = document.getElementById('sendBtn').classList.contains('silent');
  const input = document.getElementById('input');
  input.value = 'hush hush';
  document.getElementById('composer').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  await new Promise((r) => setTimeout(r, 1200));
  const off = document.getElementById('sendBtn').classList.contains('silent');
  const last = Array.from(document.querySelectorAll('.msg.out .msg-text')).pop();
  return { ok: on && !off, mark: !!(last && last.querySelector('.silent-mark')) };
});
ok('the silent switch toggles on and resets after the send', silentMark.ok, JSON.stringify(silentMark));
ok('a silent bubble carries the bell-off mark', silentMark.mark === true, String(silentMark.mark));

/* The chat row advertises whether the other person has read your last message, the way
   Telegram's tick sits beside the timestamp. It is rendered from the same `lastMessage` the
   preview uses, so a row whose preview says "you wrote this" and whose tick says nothing is a
   contradiction the product was shipping: `chatItemParts` looked up `.ci-ticks` and no code
   ever created the span. */
console.log('\n== the row reports whether your last message was read ==');
{
  await send(dm.id, { type: 'text', text: 'read receipt please' }, A.token);
  await page.waitForTimeout(900);
  const rowTick = async () => page.evaluate((chatId) => {
    const row = document.querySelector('.chat-item[data-chat="' + chatId + '"]');
    const t = row && row.querySelector('.ci-ticks');
    if (!t) return { missing: 'span' };
    const b = t.getBoundingClientRect();
    return {
      hidden: t.hidden,
      icon: !!t.querySelector('svg'),
      read: t.classList.contains('read'),
      box: [Math.round(b.width), Math.round(b.height)],
    };
  }, String(dm.id));

  const before = await rowTick();
  ok('a sent message shows a tick', !before.missing && before.hidden === false && before.icon === true,
    JSON.stringify(before));
  ok('it is a single tick until it is read', before.read === false, JSON.stringify(before));

  /* A second real client reads the chat. Nothing is faked: this is the same socket event the
     phone receives when the other person opens the conversation. */
  const ctxB = await browser.newContext({ viewport: { width: 420, height: 860 } });
  const pageB = await ctxB.newPage();
  await pageB.goto(R + '/', { waitUntil: 'domcontentloaded' });
  await pageB.evaluate((t) => localStorage.setItem('nest_token', t), B.token);
  await pageB.reload({ waitUntil: 'domcontentloaded' });
  await pageB.waitForSelector('.chat-item', { timeout: 20000 });
  await openChatById(pageB, dm.id);
  await page.waitForTimeout(1600);

  const after = await rowTick();
  ok('reading it turns the tick double and accent-coloured',
    after.read === true && after.icon === true, JSON.stringify(after));
  ok('the row tick does not leave its column',
    after.box && after.box[0] > 8 && after.box[0] < 24 && after.box[1] > 8,
    JSON.stringify(after.box));
  const ownB = await pageB.evaluate((chatId) => {
    const row = document.querySelector('.chat-item[data-chat="' + chatId + '"]');
    const t = row && row.querySelector('.ci-ticks');
    return t ? { hidden: t.hidden } : { missing: true };
  }, String(dm.id));
  ok('the reader sees no tick for the writer\'s message', ownB.missing || ownB.hidden === true,
    JSON.stringify(ownB));
  await ctxB.close();
}

console.log('\n== errors ==');
ok('no page errors', errors.length === 0, errors.join(' | '));

await browser.close();
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
