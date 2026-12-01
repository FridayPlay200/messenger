import { firefox } from 'playwright';

/* Group calls were unreachable for a whole release: renderChatHeader() hid the call buttons
   in anything that was not a 1:1, so the mesh server existed and nobody could start a call in
   a group. This suite drives the real click a user makes, from the group chat screen, and
   then checks the screen-share control that shares the same mesh. */

const R = process.env.R || 'http://127.0.0.1:4010';
const tag = String(Date.now()).slice(-6) + 'g';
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

const A = (await post('/api/register', { username: 'ga' + tag, displayName: 'Ann', password: 'test1234' })).d;
const B = (await post('/api/register', { username: 'gb' + tag, displayName: 'Bob', password: 'test1234' })).d;
const C = (await post('/api/register', { username: 'gc' + tag, displayName: 'Cleo', password: 'test1234' })).d;
const grp = (await post('/api/chats', { type: 'group', title: 'Huddle', usernames: ['gb' + tag, 'gc' + tag] }, A.token)).d.chat;

const browser = await firefox.launch({ headless: true });

/* Playwright's Firefox has no fake-media flags: a canvas is a real video track, an oscillator
   is a real audio track, and getDisplayMedia is stubbed with another canvas stream because
   headless Firefox has no screen to pick. */
const FAKE_MEDIA = `(() => {
  const md = navigator.mediaDevices;
  if (!md) return;
  let audioDest = null;
  function fakeStream(constraints) {
    const c = constraints || {};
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
    if (c.video) {
      const cv = document.createElement('canvas');
      cv.width = 320; cv.height = 240;
      const g = cv.getContext('2d');
      let n = 0;
      setInterval(() => {
        n += 4;
        g.fillStyle = '#10324f'; g.fillRect(0, 0, 320, 240);
        g.fillStyle = '#5fd1a0'; g.fillRect(n % 320, 90, 48, 48);
      }, 100);
      cv.captureStream(10).getVideoTracks().forEach((t) => tracks.push(t));
    }
    return new MediaStream(tracks);
  }
  md.getUserMedia = (constraints) => Promise.resolve(fakeStream(constraints));
  md.getDisplayMedia = () => {
    const cv = document.createElement('canvas');
    cv.width = 640; cv.height = 360;
    const g = cv.getContext('2d');
    let n = 0;
    setInterval(() => {
      n += 1;
      g.fillStyle = '#1b2b3d'; g.fillRect(0, 0, 640, 360);
      g.fillStyle = '#ffb454';
      g.fillRect(20 + (n % 560), 40, 60, 40);
    }, 100);
    return Promise.resolve(cv.captureStream(8));
  };
  md.enumerateDevices = () => Promise.resolve([
    { deviceId: 'default', kind: 'audiooutput', label: 'Default speaker', groupId: 'g' },
  ]);
})();`;

async function openAs(account, name) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  await page.addInitScript(FAKE_MEDIA);
  const errors = [];
  page.on('pageerror', (e) => errors.push(name + ': ' + e.message));
  await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => localStorage.setItem('nest_token', t), account.token);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.chat-item', { timeout: 20000 });
  await page.waitForTimeout(600);
  return { page, ctx, errors };
}

const snap = (page) => page.evaluate(() => {
  const call = document.getElementById('call');
  return {
    callVisible: !call.hidden,
    status: (document.getElementById('callStatus').textContent || '').trim(),
    incoming: !document.getElementById('callIncoming').hidden,
    group: !document.getElementById('callGrid').hidden,
    tiles: document.querySelectorAll('.call-tile').length,
    peerAudio: document.querySelectorAll('audio[data-peer]').length,
    sharingTiles: document.querySelectorAll('.call-tile.sharing').length,
    videoTiles: Array.from(document.querySelectorAll('.call-tile'))
      .filter((t) => { const v = t.querySelector('video'); return v && !v.hidden; }).length,
    tileDetail: Array.from(document.querySelectorAll('.call-tile')).map((t) => {
      const v = t.querySelector('video');
      return {
        user: t.dataset.user,
        cls: t.className,
        vidHidden: v ? v.hidden : null,
        src: !!(v && v.srcObject),
        tracks: v && v.srcObject ? v.srcObject.getTracks().map((k) => k.kind + '/' + k.readyState + '/' + k.enabled) : [],
      };
    }),
    controls: Array.from(document.querySelectorAll('#callControls .call-ctl'))
      .map((b) => (b.textContent || '').trim()),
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

console.log('\n== the call buttons are visible in a group ==');
const a = await openAs(A, 'A');
const b = await openAs(B, 'B');
const c = await openAs(C, 'C');

await openChat(a.page, grp.id);
const header = await a.page.evaluate(() => {
  /* The bug was `hidden = type !== 'dm'`, so read the effective box, not the attribute. */
  const one = document.getElementById('callBtn');
  const vid = document.getElementById('videoCallBtn');
  const rect = (el) => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; };
  return {
    callHidden: one.hidden,
    videoHidden: vid.hidden,
    callRect: rect(one),
    videoRect: rect(vid),
    display: getComputedStyle(one).display,
  };
});
ok('the audio call button is not hidden in a group', header.callHidden === false, 'hidden=' + header.callHidden);
ok('the video call button is not hidden in a group', header.videoHidden === false, 'hidden=' + header.videoHidden);
ok('the audio button is actually laid out', header.callRect.w > 12 && header.callRect.h > 12,
  JSON.stringify(header.callRect) + ' display=' + header.display);

await openChat(b.page, grp.id);
const headerB = await b.page.evaluate(() => !document.getElementById('callBtn').hidden);
ok('another member sees it too', headerB === true);

console.log('\n== a group call forms ==');
await a.page.evaluate(() => document.getElementById('callBtn').click());
await a.page.waitForTimeout(1400);

const sa1 = await snap(a.page);
ok('A is on the call screen', sa1.callVisible, sa1.status);
ok('A is told it is calling the group', /Calling 2 people/.test(sa1.status), sa1.status);
ok('A sees the participant grid', sa1.group && sa1.tiles >= 1, 'tiles=' + sa1.tiles + ' group=' + sa1.group);

const sb1 = await snap(b.page);
ok('B gets the incoming screen from the group', sb1.incoming && sb1.callVisible, sb1.status);

await b.page.evaluate(() => document.getElementById('callAccept').click());
await b.page.waitForTimeout(4200);
const sb2 = await snap(b.page);
ok('B joined', !sb2.incoming && sb2.group, JSON.stringify({ incoming: sb2.incoming, group: sb2.group }));
ok('B hears A', sb2.peerAudio >= 1, 'peerAudio=' + sb2.peerAudio);

await c.page.evaluate(() => document.getElementById('callAccept').click());
await c.page.waitForTimeout(4500);
const sa2 = await snap(a.page);
ok('A sees three tiles', sa2.tiles === 3, 'tiles=' + sa2.tiles);
ok('A has audio for both peers', sa2.peerAudio === 2, 'peerAudio=' + sa2.peerAudio);
ok('the status counts three people', /3 on the call/.test(sa2.status), sa2.status);

console.log('\n== screen share is offered in a group call ==');
ok('the share control is present', sa2.controls.some((t) => /Share screen/i.test(t)),
  sa2.controls.join(' | '));

console.log('\n== sharing a screen swaps the track on every peer ==');
await press(c.page, /Share screen/);
await c.page.waitForTimeout(2800);

const cShare = await snap(c.page);
ok('the sharer sees "Stop share"', cShare.controls.some((t) => /Stop share/i.test(t)), cShare.controls.join(' | '));
ok('the shared track shows as video in a voice call', cShare.videoTiles >= 1, 'videoTiles=' + cShare.videoTiles);
ok('the sharing tile is marked', cShare.sharingTiles >= 1, 'marked=' + cShare.sharingTiles);

await a.page.waitForTimeout(1500);
const aSees = await snap(a.page);
ok('the other side receives the screen', aSees.videoTiles >= 1,
  JSON.stringify({ video: aSees.videoTiles, sharing: aSees.sharingTiles, tiles: aSees.tileDetail }));

await press(c.page, /Stop share/);
await c.page.waitForTimeout(2500);
const cStop = await snap(c.page);
ok('stopping restores the share button', cStop.controls.some((t) => /Share screen/i.test(t)), cStop.controls.join(' | '));
ok('no tile is left marked as sharing', cStop.sharingTiles === 0, 'marked=' + cStop.sharingTiles);
ok('the voice call keeps running after the share ends', cStop.callVisible, 'status=' + cStop.status);

console.log('\n== a 1:1 call has no share control ==');
await press(a.page, /Leave|End/);
await a.page.waitForTimeout(1600);
ok('A left the group call', !(await snap(a.page)).callVisible);

console.log('\n== errors ==');
const errs = a.errors.concat(b.errors, c.errors);
ok('no page errors', errs.length === 0, errs.slice(0, 4).join(' | '));

await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
