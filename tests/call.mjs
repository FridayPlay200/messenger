import { firefox } from 'playwright';

const R = process.env.R || 'http://127.0.0.1:4010';
const tag = String(Date.now()).slice(-6) + 'c';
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

const A = (await post('/api/register', { username: 'ca' + tag, displayName: 'Ann', password: 'test1234' })).d;
const B = (await post('/api/register', { username: 'cb' + tag, displayName: 'Bob', password: 'test1234' })).d;
const C = (await post('/api/register', { username: 'cc' + tag, displayName: 'Cleo', password: 'test1234' })).d;
const grp = (await post('/api/chats', { type: 'group', title: 'Trio', usernames: ['cb' + tag, 'cc' + tag] }, A.token)).d.chat;
const dm = (await post('/api/chats', { type: 'dm', username: 'cb' + tag }, A.token)).d.chat;

const browser = await firefox.launch({ headless: true });

/* Playwright's Firefox has no fake-media flags, so fake the devices in the page instead: a
   canvas gives a real video track and an oscillator gives a real audio track. WebRTC only
   cares that the tracks exist and flow. */
const FAKE_MEDIA = `(() => {
  const md = navigator.mediaDevices;
  if (!md) return;
  let audioDest = null;
  function fakeStream(constraints) {
    const c = constraints || {};
    const wantVideo = !!c.video;
    const tracks = [];
    if (c.audio) {
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!audioDest) {
          const ctx = new Ctx();
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          gain.gain.value = 0.02;
          audioDest = ctx.createMediaStreamDestination();
          osc.connect(gain).connect(audioDest);
          osc.start();
        }
        audioDest.stream.getAudioTracks().forEach((t) => tracks.push(t.clone()));
      } catch (e) {}
    }
    if (wantVideo) {
      const cv = document.createElement('canvas');
      cv.width = 320; cv.height = 240;
      const g = cv.getContext('2d');
      let n = 0;
      setInterval(() => {
        n += 3;
        g.fillStyle = '#123';
        g.fillRect(0, 0, 320, 240);
        g.fillStyle = '#4fce7a';
        g.fillRect(n % 320, 100, 40, 40);
      }, 100);
      cv.captureStream(10).getVideoTracks().forEach((t) => tracks.push(t));
    }
    return new MediaStream(tracks);
  }
  md.getUserMedia = (constraints) => Promise.resolve(fakeStream(constraints));
  md.enumerateDevices = () => Promise.resolve([
    { deviceId: 'default', kind: 'audiooutput', label: 'Default speaker', groupId: 'g' },
    { deviceId: 'hp', kind: 'audiooutput', label: 'Bluetooth headphones', groupId: 'g' },
    { deviceId: 'mic', kind: 'audioinput', label: 'Mic', groupId: 'g' },
  ]);
})();`;

/* Playwright's Firefox has neither the Document Picture-in-Picture API nor element PiP, so
   both are stubbed. The stub is deliberately a real second document: the product builds its
   window with `createElement`, styles and media elements, and a plain object would hide a
   mistake in any of those. `__pipWindows` keeps the windows so the test can inspect them. */
const PIP_STUB = `(() => {
  window.__pipWindows = [];
  Object.defineProperty(window, 'documentPictureInPicture', {
    configurable: true,
    value: {
      requestWindow: async () => {
        const doc = document.implementation.createHTMLDocument('Nest call');
        const listeners = {};
        const win = {
          document: doc,
          closed: false,
          close() {
            if (this.closed) return;
            this.closed = true;
            (listeners.pagehide || []).forEach((fn) => { try { fn(); } catch (e) {} });
          },
          focus() {},
          addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        };
        window.__pipWindows.push(win);
        return win;
      },
    },
  });
})();`;

async function openAs(account, name) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  await page.addInitScript(FAKE_MEDIA);
  await page.addInitScript(PIP_STUB);
  const errors = [];
  page.on('pageerror', (e) => errors.push(name + ': ' + e.message));
  await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => localStorage.setItem('nest_token', t), account.token);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.chat-item', { timeout: 20000 });
  await page.waitForTimeout(600);
  return { page, ctx, errors };
}

/* Everything below reads the DOM only, the same way a user would. */
const snap = (page) => page.evaluate(() => {
  const call = document.getElementById('call');
  const status = (document.getElementById('callStatus').textContent || '').trim();
  return {
    callVisible: !call.hidden,
    status,
    incoming: !document.getElementById('callIncoming').hidden,
    pip: !document.getElementById('pipCall').hidden,
    group: !document.getElementById('callGrid').hidden,
    tiles: document.querySelectorAll('.call-tile').length,
    peerAudio: document.querySelectorAll('audio[data-peer]').length,
    title: (document.getElementById('callName').textContent || '').trim(),
    remoteAudio: !!document.getElementById('remoteAudio').srcObject,
    remoteVideo: !!document.getElementById('remoteVideo').srcObject,
  };
});

const openChat = async (page, id) => {
  await page.evaluate((cid) => {
    Array.from(document.querySelectorAll('#chatList > .chat-item'))
      .find((r) => r.dataset.chat === String(cid)).click();
  }, id);
  await page.waitForTimeout(700);
};
const press = (page, re) => page.evaluate((pattern) => {
  const rx = new RegExp(pattern);
  const b = Array.from(document.querySelectorAll('#callControls .call-ctl')).find((x) => rx.test(x.textContent));
  if (!b) throw new Error('no control matching ' + pattern);
  b.click();
}, re.source);

const a = await openAs(A, 'A');
const b = await openAs(B, 'B');
const c = await openAs(C, 'C');

console.log('\n== group call: A calls, B and C answer ==');
await openChat(a.page, grp.id);
await a.page.evaluate(() => document.getElementById('callBtn').click());
await a.page.waitForTimeout(1300);

const sa1 = await snap(a.page);
ok('A is on the call screen', sa1.callVisible, sa1.status);
ok('A title is the group', sa1.title === 'Trio', sa1.title);
ok('A sees a participant grid', sa1.group && sa1.tiles >= 1, 'tiles=' + sa1.tiles + ' group=' + sa1.group);

const sb1 = await snap(b.page);
ok('B sees the incoming screen', sb1.incoming && sb1.callVisible, sb1.status);
const sc1 = await snap(c.page);
ok('C sees the incoming screen', sc1.incoming && sc1.callVisible);

await b.page.evaluate(() => document.getElementById('callAccept').click());
await b.page.waitForTimeout(3000);
const sb2 = await snap(b.page);
ok('B joined and dialled A', sb2.peerAudio >= 1 || sb2.remoteAudio, 'peerAudio=' + sb2.peerAudio + ' remote=' + sb2.remoteAudio);
ok('B has a grid after joining', sb2.group && sb2.tiles >= 2, 'tiles=' + sb2.tiles);

await c.page.evaluate(() => document.getElementById('callAccept').click());
await c.page.waitForTimeout(3500);

const sa2 = await snap(a.page);
const sb3 = await snap(b.page);
const sc2 = await snap(c.page);
ok('A shows all three tiles', sa2.tiles === 3, 'tiles=' + sa2.tiles);
ok('B shows all three tiles', sb3.tiles === 3, 'tiles=' + sb3.tiles);
ok('C shows all three tiles', sc2.tiles === 3, 'tiles=' + sc2.tiles);
ok('A has audio for both peers', sa2.peerAudio === 2, 'peerAudio=' + sa2.peerAudio);
ok('A status counts three people', /3 on the call/.test(sa2.status), sa2.status);

console.log('\n== leaving a group call keeps it alive for the others ==');
await press(b.page, /Leave|End/);
await b.page.waitForTimeout(1800);
const sbLeft = await snap(b.page);
ok('B left the call', !sbLeft.callVisible);
const sa3 = await snap(a.page);
ok('A call survives B leaving', sa3.callVisible && /2 on the call/.test(sa3.status), sa3.status);
ok('A dropped B audio', sa3.peerAudio === 1, 'peerAudio=' + sa3.peerAudio);

console.log('\n== minimise to the PiP card ==');
await press(a.page, /Minimise/);
await a.page.waitForTimeout(600);
const pip = await snap(a.page);
ok('PiP card shown, call screen hidden', pip.pip && !pip.callVisible);
await a.page.evaluate(() => document.getElementById('pipEnd').click());
await a.page.waitForTimeout(1500);
const afterA = await snap(a.page);
ok('hanging up from PiP ends the call', !afterA.callVisible && !afterA.pip);
const scEnd = await snap(c.page);
ok('C is told the call ended', !scEnd.callVisible);

console.log('\n== 1:1 call still works ==');
await openChat(a.page, dm.id);
await a.page.evaluate(() => document.getElementById('callBtn').click());
await a.page.waitForTimeout(1300);
const oneA = await snap(a.page);
ok('A is ringing in 1:1', oneA.callVisible && /Ringing/.test(oneA.status) && !oneA.group, oneA.status);
const oneB = await snap(b.page);
ok('B gets the 1:1 incoming screen', oneB.incoming && oneB.callVisible);
await b.page.evaluate(() => document.getElementById('callAccept').click());
await b.page.waitForTimeout(3000);
const oneA2 = await snap(a.page);
const oneB2 = await snap(b.page);
ok('1:1 audio flows both ways', oneA2.remoteAudio && oneB2.remoteAudio,
  JSON.stringify({ a: oneA2.remoteAudio, b: oneB2.remoteAudio }));
ok('1:1 shows the timer', /^\d+:\d\d$/.test(oneA2.status), oneA2.status);
ok('no peer audio elements in 1:1', oneA2.peerAudio === 0, 'peerAudio=' + oneA2.peerAudio);

console.log('\n== a real Picture-in-Picture window ==');
/* The call is still up from the 1:1 block above. Document PiP is stubbed with a real second
   document, so this exercises the window the product builds: name, timer, avatar for a voice
   call, mute, and hang-up. */
const pipOffered = await a.page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#callControls .call-ctl'))
    .find((x) => /Picture-in-Picture/.test(x.textContent));
  if (!b) return false;
  b.click();
  return true;
});
ok('the call screen offers Picture-in-Picture', pipOffered);
await a.page.waitForTimeout(800);
const pipState = await a.page.evaluate(() => {
  const wins = window.__pipWindows || [];
  const w = wins[0];
  if (!w) return { count: 0 };
  const q = (sel) => w.document.querySelector(sel);
  const video = q('video');
  return {
    count: wins.length,
    name: q('.name') ? q('.name').textContent : null,
    status: q('.status') ? q('.status').textContent : null,
    avatar: q('.avatar') ? q('.avatar').textContent : null,
    videoHidden: video ? video.hidden : null,
    muteOn: q('.ctl') ? q('.ctl').classList.contains('on') : null,
    mainVisible: !document.getElementById('call').hidden,
  };
});
ok('a Picture-in-Picture window is created', pipState.count === 1, JSON.stringify(pipState));
ok('the window names the person', pipState.name === 'Bob', JSON.stringify(pipState));
ok('the window shows the call timer', /^\d+:\d\d$/.test(pipState.status || ''), pipState.status);
ok('a voice call shows the avatar, not an empty video',
  pipState.avatar === 'B' && pipState.videoHidden === true, JSON.stringify(pipState));
ok('the main call screen is untouched', pipState.mainVisible);

await a.page.evaluate(() => { window.__pipWindows[0].document.querySelector('.ctl').click(); });
await a.page.waitForTimeout(400);
const pipMuted = await a.page.evaluate(() => ({
  pipOn: window.__pipWindows[0].document.querySelector('.ctl').classList.contains('on'),
  labels: Array.from(document.querySelectorAll('#callControls .call-ctl')).map((x) => x.textContent.trim()),
}));
ok('muting in the small window reaches the call',
  pipMuted.pipOn && pipMuted.labels.includes('Unmute'), JSON.stringify(pipMuted));

/* The status is repainted on a one-second interval, so a fixed 1.1 s wait can sample the
   same second twice. Poll until the value moves instead of racing the tick. */
const pipTick1 = await a.page.evaluate(() => window.__pipWindows[0].document.querySelector('.status').textContent);
let pipTick2 = pipTick1;
const pipDeadline = Date.now() + 4000;
while (pipTick2 === pipTick1 && Date.now() < pipDeadline) {
  await a.page.waitForTimeout(200);
  pipTick2 = await a.page.evaluate(() => window.__pipWindows[0].document.querySelector('.status').textContent);
}
ok('the small window timer advances', pipTick1 !== pipTick2, pipTick1 + ' -> ' + pipTick2);

await a.page.evaluate(() => { window.__pipWindows[0].document.querySelector('.ctl.end').click(); });
await a.page.waitForTimeout(1500);
const pipEnded = await a.page.evaluate(() => ({
  closed: window.__pipWindows[0].closed,
  callVisible: !document.getElementById('call').hidden,
}));
ok('hanging up from the small window ends the call', pipEnded.closed && !pipEnded.callVisible,
  JSON.stringify(pipEnded));
const bAfterPip = await snap(b.page);
ok('the other side is told the call ended', !bAfterPip.callVisible);

console.log('\n== video call: the element PiP fallback ==');
await openChat(a.page, dm.id);
await a.page.evaluate(() => document.getElementById('videoCallBtn').click());
await a.page.waitForTimeout(1300);
await b.page.evaluate(() => document.getElementById('callAccept').click());
await b.page.waitForTimeout(3000);
const fallbackReady = await a.page.evaluate(() => {
  /* Remove the Document PiP stub and expose the standard element API instead. */
  delete window.documentPictureInPicture;
  try {
    Object.defineProperty(document, 'pictureInPictureEnabled', { configurable: true, value: true });
  } catch (e) { /* already readable */ }
  window.__elementPip = null;
  HTMLVideoElement.prototype.requestPictureInPicture = function requestPictureInPicture() {
    window.__elementPip = this;
    return Promise.resolve();
  };
  return { documentPip: !!window.documentPictureInPicture, enabled: document.pictureInPictureEnabled };
});
ok('the fallback is the only PiP path left', !fallbackReady.documentPip && fallbackReady.enabled,
  JSON.stringify(fallbackReady));
const fallbackClicked = await a.page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#callControls .call-ctl'))
    .find((x) => /Picture-in-Picture/.test(x.textContent));
  if (!b) return false;
  b.click();
  return true;
});
await a.page.waitForTimeout(600);
const elementPip = await a.page.evaluate(() => {
  const video = document.getElementById('remoteVideo');
  return {
    used: !!window.__elementPip,
    isRemoteVideo: window.__elementPip === video,
    hasVideo: !!(window.__elementPip && window.__elementPip.srcObject &&
      window.__elementPip.srcObject.getVideoTracks().length),
  };
});
ok('a video call floats its remote video through element PiP',
  fallbackClicked && elementPip.used && elementPip.isRemoteVideo && elementPip.hasVideo,
  JSON.stringify(elementPip));
await press(a.page, /End|Leave/);
await a.page.waitForTimeout(1200);
const afterFallback = await snap(a.page);
ok('the video call ends normally afterwards', !afterFallback.callVisible, afterFallback.status);

console.log('\n== errors ==');
const allErr = a.errors.concat(b.errors, c.errors);
ok('no page errors', allErr.length === 0, allErr.slice(0, 4).join(' | '));

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
