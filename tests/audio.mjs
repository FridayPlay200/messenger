import { firefox } from 'playwright';

const R = process.env.R || 'http://127.0.0.1:4010';
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };
const post = async (p, body, token) => {
  const r = await fetch(R + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};
const tag = String(Date.now()).slice(-7);
const A = (await post('/api/register', { username: 'oa' + tag, displayName: 'Ann', password: 'test1234' })).d;
const B = (await post('/api/register', { username: 'ob' + tag, displayName: 'Bob', password: 'test1234' })).d;
const dm = (await post('/api/chats', { type: 'dm', username: 'ob' + tag }, A.token)).d.chat;
await post('/api/chats/' + dm.id + '/messages', { type: 'text', text: 'ring me' }, B.token);

const FAKE = `(() => {
  const md = navigator.mediaDevices;
  if (!md) return;
  let dest = null;
  md.getUserMedia = (c) => {
    const tracks = [];
    if (c && c.audio) {
      if (!dest) {
        const Ctx = window.AudioContext;
        const ctx = new Ctx();
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        g.gain.value = 0.01;
        dest = ctx.createMediaStreamDestination();
        o.connect(g).connect(dest);
        o.start();
      }
      tracks.push(dest.stream.getAudioTracks()[0]);
    }
    if (c && c.video) {
      const cv = document.createElement('canvas');
      cv.width = 320; cv.height = 240;
      const g = cv.getContext('2d');
      setInterval(() => { g.fillStyle = '#123'; g.fillRect(0, 0, 320, 240); }, 100);
      tracks.push(cv.captureStream(5).getVideoTracks()[0]);
    }
    return Promise.resolve(new MediaStream(tracks));
  };
  /* A phone Chrome reports setSinkId and a device list. Firefox does not, and the app hides the
     sheet there, so the whole feature is simulated. */
  let devices = [
    { deviceId: 'default', kind: 'audiooutput', label: '', groupId: 'g' },
    { deviceId: 'speaker', kind: 'audiooutput', label: 'Speaker', groupId: 'g' },
    { deviceId: 'earpiece', kind: 'audiooutput', label: 'Earpiece', groupId: 'g' },
    { deviceId: 'buds', kind: 'audiooutput', label: 'Bluetooth headphones (Buds)', groupId: 'g' },
    { deviceId: 'mic', kind: 'audioinput', label: 'Mic', groupId: 'g' },
  ];
  md.enumerateDevices = () => Promise.resolve(devices.slice());
  const sink = new WeakMap();
  Object.defineProperty(HTMLMediaElement.prototype, 'sinkId', {
    configurable: true,
    get() { return sink.get(this) || ''; },
  });
  HTMLMediaElement.prototype.setSinkId = function (id) { sink.set(this, id); return Promise.resolve(); };
  window.__dropOutput = (id) => {
    devices = devices.filter((d) => d.deviceId !== id);
    md.dispatchEvent(new Event('devicechange'));
  };
})();`;

const browser = await firefox.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 420, height: 800 }, hasTouch: true, isMobile: true });
const page = await ctx.newPage();
await page.addInitScript(FAKE);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
await page.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('.chat-item', { timeout: 20000 });
await page.waitForTimeout(700);

const peer = await browser.newContext({ viewport: { width: 800, height: 700 } });
const peerPage = await peer.newPage();
await peerPage.addInitScript(FAKE);
await peerPage.goto(R + '/', { waitUntil: 'domcontentloaded' });
await peerPage.evaluate((t) => localStorage.setItem('nest_token', t), B.token);
await peerPage.reload({ waitUntil: 'domcontentloaded' });
await peerPage.waitForSelector('.chat-item', { timeout: 20000 });

console.log('\n== start a call and open the output sheet ==');
await page.evaluate(() => document.querySelector('#chatList > .chat-item').click());
await page.waitForTimeout(800);
await page.evaluate(() => document.getElementById('callBtn').click());
await page.waitForTimeout(1000);
await peerPage.waitForTimeout(400);
await peerPage.evaluate(() => document.getElementById('callAccept').click());
await page.waitForTimeout(2500);

const sheetBtn = await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#callControls .call-ctl')).find((x) => /^Audio$/.test(x.textContent));
  return b ? b.textContent.trim() : null;
});
ok('the output control is on the call screen', !!sheetBtn, String(sheetBtn));

await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#callControls .call-ctl')).find((x) => /^Audio$/.test(x.textContent));
  b.click();
});
await page.waitForTimeout(600);
const sheet = await page.evaluate(() => ({
  open: !document.getElementById('outputWrap').hidden,
  rows: Array.from(document.querySelectorAll('#outputSheet button')).map((r) => ({
    text: (r.textContent || '').trim(),
    on: r.classList.contains('sel'),
    icon: (r.querySelector('use') || {}).getAttribute ? r.querySelector('use').getAttribute('href') : '',
  })),
}));
ok('the sheet opens', sheet.open);
ok('it lists every output device', sheet.rows.length === 4, JSON.stringify(sheet.rows.map((r) => r.text)));
ok('unnamed default is labelled, not blank', sheet.rows.some((r) => r.text === 'Speaker' || r.text === 'Phone'), JSON.stringify(sheet.rows.map((r) => r.text)));
ok('bluetooth is listed with a headphones icon', sheet.rows.some((r) => /Bluetooth/.test(r.text) && /headphones/.test(r.icon)),
  JSON.stringify(sheet.rows.find((r) => /Bluetooth/.test(r.text))));

console.log('\n== selecting Bluetooth routes the audio ==');
await page.evaluate(() => {
  Array.from(document.querySelectorAll('#outputSheet button')).find((r) => /Bluetooth/.test(r.textContent)).click();
});
await page.waitForTimeout(700);
const routed = await page.evaluate(() => {
  const ids = Array.from(document.querySelectorAll('audio, #remoteAudio')).map((a) => ({
    id: a.id || a.dataset.peer || 'audio',
    sink: a.sinkId || '',
  }));
  return {
    stored: localStorage.getItem('nest_output'),
    speakers: ids,
    onRow: Array.from(document.querySelectorAll('#outputSheet button')).map((r) => (r.classList.contains('sel') ? (r.textContent || '').trim() : null)).filter(Boolean),
  };
});
ok('the choice is remembered', routed.stored === 'buds', String(routed.stored));
ok('the remote audio element uses it', routed.speakers.some((s) => s.sink === 'buds'), JSON.stringify(routed.speakers));
ok('the sheet marks it as selected', routed.onRow.length === 1 && /Bluetooth/.test(routed.onRow[0]), JSON.stringify(routed.onRow));

console.log('\n== unplugging it falls back ==');
await page.evaluate(() => window.__dropOutput('buds'));
await page.waitForTimeout(900);
/* Reopen: a closed sheet is refreshed on the next open rather than repainted while hidden. */
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('#callControls .call-ctl')).find((x) => x.textContent.trim() === 'Audio');
  b.click();
});
await page.waitForTimeout(500);
const fell = await page.evaluate(() => ({
  stored: localStorage.getItem('nest_output'),
  rows: Array.from(document.querySelectorAll('#outputSheet button')).map((r) => (r.textContent || '').trim()),
  sink: (document.getElementById('remoteAudio') || {}).sinkId || '',
  toast: (document.querySelector('.toast.show') || {}).textContent || '',
}));
ok('the list dropped the removed device', !fell.rows.some((r) => /Bluetooth/.test(r)), JSON.stringify(fell.rows));
ok('routing fell back to the phone', fell.sink !== 'buds', 'sink=' + fell.sink);
ok('you are told why', /headphone|Bluetooth|output/i.test(fell.toast), fell.toast);

console.log('\n== errors ==');
ok('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
