import { firefox } from 'playwright';

/* Regression test for the Telegram-style video message recorder.
   The old implementation drew the round camera preview inside the composer bar, which made
   the gesture look broken and hid most of the frame. This test drives the real pointer
   gesture and checks that a full-screen circle appears, that releasing sends the note, that
   sliding up locks it, and that sliding left discards it. */

const R = process.env.R || 'http://127.0.0.1:4010';
const tag = Date.now().toString(36).slice(-5);

const call = async (method, path, body, token, contentType) => {
  const headers = {};
  if (body && !contentType) headers['Content-Type'] = 'application/json';
  if (contentType) headers['Content-Type'] = contentType;
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(R + path, {
    method,
    headers,
    body: body ? (contentType ? body : JSON.stringify(body)) : undefined,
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
  username: 'vn' + tag, displayName: 'Alex', password: 'test1234',
})).d;
const B = (await call('POST', '/api/register', {
  username: 'vnb' + tag, displayName: 'Boris', password: 'test1234',
})).d;
const dm = (await call('POST', '/api/chats', { type: 'dm', username: 'vnb' + tag }, A.token)).d.chat;
if (!A.token || !dm) {
  console.error('setup failed', JSON.stringify({ A, dm }));
  process.exit(1);
}

const browser = await firefox.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 420, height: 860 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200)); });

await page.addInitScript(`(() => {
  const md = navigator.mediaDevices;
  if (!md) return;
  const makeVideo = () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 320;
    const g = canvas.getContext('2d');
    let hue = 0;
    setInterval(() => {
      hue = (hue + 7) % 360;
      g.fillStyle = 'hsl(' + hue + ', 70%, 48%)';
      g.fillRect(0, 0, 320, 320);
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(160, 160, 42, 0, Math.PI * 2);
      g.fill();
    }, 60);
    return canvas.captureStream(30);
  };
  const makeAudio = () => {
    const ac = new AudioContext();
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    gain.gain.value = 0.04;
    const dest = ac.createMediaStreamDestination();
    osc.connect(gain).connect(dest);
    osc.start();
    return dest.stream;
  };
  md.getUserMedia = async (constraints) => {
    const out = [];
    if (constraints && constraints.video) out.push(...makeVideo().getVideoTracks());
    if (constraints && constraints.audio) out.push(...makeAudio().getAudioTracks());
    if (!out.length) throw new Error('fake stream has no tracks');
    return new MediaStream(out);
  };
})()`);

await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
await page.evaluate((t) => {
  localStorage.setItem('nest_token', t);
  localStorage.setItem('nest_rec_mode', 'video');
}, A.token);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.chat-item', { timeout: 20000 });
await page.evaluate((id) => {
  const item = Array.from(document.querySelectorAll('.chat-item')).find((x) => x.dataset.chat === String(id));
  if (item) item.click();
}, dm.id);
await page.waitForTimeout(800);

const historyCount = async () => {
  const res = await call('GET', '/api/chats/' + dm.id + '/messages?limit=50', undefined, A.token);
  return (res.d.messages || []).filter((m) => m.type === 'video_note').length;
};

const before = await historyCount();

/* ---- 1. hold opens the full-screen circle and release sends ---- */
await page.evaluate(() => {
  document.getElementById('recBtn').dispatchEvent(new PointerEvent('pointerdown', {
    bubbles: true, cancelable: true, clientX: 390, clientY: 810, pointerId: 1,
  }));
});
await page.waitForTimeout(1400);
const open = await page.evaluate(() => {
  const ov = document.getElementById('vnRecorder');
  const video = document.getElementById('vnRecVideo');
  return {
    overlay: !ov.hidden,
    composerHidden: document.getElementById('composer').classList.contains('recording'),
    barHidden: document.getElementById('recordBar').hidden,
    hasStream: !!(video && video.srcObject),
    width: video ? video.videoWidth : 0,
    sendDisabled: document.getElementById('vnRecSend').disabled,
  };
});
ok('holding the camera button opens the full-screen recorder', open.overlay === true, JSON.stringify(open));
ok('the old composer record bar is not used for video', open.barHidden === true && open.composerHidden === true,
  JSON.stringify(open));
ok('the circle shows the live camera feed', open.hasStream === true && open.width > 0, JSON.stringify(open));
ok('Send becomes available once the stream is live', open.sendDisabled === false, JSON.stringify(open));

await page.evaluate(() => {
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 390, clientY: 810, pointerId: 1 }));
});
await page.waitForTimeout(2500);
const afterRelease = await historyCount();
ok('releasing sends the video note immediately', afterRelease === before + 1,
  'before=' + before + ' after=' + afterRelease);
const closed = await page.evaluate(() => document.getElementById('vnRecorder').hidden);
ok('the recorder closes after sending', closed === true, String(closed));

/* ---- 2. slide up locks, release keeps recording, Send finishes ---- */
await page.evaluate(() => {
  document.getElementById('recBtn').dispatchEvent(new PointerEvent('pointerdown', {
    bubbles: true, cancelable: true, clientX: 390, clientY: 810, pointerId: 2,
  }));
});
await page.waitForTimeout(500);
await page.evaluate(() => {
  window.dispatchEvent(new PointerEvent('pointermove', {
    bubbles: true, clientX: 390, clientY: 700, pointerId: 2,
  }));
});
await page.waitForTimeout(250);
const locked = await page.evaluate(() => ({
  cls: document.getElementById('vnRecorder').classList.contains('locked'),
  hint: document.getElementById('vnRecHint').textContent,
}));
ok('sliding up locks the recorder', locked.cls === true, JSON.stringify(locked));
await page.evaluate(() => {
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 390, clientY: 700, pointerId: 2 }));
});
await page.waitForTimeout(500);
const stillOpen = await page.evaluate(() => !document.getElementById('vnRecorder').hidden);
ok('releasing a locked recorder keeps recording', stillOpen === true, String(stillOpen));
await page.evaluate(() => document.getElementById('vnRecSend').click());
await page.waitForTimeout(2500);
const afterLocked = await historyCount();
ok('the locked Send button sends exactly one note', afterLocked === before + 2,
  'after=' + afterLocked);

/* ---- 3. slide left cancels without sending ---- */
await page.evaluate(() => {
  document.getElementById('recBtn').dispatchEvent(new PointerEvent('pointerdown', {
    bubbles: true, cancelable: true, clientX: 390, clientY: 810, pointerId: 3,
  }));
});
await page.waitForTimeout(500);
await page.evaluate(() => {
  window.dispatchEvent(new PointerEvent('pointermove', {
    bubbles: true, clientX: 290, clientY: 810, pointerId: 3,
  }));
});
await page.waitForTimeout(400);
const cancelled = await page.evaluate(() => document.getElementById('vnRecorder').hidden);
ok('sliding left discards the recording', cancelled === true, String(cancelled));
const afterCancel = await historyCount();
ok('a discarded note never reaches the server', afterCancel === before + 2, 'after=' + afterCancel);

/* ---- 4. the chat paints the sent note as a circle ---- */
const painted = await page.evaluate(() => ({
  notes: document.querySelectorAll('.video-note').length,
  round: Array.from(document.querySelectorAll('.video-note')).every((n) => {
    const s = getComputedStyle(n);
    return s.borderRadius === '50%' || parseFloat(s.borderTopLeftRadius) >= 90;
  }),
}));
ok('the sent note is drawn as a circle in the chat', painted.notes >= 1 && painted.round === true,
  JSON.stringify(painted));
ok('no page errors while recording video notes', errors.length === 0, errors.slice(0, 3).join(' | '));

await ctx.close();
await browser.close();
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
