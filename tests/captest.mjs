import { firefox } from 'playwright';
const R = process.env.R || 'http://127.0.0.1:4010';
const post = async (p, body, token) => {
  const r = await fetch(R + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };

const tag = String(Date.now()).slice(-7);
const names = [], users = [];
for (let i = 0; i < 8; i++) {
  const u = (await post('/api/register', { username: 'k' + i + tag, displayName: 'U' + i, password: 'test1234' })).d;
  names.push('k' + i + tag);
  users.push(u);
}
const nine = (await post('/api/chats', { type: 'group', title: 'Nine', usernames: names.slice(1) }, users[0].token)).d.chat;
const six = (await post('/api/chats', { type: 'group', title: 'Six', usernames: names.slice(1, 6) }, users[0].token)).d.chat;
const four = (await post('/api/chats', { type: 'group', title: 'Four', usernames: names.slice(1, 4) }, users[0].token)).d.chat;
const five = (await post('/api/chats', { type: 'group', title: 'Five', usernames: names.slice(1, 5) }, users[0].token)).d.chat;

const b = await firefox.launch({ headless: true });
const p = await b.newPage({ viewport: { width: 1200, height: 820 } });
await p.addInitScript(`(() => {
  const md = navigator.mediaDevices; if (!md) return;
  let dest = null;
  md.getUserMedia = (c) => {
    const tracks = [];
    if (c && c.audio) {
      if (!dest) { const Ctx = window.AudioContext; const ctx = new Ctx(); const o = ctx.createOscillator(); const g = ctx.createGain(); g.gain.value = 0.01; dest = ctx.createMediaStreamDestination(); o.connect(g).connect(dest); o.start(); }
      tracks.push(dest.stream.getAudioTracks()[0]);
    }
    return Promise.resolve(new MediaStream(tracks));
  };
})();`);
await p.goto(R + '/');
await p.evaluate((t) => localStorage.setItem('nest_token', t), users[0].token);
await p.reload();
await p.waitForSelector('.chat-item');
await p.waitForTimeout(600);

/* The server refuses to ring into the void, so a second participant has to be online for the
   allowed-call cases. */
const ctx2 = await b.newContext({ viewport: { width: 900, height: 800 } });
const peer = await ctx2.newPage();
await peer.addInitScript(`(() => {
  const md = navigator.mediaDevices; if (!md) return;
  let dest = null;
  md.getUserMedia = (c) => {
    const tracks = [];
    if (c && c.audio) {
      if (!dest) { const Ctx = window.AudioContext; const ctx = new Ctx(); const o = ctx.createOscillator(); const g = ctx.createGain(); g.gain.value = 0.01; dest = ctx.createMediaStreamDestination(); o.connect(g).connect(dest); o.start(); }
      tracks.push(dest.stream.getAudioTracks()[0]);
    }
    return Promise.resolve(new MediaStream(tracks));
  };
})();`);
await peer.goto(R + '/');
await peer.evaluate((t) => localStorage.setItem('nest_token', t), users[1].token);
await peer.reload();
await peer.waitForSelector('.chat-item', { timeout: 20000 });
await peer.waitForTimeout(800);

async function tryCall(chat, label) {
  await p.evaluate((cid) => Array.from(document.querySelectorAll('#chatList > .chat-item')).find((r) => r.dataset.chat === String(cid)).click(), chat.id);
  await p.waitForTimeout(600);
  await p.evaluate(() => document.evaluate("//*[@id='callBtn']", document, null, 9, null).singleNodeValue.click());
  await p.waitForTimeout(1500);
  const out = await p.evaluate(() => ({
    visible: !document.getElementById('call').hidden,
    toast: (document.querySelector('.toast.show') || {}).textContent || '',
    status: (document.getElementById('callStatus').textContent || '').trim(),
  }));
  if (out.visible) {
    await p.evaluate(() => Array.from(document.querySelectorAll('#callControls .call-ctl')).find((x) => /End|Leave/.test(x.textContent)).click());
    await p.waitForTimeout(800);
  }
  /* Clear any incoming screen the peer is holding. */
  await peer.evaluate(() => {
    const d = document.getElementById('callDecline');
    if (d && !document.getElementById('callIncoming').hidden) d.click();
  }).catch(() => {});
  await peer.waitForTimeout(500);
  return out;
}

console.log('\n== mesh ceilings ==');
const r9 = await tryCall(nine, 'nine');
ok('9-person audio call is refused', !r9.visible && /limited to 6/.test(r9.toast), r9.toast);
const r6 = await tryCall(six, 'six');
ok('6-person audio call is allowed', r6.visible, r6.status);
const r5 = await tryCall(five, 'five');
ok('5-person audio call is allowed', r5.visible, r5.status);

/* Video cap is 4 people, so a 5-person group must be refused and a 4-person group allowed. */
await p.evaluate((cid) => Array.from(document.querySelectorAll('#chatList > .chat-item')).find((r) => r.dataset.chat === String(cid)).click(), five.id);
await p.waitForTimeout(500);
await p.evaluate(() => document.getElementById('videoCallBtn').click());
await p.waitForTimeout(1500);
const v5 = await p.evaluate(() => ({
  visible: !document.getElementById('call').hidden,
  toast: (document.querySelector('.toast.show') || {}).textContent || '',
}));
ok('5-person video call is refused', !v5.visible && /limited to 4/.test(v5.toast), v5.toast);

await p.evaluate((cid) => Array.from(document.querySelectorAll('#chatList > .chat-item')).find((r) => r.dataset.chat === String(cid)).click(), four.id);
await p.waitForTimeout(500);
await p.evaluate(() => document.getElementById('videoCallBtn').click());
await p.waitForTimeout(1500);
const v4 = await p.evaluate(() => ({
  visible: !document.getElementById('call').hidden,
  status: (document.getElementById('callStatus').textContent || '').trim(),
}));
ok('4-person video call is allowed', v4.visible, v4.status);
await p.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#callControls .call-ctl')).find((x) => /End|Leave/.test(x.textContent));
  if (b) b.click();
});

console.log(`\n${pass} passed, ${fail} failed`);
await b.close();
process.exit(fail ? 1 : 0);
