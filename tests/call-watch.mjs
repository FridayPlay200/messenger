import { firefox } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';

/* Regression test for the Android background call watcher.
   The native shell has no FCM, so it keeps an SSE request open. This test proves that:
     - the stream authenticates with the query token,
     - starting a call delivers a `call` frame even with no Socket.IO connection for the callee,
     - ending the call delivers `call-ended`, which clears the notification,
     - a watcher that connects mid-ring is immediately replayed the call,
     - an invalid token is rejected.
   It exercises the server contract the Java service depends on; the Java side is compiled
   separately by the Android build. */

const R = process.env.R || 'http://127.0.0.1:4010';
const tag = Date.now().toString(36).slice(-6);

const call = async (method, path, body, token) => {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(R + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let d = {};
  try { d = await res.json(); } catch (e) { d = {}; }
  return { s: res.status, d };
};

let pass = 0;
let fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  ok   ' + name + (extra ? '  ' + extra : '')); }
  else { fail += 1; console.log('  FAIL ' + name + (extra ? '  ' + extra : '')); }
};

const A = (await call('POST', '/api/register', {
  username: 'wa' + tag, displayName: 'Alex', password: 'test1234',
})).d;
const B = (await call('POST', '/api/register', {
  username: 'wb' + tag, displayName: 'Boris', password: 'test1234',
})).d;
const dm = (await call('POST', '/api/chats', { type: 'dm', username: 'wb' + tag }, A.token)).d.chat;
if (!A.token || !B.token || !dm) {
  console.error('setup failed', JSON.stringify({ A, B, dm }));
  process.exit(1);
}

/* ---- 1. authentication ---- */
const denied = await fetch(R + '/api/native/watch?token=not-a-real-token');
ok('an invalid watch token is rejected', denied.status === 401, 'status=' + denied.status);
try { await denied.body.cancel(); } catch (e) { /* ignore */ }

/* ---- 2. a real watcher receives a call ---- */
const controller = new AbortController();
const res = await fetch(R + '/api/native/watch?token=' + encodeURIComponent(B.token), {
  signal: controller.signal,
  headers: { Accept: 'text/event-stream' },
});
ok('the watch stream opens', res.status === 200 && /text\/event-stream/.test(res.headers.get('content-type') || ''),
  'status=' + res.status + ' type=' + res.headers.get('content-type'));

const frames = [];
let buffer = '';
const reader = res.body.getReader();
const decoder = new TextDecoder();
const pump = (async () => {
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        const raw = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const event = (raw.match(/^event:\s*(.+)$/m) || [])[1] || '';
        const data = (raw.match(/^data:\s*(.+)$/m) || [])[1] || '';
        if (event) frames.push({ event, data });
      }
    }
  } catch (e) { /* aborted by the test */ }
})();

await sleep(150);

/* B has no page and no socket. The watcher alone must make the call reachable. */
const browser = await firefox.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 420, height: 860 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
await page.addInitScript(`(() => {
  const md = navigator.mediaDevices;
  if (!md) return;
  md.getUserMedia = async () => {
    const cv = document.createElement('canvas');
    cv.width = 320; cv.height = 240;
    const g = cv.getContext('2d');
    let n = 0;
    setInterval(() => {
      n += 3;
      g.fillStyle = '#123'; g.fillRect(0, 0, 320, 240);
      g.fillStyle = '#4fce7a'; g.fillRect(n % 320, 100, 40, 40);
    }, 100);
    const tracks = cv.captureStream(10).getVideoTracks();
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ac = new Ctx();
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    gain.gain.value = 0.02;
    const dest = ac.createMediaStreamDestination();
    osc.connect(gain).connect(dest);
    osc.start();
    dest.stream.getAudioTracks().forEach((t) => tracks.push(t.clone()));
    return new MediaStream(tracks);
  };
})()`);
await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
await page.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.chat-item', { timeout: 20000 });
await page.evaluate((id) => {
  const row = Array.from(document.querySelectorAll('#chatList > .chat-item'))
    .find((r) => r.dataset.chat === String(id));
  if (row) row.click();
}, dm.id);
await page.waitForTimeout(700);
await page.evaluate(() => document.getElementById('callBtn').click());

let callFrame = null;
for (let i = 0; i < 60 && !callFrame; i += 1) {
  callFrame = frames.find((f) => f.event === 'call');
  if (!callFrame) await sleep(100);
}
ok('the watcher receives the incoming call frame', !!callFrame, JSON.stringify(frames));
const callId = callFrame ? JSON.parse(callFrame.data).callId : '';
let parsed = {};
try { parsed = callFrame ? JSON.parse(callFrame.data) : {}; } catch (e) { parsed = {}; }
ok('the frame names the call', !!callId && parsed.callId === callId, JSON.stringify(parsed));
ok('the frame carries the caller name', /Alex/.test(parsed.body || ''), parsed.body);
ok('the frame carries localised action labels', parsed.acceptLabel === 'Answer' && parsed.declineLabel === 'Decline',
  JSON.stringify({ a: parsed.acceptLabel, d: parsed.declineLabel }));
ok('the page itself is on the calling side, not the watcher', await page.evaluate(() => !document.getElementById('call').hidden));

/* ---- 3. ending the call clears the ring ---- */
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#callControls .call-ctl'))
    .find((x) => /End/i.test(x.textContent || '') || x.classList.contains('end'));
  if (b) b.click();
});
let endFrame = null;
for (let i = 0; i < 60 && !endFrame; i += 1) {
  endFrame = frames.find((f) => f.event === 'call-ended');
  if (!endFrame) await sleep(100);
}
ok('the watcher receives call-ended after hang-up', !!endFrame, JSON.stringify(frames));
let endData = {};
try { endData = endFrame ? JSON.parse(endFrame.data) : {}; } catch (e) { endData = {}; }
ok('call-ended names the same call', endData.callId === callId, JSON.stringify(endData));

/* ---- 4. a watch that connects mid-ring replays the call ---- */
const callFramesBefore = frames.filter((f) => f.event === 'call').length;
await page.evaluate(() => document.getElementById('callBtn').click());
let callId2 = '';
for (let i = 0; i < 60 && !callId2; i += 1) {
  const calls = frames.filter((f) => f.event === 'call');
  if (calls.length > callFramesBefore) {
    try { callId2 = JSON.parse(calls[calls.length - 1].data).callId; } catch (e) { callId2 = ''; }
  }
  if (!callId2) await sleep(100);
}
ok('the second call reaches the watcher before the late connection', !!callId2, callId2);
const controller2 = new AbortController();
const res2 = await fetch(R + '/api/native/watch?token=' + encodeURIComponent(B.token), {
  signal: controller2.signal,
  headers: { Accept: 'text/event-stream' },
});
const text2 = await readSome(res2.body, 700);
ok('a late watcher immediately replays a ringing call', /event: call/.test(text2) && (!callId2 || text2.includes(callId2)),
  text2.slice(0, 240).replace(/\n/g, '|'));
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#callControls .call-ctl'))
    .find((x) => /End/i.test(x.textContent || '') || x.classList.contains('end'));
  if (b) b.click();
});

controller.abort();
controller2.abort();
try { await pump; } catch (e) { /* ignore */ }
ok('no page errors while a watcher is connected', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

async function readSome(stream, ms) {
  const rd = stream.getReader();
  const dec = new TextDecoder();
  let out = '';
  let finished = false;
  const timer = sleep(ms).then(() => { finished = true; });
  while (!finished) {
    const next = await Promise.race([rd.read(), timer]);
    if (finished) break;
    if (next.done) break;
    out += dec.decode(next.value, { stream: true });
    if (/event: call/.test(out) && out.includes('\n\n')) break;
  }
  try { rd.releaseLock(); } catch (e) { /* ignore */ }
  return out;
}
