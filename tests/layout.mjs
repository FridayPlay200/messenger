import { firefox } from 'playwright';

/* Two reported defects, both verified here rather than asserted.

   1. A chat row grew to 815 px inside a 420 px phone because a preview contained a URL. The
      cause was `min-width: auto` on the flex/grid children between the row and the text: an
      unbreakable string sets the minimum, and that minimum propagated up to the sidebar. The
      fix is `min-width: 0` on the row and the list, plus `overflow: hidden` on the pane.

   2. A voice note could not be transcribed. `SpeechRecognition.start()` takes a
      MediaStreamTrack, not the live microphone the old code assumed, and the note was being
      played out loud at a `crossOrigin = 'anonymous'` URL, which dropped the auth cookie and
      surfaced a 401 as a "network" failure from the speech service.

   The recognition engine itself is a browser service that this suite cannot exercise, so it is
   replaced with a stub that records exactly what the product hands it. That keeps the check
   honest about the part the product owns — the track, the credentials, the stored transcript —
   without pretending to test Firefox's (absent) recogniser. */

const R = process.env.R || 'http://127.0.0.1:4010';
let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ok   ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  FAIL ' + n + (e ? '  ' + e : '')); } };

const call = async (method, path, body, token) => {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(R + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { s: r.status, d: await r.json().catch(() => ({})) };
};

const tag = String(Date.now()).slice(-7);
const A = (await call('POST', '/api/register', { username: 'ly' + tag, displayName: 'Alex', password: 'test1234' })).d;
const B = (await call('POST', '/api/register', { username: 'lz' + tag, displayName: 'Светлана Александровна Петрова', password: 'test1234' })).d;
const dm = (await call('POST', '/api/chats', { type: 'dm', username: 'lz' + tag }, A.token)).d.chat;

const LONG_URL = 'https://example.com/a/very/long/path/that/never/breaks/anywhere/at/all/and/keeps/going?token=abcdef1234567890';
await call('POST', '/api/chats/' + dm.id + '/messages', { type: 'text', text: 'Посмотри вот эту ссылку ' + LONG_URL }, B.token);
await call('POST', '/api/chats/' + dm.id + '/messages', { type: 'text', text: 'ok' }, A.token);

const browser = await firefox.launch({ headless: true });

/* ------------------------------------------------------------------ */
/* 1. one long URL must not widen the pane                             */
/* ------------------------------------------------------------------ */
console.log('\n== a long URL is ellipsised, never a horizontal scrollbar ==');
{
  const page = await browser.newPage({ viewport: { width: 420, height: 880 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 140)));
  await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.chat-item', { timeout: 20000 });
  await page.waitForTimeout(700);

  const geo = await page.evaluate(() => {
    const row = Array.from(document.querySelectorAll('.chat-item'))
      .find((r) => { const t = r.querySelector('.ci-title'); return t && /Светлана/.test(t.textContent); });
    if (!row) return { missing: 'row' };
    const grab = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), w: Math.round(b.width) }; };
    const de = document.documentElement;
    return {
      row: grab(row),
      text: grab(row.querySelector('.ci-text')),
      time: grab(row.querySelector('.ci-time')),
      badge: grab(row.querySelector('.badge')),
      sidebar: grab(document.querySelector('.sidebar')),
      docScroll: de.scrollWidth,
      docClient: de.clientWidth,
    };
  });
  ok('the row is found', !geo.missing, JSON.stringify(geo.missing || ''));
  ok('the document never scrolls sideways', geo.docScroll === geo.docClient, geo.docScroll + '/' + geo.docClient);
  ok('the sidebar is exactly the viewport wide', geo.sidebar && geo.sidebar.w <= 420 && geo.sidebar.l >= 0,
    JSON.stringify(geo.sidebar));
  /* Before the fix this was 815 px in a 420 px window: the timestamp and the unread badge sat
     outside the phone. The assertions below are the ones the old CSS fails. */
  ok('the row fits inside the viewport', geo.row && geo.row.r <= 420, JSON.stringify(geo.row));
  ok('the timestamp stays on screen', geo.time && geo.time.r <= 420 && geo.time.l >= 0, JSON.stringify(geo.time));
  ok('the preview is clipped before the timestamp', geo.text && geo.time && geo.text.r <= geo.time.r,
    JSON.stringify({ text: geo.text, time: geo.time }));
  ok('no page errors while rendering the row', errors.length === 0, errors.slice(0, 2).join(' | '));
  await page.close();
}

/* ------------------------------------------------------------------ */
/* 2. roles, touch targets, safe areas at every breakpoint             */
/* ------------------------------------------------------------------ */
console.log('\n== every breakpoint keeps its chrome usable ==');
for (const width of [360, 390, 430, 768, 1024, 1440]) {
  const page = await browser.newPage({ viewport: { width, height: 860 } });
  await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.chat-item', { timeout: 20000 });
  await page.waitForTimeout(500);
  const m = await page.evaluate(() => {
    const de = document.documentElement;
    const tiny = [];
    document.querySelectorAll('.side-head button, .composer button, .chat-head button').forEach((b) => {
      if (b.offsetParent === null) return;
      const r = b.getBoundingClientRect();
      if (r.width > 0 && (r.width < 30 || r.height < 30)) tiny.push((b.id || b.className) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
    });
    return { docScroll: de.scrollWidth, docClient: de.clientWidth, tiny };
  });
  ok('no sideways scroll at ' + width + 'px', m.docScroll === m.docClient, m.docScroll + '/' + m.docClient);
  ok('header and composer controls stay tappable at ' + width + 'px', m.tiny.length === 0, m.tiny.slice(0, 3).join(', '));
  await page.close();
}

/* ------------------------------------------------------------------ */
/* 3. a recorded note carries a transcript, and everyone sees it       */
/* ------------------------------------------------------------------ */
console.log('\n== a voice note carries its on-device transcript ==');
{
  const page = await browser.newPage({ viewport: { width: 1180, height: 880 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 140)));
  /* The stub mirrors the shape the product depends on: a constructor whose `start(track)`
     records the track it was handed and then reports one final phrase. `abort` exists because
     the capability probe calls it. */
  await page.addInitScript(`(() => {
    window.__recognised = [];
    class FakeRecognition extends EventTarget {
      constructor() { super(); this.continuous = false; this.interimResults = false; this.lang = ''; }
      start(arg) {
        window.__recognised.push({ isTrack: !!(arg && arg.kind === 'audio'), hasStream: !!(arg && arg.kind) });
        if (!(arg && arg.kind === 'audio')) throw new TypeError('not a MediaStreamTrack');
        setTimeout(() => {
          const ev = new Event('result');
          ev.resultIndex = 0;
          ev.results = [{ 0: { transcript: 'проверка связи' }, isFinal: true, length: 1 }];
          ev.results.length = 1;
          this.dispatchEvent(ev);
          this.dispatchEvent(new Event('end'));
        }, 30);
      }
      stop() {}
      abort() {}
    }
    window.SpeechRecognition = FakeRecognition;
    window.webkitSpeechRecognition = FakeRecognition;
  })()`);
  await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.chat-item', { timeout: 20000 });

  /* A stored transcript is the contract the server and the bubble share, so it is set through
     the real upload route rather than by poking the DOM. */
  const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(2048, 0x11)]);
  const params = new URLSearchParams({ kind: 'voice', name: 'voice.ogg', duration: '3', transcript: 'проверка связи' });
  const up = await fetch(R + '/api/chats/' + dm.id + '/upload?' + params, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + B.token, 'Content-Type': 'audio/ogg' },
    body: ogg,
  });
  const upBody = await up.json();
  ok('the upload route keeps the transcript', upBody.media && upBody.media.transcript === 'проверка связи',
    JSON.stringify(upBody.media && upBody.media.transcript));

  const sent = await call('POST', '/api/chats/' + dm.id + '/messages', { type: 'voice', mediaId: upBody.media.id }, B.token);
  ok('the message payload carries it to the other member',
    sent.d.message && sent.d.message.media && sent.d.message.media.transcript === 'проверка связи',
    JSON.stringify(sent.d.message && sent.d.message.media && sent.d.message.media.transcript));

  /* Nothing is stored for a note this device did not record, so recognition has to run. The
     upload is a real PCM WAV so the decode step is exercised for real: fake bytes would make
     the test pass through the "cannot decode" branch and prove nothing about the happy path. */
  const wav = (() => {
    const rate = 8000, seconds = 1, frames = rate * seconds;
    const buf = Buffer.alloc(44 + frames * 2);
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + frames * 2, 4); buf.write('WAVE', 8);
    buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28);
    buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
    buf.write('data', 36); buf.writeUInt32LE(frames * 2, 40);
    for (let i = 0; i < frames; i += 1) {
      buf.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 8000), 44 + i * 2);
    }
    return buf;
  })();
  const bareUp = await (await fetch(R + '/api/chats/' + dm.id + '/upload?kind=voice&name=v2.wav&duration=1', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + B.token, 'Content-Type': 'audio/wav' },
    body: wav,
  })).json();
  await call('POST', '/api/chats/' + dm.id + '/messages', { type: 'voice', mediaId: bareUp.media.id }, B.token);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.chat-item', { timeout: 20000 });
  await page.evaluate((id) => {
    const item = Array.from(document.querySelectorAll('.chat-item')).find((x) => x.dataset.chat === String(id));
    if (item) item.click();
  }, dm.id);
  await page.waitForTimeout(1400);

  const shown = await page.evaluate(() => {
    const out = Array.from(document.querySelectorAll('.transcribe-out')).filter((n) => !n.hidden);
    return {
      transcripts: out.map((n) => n.textContent),
      buttons: Array.from(document.querySelectorAll('.transcribe-btn')).map((b) => b.textContent.trim()),
    };
  });
  ok('a stored transcript is shown without asking again',
    shown.transcripts.includes('проверка связи'), JSON.stringify(shown.transcripts));

  /* Press the button on the note that has no transcript. The stub answers, so a working path
     ends with the phrase in the bubble. */
  const pressed = await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.transcribe-btn')).find((b) => /^Transcribe$/.test(b.textContent.trim()));
    if (!btn) return 'no-button';
    btn.click();
    return 'clicked';
  });
  ok('the untranscribed note offers a button', pressed === 'clicked', pressed);
  await page.waitForTimeout(1500);
  const after = await page.evaluate(() => ({
    recognised: window.__recognised || [],
    texts: Array.from(document.querySelectorAll('.transcribe-out')).filter((n) => !n.hidden).map((n) => n.textContent),
  }));
  ok('recognition is handed a media track, not the microphone',
    after.recognised.length > 0 && after.recognised.every((r) => r.isTrack && r.hasStream),
    JSON.stringify(after.recognised.slice(0, 3)));
  /* Two notes are on screen: one has a stored transcript, one was recognised just now. The
     count is what makes this precise — with a single `includes` an empty decode still passed,
     because the stored transcript happened to be the same phrase. */
  ok('both notes now show the phrase',
    after.texts.filter((t) => t === 'проверка связи').length === 2,
    JSON.stringify(after.texts));
  ok('no note reports a decode failure', after.texts.every((t) => !/cannot decode/i.test(t)),
    JSON.stringify(after.texts));
  ok('no page errors during transcription', errors.length === 0, errors.slice(0, 2).join(' | '));
  await page.close();
}

/* ------------------------------------------------------------------ */
/* 4. a profile avatar set before the gallery existed is still a photo */
/* ------------------------------------------------------------------ */
console.log('\n== the avatar and the gallery cannot disagree ==');
{
  /* A 1×1 PNG is enough: this checks the wiring, and the geometry is covered by profiles.mjs. */
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
  const upA = await fetch(R + '/api/me/avatar', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + A.token, 'Content-Type': 'image/png' },
    body: png,
  });
  ok('the avatar upload succeeds', upA.status === 200, 'status ' + upA.status);
  /* B needs one too: the DM header opens the *other* person's sheet, and a strip with nothing
     in it would not prove the strip renders. */
  await fetch(R + '/api/me/avatar', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + B.token, 'Content-Type': 'image/png' },
    body: png,
  });
  const photos = await call('GET', '/api/users/' + A.user.id + '/photos', undefined, B.token);
  ok('the avatar appears in the profile gallery', (photos.d.photos || []).length >= 1,
    'count=' + ((photos.d.photos || []).length));
  /* `A.user` is the registration payload and predates the upload, so the avatar URL has to be
     read back from the server. */
  const meNow = (await call('GET', '/api/me', undefined, A.token)).d.user;
  ok('and it is the same media the avatar points at',
    (photos.d.photos || []).some((p) => p.url === meNow.avatarUrl),
    JSON.stringify({ avatar: meNow.avatarUrl, photos: (photos.d.photos || []).map((p) => p.url) }));

  /* Two avatars make two photos, and re-linking an existing one must move it rather than list
     the same picture twice. This route and the avatar route both insert, so without the guard a
     profile showed a duplicate and silently lost one of its twelve slots. */
  const upA2 = await fetch(R + '/api/me/avatar', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + A.token, 'Content-Type': 'image/png' },
    body: png,
  });
  ok('a second avatar is accepted', upA2.status === 200, 'status ' + upA2.status);
  const twoPhotos = (await call('GET', '/api/users/' + A.user.id + '/photos', undefined, B.token)).d.photos || [];
  ok('two avatars are two photos', twoPhotos.length === 2, 'count=' + twoPhotos.length);
  const relink = await call('POST', '/api/me/photos', { mediaId: twoPhotos[1].mediaId }, A.token);
  ok('re-linking an existing photo does not duplicate it', relink.s === 200 && relink.d.photos.length === 2,
    JSON.stringify({ status: relink.s, count: (relink.d.photos || []).length }));
  ok('re-linking moves it to the front and makes it the avatar',
    relink.d.user.avatarUrl === twoPhotos[1].url && relink.d.photos[0].mediaId === twoPhotos[1].mediaId,
    JSON.stringify({ avatar: relink.d.user.avatarUrl, first: relink.d.photos[0].mediaId }));

  /* The gallery must show it in the sheet, not just in the API. */
  const page = await browser.newPage({ viewport: { width: 1180, height: 880 } });
  await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => localStorage.setItem('nest_token', t), A.token);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.chat-item', { timeout: 20000 });
  await page.evaluate((id) => {
    const item = Array.from(document.querySelectorAll('.chat-item')).find((x) => x.dataset.chat === String(id));
    if (item) item.click();
  }, dm.id);
  await page.waitForTimeout(900);
  await page.evaluate(() => { const h = document.getElementById('chatAvatar'); if (h) h.click(); });
  await page.waitForSelector('#modal .profile-head', { timeout: 15000 });
  const sheet = await page.evaluate(() => ({
    photos: document.querySelectorAll('#modal .profile-photos .photo-cell').length,
    tabs: Array.from(document.querySelectorAll('#modal .profile-tabs button')).map((b) => b.textContent.replace(/\s*·.*/, '')),
    hasAvatar: !!document.querySelector('#modal .profile-head .avatar img'),
  }));
  /* The DM header opens the other person, who has no avatar here; the assertion that matters is
     that the strip exists and the tabs cover Telegram's set. */
  ok('the profile sheet renders the photo strip', sheet.photos >= 1, 'cells=' + sheet.photos);
  ok('the sheet avatar is the photo, not initials', sheet.hasAvatar === true, 'hasAvatar=' + sheet.hasAvatar);
  ok('the sheet offers Stories, Music, GIFs and Links',
    ['Media', 'Stories', 'Music', 'GIFs', 'Links'].every((t) => sheet.tabs.includes(t)),
    JSON.stringify(sheet.tabs));
  await page.close();
}

/* ------------------------------------------------------------------ */
/* 5. recording a note produces its transcript, with no second step     */
/* ------------------------------------------------------------------ */
console.log('\n== a recorded note is transcribed as it is spoken ==');
{
  /* This is the path the phone user asked for and the one that cannot be faked by uploading a
     prepared file: hold the button, speak, send. The microphone is a synthetic oscillator and
     the recogniser is a stub, but every join between them is the product's own code — the same
     stream object handed to both MediaRecorder and SpeechRecognition, the transcript travelling
     on the upload, the row it lands on, and the bubble that reads it back. */
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 860 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));
  await page.addInitScript(`(() => {
    const md = navigator.mediaDevices; if (!md) return;
    let dest = null;
    md.getUserMedia = () => {
      if (!dest) {
        const ctx = new window.AudioContext();
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        g.gain.value = 0.05;
        dest = ctx.createMediaStreamDestination();
        o.connect(g).connect(dest);
        o.start();
      }
      return Promise.resolve(new MediaStream(dest.stream.getAudioTracks()));
    };
    window.__mic = [];
    class FakeRecognition extends EventTarget {
      constructor() { super(); this.continuous = false; this.interimResults = false; this.lang = ''; }
      start(arg) {
        /* The recorder must hand recognition the *live* microphone track. Passing nothing, or
           a stream, is the bug that produced "Transcription failed: network". */
        window.__mic.push({ isTrack: !!(arg && arg.kind === 'audio'), enabled: !!(arg && arg.enabled) });
        if (!(arg && arg.kind === 'audio')) throw new TypeError('not a MediaStreamTrack');
        setTimeout(() => {
          const ev = new Event('result');
          ev.resultIndex = 0;
          ev.results = [{ 0: { transcript: 'это голосовое сообщение' }, isFinal: true, length: 1 }];
          ev.results.length = 1;
          this.dispatchEvent(ev);
        }, 350);
      }
      stop() {}
      abort() {}
    }
    window.SpeechRecognition = FakeRecognition;
    window.webkitSpeechRecognition = FakeRecognition;
  })()`);
  await page.goto(R + '/', { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => localStorage.setItem('nest_token', t), B.token);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.chat-item', { timeout: 20000 });
  await page.evaluate((id) => {
    const item = Array.from(document.querySelectorAll('.chat-item')).find((x) => x.dataset.chat === String(id));
    if (item) item.click();
  }, dm.id);
  await page.waitForTimeout(800);

  await page.evaluate(() => {
    document.getElementById('recBtn').dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, clientY: 600, pointerId: 1,
    }));
  });
  await page.waitForTimeout(1500);
  const recording = await page.evaluate(() => ({
    bar: !document.getElementById('recordBar').hidden,
    mics: (window.__mic || []).length,
  }));
  ok('holding the button starts a recording', recording.bar === true, JSON.stringify(recording));
  ok('recognition is wired to that recording as a live track',
    recording.mics >= 1 && (await page.evaluate(() => (window.__mic || []).every((m) => m.isTrack))),
    JSON.stringify(recording));

  await page.evaluate(() => {
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientY: 600, pointerId: 1 }));
  });
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const send = document.getElementById('recSend');
    if (send && !send.hidden) send.click();
  });
  await page.waitForTimeout(2500);

  const history = (await call('GET', '/api/chats/' + dm.id + '/messages?limit=20', undefined, B.token)).d.messages || [];
  const notes = history.filter((m) => m.type === 'voice');
  ok('a voice note was sent', notes.length >= 1, 'count=' + notes.length);
  ok('the note carries the phrase recognised while it was spoken',
    notes.some((n) => n.media && n.media.transcript === 'это голосовое сообщение'),
    JSON.stringify(notes.map((n) => n.media && n.media.transcript)));
  const shown = await page.evaluate(() => Array.from(document.querySelectorAll('.transcribe-out'))
    .filter((n) => !n.hidden).map((n) => n.textContent));
  ok('the bubble shows it without a transcribe button being pressed',
    shown.includes('это голосовое сообщение'), JSON.stringify(shown));
  ok('no page errors while recording', errors.length === 0, errors.slice(0, 2).join(' | '));
  await ctx.close();
}

await browser.close();
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
