(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🔥', '🎉', '👀'];
  /* Mirrors LIMITS in server.js. A mismatch here means the client silently refuses a file
     the server would happily take, which is exactly how "video notes don't send" starts. */
  const LIMITS = {
    image: 25 * 1024 * 1024,
    video: 50 * 1024 * 1024,
    video_note: 50 * 1024 * 1024,
    voice: 25 * 1024 * 1024,
    audio: 25 * 1024 * 1024,
    file: 50 * 1024 * 1024,
    sticker: 8 * 1024 * 1024,
  };

  const S = {
    token: '',
    me: null,
    loggingOut: false,
    socket: null,
    connected: false,
    chats: new Map(),
    messages: new Map(),
    hasMore: new Map(),
    loadingOlder: false,
    activeId: null,
    pinned: [],
    reply: null,
    replyQuote: null,
    editing: null,
    sheetMsg: null,
    lastDay: null,
    unreadBelow: 0,
    typingUntil: 0,
    typingTimer: null,
    typingSentAt: 0,
    draftCache: new Map(),
    authMode: 'login',
    uploading: 0,
    pending: [],
    pendingCaption: '',
    previewReturn: false,
    call: null,
    localStream: null,
    remoteStream: null,
    callTimer: null,
    ringTimer: null,
    /* A push notification can open the app before the socket has replayed the ringing call.
       Remember which action the user tapped so the call screen can answer or decline it. */
    pendingCallId: null,
    pendingCallAction: '',
    callWaitTimer: null,
    audioCtx: null,
    recWaveform: [],
    search: '',
    swReg: null,
    dragDepth: 0,
    config: {},
    recMode: 'voice',
    rec: null,
    recRAF: 0,
    recAnalyser: null,
    recSource: null,
    pushSub: null,
    pickerPane: 'emoji',
    stickerPacks: [],
    activePack: 0,
    pickerTarget: 'composer',
    emojiRecent: [],
    emojiIndex: null,
    emojiIndexLoading: false,
    gifs: null,
    iceServers: null,
    faceMode: 'user',
    outputSupported: null,
    /* chat list reconciliation */
    chatListDirty: null,
    chatListRaf: 0,
    archivedChats: [],
    archiveOpen: false,
    folder: 'all',
    folders: [],
    /* group calls: one peer connection per participant */
    peers: new Map(),
    peerAudio: new Map(),
    remoteStreams: new Map(),
    speakerAnalysers: null,
    /* audio output routing */
    audioOutputs: [],
    outputSheetOpen: false,
    outputDeviceId: null,
    deviceWatcher: false,
    /* profile music */
    miniTrack: null,
    miniPlaying: false,
    /* theme */
    theme: 'dark',
    accent: '#3390ec',
    /* stories */
    stories: [],
    storyGroups: [],
    storyView: null,
    storyTimer: null,
    storyPaused: false,
    storyDeadline: 0,
    storyPausedRemaining: 0,
    /* deep links processed once */
    deepDone: false,
    /* chunked upload cursor */
    uploadQueue: new Map(),
    /* topics of the open chat */
    topics: [],
    activeTopic: null,
    /* native shell (Capacitor). `null` until probed, so the browser path stays untouched. */
    native: null,
    nativeChecked: false,
    nativeRoutes: [],
    /* passcode lock: true while the app is covered by its own lock screen */
    locked: false,
    /* last unread total pushed to the OS badge, so a repaint does not repeat the IPC */
    badgeLast: -1,
    /* set once the Android share sheet has been consumed in this session */
    shareHandled: false,
    /* message ids the reader explicitly asked to download, for auto-download rules */
    forceLoad: new Set(),
  };

  /* ------------------------------------------------------------------ */
  /* icons / utils                                                       */
  /* ------------------------------------------------------------------ */
  function icon(name) {
    return '<svg class="ic" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
  }
  function iconEl(name) {
    const tpl = document.createElement('template');
    tpl.innerHTML = icon(name).trim();
    return tpl.content.firstChild;
  }
  function setIcon(el, name) {
    if (el) el.innerHTML = icon(name);
  }
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }
  function uid() {
    return crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
  }
  /* Run non-critical work when the browser is idle, with a timeout fallback for Safari. */
  function scheduleIdle(fn, timeout) {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => { try { fn(); } catch (e) { /* ignore */ } }, { timeout: timeout || 2000 });
    else setTimeout(() => { try { fn(); } catch (e) { /* ignore */ } }, 200);
  }
  function initials(name) {
    const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    return ((parts[0][0] || '') + (parts[1] ? parts[1][0] : '')).toUpperCase();
  }
  /* One avatar renderer for the whole app. It used to be initials-only: every caller passed
     a name and a colour, so an uploaded photo was never drawn anywhere — the chat list, the
     header, message rows and member lists all showed the letter after the upload "succeeded",
     and the two profile sheets that did append an <img> lost it on the next repaint.

     `paintAvatar(el, { name, color, avatarUrl })` works for a chat, a user or a call tile:
     a photo when there is one, initials otherwise, and it is idempotent so it can be called
     on every patch pass. */
  function paintAvatar(el, source) {
    if (!el) return;
    const src = source || {};
    const name = src.displayName || src.title || src.name || '';
    const color = src.color || 'hsl(210, 40%, 45%)';
    const url = src.avatarUrl || null;
    if (el._avatarUrl === url && el._avatarName === name && el._avatarColor === color) return;
    el._avatarUrl = url;
    el._avatarName = name;
    el._avatarColor = color;
    el.style.background = color;
    el.style.color = '#fff';
    if (url) {
      el.textContent = '';
      const img = document.createElement('img');
      /* Avatar circles are tiny; asking for the thumbnail keeps a 12 MP profile photo from
         being decoded at full size for a 44 px circle. */
      img.src = url + (url.indexOf('/media/') === 0 ? '?thumb=1' : '');
      img.alt = '';
      img.draggable = false;
      /* A photo that fails to load must fall back to initials, not leave a blank circle.
         The listener must stay attached: `{ once: true }` removed it after the first failure,
         so the retry could fail silently and the circle stayed empty forever. */
      img.addEventListener('error', () => {
        if (img.dataset.fellBack) {
          el.textContent = initials(name);
          return;
        }
        img.dataset.fellBack = '1';
        img.src = url;
      });
      el.appendChild(img);
      return;
    }
    el.textContent = initials(name);
  }

  /* Kept for the places that only have name + colour. */
  function applyAvatar(el, name, color) {
    paintAvatar(el, { displayName: name, color });
  }

  /* An emoji status badge next to a name, like Telegram's. Rendered as a lottie-free span:
     the emoji itself is the animation, so there is nothing to load and nothing to fail. */
  function statusBadge(status) {
    if (!status || !status.emoji) return null;
    const span = document.createElement('span');
    span.className = 'status-badge';
    span.textContent = status.emoji;
    span.title = tr('Status');
    return span;
  }

  /* Write "Name [emoji]" into an element, escaping the name and appending the badge node so
     the emoji is never HTML-parsed. A family badge is a separate glyph after the status. */
  function senderName(m) {
    if (!m || !m.sender) return tr('Deleted user');
    return m.senderDeleted ? tr('Deleted user') : m.sender.displayName;
  }

  function paintName(el, name, status) {
    if (!el) return;
    /* A person can be called "Delete" or "Message". Whatever the app's own dictionary says,
       a name is never interface text, so the translator must skip it entirely. */
    el.setAttribute('data-no-i18n', '');
    el.textContent = name || '';
    const badge = statusBadge(status);
    if (badge) {
      el.appendChild(document.createTextNode(' '));
      el.appendChild(badge);
    }
  }

  /* The six family badges, mirrored from the server's allow-list. */
  const BADGE_GLYPHS = { star: '⭐', crown: '👑', heart: '❤️', shield: '🛡️', spark: '✨', moon: '🌙' };

  function badgeNode(badge) {
    const glyph = BADGE_GLYPHS[badge];
    if (!glyph) return null;
    const span = document.createElement('span');
    span.className = 'user-badge';
    span.textContent = glyph;
    span.title = tr('Family badge');
    return span;
  }

  /* The profile card palette, mirroring the server's allow-list ids. */
  const CARD_COLORS = {
    blue: '#2f6fb5', violet: '#6d5bd0', green: '#2f8f63', rose: '#b8456b',
    amber: '#a8761f', graphite: '#5b6b7c', crimson: '#a63a4a', teal: '#22777e',
    plum: '#6b4487', slate: '#44536b',
  };

  /* A repeating-gradient pattern drawn behind the avatar in the profile header. */
  function cardBackground(card) {
    if (!card || (!card.color && (!card.pattern || card.pattern === 'none'))) return null;
    const base = CARD_COLORS[card.color] || CARD_COLORS.blue;
    const a = 'rgba(255,255,255,.16)';
    const patterns = {
      waves: 'repeating-linear-gradient(135deg, ' + a + ' 0 2px, transparent 2px 14px)',
      dots: 'radial-gradient(' + a + ' 1.5px, transparent 1.6px)',
      grid: 'repeating-linear-gradient(0deg, ' + a + ' 0 1px, transparent 1px 18px), repeating-linear-gradient(90deg, ' + a + ' 0 1px, transparent 1px 18px)',
      rings: 'repeating-radial-gradient(circle at 20% 120%, transparent 0 26px, ' + a + ' 26px 28px)',
      diagonal: 'repeating-linear-gradient(45deg, ' + a + ' 0 10px, transparent 10px 20px)',
    };
    const pattern = patterns[card.pattern] || patterns.none;
    return (pattern ? pattern + ', ' : '') + 'linear-gradient(150deg, ' + base + ', ' + mixHex(base, '#000000', .35) + ')';
  }

  /* Birthday is stored as MM-DD or YYYY-MM-DD. Rendering it as a date is friendlier than
     echoing the raw string, and an unknown month must not print "Invalid Date". */
  function birthdayLabel(value) {
    if (!value) return '';
    const m = /^(?:(\d{4})-)?(\d{2})-(\d{2})$/.exec(value);
    if (!m) return '';
    const d = new Date(Date.UTC(2000, Number(m[2]) - 1, Number(m[3])));
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString(uiLocale(), { day: 'numeric', month: 'long' }) + (m[1] ? ', ' + m[1] : '');
  }

  /* True when today is the person's birthday; groups show a cake next to the name. */
  function isBirthdayToday(value) {
    if (!value) return false;
    const m = /^(?:(\d{4})-)?(\d{2})-(\d{2})$/.exec(value);
    if (!m) return false;
    const today = new Date();
    return today.getMonth() + 1 === Number(m[2]) && today.getDate() === Number(m[3]);
  }

  /* Dates and times follow the interface language, not the browser's locale: a phone set to
     English must still print "4 декабря" when the app is in Russian. */
  function uiLocale() {
    return window.NestI18n ? NestI18n.locale() : undefined;
  }
  /* Interface text that never reaches the DOM translator: notification titles, native
     notification buttons and the reply hint. User content must go through untouched, so only
     the app's own words are passed here. */
  function tr(text) {
    return window.NestI18n ? NestI18n.translateText(text) : text;
  }
  function fmtTime(ts) {
    return new Date(ts).toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit' });
  }
  function fmtListTime(ts) {
    const d = new Date(ts);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return fmtTime(ts);
    return d.toLocaleDateString(uiLocale(), { day: '2-digit', month: '2-digit' });
  }
  function dayKey(ts) { return new Date(ts).toDateString(); }
  function dayLabel(ts) {
    const d = new Date(ts);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return 'Today';
    const y = new Date(now);
    y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return 'Yesterday';
    return d.toLocaleDateString(uiLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function fmtSize(bytes) {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    let n = bytes;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1; }
    return (i === 0 ? n : n.toFixed(1)) + ' ' + units[i];
  }
  function fmtDur(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  /* Human label for a self-destruct interval: "30 s", "5 min", "1 day". */
  function fmtTtl(seconds) {
    if (!seconds) return 'off';
    if (seconds < 60) return seconds + ' s';
    if (seconds < 3600) return Math.round(seconds / 60) + ' min';
    if (seconds < 86400) return Math.round(seconds / 3600) + ' h';
    return Math.round(seconds / 86400) + ' d';
  }
  function relativeAgoRaw(ts) {
    if (!ts) return 'offline';
    const diff = Date.now() - ts;
    if (diff < 60000) return 'just now';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' min ago';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' h ago';
    return new Date(ts).toLocaleDateString(uiLocale());
  }
  function relativeAgo(ts) {
    return tr(relativeAgoRaw(ts));
  }
  function timeAgo(ts) {
    if (!ts) return tr('offline');
    return tr('last seen ' + relativeAgoRaw(ts));
  }
  function isMobile() { return window.matchMedia('(max-width: 960px)').matches; }
  function isNearBottom() {
    const el = $('messages');
    return el.scrollHeight - el.scrollTop - el.clientHeight < 140;
  }
  function scrollBottom(smooth) {
    const el = $('messages');
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    setUnreadBelow(0);
  }

  /* The counter is not "unread in the chat": it is how many messages have arrived while the
     user was scrolled up reading older ones. That is the number Telegram shows on the pill. */
  function setUnreadBelow(n) {
    S.unreadBelow = Math.max(0, n);
    const btn = $('jumpDown');
    if (!btn) return;
    const label = $('jumpCount');
    if (label) label.textContent = S.unreadBelow ? String(S.unreadBelow > 99 ? '99+' : S.unreadBelow) : '';
    btn.hidden = S.unreadBelow === 0;
  }
  function updateJumpPill() {
    const el = $('messages');
    if (!el) return;
    const btn = $('jumpDown');
    if (!btn) return;
    /* Show it while reading history even with no new arrivals, so there is always a way back. */
    if (isNearBottom()) {
      setUnreadBelow(0);
      return;
    }
    if (!S.activeId) { btn.hidden = true; return; }
    btn.hidden = false;
    const label = $('jumpCount');
    if (label) label.textContent = S.unreadBelow ? String(S.unreadBelow > 99 ? '99+' : S.unreadBelow) : '';
  }
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 2800);
  }
  function summaryIcon(m) {
    if (!m || m.type === 'system') return '';
    if (m.type === 'image') return 'image';
    if (m.type === 'video') return 'film';
    if (m.type === 'video_note') return 'video';
    if (m.type === 'sticker') return 'sticker';
    if (m.type === 'voice') return 'mic';
    if (m.type === 'audio') return 'music';
    if (m.type === 'file') return 'file';
    if (m.type === 'poll') return 'grid';
    return '';
  }
  function summary(m) {
    if (!m) return '';
    if (m.type === 'system') return tr(m.text || '');
    if (m.type === 'image') return tr('Photo');
    if (m.type === 'video') return tr('Video');
    if (m.type === 'video_note') return tr('Video message');
    if (m.type === 'sticker') return tr('Sticker');
    if (m.type === 'voice') return tr('Voice message');
    if (m.type === 'audio') return m.media && m.media.name ? m.media.name : tr('Audio');
    if (m.type === 'file') return m.media ? m.media.name : tr('File');
    if (m.type === 'poll') return tr('Poll') + ': ' + plainText(m.poll ? m.poll.question : m.text || '');
    return plainText(m.text);
  }
  function audioCtx() {
    try {
      if (!S.audioCtx) {
        const C = window.AudioContext || window.webkitAudioContext;
        if (!C) return null;
        S.audioCtx = new C();
      }
      if (S.audioCtx.state === 'suspended') S.audioCtx.resume().catch(() => {});
      return S.audioCtx;
    } catch (e) { return null; }
  }
  function tone(freq, delay, dur, vol) {
    const ctx = audioCtx();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(vol || 0.14, t0 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }
  function sfx(kind) {
    const prefs = notifyPrefs();
    if (kind === 'msg' && !prefs.sound) return;
    if (kind === 'call' && !prefs.calls) return;
    try {
      if (kind === 'msg') { tone(1046, 0, 0.09, 0.34); tone(1318, 0.08, 0.12, 0.28); }
      else if (kind === 'join') { tone(523, 0, 0.12, 0.3); tone(784, 0.09, 0.14, 0.26); }
      else if (kind === 'call') { tone(660, 0, 0.18, 0.32); tone(880, 0.2, 0.18, 0.32); }
    } catch (e) { /* ignore */ }
  }

  function notifySupported() {
    return typeof window.Notification !== 'undefined' && window.isSecureContext !== false;
  }

  /* ---------------- iPhone home-screen app ----------------
     iOS has no native Nest build. Safari can install this page to the Home Screen, and only
     that installed copy is allowed to receive Web Push when the app is closed. The checks
     below drive the one explanation a phone user needs; they are no-ops on every other
     platform. */
  function isIosDevice() {
    const ua = navigator.userAgent || '';
    return /iPad|iPhone|iPod/.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function isIosBrowser() {
    const ua = navigator.userAgent || '';
    return isIosDevice() && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA|DuckDuckGo/.test(ua);
  }

  function isStandaloneApp() {
    if (window.NEST_NATIVE) return true;
    if (navigator.standalone === true) return true;
    return !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  }

  function iosNeedsInstall() {
    return isIosDevice() && !isStandaloneApp();
  }

  function updateInstallBanner() {
    const el = $('installBanner');
    if (!el) return;
    el.hidden = !S.me || !iosNeedsInstall();
  }

  function showIosInstallHelp() {
    const card = document.createElement('div');
    const safari = isIosBrowser();
    /* Each sentence is one text node. The translator matches whole labels, so splitting
       "Choose Add to Home Screen" around a <b> would leave the pieces untranslated. */
    card.innerHTML =
      '<h2>Nest on the Home Screen</h2>' +
      '<p class="muted">On iPhone, notifications only reach an installed web app. ' +
      (safari
        ? 'This is how Safari installs Nest:'
        : 'Open this link in Safari first, then install it:') +
      '</p>' +
      '<ol class="ios-steps">' +
      (safari ? '' : '<li>Open the address in Safari.</li>') +
      '<li><span class="ios-share"><svg class="ic sm"><use href="#i-download"></use></svg></span>' +
      ' Tap the Share button in the toolbar.</li>' +
      '<li>Choose “Add to Home Screen”.</li>' +
      '<li>Tap “Add”, then open Nest from the new icon.</li>' +
      '</ol>' +
      '<p class="muted">Open the installed app once and allow notifications when it asks. ' +
      'After that, messages arrive even when Nest is closed.</p>';
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Got it', 'primary', () => closeModal()));
    card.appendChild(actions);
    openModal(card);
  }

  function updateNotifyBanner() {
    const el = $('notifyBanner');
    if (!el) return;
    /* Safari outside the Home Screen has no Notification API at all; explaining the install
       step is more useful than a bell that cannot do anything. */
    el.hidden = iosNeedsInstall() || !notifySupported() ||
      Notification.permission !== 'default' || !S.me;
    updateInstallBanner();
  }
  async function subscribeIfPossible() {
    const res = await enablePush();
    if (res.ok) return 'Notifications enabled — you will get them even when Nest is closed';
    if (res.reason === 'disabled') return 'Notifications enabled for this tab only';
    if (res.reason === 'ios-version') return 'Update iOS to 16.4 or later to get background notifications';
    if (res.reason === 'unsupported') return 'Notifications enabled, background push is unsupported here';
    if (res.reason === 'denied') return 'Permission granted, but the browser refused a push subscription';
    return 'Notifications enabled, but background push failed';
  }

  async function requestNotifications() {
    if (iosNeedsInstall()) {
      showIosInstallHelp();
      return;
    }
    if (!notifySupported()) return toast('Notifications need HTTPS in this browser');
    if (Notification.permission === 'denied') return toast('Notifications are blocked in browser settings');
    try {
      /* Already granted still needs a subscription: the browser may have dropped it
         (storage cleared, key rotation, different origin). Always reconcile. */
      if (Notification.permission === 'granted') {
        toast(await subscribeIfPossible());
        updateNotifyBanner();
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') { updateNotifyBanner(); return toast('Notifications not enabled'); }
      toast(await subscribeIfPossible());
      updateNotifyBanner();
    } catch (e) {
      toast('Could not request notifications');
    }
  }
  /* ------------------------------------------------------------------ */
  /* update prompt                                                       */
  /* ------------------------------------------------------------------ */
  /* The phone serves this app, so "pushing to GitHub" reaches a user the moment the phone
     pulls and restarts — there is nothing to download per device. What is left is telling the
     open tabs that the bytes changed and letting them reload into the new build.

     The check compares the build id the page was rendered with (the `?v=` hash on /app.js)
     against `/api/version`. That stays honest across a phone that sleeps for a week, and it
     is one small request a minute, only while the tab is visible. */
  let updateBuild = null;
  let updateTimer = 0;
  let nativeBuildPromise = null;

  function ownBuild() {
    const script = document.querySelector('script[src*="/app.js"]');
    if (!script) return null;
    const m = /[?&]v=([a-z0-9]+)/i.exec(script.getAttribute('src') || '');
    return m ? m[1] : null;
  }

  /* A bundled page asks for `/app.js` with no query, so the browser's build id is not there.
     The package carries `build.json` next to the files instead, written by sync:www from the
     same hash the server reports as `/api/version.shell`. It is local, so this works offline. */
  function nativeBuild() {
    if (!window.NEST_NATIVE) return Promise.resolve(null);
    if (nativeBuildPromise) return nativeBuildPromise;
    nativeBuildPromise = fetch('build.json', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => (data && typeof data.build === 'string' ? data.build : null))
      .catch(() => null);
    return nativeBuildPromise;
  }

  function showUpdateBar(version) {
    const el = $('updateBanner');
    if (!el) return;
    el.hidden = false;
    const span = el.querySelector('span');
    /* A native shell cannot reload into new code: the bytes are inside the package. The bar
       therefore opens the update flow instead of promising a reload. */
    if (span) {
      span.textContent = window.NEST_NATIVE
        ? 'New version — update'
        : (version ? 'New version ' + version + ' — reload' : 'New version — reload');
    }
  }

  async function checkForUpdate() {
    if (!S.me || document.visibilityState !== 'visible') return;
    const mine = ownBuild() || (await nativeBuild());
    if (!mine) return;
    try {
      const res = await fetch('/api/version', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      const latest = window.NEST_NATIVE ? data.shell : data.build;
      if (!latest) return;
      if (latest !== mine) {
        updateBuild = data;
        showUpdateBar(data.version && data.version !== '0' ? data.version : '');
      }
    } catch (err) { /* offline: nothing to announce */ }
  }

  /* Reloading is not enough on its own: the service worker would serve the shell it cached
     a moment ago. Ask it to skip waiting, then reload once it has handed over. */
  async function applyUpdate() {
    if (window.NEST_NATIVE) return applyNativeUpdate();
    const bar = $('updateBanner');
    if (bar) {
      bar.disabled = true;
      bar.querySelector('span').textContent = 'Updating…';
    }
    try {
      if (S.swReg && S.swReg.waiting) S.swReg.waiting.postMessage({ type: 'skip-waiting' });
      if (S.swReg) await S.swReg.update().catch(() => {});
      const keys = await caches.keys();
      /* Keep nothing: /app.js and the shell are re-fetched with the new hash anyway. */
      await Promise.all(keys.map((k) => caches.delete(k)));
    } catch (err) { /* private mode, or no SW support */ }
    location.reload();
  }

  /* A native update is a package download, not a reload. The server decides which artifact
     goes with the code it is running (`/api/update`), so an APK built from an older UI is
     never offered; when it has no matching artifact the release page is the honest fallback. */
  function updateBannerText(text) {
    const bar = $('updateBanner');
    if (!bar) return;
    const span = bar.querySelector('span');
    if (span) span.textContent = text;
  }

  function releaseBase() {
    const server = String(window.NEST_SERVER || '').replace(/\/+$/, '');
    return (server || location.origin) + '/';
  }

  function openReleaseDownloads() {
    const url = new URL('/apps/', releaseBase()).href;
    if (window.nestDesktop && typeof window.nestDesktop.openExternal === 'function') {
      window.nestDesktop.openExternal(url).catch(() => { location.href = url; });
      return;
    }
    if (nativeIsAndroid()) {
      nativeCall('openUrl', { url }, null);
      return;
    }
    location.href = url;
  }

  async function applyNativeUpdate() {
    const bar = $('updateBanner');
    if (bar) bar.disabled = true;
    updateBannerText('Checking for the update…');
    try {
      const platform = nativeIsAndroid() ? 'android'
        : (window.nestDesktop && window.nestDesktop.platform) || '';
      const arch = (window.nestDesktop && window.nestDesktop.arch) || 'x64';
      const query = 'platform=' + encodeURIComponent(platform) + '&arch=' + encodeURIComponent(arch);
      const res = await fetch('/api/update?' + query, { cache: 'no-store' });
      const info = res.ok ? await res.json() : null;
      if (!info || !info.available) {
        if (bar) bar.disabled = false;
        updateBannerText('New version — update');
        toast('The server has no matching package — opening the downloads page');
        openReleaseDownloads();
        return;
      }
      const url = new URL(info.url, releaseBase()).href;
      if (nativeIsAndroid()) {
        const out = await nativeCall('installUpdate', {
          url,
          sha256: info.sha256 || '',
          name: info.name || '',
        }, { started: false });
        if (out && out.started) {
          updateBannerText('Downloading update…');
          return;
        }
        /* Not started: either the user must allow installs first, or the plugin is absent.
           The bar stays tappable so the second tap after granting the permission works. */
        if (bar) bar.disabled = false;
        updateBannerText('New version — update');
        if (out && out.needsPermission) {
          toast('Allow this app to install updates, then tap Update again');
          return;
        }
        toast('Could not start the update — opening the downloads page');
        openReleaseDownloads();
        return;
      }
      if (window.nestDesktop && typeof window.nestDesktop.installUpdate === 'function') {
        const out = await window.nestDesktop.installUpdate({
          url,
          sha256: info.sha256 || '',
          name: info.name || '',
        });
        if (out && out.started) {
          updateBannerText('Downloading update…');
          return;
        }
        if (bar) bar.disabled = false;
        updateBannerText('New version — update');
        toast(out && out.reason === 'portable'
          ? 'Portable builds update from the downloads page'
          : 'Could not start the update — opening the downloads page');
        openReleaseDownloads();
        return;
      }
      if (bar) bar.disabled = false;
      updateBannerText('New version — update');
      openReleaseDownloads();
    } catch (err) {
      if (bar) bar.disabled = false;
      updateBannerText('New version — update');
      toast('Could not check for the update — opening the downloads page');
      openReleaseDownloads();
    }
  }

  function startUpdateWatch() {
    clearInterval(updateTimer);
    updateTimer = setInterval(checkForUpdate, 60000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkForUpdate();
    });
    /* A first check shortly after load catches an app that was already stale when it started;
       the sixty-second interval above covers a deploy that lands while it stays open. */
    setTimeout(checkForUpdate, 2000);
  }

  /* The notification preview is built here, outside the DOM, so the Russian dictionary cannot
     reach it on its own. Only the app's own labels are translated: a text message is the
     sender's words and must survive exactly as typed. */
  function notificationSummary(message) {
    if (!message) return '';
    if (message.type === 'image') return tr('Photo');
    if (message.type === 'video') return tr('Video');
    if (message.type === 'video_note') return tr('Video message');
    if (message.type === 'sticker') return tr('Sticker');
    if (message.type === 'voice') return tr('Voice message');
    if (message.type === 'audio') {
      return message.media && message.media.name ? message.media.name : tr('Audio');
    }
    if (message.type === 'file') {
      return message.media && message.media.name ? message.media.name : tr('File');
    }
    if (message.type === 'poll') {
      return tr('Poll') + ': ' + plainText(message.poll ? message.poll.question : message.text || '');
    }
    return plainText(message.text);
  }

  async function notifyMessage(chat, message) {
    if (!chat || !message || !message.sender || message.sender.id === S.me.id) return;
    /* "Send without sound" means exactly that: the notification still appears in the shade, it
       just does not ring. The caller already skips its own tone for these. */
    const quiet = !!message.silent;
    const title = chat.title || 'Nest';
    const prefix = chat.type !== 'dm' && message.sender ? senderName(message) + ': ' : '';
    const body = (prefix + (notificationSummary(message) || tr('New message'))).slice(0, 180);
    /* On Android the plugin posts the notification itself, which is what buys the inline
       reply action and the chat-grouping. The web Notification API inside a WebView does not
       give either, so the native path is tried first and the web path is the fallback. */
    if (nativePlugin()) {
      const posted = await nativeCall('showMessageNotification', {
        chatId: String(chat.id),
        title,
        body,
        avatarUrl: chat.avatarUrl || null,
        count: chat.unread || 1,
        summary: false,
        silent: quiet,
        inlineReply: true,
        replyLabel: tr('Reply'),
        replyPlaceholder: tr('Message'),
        link: 'nest://chat/' + chat.id + '/' + message.id,
      }, null);
      if (posted !== null) return;
    }
    /* Desktop shell: Electron's Notification has a click handler that can focus the window
       and route to the chat, which a web notification inside a bare shell cannot do. */
    if (window.nestDesktop && typeof window.nestDesktop.notify === 'function') {
      try {
        const posted = await window.nestDesktop.notify({
          title,
          body,
          chatId: chat.id,
          silent: quiet,
        });
        if (posted) return;
      } catch (e) { /* fall through to the web notification */ }
    }
    if (!notifySupported() || Notification.permission !== 'granted') return;
    const options = {
      body,
      tag: 'nest-chat-' + chat.id,
      icon: '/icon.svg',
      badge: '/icon.svg',
      data: { chatId: chat.id, messageId: message.id },
      silent: quiet,
      /* Inline reply: the notification action is what lets an Android user answer without
         opening the chat. The service worker handles the text it sends back. */
      actions: [{ action: 'reply', title: tr('Reply'), type: 'text', placeholder: tr('Message') }],
      /* A silent message must not re-alert an existing one, which is what renotify does. */
      renotify: !quiet,
    };
    try {
      if (S.swReg && S.swReg.showNotification) {
        await S.swReg.showNotification(title, options);
      } else {
        const n = new Notification(title, options);
        n.onclick = () => { window.focus(); if (chat.id !== S.activeId) openChat(chat.id); n.close(); };
      }
    } catch (e) {
      try {
        const n = new Notification(title, options);
        n.onclick = () => { window.focus(); if (chat.id !== S.activeId) openChat(chat.id); n.close(); };
      } catch (err) { /* ignore */ }
    }
  }

  function notifyIncomingCall(call) {
    if (!call) return;
    /* Android: a full-screen-intent notification that rings over the lock screen and offers
       Decline. This is the difference between "a call you notice" and "a call you miss". */
    if (nativePlugin()) {
      const caller = call.caller ? call.caller.displayName : 'Nest';
      nativeCall('showIncomingCall', {
        callId: call.id,
        title: call.kind === 'video' ? tr('Incoming video call') : tr('Incoming call'),
        body: caller,
        video: call.kind === 'video',
        acceptLabel: tr('Answer'),
        declineLabel: tr('Decline'),
      }, null).then((posted) => {
        if (posted !== null) {
          try { if (navigator.vibrate) navigator.vibrate([400, 200, 400, 200, 400]); } catch (e) { /* ignore */ }
        }
      });
      return;
    }
    if (!notifySupported() || Notification.permission !== 'granted') return;
    /* When the tab is visible the full-screen call UI is already the alert. A system
       notification on top of it would ring twice. */
    if (!document.hidden) return;
    const title = call.kind === 'video' ? tr('Incoming video call') : tr('Incoming call');
    const options = {
      body: call.caller ? call.caller.displayName : 'Nest',
      tag: 'nest-call-' + call.id,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { callId: call.id, kind: call.kind || 'audio', chatId: call.chatId || null },
      requireInteraction: true,
      renotify: true,
      vibrate: [400, 200, 400, 200, 400],
      timestamp: Date.now(),
      /* Answer opens the app with the call screen ready; a web page cannot grant the
         microphone from a notification action, so the actual join happens after the tap. */
      actions: [
        { action: 'accept', title: tr('Answer') },
        { action: 'decline', title: tr('Decline') },
      ],
    };
    try {
      if (S.swReg && S.swReg.showNotification) {
        S.swReg.showNotification(title, options).catch(() => {});
        S.callNote = null;
      } else {
        const n = new Notification(title, options);
        n.onclick = () => {
          window.focus();
          if (S.call) showCall();
          n.close();
        };
        S.callNote = n;
      }
    } catch (e) { /* ignore */ }
  }

  function closeCallNote() {
    /* Android: the ringing notification is cancelled with the call's own tag. */
    if (S.call && nativePlugin()) {
      nativeCall('cancelNotification', { chatId: 'call:' + S.call.call.id }, null);
    }
    /* Web: the service worker owns the notification, so close it by tag. */
    if (S.call && S.swReg && S.swReg.getNotifications) {
      const tag = 'nest-call-' + S.call.call.id;
      S.swReg.getNotifications({ tag }).then((list) => {
        list.forEach((n) => { try { n.close(); } catch (e) { /* ignore */ } });
      }).catch(() => {});
    }
    if (S.callNote) {
      try { S.callNote.close(); } catch (e) { /* ignore */ }
      S.callNote = null;
    }
  }

  function getStoredToken() {
    return localStorage.getItem('nest_token') || sessionStorage.getItem('nest_token') || '';
  }
  function saveToken(token, remember) {
    clearStoredToken();
    (remember ? localStorage : sessionStorage).setItem('nest_token', token);
    S.token = token;
  }
  function clearStoredToken() {
    localStorage.removeItem('nest_token');
    sessionStorage.removeItem('nest_token');
    S.token = '';
  }

  /* Snapshot of the last chat list so a returning user sees content before the network
     answers. This is the main fix for the slow desktop first paint. */
  const CACHE_KEY = 'nest_cache_v1';
  function saveCache() {
    const chats = Array.from(S.chats.values()).slice(0, 60);
    try {
      const messages = {};
      for (const [id, list] of S.messages) messages[id] = list.slice(-40);
      localStorage.setItem(CACHE_KEY, JSON.stringify({
        at: Date.now(),
        me: S.me,
        chats,
        messages,
      }));
    } catch (e) { /* quota or private mode */ }
    /* The same snapshot goes to IndexedDB, where it is not limited to 5 MB and does not
       block the main thread while a large chat is being serialised. localStorage stays for
       the synchronous first paint; IndexedDB is the durable copy. */
    if (window.NestDB) {
      window.NestDB.putAll('chats', chats).catch(() => {});
      if (S.me) window.NestDB.put('users', S.me).catch(() => {});
      for (const [id, list] of S.messages) {
        window.NestDB.replaceMessages(id, list.slice(-80)).catch(() => {});
      }
    }
  }

  /* A message is written to the outbox before the first attempt. If the app is killed, the
     phone sleeps or the tunnel drops, the row survives and is replayed on the next connect.
     The server deduplicates on clientId, so a replay of a message that did arrive is a no-op. */
  function queueOutbox(chatId, payload) {
    if (!window.NestDB || !payload || !payload.clientId) return;
    window.NestDB.queueSend({
      clientId: payload.clientId,
      chatId: Number(chatId),
      payload,
      createdAt: Date.now(),
    }).catch(() => {});
  }

  function settleOutbox(clientId) {
    if (!window.NestDB || !clientId) return;
    window.NestDB.dropSend(clientId).catch(() => {});
  }

  let outboxFlushing = false;
  /* Replay is serial and stops at the first hard failure, so a long queue does not hammer a
     server that is still waking up. `pending` is never cleared on failure: that row is the
     user's message. */
  async function flushOutbox() {
    if (!window.NestDB || outboxFlushing || !S.token) return;
    outboxFlushing = true;
    try {
      const rows = await window.NestDB.pendingSends();
      for (const row of rows) {
        if (!row || !row.payload || !row.chatId) {
          await window.NestDB.dropSend(row && row.clientId);
          continue;
        }
        try {
          const res = await api('/api/chats/' + row.chatId + '/messages', {
            method: 'POST',
            body: JSON.stringify(row.payload),
          });
          await window.NestDB.dropSend(row.clientId);
          if (res && res.message) onMessageNew({ chatId: row.chatId, message: res.message });
        } catch (err) {
          /* A validation error will never succeed on retry; a network error will. 4xx is
             dropped (after marking) so one bad message cannot block the queue forever. */
          await window.NestDB.markAttempt(row.clientId, err.message);
          /* Authentication and throttling are temporary from the queue's point of view: a
             refreshed token or a minute's wait will let the same row through. Dropping it on
             401 is how a queued message disappeared when the token expired overnight. */
          if (err.status === 401 || err.status === 403 || err.status === 429) break;
          if (err.status && err.status >= 400 && err.status < 500) {
            await window.NestDB.dropSend(row.clientId);
            toast('A queued message could not be sent: ' + err.message);
            continue;
          }
          break;
        }
      }
    } catch (e) { /* storage unavailable */ }
    outboxFlushing = false;
  }
  /* Coalesces the many small updates that follow a burst of messages into one write. */
  let cacheTimer = 0;
  function scheduleCacheSave() {
    clearTimeout(cacheTimer);
    cacheTimer = setTimeout(saveCache, 1200);
  }

  function hydrateFromCache() {
    let data = null;
    try { data = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); } catch (e) { data = null; }
    if (!data || !data.chats || !Array.isArray(data.chats)) return false;
    if (!data.me) return false;
    S.me = data.me;
    S.chats.clear();
    for (const c of data.chats) S.chats.set(c.id, c);
    S.messages.clear();
    for (const [id, list] of Object.entries(data.messages || {})) S.messages.set(Number(id), list);
    $('auth').hidden = true;
    $('app').hidden = false;
    paintAvatar($('profileBtn'), S.me);
    renderChatList(true);
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* api                                                                 */
  /* ------------------------------------------------------------------ */
  /* Every request gets a deadline. Without one a stalled request — a cold tunnel, a phone
     radio that slept mid-request — leaves the spinner (or the disabled Sign in button)
     forever, which is what "it never finishes loading" actually looks like. The timeout is
     generous for uploads, short for ordinary calls. */
  async function api(path, opts) {
    opts = opts || {};
    const hadToken = !!S.token;
    const headers = Object.assign({}, opts.headers || {});
    if (S.token) headers.Authorization = 'Bearer ' + S.token;
    if (opts.body && !(opts.body instanceof Blob) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const deadline = opts.timeout || 12000;
    const init = Object.assign({}, opts, { headers });
    delete init.timeout;   // our own option, not a fetch one
    const res = await fetchWithTimeout(path, init, deadline);
    const type = res.headers.get('content-type') || '';
    const data = type.includes('application/json') ? await res.json() : await res.text();
    if (!res.ok) {
      if (res.status === 401 && hadToken && path !== '/api/logout' &&
          !path.startsWith('/api/login') && !path.startsWith('/api/register')) {
        logout();
      }
      const err = new Error((data && data.error) || 'HTTP ' + res.status);
      err.status = res.status;
      /* Multi-step auth and resumable uploads both need the structured body, not just the
         message: `twofa` decides whether the client shows a second field. */
      if (data && typeof data === 'object') Object.assign(err, data);
      throw err;
    }
    return data;
  }

  /* ------------------------------------------------------------------ */
  /* auth                                                                */
  /* ------------------------------------------------------------------ */
  function setAuthMode(mode) {
    S.authMode = mode;
    document.querySelectorAll('#authTabs button').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    $('displayField').hidden = mode !== 'register';
    $('inviteField').hidden = mode !== 'register';
    $('authSubmit').textContent = mode === 'register' ? 'Create account' : 'Sign in';
    $('authPassword').autocomplete = mode === 'register' ? 'new-password' : 'current-password';
    $('authError').textContent = '';
  }

  async function submitAuth(e) {
    e.preventDefault();
    const username = $('authUsername').value.trim().toLowerCase();
    const password = $('authPassword').value;
    const displayName = $('authDisplay').value.trim();
    const inviteCode = $('authInvite').value.trim();
    const remember = $('rememberMe').checked;
    if (!username || !password) return;
    $('authSubmit').disabled = true;
    $('authError').textContent = '';
    /* If the request dies (tunnel asleep, radio dropped) the button must come back rather
       than stay disabled forever, which reads as "it does not let me in". */
    const slow = setTimeout(() => {
      if ($('authSubmit').disabled) $('authError').textContent = 'Still connecting…';
    }, 4000);
    try {
      const body = S.authMode === 'register'
        ? { username, password, displayName: displayName || username, inviteCode, remember }
        : { username, password, remember };
      if (S.authMode !== 'register') {
        const twofa = $('authTwofa').value;
        if (twofa) body.twofaPassword = twofa;
      }
      const data = await api('/api/' + S.authMode, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      saveToken(data.token, remember);
      S.me = data.user;
      $('authPassword').value = '';
      $('authTwofa').value = '';
      $('twofaField').hidden = true;
      enterApp();
    } catch (err) {
      /* A 401 with `twofa` is not a wrong password: it is the server asking for the second
         factor. Revealing the field and focusing it is the whole client-side protocol. */
      if (err && err.twofa) {
        $('twofaField').hidden = false;
        $('authError').textContent = err.message || 'Cloud password required';
        $('authTwofa').focus();
        return;
      }
      if ($('twofaField').hidden === false && /Wrong cloud password/.test(err.message || '')) {
        $('authError').textContent = 'Wrong cloud password';
        $('authTwofa').focus();
        return;
      }
      $('authError').textContent = err && err.name === 'AbortError'
        ? 'The server is not answering. Check your connection and try again.'
        : (err.message || 'Failed');
    } finally {
      clearTimeout(slow);
      $('authSubmit').disabled = false;
    }
  }

  function enterApp() {
    $('auth').hidden = true;
    $('app').hidden = false;
    paintAvatar($('profileBtn'), S.me);
    updateNotifyBanner();
    syncLanguageWithServer();
    startUpdateWatch();
    connectSocket();
    /* Anything that was typed offline is attempted as soon as a session exists, even if the
       socket is still handshaking. */
    flushOutbox().catch(() => {});
    loadFolders();
    loadStories();
    /* Native shell: probe once, then bind the hardware back button. Both are no-ops in a
       browser, so the same file serves the web app and the APK. */
    if (nativePlugin()) {
      bindNativeBack();
      bindNativePip();
      /* Calls are the one feature that cannot wait for the user to visit a settings screen.
         Asking here is a no-op when the permission is already granted, and it is what makes
         the full-screen call notification possible on Android 13+. */
      if (nativeIsAndroid()) {
        nativeAskNotifications().catch(() => {});
        startNativeCallWatch();
      }
    }
    maybeLockApp();
    /* Service worker + push + stickers are all non-critical. Deferring them keeps the
       first desktop paint independent of SW installs, VAPID keys and media permissions. */
    scheduleIdle(() => {
      registerServiceWorker();
      if (notifySupported() && Notification.permission === 'granted') enablePush().catch(() => {});
      loadStickerPacks().catch(() => {});
      startTtlWatch();
      watchEmojiShortcodes();
      /* A cold start from a link or a notification reply has to wait for the chat list. */
      if (nativePlugin()) scheduleIdle(() => nativeConsumeLaunch().catch(() => {}), 600);
    }, 1200);
  }

  /* ------------------------------------------------------------------ */
  /* passcode lock                                                       */
  /* ------------------------------------------------------------------ */
  /* The passcode protects a device that is already signed in, so it is checked when the app
     opens and when it returns from the background — never in place of the account password.
     The server only stores a hash and verifies it; there is nothing to unlock locally. */
  const LOCK_HIDDEN_KEY = 'nest_lock_hidden';

  function maybeLockApp() {
    if (!S.me || !S.me.passcode) return;
    let hiddenAt = 0;
    try { hiddenAt = Number(localStorage.getItem(LOCK_HIDDEN_KEY) || 0); } catch (e) { hiddenAt = 0; }
    /* Lock on a cold start always; on a foreground return only after a minute, so switching
       to the camera and back does not demand the code again. */
    const cold = !document.body.classList.contains('was-visible');
    if (cold || (hiddenAt && Date.now() - hiddenAt > 60e3)) openLockScreen();
    document.body.classList.add('was-visible');
  }

  function rememberHidden() {
    try { localStorage.setItem(LOCK_HIDDEN_KEY, String(Date.now())); } catch (e) { /* private mode */ }
  }

  function openLockScreen() {
    if (S.locked) return;
    S.locked = true;
    const card = document.createElement('div');
    card.innerHTML = '<h2>Nest is locked</h2><p class="muted">Enter your passcode to continue.</p>';
    const input = document.createElement('input');
    input.type = 'password';
    input.inputMode = 'numeric';
    input.autocomplete = 'off';
    input.maxLength = 8;
    input.placeholder = '••••';
    input.className = 'passcode-input';
    card.appendChild(input);
    const err = document.createElement('div');
    err.className = 'err';
    card.appendChild(err);
    const actions = document.createElement('div');
    actions.className = 'actions';
    const unlock = button('Unlock', 'primary', async () => {
      const code = input.value.trim();
      if (!/^\d{4,8}$/.test(code)) { err.textContent = 'Enter 4–8 digits'; return; }
      unlock.disabled = true;
      try {
        await api('/api/me/passcode/verify', { method: 'POST', body: JSON.stringify({ passcode: code }) });
        S.locked = false;
        closeModal();
        toast('Unlocked');
      } catch (e2) {
        err.textContent = 'Wrong passcode';
        input.value = '';
        input.focus();
      } finally {
        unlock.disabled = false;
      }
    });
    actions.appendChild(unlock);
    actions.appendChild(button('Sign out', 'danger', () => { S.locked = false; closeModal(); logout(); }));
    card.appendChild(actions);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') unlock.click(); });
    /* The modal cannot be dismissed by clicking the backdrop while locked. */
    openModal(card);
    /* Fingerprint/face, when the device has registered one and the user turned it on. It is
       offered in addition to the code, never instead of it: a broken sensor must not lock a
       person out of their own messenger. */
    if (biometricUnlockConfigured()) {
      const bio = button('Unlock with fingerprint', 'ghost', async () => {
        const ok = await biometricUnlock();
        if (!ok) { err.textContent = 'Fingerprint not recognised'; return; }
        S.locked = false;
        closeModal();
        toast('Unlocked');
      });
      bio.style.marginTop = '8px';
      card.appendChild(bio);
      /* Prompt straight away on a cold open: that is what a phone user expects. */
      setTimeout(() => { if (S.locked) bio.click(); }, 350);
    }
    setTimeout(() => { if (!biometricUnlockConfigured()) input.focus(); }, 80);
  }

  /* ------------------------------------------------------------------ */
  /* fingerprint / face unlock                                           */
  /* ------------------------------------------------------------------ */
  /* This is a local device lock, not an authentication method: the platform authenticator
     verifies that the person holding the phone is its owner, and the server is never asked.
     That is deliberately the same trust model as a numeric passcode — it protects a device
     that is already signed in, and it cannot be used to reach the account from elsewhere. */
  const BIOMETRIC_KEY = 'nest_biometric_id';

  function biometricStorageKey() {
    return BIOMETRIC_KEY + ':' + (S.me ? S.me.id : '0');
  }

  function biometricUnlockConfigured() {
    try { return !!localStorage.getItem(biometricStorageKey()); } catch (e) { return false; }
  }

  async function biometricAvailable() {
    try {
      if (!window.PublicKeyCredential) return false;
      if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable !== 'function') return false;
      return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    } catch (e) { return false; }
  }

  function randomBytes(length) {
    const out = new Uint8Array(length);
    crypto.getRandomValues(out);
    return out;
  }

  function toBase64Url(bytes) {
    let binary = '';
    const view = new Uint8Array(bytes);
    for (let i = 0; i < view.length; i += 1) binary += String.fromCharCode(view[i]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromBase64Url(text) {
    const padded = String(text).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(padded + '==='.slice((padded.length + 3) % 4));
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
    return out;
  }

  async function enrollBiometric() {
    if (!(await biometricAvailable())) {
      return toast('This device has no fingerprint or face unlock');
    }
    try {
      const credential = await navigator.credentials.create({
        publicKey: {
          challenge: randomBytes(32),
          rp: { name: 'Nest' },
          user: {
            /* The id has to be a stable byte string per account, not the display name. */
            id: randomBytes(16),
            name: (S.me && S.me.username) || 'nest',
            displayName: (S.me && S.me.displayName) || 'Nest',
          },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
          authenticatorSelection: {
            authenticatorAttachment: 'platform',
            userVerification: 'required',
            /* A lock screen wants a local gesture every time, not a per-session session. */
            residentKey: 'discouraged',
            requireResidentKey: false,
          },
          timeout: 60000,
          attestation: 'none',
        },
      });
      if (!credential || !credential.rawId) return toast('Fingerprint setup cancelled');
      localStorage.setItem(biometricStorageKey(), toBase64Url(credential.rawId));
      toast('Fingerprint unlock on');
    } catch (err) {
      toast(err && err.name === 'NotAllowedError' ? 'Fingerprint setup cancelled' : 'Could not set up fingerprint unlock');
    }
  }

  async function biometricUnlock() {
    let rawId;
    try { rawId = localStorage.getItem(biometricStorageKey()); } catch (e) { rawId = null; }
    if (!rawId) return false;
    try {
      const assertion = await navigator.credentials.get({
        publicKey: {
          challenge: randomBytes(32),
          rpId: location.hostname,
          allowCredentials: [{ type: 'public-key', id: fromBase64Url(rawId) }],
          userVerification: 'required',
          timeout: 60000,
        },
      });
      return !!assertion;
    } catch (err) {
      return false;
    }
  }

  function disableBiometric() {
    try { localStorage.removeItem(biometricStorageKey()); } catch (e) { /* private mode */ }
    toast('Fingerprint unlock off');
  }

  /* Foreground/background transitions: one listener for both platforms. On Android the
     Capacitor `appStateChange` is more reliable than `visibilitychange` inside a WebView. */
  function bindLockWatchers() {
    document.addEventListener('visibilitychange', () => {
      if (!S.me || !S.me.passcode) return;
      if (document.visibilityState === 'hidden') rememberHidden();
      else if (!S.locked) maybeLockApp();
    });
    try {
      const cap = window.Capacitor;
      if (cap && cap.Plugins && cap.Plugins.App && typeof cap.Plugins.App.addListener === 'function') {
        cap.Plugins.App.addListener('appStateChange', ({ isActive }) => {
          if (!S.me || !S.me.passcode) return;
          if (!isActive) rememberHidden();
          else if (!S.locked) maybeLockApp();
        });
      }
    } catch (err) { /* the plugin is optional */ }
  }

  /* Desktop shell bridge: a deep link that arrives while the app is running, and the global
     search shortcut. Both are optional, so the browser path never sees this code run. */
  function bindDesktopBridge() {
    const bridge = window.nestDesktop;
    if (!bridge) return;
    if (typeof bridge.onRoute === 'function') {
      bridge.onRoute((query) => {
        if (!S.me || !query) return;
        const parsed = parseDeepLink(String(query));
        if (parsed) handleDeepLink(parsed).catch(() => {});
      });
    }
    if (typeof bridge.onSearch === 'function') {
      bridge.onSearch(() => {
        if (!S.me) return;
        /* The same entry point the search button uses, so recent searches behave identically. */
        openGlobalSearch('');
      });
    }
  }

  function showAuth() {
    closeModal();
    closeSheet();
    $('auth').hidden = false;
    $('app').hidden = true;
    document.body.classList.remove('chat-open');
    setAuthMode('login');
  }

  async function logout() {
    if (S.loggingOut) return;
    S.loggingOut = true;
    try {
      try { await api('/api/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
      stopNativeCallWatch();
      if (S.socket) { S.socket.disconnect(); S.socket = null; }
      cleanupCall(false);
      closeModal();
      closeSheet();
      closeAttachSheet();
      clearStoredToken();
      S.me = null;
      S.chats.clear();
      S.messages.clear();
      S.hasMore.clear();
      S.activeId = null;
      S.pinned = [];
      S.pending.forEach((p) => { if (p.url) URL.revokeObjectURL(p.url); });
      S.pending = [];
      $('chatList').innerHTML = '';
      $('chat').hidden = true;
      $('empty').hidden = false;
      showAuth();
    } finally {
      S.loggingOut = false;
    }
  }

  /* fetch with a hard timeout so a hanging network or a desktop ICE/DNS stall can never
     freeze startup. Used for the initial session probe and runtime config. */
  function fetchWithTimeout(path, opts, ms) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => { if (ctrl) ctrl.abort(); }, ms || 6000);
    return fetch(path, Object.assign({}, opts || {}, ctrl ? { signal: ctrl.signal } : {}))
      .finally(() => clearTimeout(timer));
  }

  async function loadRuntimeConfig() {
    try {
      const res = await fetchWithTimeout('/api/config', {}, 4000);
      if (!res.ok) return;
      const cfg = await res.json();
      S.config = Object.assign(S.config || {}, cfg);
      /* Adopt the server's limits so the client never refuses a file the server accepts.
         The local defaults below are only the fallback for an older server. */
      if (cfg.limits && typeof cfg.limits === 'object') {
        for (const key of Object.keys(cfg.limits)) {
          const value = Number(cfg.limits[key]);
          if (Number.isFinite(value) && value > 0) LIMITS[key] = value;
        }
      }
    } catch (e) { /* offline or old server */ }
  }

  /* Retry bookkeeping for a first boot that could not reach the server, and the flag that
     means "we are showing cached chats because the network is down". Both are read by
     showOffline() and scheduleReconnectBoot() below. */
  let bootRetries = 0;
  let reconnectBootTimer = 0;
  let offlineMode = false;

  /* ------------------------------------------------------------------ */
  /* deep links                                                          */
  /* ------------------------------------------------------------------ */
  /* One grammar, used by the browser (query string), the service worker's notification
     click, Electron's `nest://` handler and Android's intent filter. Everything funnels into
     the same four targets so a link from a chat bubble, a push and a desktop shortcut all
     land in exactly the same place.

       nest://chat/12          → open conversation 12
       nest://chat/12/45       → open chat 12 and jump to message 45
       nest://call/ab12-uuid   → join/answer call
       nest://story/7          → open user 7's stories
       nest://t/alex           → open the chat with @alex (resolved by username)
       nest://join/CODE        → invite-link preview
       nest://share            → the share-sheet hand-off (Android), see below
  */
  function parseDeepLink(input) {
    if (!input) return null;
    let raw = String(input).trim();
    /* Accept both custom schemes (nest:// and the familytg:// alias used by the notification
       templates), the https form a browser link might use, and a bare query string produced
       by the service worker. */
    raw = raw.replace(/^(?:nest|familytg):\/\//i, '').replace(/^https?:\/\/[^/]+\//i, '');
    /* Path links can carry the same parameters as the query form: a notification's Answer
       action opens `nest://call/<id>?action=accept`, and that action has to survive the
       round trip instead of being lost when the path regex sees the `?`. */
    let query = '';
    const qIndex = raw.indexOf('?');
    if (qIndex >= 0) {
      query = raw.slice(qIndex + 1);
      raw = raw.slice(0, qIndex);
    }
    const queryOnly = !raw || raw.startsWith('&');
    if (queryOnly) {
      const q = new URLSearchParams(query || raw.replace(/^&/, ''));
      /* A call link also carries the chat, and it must win: the old order returned the chat
         first, so tapping Answer on a push opened the conversation and never the call. */
      if (q.get('call')) return {
        kind: 'call',
        callId: String(q.get('call')),
        chatId: q.get('chat') ? Number(q.get('chat')) : null,
        action: q.get('action') === 'accept' || q.get('action') === 'decline' ? q.get('action') : '',
      };
      if (q.get('chat')) return { kind: 'chat', chatId: Number(q.get('chat')), messageId: q.get('message') ? Number(q.get('message')) : null };
      if (q.get('story')) return { kind: 'story', userId: Number(q.get('story')) };
      if (q.get('t')) return { kind: 'user', username: String(q.get('t')).replace(/^@/, '') };
      if (q.get('join')) return { kind: 'join', code: String(q.get('join')) };
      if (q.get('folder')) return { kind: 'folder', code: String(q.get('folder')) };
      return null;
    }
    const q = new URLSearchParams(query);
    const action = q.get('action') === 'accept' || q.get('action') === 'decline' ? q.get('action') : '';
    const chat = /^chat\/(\d+)(?:\/(\d+))?$/i.exec(raw);
    if (chat) return { kind: 'chat', chatId: Number(chat[1]), messageId: chat[2] ? Number(chat[2]) : null };
    const call = /^call\/([a-z0-9-]{6,40})$/i.exec(raw);
    if (call) return {
      kind: 'call',
      callId: call[1],
      chatId: q.get('chat') ? Number(q.get('chat')) : null,
      action,
    };
    const story = /^story(?:\/(\d+))?$/i.exec(raw);
    if (story) return { kind: 'story', userId: story[1] ? Number(story[1]) : null };
    const user = /^t\/([a-z0-9_]{3,24})$/i.exec(raw);
    if (user) return { kind: 'user', username: user[1] };
    /* `nest://@alex` — the compact form a person would actually type. */
    const at = /^@([a-z0-9_]{3,24})$/i.exec(raw);
    if (at) return { kind: 'user', username: at[1] };
    const join = /^join\/([A-Za-z0-9_-]{4,40})$/.exec(raw);
    if (join) return { kind: 'join', code: join[1] };
    if (/^share\/?$/i.test(raw)) return { kind: 'share' };
    /* `folder/<code>` and the `/folder/<code>` path the server hands out. */
    const folder = /^folder\/([A-Za-z0-9_-]{4,40})$/i.exec(raw);
    if (folder) return { kind: 'folder', code: folder[1] };
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* native shell (Capacitor)                                            */
  /* ------------------------------------------------------------------ */
  /* The web app is the whole product; this block only replaces the handful of things a
     browser cannot do on a phone. Every call is guarded, so the same file runs unchanged in
     Firefox and in the APK, and a missing plugin degrades to the browser behaviour rather
     than throwing during boot.

     The plugin is registered as `NestNative` in MainActivity; `Capacitor.Plugins` is the
     zero-import way to reach it, because the app has no build step and no bundler. */
  function nativePlugin() {
    if (S.nativeChecked) return S.native;
    S.nativeChecked = true;
    try {
      const cap = window.Capacitor;
      if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) {
        S.native = null;
        return null;
      }
      const plugin = cap.Plugins && cap.Plugins.NestNative;
      S.native = plugin || null;
    } catch (err) {
      S.native = null;
    }
    return S.native;
  }

  function nativeIsAndroid() {
    try { return !!(window.Capacitor && window.Capacitor.getPlatform && window.Capacitor.getPlatform() === 'android'); }
    catch (err) { return false; }
  }

  /* A small promise wrapper: a plugin that is absent or throws resolves to `fallback`, so a
     caller never needs its own try/catch around a capability check. */
  async function nativeCall(method, args, fallback) {
    const plugin = nativePlugin();
    if (!plugin || typeof plugin[method] !== 'function') return fallback;
    try {
      const out = await plugin[method](args || {});
      return out === undefined ? fallback : out;
    } catch (err) {
      return fallback;
    }
  }

  /* Shared files are published on a loopback HTTP server by the plugin; fetching them here
     turns them into ordinary File objects, which is what the attachment preview expects. */
  async function nativeSharedFiles() {
    const out = await nativeCall('consumeSharedFiles', {}, { files: [] });
    const list = (out && out.files) || [];
    const files = [];
    for (const item of list) {
      try {
        const res = await fetch(item.url);
        if (!res.ok) continue;
        const blob = await res.blob();
        const name = item.name || 'shared';
        files.push(new File([blob], name, { type: item.mime || blob.type || 'application/octet-stream' }));
      } catch (err) { /* skip this one file, keep the rest */ }
    }
    return files;
  }

  /* Ask for the runtime permissions the manifest declares. Capacitor's own PushNotifications
     plugin covers the notification prompt on Android 13+, but the Bluetooth prompt has no
     other caller, so it is requested the first time a call routes audio. */
  async function nativeAskNotifications() {
    const res = await nativeCall('requestNotificationPermission', {}, { granted: false });
    return !!(res && res.granted);
  }

  /* Android has no FCM project in this build, so a closed app cannot receive a call through a
     WebView. The native shell keeps a tiny foreground service connected to the server's call
     stream instead; this hands it the current server and session. Restarting it is cheap and
     idempotent, so every entry into the app reconciles the address. */
  function nativeCallWatchServer() {
    try {
      const configured = window.NEST_SERVER || localStorage.getItem('nest_server') || '';
      return String(configured || '').replace(/\/+$/, '');
    } catch (err) {
      return '';
    }
  }

  function startNativeCallWatch() {
    if (!nativeIsAndroid() || !nativePlugin() || !S.token) return;
    const server = nativeCallWatchServer();
    if (!server || /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::|\/|$)/i.test(server)) return;
    nativeCall('startCallWatch', { server, token: S.token }, null);
  }

  function stopNativeCallWatch() {
    if (!nativeIsAndroid() || !nativePlugin()) return;
    nativeCall('stopCallWatch', {}, null);
  }

  /* The audio route the phone is actually using, for the in-call sheet. The browser path
     enumerates devices; on Android only the system knows about earpiece and SCO. */
  async function nativeAudioRoute(route) {
    return nativeCall('setAudioRoute', { route }, { applied: false });
  }

  async function nativeCurrentRoute() {
    return nativeCall('getAudioRoute', {}, null);
  }

  /* The link or reply that started the process. Called once after the socket is up, because
     a cold start has no chat list yet and the router needs one. */
  async function nativeConsumeLaunch() {
    /* A call declined from the notification must be closed before a link could open it. */
    const declined = await nativeCall('getDeclinedCall', {}, { callId: null });
    if (declined && declined.callId) {
      const id = String(declined.callId).replace(/^nest:\/\/call\//, '');
      if (S.call && S.call.call.id === id) {
        declineCall();
      } else if (S.socket) {
        /* The page was closed when the notification was dismissed; the server still needs to
           know, or the caller rings until the timeout. */
        S.socket.emit('call:decline', { callId: id });
      }
    }
    const launch = await nativeCall('getLaunchLink', {}, { link: null });
    if (launch && launch.link) {
      const parsed = parseDeepLink(launch.link);
      if (parsed) await handleDeepLink(parsed).catch(() => {});
    }
    const reply = await nativeCall('getPendingReply', {}, { text: null, chatId: null });
    if (reply && reply.text) {
      const chatId = Number(reply.chatId);
      if (chatId) {
        await openChat(chatId).catch(() => {});
        quickReply({ chatId, text: reply.text }).catch(() => {});
      }
    }
  }

  /* Hardware back: close the topmost thing, exactly like Escape on a desktop. If nothing is
     open, let Android do its normal thing (leave the app) by returning `false`. */
  function bindNativeBack() {
    if (!nativeIsAndroid()) return;
    try {
      const cap = window.Capacitor;
      if (!cap.Plugins || !cap.Plugins.App || typeof cap.Plugins.App.addListener !== 'function') return;
      cap.Plugins.App.addListener('backButton', ({ canGoBack }) => {
        if (chatMenuEl) { closeChatMenu(); return; }
        if (!$('storyViewer').hidden) { closeStoryViewer(); return; }
        if (!$('lightbox').hidden) { $('lightbox').hidden = true; $('lightboxImg').src = ''; return; }
        if (!$('ttlSheet').hidden) { $('ttlSheet').hidden = true; return; }
        if (!$('outputWrap').hidden) { closeOutputSheet(); return; }
        if (!$('modal').hidden) {
          if (S.pending.length) cancelPending();
          closeModal();
          return;
        }
        if (!$('sheet').hidden) { closeSheet(); return; }
        if (!$('attachSheet').hidden) { closeAttachSheet(); return; }
        if (S.activeId) {
          S.activeId = null;
          $('chat').hidden = true;
          $('empty').hidden = false;
          document.body.classList.remove('chat-open');
          renderChatList();
          return;
        }
        if (canGoBack) history.back();
      });
    } catch (err) { /* the plugin is optional */ }
  }

  async function handleDeepLink(link) {
    if (!link || !S.me) return;
    if (link.kind === 'chat') {
      if (link.messageId) {
        await openChatAt(link.chatId, link.messageId);
      } else {
        await openChat(link.chatId);
      }
      return;
    }
    if (link.kind === 'call') {
      /* The server replays a ringing call as soon as this socket is connected, so there is
         nothing to dial here. A push notification that was tapped with Answer or Decline
         leaves an action to apply the moment that replay arrives. */
      S.pendingCallId = link.callId || null;
      S.pendingCallAction = link.action || '';
      /* The socket may have replayed the call while the page was still booting, before this
         deep link was handled. In that case apply the action to the call already on screen. */
      if (S.call && String(S.call.call.id) === String(link.callId)) {
        showCall();
        applyPendingCallAction(S.call.call);
      }
      /* Put the chat behind the call screen, so declining or hanging up lands in the right
         conversation instead of the empty pane. */
      if (link.chatId) openChat(link.chatId).catch(() => {});
      clearTimeout(S.callWaitTimer);
      S.callWaitTimer = setTimeout(() => {
        S.callWaitTimer = null;
        if (!S.call) toast('That call has already ended');
      }, 8000);
      return;
    }
    if (link.kind === 'story') {
      openStories(link.userId || null);
      return;
    }
    if (link.kind === 'user') {
      const res = await api('/api/users?q=' + encodeURIComponent(link.username)).catch(() => null);
      const hit = res && res.users && res.users.find((u) => u.username.toLowerCase() === link.username.toLowerCase());
      if (!hit) return toast('No one with that username');
      const chat = await api('/api/chats', {
        method: 'POST',
        body: JSON.stringify({ type: 'dm', username: hit.username }),
      }).catch(() => null);
      if (chat && chat.chat) openChat(chat.chat.id);
      return;
    }
    if (link.kind === 'join') {
      openInviteLink(link.code);
      return;
    }
    if (link.kind === 'folder') {
      openSharedFolder(link.code);
      return;
    }
    if (link.kind === 'share') {
      /* On Android the share sheet hands over files it has already copied and published on
         loopback; they are fetched into real File objects so the ordinary attachment preview
         and upload path carries them. `shareHandled` keeps a second deep link in the same
         session from re-picking what is already attached. */
      S.shareHandled = true;
      const files = await nativeSharedFiles();
      if (files.length) {
        /* The chat the user chose to share into is the last one open, or the first row: a
           share intent has no chat id of its own. */
        if (!S.activeId && S.chats.size) {
          const first = Array.from(S.chats.values()).find((c) => !c.archived);
          if (first) await openChat(first.id);
        }
        handleFiles(files);
      } else if (!S.native) {
        $('fileInput').click();
      }
    }
  }

  /* Native shells hand a URL in through this hook; the web build uses the query string. */
  window.NestDeepLink = (url) => {
    const link = parseDeepLink(url);
    if (link) handleDeepLink(link);
  };

  /* The desktop shell sends a link that arrived while the window was already open. It uses
     the same parser and router as Android and a cold browser launch, so `nest://chat/12`
     behaves identically however it reached the app. */
  if (window.nestDesktop && typeof window.nestDesktop.onRoute === 'function') {
    window.nestDesktop.onRoute((payload) => {
      if (payload) window.NestDeepLink(payload);
    });
  }


  /* The origin every share link, download and QR code should point at. On the web it is the
     page's own origin; in a native bundle the page is local, so it is the configured phone
     server instead. Keeping this in one place stops a bundled app from handing out
     `https://localhost/...` links. */
  function serverOrigin() {
    const base = String(window.NEST_SERVER || '').replace(/\/+$/, '');
    return base || location.origin;
  }

  async function boot() {
    /* The theme has to be on <body> before anything paints, otherwise a returning user on the
       light theme sees a single dark frame. This is synchronous and reads localStorage only. */
    applyTheme();
    /* Native bundles start from a local file. Race the saved LAN address against the tunnel
       before the first request so a phone on home Wi-Fi talks to the host directly. A failed
       race keeps the last address and the cached chat list still paints. */
    if (window.NEST_NATIVE && typeof window.nestResolveServer === 'function') {
      await window.nestResolveServer().catch(() => '');
    }
    S.token = getStoredToken();
    const params = new URLSearchParams(location.search);
    const initialLink = parseDeepLink('?' + params.toString());
    if (!S.token) {
      showAuth();
      loadRuntimeConfig();
      return;
    }
    /* Paint from cache first so a returning user sees chats immediately. */
    const painted = hydrateFromCache();
    /* Warm socket.io while /api/me is in flight, so the socket joins as soon as the user is
       known instead of adding a download to that step. */
    loadSocketIo().catch(() => {});
    try {
      const res = await fetchWithTimeout('/api/me', {
        headers: { Authorization: 'Bearer ' + S.token },
      }, 5000);
      /* Only a real answer from the server may end the session. An offline reload, a tunnel
         that is down or a 502 from a proxy is not a rejected token, and throwing the user out
         on one is how a messenger loses the chat it was showing. */
      if (res.status === 401 || res.status === 403) {
        clearStoredToken();
        showAuth();
        return;
      }
      if (!res.ok) throw new Error('unreachable');
      const data = await res.json();
      S.me = data.user;
      enterApp();
      /* A notification reply opened a cold tab: the text arrives in the query string and is
         dropped into the composer once the chat is open. */
      const pendingText = params.get('text');
      if (initialLink) {
        history.replaceState(null, '', location.pathname);
        setTimeout(() => {
          handleDeepLink(initialLink).then(() => {
            if (pendingText) {
              $('input').value = pendingText;
              autosize();
              $('input').focus();
            }
          }).catch(() => {});
        }, 120);
      }
    } catch (err) {
      /* The token stays. With a cached chat list the app is already usable, so it just says
         it is offline and keeps retrying in the background; without one it shows the login
         screen but does not delete anything the user would have to type again. */
      if (painted) {
        showOffline();
        scheduleReconnectBoot();
      } else {
        bootRetries += 1;
        if (bootRetries <= 2) {
          setTimeout(boot, 1500 * bootRetries);
          return;
        }
        bootRetries = 0;
        showAuth();
        $('authError').textContent = 'The server is not answering. Check your connection and try again.';
      }
    }
    loadRuntimeConfig();
  }

  /* "Not signed in" and "not reachable" must not look the same: signed out clears the token
     and the cache, unreachable keeps both and keeps asking. The bar that socket reconnects
     already use says it, so there is no second piece of UI to keep in sync. */
  function showOffline() {
    $('auth').hidden = true;
    $('app').hidden = false;
    const bar = $('connBar');
    if (bar) {
      bar.textContent = 'No connection — showing saved chats';
      bar.hidden = false;
    }
    offlineMode = true;
  }

  function scheduleReconnectBoot() {
    clearTimeout(reconnectBootTimer);
    reconnectBootTimer = setTimeout(async () => {
      if (!S.token || !offlineMode) return;
      try {
        const res = await fetchWithTimeout('/api/me', {
          headers: { Authorization: 'Bearer ' + S.token },
        }, 5000);
        if (res.status === 401 || res.status === 403) {
          clearStoredToken();
          showAuth();
          return;
        }
        if (!res.ok) throw new Error('unreachable');
        const data = await res.json();
        S.me = data.user;
        offlineMode = false;
        if ($('connBar')) $('connBar').textContent = 'Reconnecting…';
        enterApp();
      } catch (err) {
        scheduleReconnectBoot();
      }
    }, 5000);
  }

  function registerServiceWorker() {
    /* A native bundle is already local and offline-capable; a service worker there would
       cache a second copy and can intercept the rewritten /api paths. */
    if (window.NEST_NATIVE) return;
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').then((reg) => {
      S.swReg = reg;
      if (reg.waiting) reg.waiting.postMessage({ type: 'skip-waiting' });
    }).catch(() => { /* ignore */ });
    if (!registerServiceWorker.bound) {
      registerServiceWorker.bound = true;
      navigator.serviceWorker.addEventListener('message', (event) => {
        const data = event.data || {};
        if (data.type === 'open-chat' && S.me) {
          /* A ringing call outranks the chat: tapping the notification must show (or answer)
             the call, not leave the user on the message list behind it. */
          if (data.callId) {
            if (S.call && String(S.call.call.id) === String(data.callId)) {
              showCall();
              if (data.action) {
                S.pendingCallAction = data.action;
                applyPendingCallAction(S.call.call);
              }
            } else {
              handleDeepLink({
                kind: 'call',
                callId: String(data.callId),
                action: data.action === 'accept' || data.action === 'decline' ? data.action : '',
              });
            }
          }
          if (data.chatId) {
            openChat(Number(data.chatId)).then(() => {
              if (data.messageId) setTimeout(() => scrollToMessage(Number(data.messageId)), 400);
            });
          }
        }
        if (data.type === 'quick-reply' && data.chatId && data.text && S.me) quickReply(data);
        if (data.type === 'push-resubscribed' && data.subscription) sendPushSubscription(data.subscription);
      });
    }
  }

  /* Send text on behalf of a notification reply. It uses the ordinary POST path (not the
     socket) because the tab may have been asleep and the socket may not be connected yet; a
     failed reply is kept in the field so the words are not lost. */
  async function quickReply(data) {
    const text = String(data.text || '').trim();
    if (!text) return;
    try {
      const res = await api('/api/chats/' + data.chatId + '/messages', {
        method: 'POST',
        body: JSON.stringify({ type: 'text', text, clientId: uid() }),
      });
      if (res.message) onMessageNew({ chatId: Number(data.chatId), message: res.message });
      toast('Reply sent');
    } catch (err) {
      toast('Reply failed: ' + err.message);
      if (S.activeId === Number(data.chatId)) {
        $('input').value = text;
        autosize();
      }
    }
  }

  /* ---------------- Web Push ---------------- */
  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
    return out;
  }

  async function ensureServiceWorker() {
    if (window.NEST_NATIVE) return null;
    if (!('serviceWorker' in navigator)) return null;
    if (S.swReg) return S.swReg;
    try {
      S.swReg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      return S.swReg;
    } catch (e) {
      return null;
    }
  }

  async function sendPushSubscription(subscription) {
    if (!subscription || !S.token) return false;
    try {
      await api('/api/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({ subscription }),
      });
      S.pushSub = subscription;
      return true;
    } catch (e) {
      return false;
    }
  }

  /* Subscribe (or re-subscribe) and always re-post the current subscription, so a token
     refreshed by the browser or a new deployment VAPID key cannot silently break pushes. */
  async function enablePush() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      /* Installed on the Home Screen but on iOS 16.3 or older: there is no PushManager and no
         amount of retrying will create one. Say so instead of the generic "unsupported". */
      return { ok: false, reason: isIosDevice() && isStandaloneApp() ? 'ios-version' : 'unsupported' };
    }
    if (!S.config || !S.config.push || !S.config.vapidPublicKey) {
      return { ok: false, reason: 'disabled' };
    }
    const reg = await ensureServiceWorker();
    if (!reg) return { ok: false, reason: 'sw' };
    let sub = await reg.pushManager.getSubscription();
    const key = urlBase64ToUint8Array(S.config.vapidPublicKey);
    const matchesKey = sub && sub.options && sub.options.applicationServerKey &&
      new Uint8Array(sub.options.applicationServerKey).join(',') === key.join(',');
    if (sub && !matchesKey) {
      try { await sub.unsubscribe(); } catch (e) { /* ignore */ }
      sub = null;
    }
    if (!sub) {
      try {
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      } catch (e) {
        return { ok: false, reason: 'denied' };
      }
    }
    const sent = await sendPushSubscription(sub.toJSON ? sub.toJSON() : sub);
    return { ok: sent, subscription: sub };
  }

  async function disablePush() {
    const reg = S.swReg || (await ensureServiceWorker());
    if (!reg || !reg.pushManager) return;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return;
    try {
      await api('/api/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) });
    } catch (e) { /* ignore */ }
    try { await sub.unsubscribe(); } catch (e) { /* ignore */ }
    S.pushSub = null;
  }

  /* ------------------------------------------------------------------ */
  /* socket                                                              */
  /* ------------------------------------------------------------------ */
  /* socket.io is 37 KB gzipped and only the logged-in app uses it. Downloading it with the
     login screen meant every visitor paid for it before typing a password; loading it on
     demand (started as soon as the login succeeds, in parallel with the first paint) removes
     it from the cold start entirely. */
  let socketIoLoader = null;
  function loadSocketIo() {
    if (typeof io === 'function') return Promise.resolve();
    if (socketIoLoader) return socketIoLoader;
    socketIoLoader = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = window.nestUrl ? window.nestUrl('/socket.io/socket.io.js') : '/socket.io/socket.io.js';
      el.async = true;
      el.onload = () => (typeof io === 'function' ? resolve() : reject(new Error('socket.io missing')));
      el.onerror = () => reject(new Error('socket.io failed'));
      document.head.appendChild(el);
    });
    /* A failed load must not poison every later attempt (a phone that comes back online). */
    socketIoLoader.catch(() => { socketIoLoader = null; });
    return socketIoLoader;
  }

  /* Every caller is UI code that must not await this (a click handler that delays a paint),
     so the async part is started and the function returns. Reconnects are retried by
     socket.io itself; a failed *download* is retried here, a few times with a growing
     pause, and the connection bar stays visible so this is not a silent dead app. */
  async function connectSocket() {
    if (S.socket) S.socket.disconnect();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await loadSocketIo();
        break;
      } catch (err) {
        $('connBar').hidden = false;
        toast('socket.io failed to load — retrying');
        await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
        if (!S.me) return;   // logged out while waiting: nothing to connect
      }
    }
    if (typeof io !== 'function') { $('connBar').hidden = false; return; }
    /* In a native bundle `window.location` is the local package, not the server. socket.io
       needs the real origin or it would try to open a socket to the WebView itself. */
    const socketBase = window.NEST_NATIVE ? String(window.NEST_SERVER || '') : '';
    const socketOptions = {
      auth: { token: S.token },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 800,
      reconnectionDelayMax: 6000,
      timeout: 20000,
    };
    const socket = socketBase ? io(socketBase, socketOptions) : io(socketOptions);
    S.socket = socket;

    /* Mid-session failover: the phone may walk out of Wi-Fi range while the tunnel is fine,
       or the tunnel may die while home Wi-Fi is up. Re-probe both routes after a few seconds
       of failed reconnects and reload onto the winner. A reload is deliberate — every cached
       URL, upload and socket belongs to the old origin. */
    let failoverTimer = 0;
    const scheduleFailover = () => {
      if (!window.NEST_NATIVE || typeof window.nestResolveServer !== 'function') return;
      clearTimeout(failoverTimer);
      failoverTimer = setTimeout(async () => {
        const before = String(window.NEST_SERVER || '');
        const next = await window.nestResolveServer().catch(() => '');
        if (!next || next === before) return;
        /* Do not bounce between two half-working routes: one reload per 30 s at most. */
        let last = 0;
        try { last = Number(sessionStorage.getItem('nest_failover_at') || 0); } catch (e) { last = 0; }
        if (Date.now() - last < 30000) return;
        try { sessionStorage.setItem('nest_failover_at', String(Date.now())); } catch (e) { /* ignore */ }
        /* On desktop the backend requests are proxied through app://nest, so a bare reload
           would keep asking the old address while the socket moved to the new one. Writing
           the address updates the proxy target and reloads in one step. */
        if (window.nestDesktop && typeof window.nestDesktop.setServer === 'function') {
          window.nestDesktop.setServer(next).catch(() => location.reload());
          return;
        }
        location.reload();
      }, 4000);
    };

    socket.on('connect', () => {
      clearTimeout(failoverTimer);
      S.connected = true;
      $('connBar').hidden = true;
      $('connBar').textContent = 'Reconnecting…';
      offlineMode = false;
      loadChats();
      if (S.activeId) reloadActive();
      /* Anything typed while offline leaves the phone now, in order, before new messages. */
      flushOutbox().catch(() => {});
      if (S.swReg && S.swReg.active) {
        S.swReg.active.postMessage({ type: 'token', token: S.token });
      }
    });

    socket.on('disconnect', () => {
      S.connected = false;
      $('connBar').hidden = false;
    });

    socket.on('connect_error', (err) => {
      if (err && err.message === 'unauthorized') return logout();
      $('connBar').hidden = false;
      scheduleFailover();
    });

    socket.on('message:new', onMessageNew);
    socket.on('message:updated', onMessageUpdated);
    socket.on('message:deleted', onMessageDeleted);
    socket.on('delivered', onDelivered);
    socket.on('read', onRead);
    socket.on('typing', onTyping);
    socket.on('presence', onPresence);
    socket.on('chat:new', onChatNew);
    socket.on('chat:updated', onChatUpdated);
    socket.on('chat:cleared', onChatCleared);
    socket.on('chat:removed', onChatRemoved);
    socket.on('user:updated', onUserUpdated);
    socket.on('pins:updated', onPinsUpdated);
    /* Story rail refresh. Coalesced through loadStories() itself: the endpoint is small and
       the rail is rebuilt wholesale, so a burst of three stories costs one paint. */
    socket.on('stories:updated', () => { loadStories(); });

    socket.on('call:ringing', (payload) => {
      if (S.call) return;
      if (S.callWaitTimer) { clearTimeout(S.callWaitTimer); S.callWaitTimer = null; }
      S.call = {
        call: payload.call,
        role: 'caller',
        phase: 'ringing',
        kind: payload.call.kind || 'audio',
      };
      showCall();
      /* The caller joins immediately, so in a group call the other early joiners can already
         be dialled before anybody picks up the ringing phone. */
      beginCaller();
    });
    socket.on('call:incoming', (payload) => {
      if (S.call) {
        socket.emit('call:decline', { callId: payload.call.id });
        return;
      }
      S.call = {
        call: payload.call,
        role: 'callee',
        phase: 'incoming',
        kind: payload.call.kind || 'audio',
      };
      showCall();
      sfx('call');
      startRingtone();
      notifyIncomingCall(payload.call);
      applyPendingCallAction(payload.call);
    });
    /* A group call already in progress, or one that started while this phone was asleep. */
    socket.on('call:roster', (payload) => {
      if (!S.call || !payload.call || payload.call.id !== S.call.call.id) return;
      S.call.call = payload.call;
      if (S.call.phase === 'active' || S.call.phase === 'connecting') syncMesh();
      renderCall();
      updatePip();
    });
    socket.on('call:accepted', (payload) => {
      if (!S.call) return;
      if (payload && payload.call) S.call.call = payload.call;
      /* The server tells the whole roster. Somebody else accepting must not take away an
         incoming screen that this phone has not answered yet. */
      const meJoined = payload && payload.joinedUserId === S.me.id;
      if (S.call.phase === 'incoming' && !meJoined) {
        renderCall();
        return;
      }
      S.call.phase = 'connecting';
      stopRingtone();
      closeCallNote();
      renderCall();
      beginCaller();
    });
    socket.on('call:resumed', (payload) => {
      if (!payload || !payload.call || S.call) return;
      if (S.callWaitTimer) { clearTimeout(S.callWaitTimer); S.callWaitTimer = null; }
      S.call = {
        call: payload.call,
        role: payload.call.caller.id === S.me.id ? 'caller' : 'callee',
        phase: 'connecting',
        kind: payload.call.kind || 'audio',
        startedAt: payload.call.startedAt || Date.now(),
      };
      showCall();
      beginCaller();
    });
    socket.on('call:ended', (payload) => {
      if (!S.call || !payload.call || payload.call.id !== S.call.call.id) return;
      const reason = payload.reason;
      cleanupCall(false);
      toast(reason === 'declined' ? 'Call declined' : reason === 'missed' ? 'Missed call' : reason === 'disconnected' ? 'Call disconnected' : 'Call ended');
    });
    socket.on('rtc:signal', (payload) => handleSignal(payload));
  }

  /* ------------------------------------------------------------------ */
  /* chats                                                               */
  /* ------------------------------------------------------------------ */
  async function loadChats() {
    try {
      const data = await api('/api/chats');
      S.chats = new Map(data.chats.map((c) => [c.id, c]));
      renderChatList(true);
      if (S.activeId && S.chats.has(S.activeId)) {
        renderChatHeader();
        renderPinned();
      }
      scheduleIdle(saveCache, 4000);
    } catch (err) {
      if (err.message !== 'Unauthorized') toast(err.message);
    }
  }

  function preview(c) {
    const m = c.lastMessage;
    /* The preview is user content, so the DOM translator deliberately skips it. Its app-made
       parts still need the chosen language: an empty chat must not say "No messages yet" in a
       Russian list, and a photo preview must not say "Photo". The sender's own words are never
       passed through the dictionary. */
    if (!m) return c.type === 'channel' ? tr('Channel') : tr('No messages yet');
    if (m.type === 'system') return tr(m.text || '');
    const prefix = c.type !== 'dm' && m.sender && m.sender.id !== S.me.id
      ? senderName(m) + ': '
      : (m.sender && m.sender.id === S.me.id && c.type !== 'dm' ? tr('You:') + ' ' : '');
    return prefix + notificationSummary(m);
  }

  /* ------------------------------------------------------------------ */
  /* chat list — reconciled, not rebuilt                                 */
  /* ------------------------------------------------------------------ */
  /* The old version did `innerHTML = ''` on every incoming message, which destroyed and
     re-created every row ~40 times a minute in a busy family group. That is what made the
     list flicker, dropped the "tap registered" feel and lost the scroll position. Now a row
     is built once, patched in place afterwards, and moved with insertBefore instead of being
     re-created. */

  function chatSubtitle(chat) {
    if (!chat) return '';
    if (chat.type === 'dm') {
      if (chat.isSelf) return tr('your cloud');
      if (!chat.other) return '';
      /* A secret chat says so instead of showing a status that the other side may have
         hidden under privacy settings anyway. */
      if (chat.isSecret && chat.ttlSeconds) return tr('🔒 secret · ' + fmtTtl(chat.ttlSeconds));
      return chat.other.online ? tr('online') : timeAgo(chat.other.lastSeen);
    }
    if (chat.type === 'channel') return tr(chat.members.length + ' subscribers');
    return tr(chat.members.length + ' members');
  }

  /* Sort key: pinned-by-archive rows are handled separately, everything else by activity. */
  function chatStamp(c) {
    return c.lastMessage ? c.lastMessage.createdAt : c.createdAt;
  }

  /* Filled by buildChatItem so patchChatItem can update text without re-creating nodes. */
  function chatItemParts(item) {
    if (item._parts) return item._parts;
    const parts = {
      av: item.querySelector('.avatar'),
      title: item.querySelector('.ci-title'),
      time: item.querySelector('.ci-time'),
      prev: item.querySelector('.ci-preview'),
      previewText: item.querySelector('.ci-text'),
      icon: item.querySelector('.ci-icon'),
      dot: item.querySelector('.online-dot'),
      badge: item.querySelector('.badge'),
      ticks: item.querySelector('.ci-ticks'),
      pin: item.querySelector('.ci-pin'),
      archiveBtn: item.querySelector('.ci-archive'),
      swiped: false,
    };
    item._parts = parts;
    return parts;
  }

  /* One row. Pure: no state writes, no network. `opts.archive` switches it into the compact
     archive-row shape (no preview, count instead of time). */
  function buildChatItem(c, opts) {
    opts = opts || {};
    const item = document.createElement('button');
    item.type = 'button';
    item.dataset.chat = String(c.id);
    item.className = 'chat-item' + (opts.archive ? ' archive-row' : '');

    /* The avatar sits in a wrapper so the online dot can be drawn on its corner without
       being clipped by the circle's overflow. */
    const avWrap = document.createElement('div');
    avWrap.className = 'ci-av';
    const av = document.createElement('div');
    av.className = 'avatar';
    avWrap.appendChild(av);
    const avDot = document.createElement('span');
    avDot.className = 'online-dot';
    avDot.hidden = true;
    avWrap.appendChild(avDot);
    item.appendChild(avWrap);

    const body = document.createElement('div');
    body.className = 'ci-body';
    const top = document.createElement('div');
    top.className = 'ci-top';
    const title = document.createElement('div');
    title.className = 'ci-title';
    top.appendChild(title);
    const time = document.createElement('div');
    time.className = 'ci-time';
    /* Read receipt for *my* last message, the way Telegram shows it beside the timestamp. The
       span was already looked up by chatItemParts but nothing ever created it, so a direct chat
       never told you whether the other person had read what you sent until you opened it. */
    const ticks = document.createElement('span');
    ticks.className = 'ci-ticks';
    ticks.hidden = true;
    top.appendChild(ticks);
    top.appendChild(time);
    body.appendChild(top);

    const prev = document.createElement('div');
    prev.className = 'ci-preview';
    const icSlot = document.createElement('span');
    icSlot.className = 'ci-icon';
    prev.appendChild(icSlot);
    const text = document.createElement('span');
    text.className = 'ci-text';
    prev.appendChild(text);
    const badge = document.createElement('span');
    badge.className = 'badge';
    prev.appendChild(badge);
    body.appendChild(prev);
    item.appendChild(body);

    /* Archive toggle, only on a chat that is not archived already: a tap target that does not
       open the chat. Rows inside the archive get the swipe-instead-of-button shape. */
    if (!opts.archive && !c.archived) {
      const arch = document.createElement('button');
      arch.type = 'button';
      arch.className = 'ci-archive';
      arch.title = 'Archive';
      arch.setAttribute('aria-label', 'Archive chat');
      arch.innerHTML = icon('archive');
      arch.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setArchived(c.id, true);
      });
      item.appendChild(arch);
    }

    item.addEventListener('click', () => {
      if (opts.archive) { S.archiveOpen = !S.archiveOpen; renderChatList(true); return; }
      openChat(c.id);
    });
    if (!opts.archive) attachSwipeToArchive(item, c, !!c.archived);
    return item;
  }

  /* `Saved Messages` is the app's own title for the self chat, not a name the user chose,
     so it follows the interface language. Every other title may be a person or a group and
     is painted verbatim. */
  function displayChatTitle(chat) {
    if (!chat) return '';
    if (chat.isSelf) return window.NestI18n ? NestI18n.translateText('Saved Messages') : 'Saved Messages';
    return chat.title || '';
  }

  function patchChatItem(item, c, opts) {
    opts = opts || {};
    const p = chatItemParts(item);
    item.dataset.chat = String(c.id);
    item.classList.toggle('active', !opts.archive && c.id === S.activeId);
    item.classList.toggle('archived', !!c.archived);

    paintAvatar(p.av, {
      displayName: c.isSelf ? 'Saved' : c.title,
      color: c.color,
      avatarUrl: c.avatarUrl,
    });

    /* Badge only on a 1:1, and only when it actually changed: patchChatItem runs on every
       socket event and rebuilding the span each time would thrash the row. The title text and
       the badge are compared together because paintName writes both. */
    const peerStatus = c.type === 'dm' && c.other ? c.other.status : null;
    const wantStatus = peerStatus ? peerStatus.emoji : '';
    if ((p.title.dataset.status || '') !== wantStatus || (p.title.dataset.title || '') !== (c.title || '')) {
      p.title.dataset.status = wantStatus;
      p.title.dataset.title = c.title || '';
      paintName(p.title, displayChatTitle(c), peerStatus);
    }

    if (opts.archive) {
      const n = S.archivedChats.length;
      p.time.textContent = String(n);
      p.time.classList.add('count');
      p.prev.hidden = true;
      return;
    }
    p.time.classList.remove('count');

    if (p.time.textContent !== fmtListTime(chatStamp(c))) p.time.textContent = fmtListTime(chatStamp(c));

    /* Read state of my own last message. Only a direct chat has a single recipient to report, and
       only when the last message is mine: a pending upload or the other person's message carries
       no receipt. Saved Messages has no recipient at all, so it gets no tick. */
    if (p.ticks) {
      const lm = c.lastMessage;
      const mine = lm && lm.sender && lm.sender.id === S.me.id && !lm.pending;
      const state = mine && c.type === 'dm' && !c.isSelf ? tickState(lm, c) : '';
      p.ticks.hidden = !mine;
      if (mine) {
        const want = state === 'sent' ? 'check' : 'check-check';
        if (p.ticks.dataset.tick !== want) {
          p.ticks.dataset.tick = want;
          p.ticks.innerHTML = icon(want);
        }
        p.ticks.classList.toggle('read', state === 'read');
      }
    }

    /* Online dot only for a 1:1 with a live peer. */
    const online = c.type === 'dm' && c.other && c.other.online;
    if (p.dot) p.dot.hidden = !online;

    const icName = c.lastMessage ? summaryIcon(c.lastMessage) : '';
    const icNow = p.icon.dataset.ic || '';
    if (icName !== icNow) {
      p.icon.dataset.ic = icName;
      p.icon.innerHTML = icName ? icon(icName) : '';
    }
    const prevText = preview(c);
    if (p.previewText.textContent !== prevText) p.previewText.textContent = prevText;

    const unread = c.unread > 0 && c.id !== S.activeId;
    p.badge.hidden = !unread;
    if (unread) {
      const label = String(c.unread > 99 ? '99+' : c.unread);
      if (p.badge.textContent !== label) p.badge.textContent = label;
    }
    item.classList.toggle('unread', unread);
    item.classList.toggle('muted-chat', !!c.muted);
  }

  /* rAF coalescing: 20 events in one frame produce one pass. */
  function scheduleChatList(force) {
    if (force) S.chatListDirty = 'force';
    else if (!S.chatListDirty) S.chatListDirty = 'soft';
    if (S.chatListRaf) return;
    S.chatListRaf = requestAnimationFrame(() => {
      S.chatListRaf = 0;
      const mode = S.chatListDirty;
      S.chatListDirty = null;
      renderChatList(mode === 'force');
    });
  }

  function sortChats(list) {
    return list.sort((a, b) => chatStamp(b) - chatStamp(a));
  }

  /* Which section a chat belongs to: 'archive', 'personal', 'groups', 'channels'. */
  function folderOf(c) {
    if (c.archived) return 'archive';
    if (c.type === 'channel') return 'channels';
    if (c.type === 'group') return 'groups';
    return 'personal';
  }

  function matchesFilter(c) {
    const q = S.search.trim().toLowerCase();
    if (q) {
      const inTitle = (c.title || '').toLowerCase().includes(q);
      const inUser = c.other && c.other.username.toLowerCase().includes(q);
      if (!inTitle && !inUser) return false;
    }
    if (q) return true; /* search spans every folder */
    if (S.folder === 'all') return true;
    if (S.folder.indexOf('custom:') === 0) {
      const id = Number(S.folder.slice(7));
      const folder = S.folders.find((f) => f.id === id);
      if (!folder) return true;
      return !c.archived && folderMatches(folder, c);
    }
    return folderOf(c) === S.folder;
  }

  /* `force` = structure changed (rows added/removed/reordered, search or folder changed).
     Otherwise patch in place and only touch the DOM where a value differs. */
  function renderChatList(force) {
    const list = $('chatList');
    const scroll = list.scrollTop;

    const all = Array.from(S.chats.values());
    S.archivedChats = all.filter((c) => c.archived);
    const archivedCount = S.archivedChats.reduce(
      (n, c) => n + (c.id === S.activeId ? 0 : c.unread || 0), 0
    );

    const visible = sortChats(all.filter((c) => !c.archived && matchesFilter(c)));
    const wantIds = visible.map((c) => String(c.id));

    /* Only direct rows count. The archive row and the archived children live in the same
       container but must not influence the order comparison. */
    const haveIds = Array.from(list.children)
      .filter((el) => el.classList && el.classList.contains('chat-item') && !el.classList.contains('archive-row'))
      .map((el) => el.dataset.chat);

    const structural = force || wantIds.length !== haveIds.length ||
      wantIds.some((id, i) => id !== haveIds[i]);

    /* The archive block always sits above the list. It is detached for the reorder pass and
       put back afterwards, because otherwise `insertBefore(chat, firstChild)` would move
       chats above it. */
    const archiveRow = list.querySelector('.archive-row');
    const archiveBox = list.querySelector('.archive-children');
    if (structural) {
      if (archiveRow) archiveRow.remove();
      if (archiveBox) archiveBox.remove();
    }

    if (structural) {
      const byId = new Map();
      for (const el of Array.from(list.children)) {
        if (el.classList && el.classList.contains('chat-item') && !el.classList.contains('archive-row')) {
          byId.set(el.dataset.chat, el);
        }
      }
      for (const [id, el] of byId) {
        if (!wantIds.includes(id)) el.remove();
      }
      /* Insert / move in one pass. Existing nodes are reused, so an in-flight swipe and the
         CSS animation survive a reorder instead of restarting. */
      let ref = list.firstChild;
      for (const c of visible) {
        const id = String(c.id);
        let el = byId.get(id);
        if (!el) el = buildChatItem(c);
        if (el === ref) { ref = ref.nextSibling; continue; }
        list.insertBefore(el, ref);
      }
    }

    /* Archive: one compact row above the list, collapsed by default. */
    if (S.archivedChats.length) {
      const row = archiveRow || buildChatItem(S.archivedChats[0], { archive: true });
      /* The archive row must not share a chat id with any real row: it is a container, and a
         duplicate id would make the lookup below patch the wrong node. */
      delete row.dataset.chat;
      row.classList.toggle('open', !!S.archiveOpen);
      let dot = row.querySelector('.archive-badge');
      if (archivedCount && !dot) {
        dot = document.createElement('span');
        dot.className = 'badge archive-badge';
        row.appendChild(dot);
      }
      if (dot) {
        if (archivedCount) dot.textContent = String(archivedCount > 99 ? '99+' : archivedCount);
        else dot.remove();
      }
      if (list.firstChild !== row) list.insertBefore(row, list.firstChild);
      renderArchiveChildren(list);
    } else {
      S.archiveOpen = false;
      const box = list.querySelector('.archive-children');
      if (box) box.remove();
    }

    for (const c of visible) {
      const el = list.querySelector(':scope > .chat-item[data-chat="' + c.id + '"]');
      if (el) patchChatItem(el, c);
    }

    if (!visible.length && !S.archivedChats.length) {
      let empty = list.querySelector('.empty');
      if (!empty) {
        empty = document.createElement('div');
        empty.className = 'empty';
        empty.style.padding = '24px 12px';
        list.appendChild(empty);
      }
      empty.textContent = S.search.trim() ? 'No chats found'
        : S.folder === 'all' ? 'No chats yet — tap + to start'
          : 'Nothing in this folder';
    } else {
      const empty = list.querySelector('.empty');
      if (empty) empty.remove();
    }

    list.scrollTop = scroll;
    const total = all.reduce((n, c) => n + (c.id === S.activeId ? 0 : c.unread || 0), 0);
    document.title = (total ? '(' + (total > 99 ? '99+' : total) + ') ' : '') + 'Nest';
    syncBadge(total);
    updateFolderTabs();
  }

  /* One unread number, three homes: the page title, the OS badge (dock/taskbar/PWA), and —
     on Android — the launcher icon. A platform that lacks a badge simply ignores the call. */
  function syncBadge(total) {
    if (S.badgeLast === total) return;
    S.badgeLast = total;
    try {
      if (total && navigator.setAppBadge) navigator.setAppBadge(total).catch(() => {});
      else if (!total && navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {});
    } catch (e) { /* unsupported */ }
    if (window.nestDesktop && typeof window.nestDesktop.badge === 'function') {
      try { window.nestDesktop.badge(total); } catch (e) { /* shell gone */ }
    }
  }

  /* Expanded archive: the archived chats are appended under the archive row, inside a
     container so collapsing them is one class toggle rather than a rebuild. */
  function renderArchiveChildren(list) {
    let box = list.querySelector('.archive-children');
    if (!S.archiveOpen) {
      if (box) box.remove();
      return;
    }
    if (!box) {
      box = document.createElement('div');
      box.className = 'archive-children';
      const row = list.querySelector('.archive-row');
      if (row && row.nextSibling) list.insertBefore(box, row.nextSibling);
      else list.appendChild(box);
    }
    const ids = S.archivedChats.map((c) => String(c.id));
    for (const el of Array.from(box.querySelectorAll('.chat-item'))) {
      if (!ids.includes(el.dataset.chat)) el.remove();
    }
    for (const c of sortChats(S.archivedChats.slice())) {
      let el = box.querySelector('.chat-item[data-chat="' + c.id + '"]');
      if (!el) {
        el = buildChatItem(c);
        el.classList.add('in-archive');
      }
      box.appendChild(el);
      patchChatItem(el, c);
    }
  }

  async function setArchived(chatId, archived) {
    const chat = S.chats.get(chatId);
    if (!chat) return;
    const before = chat.archived;
    chat.archived = archived; /* optimistic: the row moves immediately */
    renderChatList(true);
    toast(archived ? 'Archived' : 'Moved to chats');
    try {
      const res = await api('/api/chats/' + chatId + '/archive', {
        method: 'POST',
        body: JSON.stringify({ archived }),
      });
      if (res.chat) S.chats.set(chatId, res.chat);
      renderChatList(true);
    } catch (err) {
      chat.archived = before;
      renderChatList(true);
      toast(err.message);
    }
  }

  /* Swipe left to archive, right to unarchive. Runs alongside the vertical scroll: the
     horizontal axis only wins after 12 px of intent, so normal scrolling is untouched. */
  function attachSwipeToArchive(item, chat, unarchive) {
    if (item._swipeAttached) return;
    item._swipeAttached = true;
    let startX = 0;
    let startY = 0;
    let dragging = false;
    let decided = false;
    item.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') return;
      startX = e.clientX; startY = e.clientY; dragging = true; decided = false;
    });
    item.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!decided) {
        if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
        decided = true;
        if (Math.abs(dy) > Math.abs(dx)) { dragging = false; return; }
      }
      if (!unarchive && dx < 0) {
        item.style.transform = 'translateX(' + Math.max(dx, -84) + 'px)';
        item.classList.add('swiping');
      } else if (unarchive && dx > 0) {
        item.style.transform = 'translateX(' + Math.min(dx, 84) + 'px)';
        item.classList.add('swiping');
      }
    });
    const end = (e) => {
      if (!dragging) return;
      dragging = false;
      const dx = (e && e.clientX ? e.clientX : startX) - startX;
      item.style.transform = '';
      item.classList.remove('swiping');
      if (!unarchive && dx < -60) { setArchived(chat.id, true); return; }
      if (unarchive && dx > 60) { setArchived(chat.id, false); return; }
    };
    item.addEventListener('pointerup', end);
    item.addEventListener('pointercancel', () => {
      dragging = false;
      item.style.transform = '';
      item.classList.remove('swiping');
    });
  }

  /* Folder tabs above the list. Derived from chat type, so no schema and no settings. */
  function updateFolderTabs() {
    const wrap = $('folderTabs');
    if (!wrap) return;
    const all = Array.from(S.chats.values()).filter((c) => !c.archived);
    const counts = {
      all: all.length,
      personal: all.filter((c) => c.type === 'dm').length,
      groups: all.filter((c) => c.type === 'group').length,
      channels: all.filter((c) => c.type === 'channel').length,
    };
    const builtinLabels = { all: 'All', personal: 'Personal', groups: 'Groups', channels: 'Channels' };
    wrap.querySelectorAll('button:not([data-custom])').forEach((b) => {
      b.classList.toggle('active', b.dataset.folder === S.folder);
      const n = counts[b.dataset.folder] || 0;
      const base = builtinLabels[b.dataset.folder] || b.dataset.folder || '';
      const text = tr(base) + (b.dataset.folder !== 'all' && n ? ' ' + n : '');
      if (b.textContent !== text) b.textContent = text;
    });
    /* Custom folders are appended after the builtin tabs, once each. They are rebuilt only
       when the folder list itself changes so a re-render does not reshuffle the tab bar under
       the user's finger. */
    wrap.querySelectorAll('button[data-custom]').forEach((b) => b.remove());
    for (const f of S.folders) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.folder = 'custom:' + f.id;
      b.dataset.custom = '1';
      const n = all.filter((c) => folderMatches(f, c)).length;
      const label = document.createElement('span');
      label.setAttribute('data-no-i18n', '');
      label.textContent = (f.icon ? f.icon + ' ' : '') + f.title;
      b.appendChild(label);
      if (n) b.appendChild(document.createTextNode(' ' + n));
      b.classList.toggle('active', S.folder === b.dataset.folder);
      wrap.appendChild(b);
    }
  }

  /* A folder's rule set, evaluated locally against the chat list the client already has. The
     server never has to know which chat is in which folder, and adding a filter is a client
     change rather than a schema one. */
  function folderMatches(folder, c) {
    const f = (folder && folder.filter) || {};
    if (Array.isArray(f.chatIds) && f.chatIds.length) return f.chatIds.includes(c.id);
    if (Array.isArray(f.excludeIds) && f.excludeIds.includes(c.id)) return false;
    if (Array.isArray(f.types) && f.types.length && !f.types.includes(c.type)) return false;
    if (f.unread && !(c.unread > 0)) return false;
    if (f.muted && !c.muted) return false;
    if (f.excludeMuted && c.muted) return false;
    return true;
  }

  async function loadFolders() {
    try {
      const data = await api('/api/folders');
      S.folders = data.folders || [];
    } catch (err) {
      S.folders = [];
    }
    updateFolderTabs();
  }

  function openFolderEditor(folder) {
    const card = document.createElement('div');
    card.innerHTML = '<h2>' + (folder ? 'Edit folder' : 'New folder') + '</h2>';
    const titleRow = document.createElement('label');
    titleRow.className = 'field';
    titleRow.innerHTML = '<span>Name</span>';
    const title = document.createElement('input');
    title.maxLength = 32;
    title.value = folder ? folder.title : '';
    title.placeholder = 'Family';
    titleRow.appendChild(title);
    card.appendChild(titleRow);

    const iconRow = document.createElement('label');
    iconRow.className = 'field';
    iconRow.innerHTML = '<span>Icon (one emoji)</span>';
    const icon = document.createElement('input');
    icon.maxLength = 8;
    icon.value = folder && folder.icon ? folder.icon : '';
    icon.placeholder = '🏠';
    iconRow.appendChild(icon);
    card.appendChild(iconRow);

    const checks = document.createElement('div');
    checks.className = 'folder-checks';
    const state = Object.assign({ types: [], unread: false, muted: false, excludeMuted: false }, folder ? folder.filter : {});
    const typeDefs = [['dm', 'Direct chats'], ['group', 'Groups'], ['channel', 'Channels']];
    for (const [kind, label] of typeDefs) {
      const lab = document.createElement('label');
      lab.className = 'check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = state.types.includes(kind);
      cb.addEventListener('change', () => {
        state.types = typeDefs.map(([k]) => k).filter((k) => (k === kind ? cb.checked : state.types.includes(k)));
      });
      lab.appendChild(cb);
      lab.appendChild(document.createTextNode(' ' + label));
      checks.appendChild(lab);
    }
    const unreadLab = document.createElement('label');
    unreadLab.className = 'check';
    const unreadCb = document.createElement('input');
    unreadCb.type = 'checkbox';
    unreadCb.checked = !!state.unread;
    unreadCb.addEventListener('change', () => { state.unread = unreadCb.checked; });
    unreadLab.appendChild(unreadCb);
    unreadLab.appendChild(document.createTextNode(' Only unread'));
    checks.appendChild(unreadLab);

    const mutedLab = document.createElement('label');
    mutedLab.className = 'check';
    const mutedCb = document.createElement('input');
    mutedCb.type = 'checkbox';
    mutedCb.checked = !!state.muted;
    mutedCb.addEventListener('change', () => { state.muted = mutedCb.checked; });
    mutedLab.appendChild(mutedCb);
    mutedLab.appendChild(document.createTextNode(' Only muted'));
    checks.appendChild(mutedLab);

    const muteLab = document.createElement('label');
    muteLab.className = 'check';
    const muteCb = document.createElement('input');
    muteCb.type = 'checkbox';
    muteCb.checked = !!state.excludeMuted;
    muteCb.addEventListener('change', () => { state.excludeMuted = muteCb.checked; });
    muteLab.appendChild(muteCb);
    muteLab.appendChild(document.createTextNode(' Exclude muted'));
    checks.appendChild(muteLab);
    card.appendChild(checks);

    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button(folder ? 'Save' : 'Create', 'primary', async () => {
      const payload = { title: title.value.trim(), icon: icon.value.trim(), filter: state };
      if (!payload.title) return toast('Give the folder a name');
      try {
        if (folder) await api('/api/folders/' + folder.id, { method: 'PATCH', body: JSON.stringify(payload) });
        else await api('/api/folders', { method: 'POST', body: JSON.stringify(payload) });
        await loadFolders();
        closeModal();
        toast('Folder saved');
      } catch (err) { toast(err.message); }
    }));
    if (folder) {
      actions.appendChild(button('Share', '', () => shareFolder(folder)));
      actions.appendChild(button('Delete', 'danger', async () => {
        if (!confirm(tr('Delete this folder?'))) return;
        try {
          await api('/api/folders/' + folder.id, { method: 'DELETE' });
          if (S.folder === 'custom:' + folder.id) S.folder = 'all';
          await loadFolders();
          renderChatList(true);
          closeModal();
        } catch (err) { toast(err.message); }
      }));
    }
    actions.appendChild(button('Cancel', '', closeModal));
    card.appendChild(actions);
    openModal(card);
    setTimeout(() => title.focus(), 40);
  }

  /* A folder is a saved filter, so sharing one shares a rule set, not the chats themselves.
     The recipient gets the same title, icon and rules and decides what to do with them. */
  async function shareFolder(folder) {
    let code = folder.shareCode || '';
    let url = code ? '/folder/' + code : '';
    if (!code) {
      try {
        const res = await api('/api/folders/' + folder.id + '/share', { method: 'POST' });
        code = res.code;
        url = res.url;
        folder.shareCode = code;
      } catch (err) { return toast(err.message); }
    }
    const link = serverOrigin() + url;
    const card = document.createElement('div');
    card.innerHTML = '<h2>Share folder</h2><p class="muted">Anyone with this link can copy the folder. ' +
      'Chats are not included — the link carries the filter, not the conversations.</p>';
    const field = document.createElement('label');
    field.className = 'field';
    field.innerHTML = '<span>Link</span>';
    const input = document.createElement('input');
    input.readOnly = true;
    input.value = link;
    field.appendChild(input);
    card.appendChild(field);
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Copy', 'primary', async () => {
      input.select();
      try {
        if (navigator.clipboard) await navigator.clipboard.writeText(link);
        else document.execCommand('copy');
        toast('Link copied');
      } catch (err) { toast('Copy failed — select the text'); }
    }));
    actions.appendChild(button('Share…', '', async () => {
      if (navigator.share) {
        try { await navigator.share({ title: tr('Nest folder: ' + folder.title), url: link }); } catch (err) { /* cancelled */ }
      } else toast(link);
    }));
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
    setTimeout(() => input.select(), 60);
  }

  /* The page behind a folder link. It previews before copying, because "add this folder"
     silently rewriting the user's sidebar would be surprising. */
  async function openSharedFolder(code) {
    let data;
    try {
      data = await api('/api/folders/shared/' + encodeURIComponent(code));
    } catch (err) {
      return toast(err && err.status === 404 ? 'That folder link is dead' : 'Could not load the folder');
    }
    const card = document.createElement('div');
    const title = document.createElement('h2');
    title.setAttribute('data-no-i18n', '');
    title.textContent = (data.folder.icon ? data.folder.icon + ' ' : '') + data.folder.title;
    card.appendChild(title);
    const owner = document.createElement('p');
    owner.className = 'muted';
    owner.textContent = data.owner ? tr('Shared by ' + data.owner.displayName) : tr('Shared folder');
    card.appendChild(owner);
    const rules = document.createElement('div');
    rules.className = 'folder-summary';
    const parts = [];
    if (data.folder.filter && data.folder.filter.types && data.folder.filter.types.length) {
      parts.push(tr('Types: ' + data.folder.filter.types.join(', ')));
    }
    if (data.folder.filter && data.folder.filter.unread) parts.push(tr('Only unread'));
    if (data.folder.filter && data.folder.filter.muted) parts.push(tr('Only muted'));
    if (data.folder.filter && data.folder.filter.excludeMuted) parts.push(tr('Excluding muted'));
    rules.textContent = parts.length ? parts.join(' · ') : tr('All chats');
    card.appendChild(rules);
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Add folder', 'primary', async () => {
      try {
        const res = await api('/api/folders/shared/' + encodeURIComponent(code) + '/copy', { method: 'POST' });
        await loadFolders();
        renderChatList(true);
        closeModal();
        toast('Folder added');
        if (res && res.folder) setFolder('custom:' + res.folder.id);
      } catch (err) { toast(err.message); }
    }));
    actions.appendChild(button('Later', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  function setFolder(folder) {    S.folder = folder;
    S.search = '';
    const search = $('searchInput');
    if (search) search.value = '';
    renderChatList(true);
  }


  function renderChatHeader() {
    const chat = S.chats.get(S.activeId);
    if (!chat) return;
    paintAvatar($('chatAvatar'), chat);
    /* The peer's status badge belongs next to their name in a 1:1, not in the member list. */
    const peerStatus = chat.type === 'dm' && chat.other ? chat.other.status : null;
    paintName($('chatTitle'), displayChatTitle(chat), peerStatus);
    $('chatSub').textContent = chatSubtitle(chat);
    applyChatWallpaper(chat);
    /* Group calls were built on the server and then hidden here: `!== 'dm'` meant the button
       was display:none in every group, so no user could start one. */
    const callable = chat.type === 'dm' || chat.type === 'group';
    $('callBtn').hidden = !callable;
    $('videoCallBtn').hidden = !callable;
    updateComposerState();
  }

  /* A chat's own wallpaper wins over the global one, and reverts when it is cleared. It is
     scoped to this chat, so the list and other chats keep the personal background. */
  function applyChatWallpaper(chat) {
    const root = document.documentElement;
    const wall = chat && chat.wallpaper;
    if (!wall) {
      const global = currentWallpaper();
      root.style.setProperty('--wall-image', global.css);
      root.style.setProperty('--wall-dim', String(global.dim));
      return;
    }
    if (wall.id) {
      const preset = WALLPAPERS.find((w) => w.id === wall.id);
      if (preset) {
        root.style.setProperty('--wall-image', preset.css);
        root.style.setProperty('--wall-dim', String(preset.dim));
        return;
      }
    }
    root.style.setProperty('--wall-image', wall.css);
    root.style.setProperty('--wall-dim', String(wall.dim || 0));
  }

  function updateComposerState() {
    const chat = S.chats.get(S.activeId);
    const readOnly = !!chat && chat.type === 'channel' && chat.role !== 'owner' && chat.role !== 'admin';
    $('composer').hidden = readOnly;
    if (readOnly) {
      $('typing').hidden = true;
      $('replyBar').hidden = true;
    }
    /* Slow mode locks the composer for ordinary members, and the lock says how long is left
       instead of silently swallowing the send. Admins and the owner are exempt, matching the
       server. */
    const lock = chat && chat.slowMode && !(chat.role === 'owner' || chat.role === 'admin')
      ? slowModeRemaining(chat) : 0;
    const input = $('input');
    const send = $('sendBtn');
    if (lock > 0) {
      input.setAttribute('disabled', 'disabled');
      input.dataset.slow = '1';
      input.placeholder = 'Slow mode: ' + Math.ceil(lock / 1000) + ' s';
      if (send) send.setAttribute('disabled', 'disabled');
      startSlowWatch();
    } else {
      input.removeAttribute('disabled');
      if (input.dataset.slow) {
        delete input.dataset.slow;
        input.placeholder = 'Message';
      }
      if (send) send.removeAttribute('disabled');
    }
  }

  /* The timestamp of this member's own last message in the open chat, remembered locally so
     the composer can lock itself without asking the server on every render. */
  function slowModeRemaining(chat) {
    if (!chat || !chat.slowMode) return 0;
    const arr = S.messages.get(S.activeId) || [];
    for (let i = arr.length - 1; i >= 0; i -= 1) {
      const m = arr[i];
      if (m.sender && m.sender.id === S.me.id && !m.pending) {
        return Math.max(0, m.createdAt + chat.slowMode * 1000 - Date.now());
      }
    }
    return 0;
  }

  let slowTimer = 0;
  function startSlowWatch() {
    if (slowTimer) return;
    slowTimer = setInterval(() => {
      const chat = S.chats.get(S.activeId);
      if (!chat || !chat.slowMode) { clearInterval(slowTimer); slowTimer = 0; return; }
      if (slowModeRemaining(chat) <= 0) {
        clearInterval(slowTimer);
        slowTimer = 0;
        updateComposerState();
      } else {
        const input = $('input');
        if (input.hasAttribute('disabled')) {
          input.dataset.slow = '1';
          input.placeholder = 'Slow mode: ' + Math.ceil(slowModeRemaining(chat) / 1000) + ' s';
        }
      }
    }, 1000);
  }

  function renderPinned() {
    const bar = $('pinnedBar');
    if (!S.pinned.length) { bar.hidden = true; bar.innerHTML = ''; return; }
    const latest = S.pinned[0];
    bar.hidden = false;
    bar.innerHTML = '';
    bar.appendChild(iconEl('pin'));
    const span = document.createElement('span');
    span.setAttribute('data-no-i18n', '');
    span.textContent = summary(latest);
    bar.appendChild(span);
    bar.onclick = openPinnedModal;
  }

  /* Skeleton rows drawn while the history is on the wire. Without them the panel is simply
     blank, which reads as "the app is broken" on a slow link rather than "it is loading". */
  function showMessageSkeleton() {
    const inner = $('messagesInner');
    inner.innerHTML = '';
    for (let i = 0; i < 6; i += 1) {
      const row = document.createElement('div');
      row.className = 'msg skeleton ' + (i % 2 ? 'out' : 'in');
      row.innerHTML = '<div class="bubble"><span class="sk-line"></span><span class="sk-line short"></span></div>';
      inner.appendChild(row);
    }
  }

  /* A message that never reached the server exists only on this phone. Reloading history
     replaces the array, which used to silently drop it — the bubble vanished on reconnect and
     the text was gone for good. Anything still unsent is folded back in at the bottom. */
  function mergeUnsent(chatId, serverList) {
    const local = S.messages.get(chatId) || [];
    const unsent = local.filter((m) => m.pending || m.failed);
    if (!unsent.length) return serverList;
    const seen = new Set(serverList.map((m) => m.clientId).filter(Boolean));
    const keep = unsent.filter((m) => !m.clientId || !seen.has(m.clientId));
    return keep.length ? serverList.concat(keep) : serverList;
  }

  async function openChat(id) {
    /* Leaving a chat must not carry its half-written text into the next one: the old chat's
       draft is already saved server-side by the debounce, so the field starts empty and the
       new chat's draft is fetched below. */
    flushDraft();
    S.activeId = id;
    S.reply = null;
    S.replyQuote = null;
    S.editing = null;
    S.loadingOlder = false;
    clearComposerContext();
    $('input').value = '';
    autosize();
    document.body.classList.add('chat-open');
    $('empty').hidden = true;
    $('chat').hidden = false;
    $('typing').hidden = true;
    $('messages').scrollTop = 0;
    renderChatHeader();
    renderPinned();

    /* Cached history first: switching chats between sessions is instant, and the network
       refresh below only has to reconcile what changed. */
    const cached = S.messages.get(id);
    if (cached && cached.length) {
      renderMessages();
      scrollBottom(false);
    } else {
      showMessageSkeleton();
      /* localStorage only keeps the last 40 messages of the last few chats. IndexedDB has
         more, and it is what makes a chat readable on a cold, offline start. The network
         response below wins if it arrives first. */
      if (window.NestDB) {
        window.NestDB.messagesFor(id, 80).then((rows) => {
          if (S.activeId !== id) return;
          if ((S.messages.get(id) || []).length) return;
          if (!rows || !rows.length) return;
          S.messages.set(id, rows);
          renderMessages();
          scrollBottom(false);
        }).catch(() => {});
      }
    }

    try {
      /* Header and history are independent requests, so they travel together. One after the
         other they cost two round trips on a mobile link, which is most of the visible wait
         before the first message appears. */
      const [data, hist] = await Promise.all([
        api('/api/chats/' + id),
        api('/api/chats/' + id + '/messages?limit=50'),
      ]);
      if (S.activeId !== id) return;
      S.chats.set(id, data.chat);
      S.pinned = data.pins || [];
      renderChatHeader();
      renderPinned();
      S.messages.set(id, mergeUnsent(id, hist.messages));
      S.hasMore.set(id, !!hist.hasMore);
      renderMessages();
      scrollBottom(false);
      const chat = S.chats.get(id);
      if (chat) chat.unread = 0;
      markRead();
      applyDraft(id);
      scheduleChatList();
      scheduleCacheSave();
    } catch (err) {
      /* The skeleton must not stay forever: an offline chat opens to an empty pane with the
         error toast, which is honest, instead of pulsing bars that never resolve. */
      if (S.activeId === id && !(S.messages.get(id) || []).length) renderMessages();
      toast(err.message);
    }
  }

  async function loadOlder() {
    const id = S.activeId;
    if (!id || S.loadingOlder || !S.hasMore.get(id)) return;
    const arr = S.messages.get(id) || [];
    if (!arr.length) return;
    S.loadingOlder = true;
    const el = $('messages');
    try {
      /* A phone screen is taller than one page of messages, so fill until the view is full or
         history runs out. The loop keeps `loadingOlder` true for the whole run. */
      for (let page = 0; page < 4; page += 1) {
        const hist = await api('/api/chats/' + id + '/messages?limit=50&before=' + arr[0].seq);
        if (S.activeId !== id) return;
        const existing = new Set(arr.map((m) => String(m.id)));
        const older = hist.messages.filter((m) => !existing.has(String(m.id)));
        S.messages.set(id, older.concat(arr));
        S.hasMore.set(id, !!hist.hasMore);
        /* New rows go above the viewport, so the anchor is the distance from the bottom. */
        withScrollAnchor(renderMessages);
        /* Stop once the conversation is taller than the screen: the reader can scroll from
           there, and further pages are one scroll away. A short chat keeps filling itself
           instead of leaving a half-empty pane. */
        if (!older.length || !hist.hasMore || el.scrollHeight > el.clientHeight + 40) break;
        arr.splice(0, arr.length, ...S.messages.get(id));
      }
    } catch (err) {
      /* ignore */
    } finally {
      S.loadingOlder = false;
    }
  }

  async function reloadActive() {
    const id = S.activeId;
    if (!id) return;
    try {
      const [data, hist] = await Promise.all([
        api('/api/chats/' + id),
        api('/api/chats/' + id + '/messages?limit=50'),
      ]);
      if (S.activeId !== id) return;
      S.chats.set(id, data.chat);
      S.pinned = data.pins || [];
      renderChatHeader();
      renderPinned();
      S.messages.set(id, mergeUnsent(id, hist.messages));
      S.hasMore.set(id, !!hist.hasMore);
      renderMessages();
      scrollBottom(false);
      markRead();
      scheduleChatList();
    } catch (e) { /* ignore */ }
  }

  function closeChat() {
    S.activeId = null;
    S.loadingOlder = false;
    document.body.classList.remove('chat-open');
    $('chat').hidden = true;
    $('empty').hidden = false;
    /* Back to the personal background: the chat's own one must not leak onto the list. */
    const root = document.documentElement;
    const wall = currentWallpaper();
    root.style.setProperty('--wall-image', wall.css);
    root.style.setProperty('--wall-dim', String(wall.dim));
    updateComposerState();
    scheduleChatList();
  }

  /* ------------------------------------------------------------------ */
  /* messages                                                            */
  /* ------------------------------------------------------------------ */
  const activePlayers = new Set();

  function isGrouped(prev, m) {
    return !!(prev && m && prev.type !== 'system' && m.type !== 'system' &&
      prev.sender.id === m.sender.id &&
      Math.abs(m.createdAt - prev.createdAt) < 5 * 60 * 1000);
  }

  function renderText(el, text) {
    const parts = String(text || '').split(/(@[a-z0-9_]{3,24})/gi);
    for (const part of parts) {
      if (!part) continue;
      if (/^@[a-z0-9_]{3,24}$/i.test(part)) {
        const span = document.createElement('span');
        span.className = 'mention';
        span.textContent = part;
        el.appendChild(span);
      } else {
        el.appendChild(document.createTextNode(part));
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* rich text: markdown in, entity spans out, entity spans in, DOM out   */
  /* ------------------------------------------------------------------ */
  /* Telegram's model: the message is plain text plus a list of {type, offset, length} spans.
     The server stores spans as JSON and never parses markup, so a phone that does not know a
     new tag shows the words instead of a broken bubble. The parser below is the only place
     that reads `**bold**`; the renderer is a pure function of text + spans. */
  const INLINE_FMT = [
    { type: 'bold', open: '**', close: '**' },
    { type: 'bold', open: '__', close: '__' },
    { type: 'strike', open: '~~', close: '~~' },
    { type: 'underline', open: '++', close: '++' },
    { type: 'spoiler', open: '||', close: '||' },
    { type: 'code', open: '`', close: '`' },
    { type: 'italic', open: '*', close: '*' },
    { type: 'italic', open: '_', close: '_' },
  ].sort((a, b) => b.open.length - a.open.length);

  function parseInline(src, out, ents, base) {
    const start = base || 0;
    let i = 0;
    let buf = '';
    const flush = () => { if (buf) { out.text += buf; buf = ''; } };
    const loc = () => start + out.text.length;
    while (i < src.length) {
      if (src[i] === '\\' && i + 1 < src.length) {
        buf += src[i + 1];
        i += 2;
        continue;
      }
      /* [label](https://…) — checked before the delimiter table so a URL containing `_` or
         `*` is not chopped in half by the italic rule. */
      const link = /^\[([^\]\n]{1,400})\]\((https?:\/\/[^\s)]{1,2000})\)/.exec(src.slice(i));
      if (link) {
        flush();
        const offset = loc();
        out.text += link[1];
        ents.push({ type: 'link', url: link[2], offset, length: link[1].length });
        i += link[0].length;
        continue;
      }
      let hit = null;
      for (const f of INLINE_FMT) {
        if (!src.startsWith(f.open, i)) continue;
        const close = src.indexOf(f.close, i + f.open.length);
        if (close < 0) continue;
        /* An empty pair is literal text; `****` must not create a zero-length span. */
        if (close === i + f.open.length) continue;
        hit = { f, close };
        break;
      }
      if (hit) {
        flush();
        const offset = loc();
        const before = out.text.length;
        const inner = src.slice(i + hit.f.open.length, hit.close);
        /* Code and spoiler keep their contents literal; everything else nests. */
        if (hit.f.type === 'code' || hit.f.type === 'spoiler') out.text += inner;
        else parseInline(inner, out, ents, start);
        if (out.text.length > before) {
          ents.push({ type: hit.f.type, offset, length: out.text.length - before });
        }
        i = hit.close + hit.f.close.length;
        continue;
      }
      buf += src[i];
      i += 1;
    }
    flush();
  }

  /* Block pass: fenced code and `> quote` lines, then the inline pass per line. Kept separate
     because a fence has to swallow its newlines while inline markers must not cross a line. */
  function parseMarkdown(input) {
    const src = String(input || '').replace(/\r\n/g, '\n');
    const ents = [];
    let text = '';
    const lines = src.split('\n');
    let i = 0;
    while (i < lines.length) {
      if (i > 0) text += '\n';
      const line = lines[i];
      const fence = /^```([a-z0-9+#-]*)\s*$/i.exec(line.trim());
      if (fence) {
        const lang = (fence[1] || '').toLowerCase();
        i += 1;
        const body = [];
        while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) { body.push(lines[i]); i += 1; }
        i += 1;
        const offset = text.length;
        const code = body.join('\n');
        text += code;
        if (code) {
          const ent = { type: 'pre', offset, length: code.length };
          if (lang) ent.lang = lang;
          ents.push(ent);
        }
        continue;
      }
      if (/^>\s?/.test(line)) {
        const quoted = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          quoted.push(lines[i].replace(/^>\s?/, ''));
          i += 1;
        }
        const offset = text.length;
        const sub = { text: '' };
        parseInline(quoted.join('\n'), sub, ents, offset);
        text += sub.text;
        if (sub.text) ents.push({ type: 'quote', offset, length: sub.text.length });
        continue;
      }
      const sub = { text: '' };
      parseInline(line, sub, ents, text.length);
      text += sub.text;
      i += 1;
    }
    return { text, entities: ents.length ? ents : null };
  }

  /* Markers removed, for previews and notifications — the list row must never show `**`. */
  function plainText(value) {
    const src = String(value || '');
    if (!/[*_~+`|>]/.test(src)) return src;
    try { return parseMarkdown(src).text; } catch (err) { return src; }
  }

  const WRAPPERS = {
    bold: (n) => { const el = document.createElement('b'); el.appendChild(n); return el; },
    italic: (n) => { const el = document.createElement('i'); el.appendChild(n); return el; },
    underline: (n) => { const el = document.createElement('u'); el.appendChild(n); return el; },
    strike: (n) => { const el = document.createElement('s'); el.appendChild(n); return el; },
    code: (n) => { const el = document.createElement('code'); el.className = 'ic-code'; el.appendChild(n); return el; },
    spoiler: (n) => {
      const el = document.createElement('span');
      el.className = 'spoiler';
      el.appendChild(n);
      el.addEventListener('click', (e) => { e.stopPropagation(); el.classList.add('revealed'); });
      return el;
    },
    quote: (n) => {
      const el = document.createElement('blockquote');
      el.className = 'quote';
      el.appendChild(n);
      el.addEventListener('click', (e) => { e.stopPropagation(); el.classList.toggle('open'); });
      return el;
    },
    link: (n, span) => {
      const el = document.createElement('a');
      el.href = span.url;
      el.target = '_blank';
      el.rel = 'noopener noreferrer';
      el.appendChild(n);
      return el;
    },
    emoji: (n, span) => {
      const el = document.createElement('img');
      el.className = 'custom-emoji';
      el.alt = n.nodeValue || '';
      el.src = '/media/' + span.emojiId;
      el.draggable = false;
      return el;
    },
    pre: (n, span) => {
      const pre = document.createElement('pre');
      pre.className = 'code-block';
      if (span.lang) pre.dataset.lang = span.lang;
      const code = document.createElement('code');
      code.appendChild(n);
      pre.appendChild(code);
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'code-copy';
      /* Code blocks live inside the message bubble, which the DOM translator skips as user
         content, so the button's own labels have to be translated where they are written. */
      copy.textContent = tr('Copy');
      copy.addEventListener('click', (e) => {
        e.stopPropagation();
        const raw = code.textContent || '';
        (navigator.clipboard ? navigator.clipboard.writeText(raw) : Promise.reject())
          .then(() => { copy.textContent = tr('Copied'); setTimeout(() => { copy.textContent = tr('Copy'); }, 1400); })
          .catch(() => toast('Copy failed'));
      });
      pre.appendChild(copy);
      return pre;
    },
  };

  /* Boundary walk: split the text at every span edge, then wrap each slice by the spans that
     fully cover it, innermost first. Nesting falls out of the ordering instead of needing a
     recursive tree, and no span can ever be rendered twice. */
  function renderRich(el, m) {
    const text = String((m && m.text) || '');
    const spans = Array.isArray(m && m.entities) ? m.entities : [];
    if (!text) return;
    const valid = spans.filter((s) => s && s.length > 0 && s.offset >= 0 && s.offset + s.length <= text.length);
    if (!valid.length) return renderText(el, text);

    const points = new Set([0, text.length]);
    for (const s of valid) { points.add(s.offset); points.add(s.offset + s.length); }
    const edges = Array.from(points).sort((a, b) => a - b);

    for (let k = 0; k < edges.length - 1; k += 1) {
      const from = edges[k];
      const to = edges[k + 1];
      if (to <= from) continue;
      const chunk = text.slice(from, to);
      const covering = valid
        .filter((s) => s.offset <= from && s.offset + s.length >= to)
        .sort((a, b) => a.length - b.length);
      /* Plain stretches still get @mention highlighting: a formatted message must not lose
         the one thing the unformatted renderer does. */
      if (!covering.length && /@[a-z0-9_]{3,24}/i.test(chunk)) {
        const holder = document.createElement('span');
        renderText(holder, chunk);
        for (const child of Array.from(holder.childNodes)) el.appendChild(child);
        continue;
      }
      let node = document.createTextNode(chunk);
      for (const span of covering) {
        const wrap = WRAPPERS[span.type];
        if (wrap) node = wrap(node, span);
      }
      el.appendChild(node);
    }
  }

  /* `tail` is what gives a bubble its pointed corner, so a run of messages from one person
     reads as one block instead of a stack of isolated quotes. */
  function buildMessage(m, grouped, tail) {
    const out = m.sender.id === S.me.id;
    const row = document.createElement('div');
    row.className = 'msg' + (out ? ' out' : '') + (grouped ? ' cont' : '') +
      (tail === false ? ' no-tail' : ' tail');
    row.dataset.id = String(m.id);
    if (m.clientId) row.dataset.cid = m.clientId;
    if (m.pending) row.dataset.pending = '1';

    if (!out) {
      const av = document.createElement('div');
      av.className = 'avatar';
      paintAvatar(av, m.sender);
      row.appendChild(av);
    }

    const bubble = document.createElement('div');
    bubble.className = 'bubble';

    if (!out && !grouped && m.chatId) {
      const chat = S.chats.get(m.chatId);
      if (chat && chat.type !== 'dm') {
        const name = document.createElement('div');
        name.className = 'msg-name';
        name.textContent = senderName(m);
        bubble.appendChild(name);
      }
    }

    if (m.forwardedFrom) {
      const fw = document.createElement('div');
      fw.className = 'fw';
      fw.textContent = m.forwardedDeleted
        ? tr('Forwarded from a deleted user')
        : tr('Forwarded from ' + m.forwardedFrom);
      bubble.appendChild(fw);
    }

    if (m.reply) {
      const quote = document.createElement('div');
      quote.className = 'reply-quote';
      const who = document.createElement('b');
      who.textContent = m.reply.senderDeleted ? tr('Deleted user') : m.reply.sender;
      const txt = document.createElement('span');
      txt.textContent = m.reply.deleted
        ? tr('Deleted message')
        : (m.reply.type === 'text' ? plainText(m.reply.text) : summary(m.reply));
      quote.appendChild(who);
      /* A reply can quote a specific substring. When it does, the quoted words are shown in
         place of the whole message, which is what makes "answer this sentence" work. */
      if (m.quoteText) {
        const q = document.createElement('q');
        q.className = 'reply-quote-part';
        q.textContent = m.quoteText;
        quote.appendChild(q);
      }
      quote.appendChild(txt);
      quote.addEventListener('click', () => scrollToMessage(m.reply.id));
      bubble.appendChild(quote);
    }

    if (m.type === 'poll' && m.poll) {
      bubble.appendChild(buildPoll(m));
    }

    if (m.text && m.type !== 'poll') {
      const txt = document.createElement('div');
      txt.className = 'msg-text';
      renderRich(txt, m);
      /* Muted messages get a tiny bell-off mark, so a silenced send is visible to the reader
         too, not only to the sender. */
      if (m.silent) {
        const s = document.createElement('span');
        s.className = 'silent-mark';
        s.innerHTML = icon('bell-off');
        txt.appendChild(s);
      }
      bubble.appendChild(txt);
    }

    if (m.media) {
      const wrap = document.createElement('div');
      wrap.className = 'msg-media';
      /* A spoiler attachment is blurred until tapped. The blur is CSS; the reveal is one
         class, so no bytes are re-fetched and the image stays ready underneath. */
      if (m.spoiler) {
        wrap.classList.add('spoiler');
        wrap.addEventListener('click', () => wrap.classList.remove('spoiler'), { once: false });
      }
      const url = '/media/' + m.media.id;
      if (m.viewOnce === 'consumed') {
        /* The bytes are still on disk but this reader has already opened them once. Say so
           instead of drawing a broken image or, worse, serving it again. */
        const box = document.createElement('div');
        box.className = 'view-once spent';
        box.innerHTML = icon('clock') + '<span>' + esc(tr('Opened')) + '</span>';
        wrap.appendChild(box);
      } else if (m.viewOnce === 'opened') {
        /* Mid-open: the POST is in flight, so no second tap and no flash of the burned tile. */
        const box = document.createElement('div');
        box.className = 'view-once spent';
        box.innerHTML = '<span class="spin"></span><span>' + esc(tr('Opening…')) + '</span>';
        wrap.appendChild(box);
      } else if (m.viewOnce) {
        wrap.appendChild(buildViewOnce(m, url));
      } else if (m.media.kind === 'image') {
        if (!shouldAutoLoad(m, 'photo')) {
          wrap.appendChild(buildMediaGate(m, 'photo'));
        } else {
          const img = document.createElement('img');
          /* The bubble draws a server-made thumbnail and the lightbox opens the original. A
             12-megapixel photo decodes slowly on a phone and is bigger than the bubble can
             show, so the small file is what makes a long chat scroll smoothly. */
          img.src = url + '?thumb=1';
          img.alt = m.media.name || tr('Photo');
          img.loading = 'lazy';
          /* If the thumbnail route cannot answer (an old server, an exotic format), fall back
             to the original once rather than showing a broken picture. */
          img.addEventListener('error', () => {
            if (img.dataset.fellBack) return;
            img.dataset.fellBack = '1';
            img.src = url;
          });
          img.addEventListener('click', (e) => {
            e.stopPropagation();
            openLightbox(url);
          });
          img.addEventListener('load', () => { if (isNearBottom()) scrollBottom(false); });
          wrap.appendChild(img);
        }
      } else if (m.media.kind === 'video') {
        if (!shouldAutoLoad(m, 'video')) wrap.appendChild(buildMediaGate(m, 'video'));
        else wrap.appendChild(buildVideoPlayer(url, m.media));
      } else if (m.media.kind === 'video_note') {
        /* A circle note is a few seconds of video; it plays on its own like Telegram's does,
           and gating it would leave a blank circle with no way to tell what it is. */
        wrap.appendChild(buildVideoNote(url, m.media));
      } else if (m.media.kind === 'sticker' || m.type === 'sticker') {
        /* Stickers render bare, without a bubble background, like Telegram. */
        bubble.classList.add('has-sticker');
        const st = document.createElement(/^video\//.test(m.media.mime || '') ? 'video' : 'img');
        st.className = 'sticker-img';
        st.src = url;
        if (st.tagName === 'VIDEO') {
          st.autoplay = true;
          st.loop = true;
          st.muted = true;
          st.playsInline = true;
        } else {
          st.alt = tr('Sticker');
          st.loading = 'lazy';
        }
        wrap.classList.add('sticker-wrap');
        wrap.appendChild(st);
      } else if (m.media.kind === 'voice') {
        if (!shouldAutoLoad(m, 'voice')) wrap.appendChild(buildMediaGate(m, 'voice'));
        else wrap.appendChild(buildAudioPlayer(url, m.media, {
          voice: true,
          title: m.sender ? tr('Voice message') + ' · ' + senderName(m) : tr('Voice message'),
          artist: (S.chats.get(m.chatId) || {}).title || 'Nest',
        }));
      } else if (m.media.kind === 'audio' || /^audio\//.test(m.media.mime || '')) {
        if (!shouldAutoLoad(m, 'audio')) {
          wrap.appendChild(buildMediaGate(m, 'audio'));
        } else {
          const title = document.createElement('div');
          title.className = 'audio-title';
          title.textContent = m.media.name || tr('Audio');
          wrap.appendChild(title);
          wrap.appendChild(buildAudioPlayer(url, m.media, {
            audio: true,
            title: m.media.name || tr('Audio'),
            artist: m.sender ? senderName(m) : 'Nest',
          }));
        }
      } else {
        wrap.appendChild(buildFileCard(m));
      }
      bubble.appendChild(wrap);
    }

    if (m.reactions && m.reactions.length) {
      const reactions = document.createElement('div');
      reactions.className = 'reactions';
      for (const r of m.reactions) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'reaction' + (r.users.indexOf(S.me.id) >= 0 ? ' mine' : '');
        chip.dataset.emoji = r.emoji;
        if (r.emoji.indexOf('sticker:') === 0) {
          const mediaId = r.emoji.slice(8);
          const img = document.createElement('img');
          img.className = 'rx-img';
          img.src = '/media/' + mediaId;
          img.alt = tr('Sticker');
          chip.appendChild(img);
        } else {
          const em = document.createElement('span');
          em.className = 'rx-emoji';
          em.textContent = r.emoji;
          chip.appendChild(em);
        }
        const count = document.createElement('span');
        count.className = 'rx-count';
        count.textContent = r.users.length;
        chip.appendChild(count);
        chip.setAttribute('aria-label', tr('Reaction ' + (r.emoji.indexOf('sticker:') === 0 ? 'sticker' : r.emoji) + ', ' + r.users.length));
        if (S.flashReaction && S.flashReaction.msgId === m.id && S.flashReaction.emoji === r.emoji) {
          chip.classList.add('pop');
          S.flashReaction = null;
        }
        chip.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleReaction(m, r.emoji);
        });
        reactions.appendChild(chip);
      }
      bubble.appendChild(reactions);
    }

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    if (m.pinned) {
      const pin = document.createElement('span');
      pin.className = 'pin';
      pin.appendChild(iconEl('pin'));
      meta.appendChild(pin);
    }
    /* A channel post wears its view count in the footer, like Telegram, and only there: a
       group message is not read by an audience. */
    const channel = S.chats.get(m.chatId || S.activeId);
    if (channel && channel.type === 'channel' && typeof m.views === 'number') {
      const views = document.createElement('span');
      views.className = 'msg-views';
      views.textContent = tr(m.views + (m.views === 1 ? ' view' : ' views'));
      meta.appendChild(views);
    }
    /* A post with a linked discussion group gets a comment button. It is a button, not a
       decoration: tapping it opens the thread for this post, which is the only way to read
       the conversation a channel post starts. */
    if (m.discussChatId) {
      const talk = document.createElement('button');
      talk.type = 'button';
      talk.className = 'msg-comments';
      talk.innerHTML = icon('comment') + '<span>' +
        esc(tr(m.comments ? m.comments + (m.comments === 1 ? ' comment' : ' comments') : 'Comment')) +
        '</span>';
      talk.addEventListener('click', (e) => {
        e.stopPropagation();
        openDiscussion(m);
      });
      meta.appendChild(talk);
    }
    if (m.editedAt) {
      const ed = document.createElement('span');
      ed.textContent = tr('edited');
      meta.appendChild(ed);
    }
    const time = document.createElement('span');
    time.textContent = fmtTime(m.createdAt);
    meta.appendChild(time);
    /* Self-destructing message: a tiny flame/timer next to the clock, with the remaining time
       refreshed by the sweeper below. */
    if (m.expiresAt) {
      const ttl = document.createElement('span');
      ttl.className = 'ttl-mark';
      ttl.dataset.expires = String(m.expiresAt);
      ttl.innerHTML = icon('clock') + '<span></span>';
      meta.appendChild(ttl);
    }
    if (out) {
      const ticks = document.createElement('span');
      ticks.className = 'ticks' + (m.failed ? ' failed' : '');
      ticks.innerHTML = icon(m.failed ? 'refresh' : m.pending ? 'clock' : 'check');
      if (!m.pending && !m.failed) ticks.classList.add('read');
      if (m.failed) {
        ticks.title = tr('Not sent — tap to retry');
        ticks.addEventListener('click', (e) => {
          e.stopPropagation();
          retryMessage(m);
        });
      }
      meta.appendChild(ticks);
    }
    bubble.appendChild(meta);

    row.appendChild(bubble);

    const menu = document.createElement('button');
    menu.type = 'button';
    menu.className = 'msg-menu';
    menu.title = tr('Message actions');
    menu.innerHTML = icon('dots');
    menu.addEventListener('click', (e) => {
      e.stopPropagation();
      openSheet(m);
    });
    row.appendChild(menu);

    attachSwipeReply(row, m);
    return row;
  }

  /* ------------------------------------------------------------------ */
  /* albums                                                              */
  /* ------------------------------------------------------------------ */
  /* Several photos/videos sent together share an `albumId` and are drawn as one mosaic
     bubble, like Telegram. Single attachments keep their ordinary bubble, so the grid only
     appears when there really is something to arrange. */
  function albumRunAt(list, i) {
    const m = list[i];
    if (!m || !m.albumId) return null;
    const run = [m];
    for (let j = i + 1; j < list.length && list[j].albumId === m.albumId; j += 1) run.push(list[j]);
    return run.length > 1 ? run : null;
  }

  function albumCell(item, extra) {
    const cell = document.createElement('div');
    cell.className = 'album-cell';
    const url = '/media/' + item.media.id;
    if (item.media.kind === 'video') {
      const v = document.createElement('video');
      v.src = url;
      v.poster = url + '?thumb=1';
      v.playsInline = true;
      v.preload = 'metadata';
      if (item.media.width && item.media.height) v.style.aspectRatio = item.media.width + ' / ' + item.media.height;
      cell.appendChild(v);
      const play = document.createElement('span');
      play.className = 'album-play';
      play.innerHTML = icon('play');
      play.querySelector('svg').classList.add('fill');
      cell.appendChild(play);
      cell.addEventListener('click', () => openMediaViewer(item));
    } else {
      const img = document.createElement('img');
      img.src = url + '?thumb=1';
      img.alt = item.media.name || tr('Photo');
      img.loading = 'lazy';
      cell.appendChild(img);
      cell.addEventListener('click', () => openMediaViewer(item));
    }
    if (extra) {
      const more = document.createElement('span');
      more.className = 'album-more';
      more.textContent = '+' + extra;
      cell.appendChild(more);
    }
    return cell;
  }

  function buildAlbumMessage(run) {
    const first = run[0];
    const last = run[run.length - 1];
    const out = first.sender.id === S.me.id;
    const row = document.createElement('div');
    row.className = 'msg album' + (out ? ' out' : '') + ' tail';
    row.dataset.id = String(last.id);
    row.dataset.album = first.albumId;
    if (!out) {
      const av = document.createElement('div');
      av.className = 'avatar';
      paintAvatar(av, first.sender);
      row.appendChild(av);
    }
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    if (!out) {
      const chat = S.chats.get(first.chatId);
      if (chat && chat.type !== 'dm') {
        const name = document.createElement('div');
        name.className = 'msg-name';
        name.textContent = senderName(first);
        bubble.appendChild(name);
      }
    }

    const grid = document.createElement('div');
    const count = Math.min(run.length, 4);
    grid.className = 'album-grid n' + Math.min(4, run.length);
    for (let i = 0; i < count; i += 1) {
      /* The fourth tile of a larger album wears a "+N" badge instead of a fifth image. */
      const extra = i === 3 && run.length > 4 ? run.length - 4 : 0;
      grid.appendChild(albumCell(run[i], extra));
    }
    bubble.appendChild(grid);

    const caption = run.map((m) => m.text).filter(Boolean).join('\n');
    if (caption) {
      const txt = document.createElement('div');
      txt.className = 'msg-text';
      renderRich(txt, Object.assign({}, first, { text: caption }));
      bubble.appendChild(txt);
    }

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    const time = document.createElement('span');
    time.textContent = fmtTime(last.createdAt) + ' · ' + run.length;
    meta.appendChild(time);
    if (out) {
      const ticks = document.createElement('span');
      ticks.className = 'ticks read';
      ticks.innerHTML = icon('check');
      meta.appendChild(ticks);
    }
    bubble.appendChild(meta);
    row.appendChild(bubble);

    const menu = document.createElement('button');
    menu.type = 'button';
    menu.className = 'msg-menu';
    menu.title = tr('Message actions');
    menu.innerHTML = icon('dots');
    menu.addEventListener('click', (e) => { e.stopPropagation(); openSheet(last); });
    row.appendChild(menu);
    return row;
  }

  /* One photo/video opened full-screen from a grid. Reuses the lightbox for images and the
     in-bubble player for video, so there is no second viewer to keep in sync. */
  function openMediaViewer(item) {
    const url = '/media/' + item.media.id;
    if (item.media.kind === 'image') return openLightbox(url);
    const card = document.createElement('div');
    card.appendChild(buildVideoPlayer(url, item.media));
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* view-once media                                                     */
  /* ------------------------------------------------------------------ */
  /* A blurred tile that only fetches the bytes after a tap, and tells the server the moment
     it does so the same reader can never open it twice. The sender is exempt: burning your
     own upload while sending it is not a feature. */
  function buildViewOnce(m, url) {
    const own = m.sender && m.sender.id === S.me.id;
    const box = document.createElement('button');
    box.type = 'button';
    box.className = 'view-once';
    if (own) box.classList.add('own');
    box.innerHTML = icon('clock') + '<span>' + esc(tr(own ? 'View once · sent' : 'View once')) + '</span>';
    box.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (own) {
        if (m.media.kind === 'image') openLightbox(url);
        return;
      }
      /* The local state flips immediately so the tile cannot be tapped twice while the POST
         is in flight; the server is the authority and a failure rolls the tile back. */
      const arr = S.messages.get(S.activeId) || [];
      const found = arr.find((x) => String(x.id) === String(m.id));
      if (found) { found.viewOnce = 'opened'; replaceNode(found); }
      try { await api('/api/messages/' + m.id + '/viewed', { method: 'POST' }); }
      catch (err) {
        if (found) { found.viewOnce = true; replaceNode(found); }
        return toast('This message could not be opened');
      }
      if (found) { found.viewOnce = 'consumed'; replaceNode(found); }
      /* The viewer opens inside the server's grace window: the bytes are still served for the
         minute after the burn so this one open can finish, then the URL answers 410. */
      if (m.media.kind === 'image') {
        openLightbox(url);
        setTimeout(() => {
          if ($('lightbox').hidden) return;
          $('lightbox').hidden = true;
          $('lightboxImg').src = '';
        }, 8000);
      } else {
        openFilePreview(m);
      }
    });
    return box;
  }

  /* ------------------------------------------------------------------ */
  /* message effects                                                     */
  /* ------------------------------------------------------------------ */
  /* Canvas confetti/embers/hearts, drawn over the message list. Purely decorative, so it
     skips entirely with prefers-reduced-motion and never delays the message itself. */
  const EFFECT_STYLE = {
    confetti: { colors: ['#ff5c8a', '#ffd166', '#6ee7a8', '#6ab7ff', '#c084fc'], shape: 'rect', count: 90 },
    hearts: { colors: ['#ff5c8a', '#ff8fab', '#ffc2d4'], shape: 'heart', count: 46 },
    fire: { colors: ['#ff9f43', '#ff6b35', '#ffd166', '#ff4d6d'], shape: 'circle', count: 70, up: true },
    fireworks: { colors: ['#ffd166', '#6ab7ff', '#ff5c8a', '#6ee7a8'], shape: 'spark', count: 110 },
    thumbs: { colors: ['#ffd166', '#6ab7ff', '#ffffff'], shape: 'thumb', count: 40 },
    party: { colors: ['#ff5c8a', '#6ab7ff', '#ffd166', '#6ee7a8', '#c084fc'], shape: 'rect', count: 110 },
  };

  function playEffect(name) {
    const cfg = EFFECT_STYLE[name];
    if (!cfg) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const host = $('messages') || document.body;
    const canvas = document.createElement('canvas');
    canvas.className = 'msg-effect';
    const rect = host.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    canvas.style.width = rect.width + 'px';
    canvas.style.height = rect.height + 'px';
    host.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    if (!ctx) { canvas.remove(); return; }
    ctx.scale(dpr, dpr);
    const w = rect.width;
    const h = rect.height;
    const bits = [];
    for (let i = 0; i < cfg.count; i += 1) {
      bits.push({
        x: w * (0.1 + Math.random() * 0.8),
        y: cfg.up ? h : -20 - Math.random() * 60,
        vx: (Math.random() - 0.5) * (cfg.up ? 1.6 : 2.6),
        vy: cfg.up ? -(1.6 + Math.random() * 2.4) : 1.8 + Math.random() * 3.2,
        size: 4 + Math.random() * 8,
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 0.3,
        color: cfg.colors[Math.floor(Math.random() * cfg.colors.length)],
      });
    }
    let frame = 0;
    const max = 130;
    const draw = () => {
      ctx.clearRect(0, 0, w, h);
      for (const b of bits) {
        b.x += b.vx;
        b.y += b.vy;
        b.vy += cfg.up ? 0.06 : 0.05;
        b.rot += b.vr;
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(b.rot);
        ctx.fillStyle = b.color;
        if (cfg.shape === 'heart') {
          ctx.beginPath();
          const s = b.size / 2;
          ctx.moveTo(0, s * 0.6);
          ctx.bezierCurveTo(s, -s * 0.3, s * 0.5, -s, 0, -s * 0.4);
          ctx.bezierCurveTo(-s * 0.5, -s, -s, -s * 0.3, 0, s * 0.6);
          ctx.fill();
        } else if (cfg.shape === 'circle' || cfg.shape === 'spark') {
          ctx.beginPath();
          ctx.arc(0, 0, b.size / 2, 0, Math.PI * 2);
          ctx.fill();
        } else if (cfg.shape === 'thumb') {
          ctx.font = Math.round(b.size * 2.4) + 'px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('👍', 0, 0);
        } else {
          ctx.fillRect(-b.size / 2, -b.size / 4, b.size, b.size / 2);
        }
        ctx.restore();
      }
      frame += 1;
      if (frame < max) requestAnimationFrame(draw);
      else canvas.remove();
    };
    requestAnimationFrame(draw);
  }

  /* ------------------------------------------------------------------ */
  /* polls                                                               */
  /* ------------------------------------------------------------------ */
  /* Bars scale against the leading option, not the total: with five options and three votes
     a percentage bar would be a sliver. Telegram does the same. */
  function buildPoll(m) {
    const poll = m.poll;
    const box = document.createElement('div');
    box.className = 'poll';
    const q = document.createElement('div');
    q.className = 'poll-q';
    q.textContent = poll.question;
    box.appendChild(q);

    /* A quiz is "closed" for the reader once they have answered or the timer ran out: the
       answer is final, so the bars replace the bubbles instead of a disabled tap. */
    const quizAnswered = poll.quiz && poll.myVote != null;
    const eased = poll.closed || quizAnswered;
    const top = Math.max(1, ...poll.options.map((o) => o.votes));
    for (const opt of poll.options) {
      /* The server sends `mine` per reader, so an anonymous poll still marks your own choice
         without telling the client who else voted. Older servers only sent `voters`. */
      const mine = typeof opt.mine === 'boolean'
        ? opt.mine
        : (!!opt.voters && opt.voters.indexOf(S.me.id) >= 0);
      /* Before voting a quiz looks like a normal poll; after, the right option is the only
         thing that matters, so a green tick and a red cross say it without reading a legend. */
      const isCorrect = poll.quiz && poll.correctOption != null && opt.position === poll.correctOption;
      const isWrong = poll.quiz && quizAnswered && !isCorrect && mine;
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'poll-opt' + (mine ? ' mine' : '') +
        (poll.quiz && quizAnswered ? (isCorrect ? ' right' : isWrong ? ' wrong' : '') : '');
      const fill = document.createElement('i');
      fill.style.width = eased || !poll.options.length
        ? Math.round((opt.votes / top) * 100) + '%'
        : '0%';
      const label = document.createElement('span');
      label.className = 'poll-label';
      label.textContent = opt.text;
      const count = document.createElement('span');
      count.className = 'poll-count';
      count.textContent = poll.quiz && quizAnswered
        ? (isCorrect ? '✓' : isWrong ? '✗' : String(opt.votes))
        : String(opt.votes);
      row.appendChild(fill);
      row.appendChild(label);
      row.appendChild(count);
      if (eased) row.disabled = true;
      row.addEventListener('click', async (e) => {
        e.stopPropagation();
        row.disabled = true;
        try {
          const res = await api('/api/messages/' + m.id + '/vote', {
            method: 'POST',
            body: JSON.stringify({ optionId: opt.id }),
          });
          /* The server returns the whole message; patching the local copy and re-rendering
             the node keeps the rest of the list untouched. */
          const arr = S.messages.get(m.chatId) || [];
          const idx = arr.findIndex((x) => String(x.id) === String(m.id));
          if (idx >= 0 && res.message) arr[idx] = res.message;
          if (res.message) replaceNode(res.message);
          if (poll.quiz && typeof res.correct === 'boolean') {
            toast(res.correct ? 'Correct' : 'Not quite');
          }
        } catch (err) {
          toast(err.message);
          row.disabled = false;
        }
      });
      box.appendChild(row);
    }

    /* A quiz shows the explanation only after the answer, which is the whole point of writing
       one; before that it would be the answer in prose. */
    if (poll.quiz && quizAnswered && poll.explanation) {
      const why = document.createElement('div');
      why.className = 'poll-note';
      why.textContent = poll.explanation;
      box.appendChild(why);
    }

    const foot = document.createElement('div');
    foot.className = 'poll-foot';
    const bits = [];
    if (poll.quiz) bits.push(tr('quiz'));
    bits.push(tr(poll.totalVoters + (poll.totalVoters === 1 ? ' vote' : ' votes')));
    if (poll.multiple) bits.push(tr('multiple choice'));
    if (poll.anonymous) bits.push(tr('anonymous'));
    if (poll.closed) bits.push(tr('closed'));
    else if (poll.closeAt) bits.push(tr('closes') + ' ' + new Date(poll.closeAt).toLocaleString(uiLocale()));
    foot.textContent = bits.join(' · ');
    box.appendChild(foot);
    return box;
  }

  /* Composer for a new poll or quiz: question, 2–10 options, and — for a quiz — which option
     is right, why, and when voting closes. The three quiz fields are hidden until the Quiz box
     is ticked, so a plain poll still reads as three controls, not eight. */
  function openPollComposer(prefillText) {
    closeModal();
    const card = document.createElement('div');
    card.innerHTML = '<h2>New poll</h2>';
    const q = document.createElement('input');
    q.placeholder = 'Question';
    q.maxLength = 200;
    q.value = prefillText || '';
    card.appendChild(q);

    const opts = document.createElement('div');
    opts.className = 'poll-edit';
    card.appendChild(opts);
    const inputs = [];

    /* The correct-answer chips are declared before the rows are built because addOption
       repaints them; a `const` arrow used earlier would be in its temporal dead zone. */
    const correctWrap = document.createElement('div');
    correctWrap.className = 'quiz-correct';
    let correctIndex = 0;
    function paintCorrectChoices() {
      correctWrap.innerHTML = '';
      if (correctIndex >= inputs.length) correctIndex = 0;
      inputs.forEach((input, i) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'quiz-chip' + (i === correctIndex ? ' on' : '');
        /* The chip repeats what the author typed into the option field, so it is their text
           and must never be run through the dictionary. Only the numbered fallback is UI. */
        const typed = input.value.trim();
        if (typed) {
          chip.setAttribute('data-no-i18n', '');
          chip.textContent = typed;
        } else {
          chip.textContent = tr('Option ' + (i + 1));
        }
        chip.addEventListener('click', () => { correctIndex = i; paintCorrectChoices(); });
        correctWrap.appendChild(chip);
      });
    }

    const addOption = (value) => {
      if (inputs.length >= 10) return toast('Ten options is the maximum');
      const row = document.createElement('div');
      row.className = 'poll-edit-row';
      const input = document.createElement('input');
      input.placeholder = 'Option ' + (inputs.length + 1);
      input.maxLength = 100;
      input.value = value || '';
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn ghost small';
      del.innerHTML = icon('x');
      del.addEventListener('click', () => {
        if (inputs.length <= 2) return toast('A poll needs at least two options');
        const i = inputs.indexOf(input);
        inputs.splice(i, 1);
        row.remove();
        paintCorrectChoices();
      });
      inputs.push(input);
      input.addEventListener('input', paintCorrectChoices);
      row.appendChild(input);
      row.appendChild(del);
      opts.appendChild(row);
      paintCorrectChoices();
      return input;
    };
    addOption();
    addOption();

    const addRow = document.createElement('div');
    addRow.className = 'actions';
    addRow.appendChild(button('Add option', 'ghost small', () => addOption().focus()));
    card.appendChild(addRow);

    const multi = document.createElement('label');
    multi.className = 'check-row';
    const multiInput = document.createElement('input');
    multiInput.type = 'checkbox';
    multi.appendChild(multiInput);
    multi.appendChild(document.createTextNode(' Multiple answers'));
    card.appendChild(multi);

    const anon = document.createElement('label');
    anon.className = 'check-row';
    const anonInput = document.createElement('input');
    anonInput.type = 'checkbox';
    anonInput.checked = true;
    anon.appendChild(anonInput);
    anon.appendChild(document.createTextNode(' Anonymous vote'));
    card.appendChild(anon);

    const quizRow = document.createElement('label');
    quizRow.className = 'check-row';
    const quizInput = document.createElement('input');
    quizInput.type = 'checkbox';
    quizRow.appendChild(quizInput);
    quizRow.appendChild(document.createTextNode(' Quiz mode (one right answer, final)'));
    card.appendChild(quizRow);

    /* The quiz-only block. It lives in the DOM from the start so the fields keep their values
       while the box is toggled, and only its visibility changes. */
    const quizBox = document.createElement('div');
    quizBox.className = 'quiz-fields';
    quizBox.hidden = true;

    const correctLabel = document.createElement('div');
    correctLabel.className = 'quiz-label';
    correctLabel.textContent = 'Correct answer';
    quizBox.appendChild(correctLabel);
    quizBox.appendChild(correctWrap);
    paintCorrectChoices();

    const why = document.createElement('input');
    why.placeholder = 'Explanation (shown after answering, optional)';
    why.maxLength = 300;
    quizBox.appendChild(why);

    const closeLabel = document.createElement('label');
    closeLabel.className = 'check-row';
    const closeInput = document.createElement('input');
    closeInput.type = 'checkbox';
    closeLabel.appendChild(closeInput);
    closeLabel.appendChild(document.createTextNode(' Close automatically'));
    quizBox.appendChild(closeLabel);

    const closeAt = document.createElement('select');
    closeAt.className = 'quiz-close';
    closeAt.hidden = true;
    for (const [mins, label] of [[5, 'in 5 minutes'], [15, 'in 15 minutes'], [60, 'in 1 hour'],
      [24 * 60, 'in 1 day'], [7 * 24 * 60, 'in 1 week']]) {
      const o = document.createElement('option');
      o.value = String(mins);
      o.textContent = label;
      closeAt.appendChild(o);
    }
    quizBox.appendChild(closeAt);
    closeInput.addEventListener('change', () => { closeAt.hidden = !closeInput.checked; });
    card.appendChild(quizBox);

    quizInput.addEventListener('change', () => {
      quizBox.hidden = !quizInput.checked;
      /* A quiz is single-answer by definition; ticking it clears the multiple box rather than
         letting the server reject a contradictory request. */
      if (quizInput.checked && multiInput.checked) multiInput.checked = false;
    });

    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Cancel', 'ghost', closeModal));
    actions.appendChild(button('Create poll', 'primary', async () => {
      const question = q.value.trim();
      const labels = inputs.map((i) => i.value.trim()).filter(Boolean);
      if (!question) return toast('Add a question');
      if (labels.length < 2) return toast('Add at least two options');
      const isQuiz = quizInput.checked;
      /* The chip index refers to the row order, and rows with empty text are dropped on send;
         re-derive the position in the filtered list so the answer points at the right option. */
      const chosen = inputs[correctIndex];
      const correctOption = isQuiz && chosen ? labels.indexOf(chosen.value.trim()) : null;
      if (isQuiz && correctOption < 0) return toast('Pick a correct answer');
      const body = {
        type: 'poll',
        text: question,
        pollOptions: labels,
        multiple: isQuiz ? false : multiInput.checked,
        anonymous: anonInput.checked,
      };
      if (isQuiz) {
        body.quiz = true;
        body.correctOption = correctOption;
        if (why.value.trim()) body.explanation = why.value.trim();
        if (closeInput.checked) body.closeAt = Date.now() + Number(closeAt.value) * 60000;
      }
      closeModal();
      const chatId = S.activeId;
      try {
        const res = await api('/api/chats/' + chatId + '/messages', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        if (res.message) onMessageNew({ chatId, message: res.message });
        toast(isQuiz ? 'Quiz created' : 'Poll created');
      } catch (err) { toast(err.message); }
    }));
    card.appendChild(actions);
    openModal(card);
    setTimeout(() => q.focus(), 30);
  }

  /* ------------------------------------------------------------------ */
  /* channel discussion                                                  */
  /* ------------------------------------------------------------------ */
  /* The comment thread under a channel post. It is a normal message list in a modal rather
     than a second chat view: the reader came for one post, and opening the group would lose
     the post they were reading. Posting a comment is an ordinary message in the linked group,
     with `replyTo` pointing at the mirror, which is what makes it a comment. */
  async function openDiscussion(post) {
    const card = document.createElement('div');
    card.className = 'discussion';
    const head = document.createElement('div');
    head.className = 'discussion-head';
    const titleEl = document.createElement('div');
    titleEl.className = 'discussion-title';
    titleEl.textContent = 'Comments';
    head.appendChild(titleEl);
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'btn ghost small';
    close.innerHTML = icon('x');
    close.addEventListener('click', closeModal);
    head.appendChild(close);
    card.appendChild(head);

    const original = document.createElement('div');
    original.className = 'discussion-post';
    if (post.text) {
      const t = document.createElement('div');
      t.className = 'discussion-post-text';
      t.textContent = plainText(post.text);
      original.appendChild(t);
    } else {
      const t = document.createElement('div');
      t.className = 'discussion-post-text muted';
      t.textContent = summary(post) || tr('Attachment');
      original.appendChild(t);
    }
    card.appendChild(original);

    const list = document.createElement('div');
    list.className = 'discussion-list';
    list.innerHTML = '<div class="muted" style="padding:10px 0">Loading…</div>';
    card.appendChild(list);

    const form = document.createElement('div');
    form.className = 'discussion-form';
    const input = document.createElement('input');
    input.placeholder = 'Write a comment';
    input.maxLength = 4096;
    const send = button('Send', 'primary small', submit);
    form.appendChild(input);
    form.appendChild(send);
    card.appendChild(form);
    form.hidden = true;

    openModal(card, true);

    let state;
    try {
      state = await api('/api/messages/' + post.id + '/discussion');
    } catch (err) {
      list.innerHTML = '';
      list.appendChild(document.createTextNode(err.message));
      return;
    }
    renderDiscussion(state);

    function renderDiscussion(data) {
      list.innerHTML = '';
      const messages = data.messages || [];
      /* The first row is the mirror of the post itself; showing it twice would be noise, so
         the header already stands for it and only the replies are listed. */
      const replies = messages.filter((m) => m.id !== data.mirrorId);
      if (!replies.length) {
        const empty = document.createElement('div');
        empty.className = 'muted';
        empty.style.padding = '10px 0';
        empty.textContent = data.joined === false
          ? 'Join the discussion group to read and write comments.'
          : 'No comments yet.';
        list.appendChild(empty);
      }
      for (const m of replies) {
        const row = document.createElement('div');
        row.className = 'discussion-row';
        const av = document.createElement('div');
        av.className = 'avatar sm';
        paintAvatar(av, m.sender);
        row.appendChild(av);
        const body = document.createElement('div');
        body.className = 'discussion-body';
        const who = document.createElement('div');
        who.className = 'discussion-name';
        who.textContent = senderName(m);
        body.appendChild(who);
        const text = document.createElement('div');
        text.className = 'discussion-text';
        if (m.type === 'text') {
          renderRich(text, m);
        } else {
          text.textContent = summary(m) || tr('Attachment');
        }
        body.appendChild(text);
        row.appendChild(body);
        list.appendChild(row);
      }
      form.hidden = data.joined === false;
      if (data.joined === false) {
        const join = button('Join discussion', 'primary', async () => {
          try {
            await api('/api/chats/' + data.chatId + '/discussion/join', { method: 'POST', body: '{}' });
            const again = await api('/api/messages/' + post.id + '/discussion');
            state = again;
            renderDiscussion(again);
            toast('Joined the discussion');
          } catch (err) { toast(err.message); }
        });
        join.style.marginTop = '10px';
        list.appendChild(join);
      }
      state = data;
    }

    async function submit() {
      const text = input.value.trim();
      if (!text || !state || !state.chatId) return;
      input.value = '';
      try {
        const body = { type: 'text', text };
        if (state.mirrorId) body.replyTo = state.mirrorId;
        const res = await api('/api/chats/' + state.chatId + '/messages', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        if (res.message) {
          /* The channel bubble's count is one higher for everyone who has it on screen. */
          post.comments = (post.comments || 0) + 1;
          const node = document.querySelector('[data-id="' + post.id + '"] .msg-comments span');
          if (node) {
            /* The comment counter sits inside the protected message bubble. */
            node.textContent = tr(post.comments + (post.comments === 1 ? ' comment' : ' comments'));
          }
          state.messages = (state.messages || []).concat(res.message);
          renderDiscussion(state);
          input.focus();
        }
      } catch (err) {
        input.value = text;
        toast(err.message);
      }
    }
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    setTimeout(() => input.focus(), 60);
  }

  /* ------------------------------------------------------------------ */
  /* theme, accent and wallpaper                                         */
  /* ------------------------------------------------------------------ */
  /* Settings live in localStorage, not the database: they are per-device and applying them
     must not wait for the network on a cold start. */
  const THEME_KEY = 'nest_theme';
  const WALL_KEY = 'nest_wallpaper';
  const ACCENT_KEY = 'nest_accent';
  const SIZE_KEY = 'nest_msg_size';
  const RADIUS_KEY = 'nest_bubble_radius';

  const ACCENTS = [
    { id: 'sky', color: '#3390ec', name: 'Blue' },
    { id: 'violet', color: '#8b7cf6', name: 'Violet' },
    { id: 'green', color: '#4fce7a', name: 'Mint' },
    { id: 'rose', color: '#ef7d9a', name: 'Rose' },
    { id: 'amber', color: '#e8a33d', name: 'Amber' },
    { id: 'graphite', color: '#8fa3b8', name: 'Graphite' },
  ];

  /* Eight procedural wallpapers: no files to ship, no flicker while loading, and they look
     right in both themes. `dim` is the overlay strength needed for readable bubbles. */
  const WALLPAPERS = [
    { id: 'none', name: 'None', css: 'none', dim: 0 },
    { id: 'aurora', name: 'Aurora', dim: .55,
      css: 'radial-gradient(1200px 700px at 15% 0%, #1d3f63, transparent 60%), radial-gradient(900px 700px at 90% 100%, #35295a, transparent 60%), linear-gradient(160deg, #0e1a26, #101322)' },
    { id: 'dusk', name: 'Dusk', dim: .5,
      css: 'linear-gradient(155deg, #2a1e33 0%, #3c2740 40%, #1b2130 100%)' },
    { id: 'forest', name: 'Forest', dim: .5,
      css: 'radial-gradient(900px 600px at 20% 10%, #1c3a2c, transparent 60%), linear-gradient(170deg, #0f1c18, #101820)' },
    { id: 'sand', name: 'Sand', dim: .45,
      css: 'linear-gradient(160deg, #3a3020, #241d15 60%, #171410)' },
    { id: 'ocean', name: 'Ocean', dim: .5,
      css: 'radial-gradient(1000px 700px at 80% -10%, #174a63, transparent 60%), linear-gradient(180deg, #0b1a24, #0c141c)' },
    { id: 'berry', name: 'Berry', dim: .5,
      css: 'radial-gradient(900px 700px at 10% 100%, #4a1f3a, transparent 60%), linear-gradient(150deg, #1a1220, #14101a)' },
    { id: 'paper', name: 'Paper', dim: .8,
      css: 'linear-gradient(150deg, #f3f6fa, #e5ebf2 60%, #dde5ee)' },
    { id: 'linen', name: 'Linen', dim: .85,
      css: 'linear-gradient(150deg, #f8f3ec, #efe6da 60%, #e6dbcb)' },
  ];

  function readSetting(key, fallback) {
    try { return localStorage.getItem(key) || fallback; } catch (e) { return fallback; }
  }
  function writeSetting(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* private mode */ }
  }

  function currentWallpaper() {
    const id = readSetting(WALL_KEY, 'aurora');
    return WALLPAPERS.find((w) => w.id === id) || WALLPAPERS[1];
  }

  /* Called before the first paint where possible, and again when the user changes anything. */
  function applyTheme(theme, accent, wallId) {
    theme = theme || readSetting(THEME_KEY, 'dark');
    accent = accent || readSetting(ACCENT_KEY, 'sky');
    const accentColor = (ACCENTS.find((a) => a.id === accent) || ACCENTS[0]).color;
    const root = document.documentElement;
    document.body.dataset.theme = theme;
    root.style.setProperty('--accent', accentColor);
    /* Derive the neighbour colour so the brand dot and gradients follow the accent. */
    root.style.setProperty('--accent-2', mixHex(accentColor, '#8b7cf6', .55));
    const wall = wallId
      ? (WALLPAPERS.find((w) => w.id === wallId) || WALLPAPERS[0])
      : currentWallpaper();
    root.style.setProperty('--wall-image', wall.css);
    root.style.setProperty('--wall-dim', String(wall.dim));
    /* A chat that chose its own background keeps it: changing the global wallpaper from the
       Appearance sheet must not silently override the open conversation. */
    const open = S.activeId ? S.chats.get(S.activeId) : null;
    if (open) applyChatWallpaper(open);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#f4f6f9' : '#0b1118');
    const scheme = document.querySelector('meta[name="color-scheme"]');
    if (scheme) scheme.setAttribute('content', theme === 'light' ? 'light' : 'dark');
    /* Text size and bubble radius are pure CSS variables; restoring them here means every
       entry point (boot, theme switch, a second device) gets the same look. */
    document.body.style.setProperty('--msg-size', readSetting(SIZE_KEY, '15') + 'px');
    document.body.style.setProperty('--bubble-radius', readSetting(RADIUS_KEY, '16') + 'px');
    S.theme = theme;
    S.accent = accent;
  }

  /* Blend two hex colours; used to derive the second accent from the chosen one. */
  function mixHex(a, b, t) {
    const pa = hexToRgb(a);
    const pb = hexToRgb(b);
    if (!pa || !pb) return a;
    const c = (i) => Math.round(pa[i] + (pb[i] - pa[i]) * t);
    return '#' + [c(0), c(1), c(2)].map((v) => v.toString(16).padStart(2, '0')).join('');
  }
  function hexToRgb(hex) {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
    if (!m) return null;
    return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
  }

  function openAppearance() {
    const card = document.createElement('div');
    card.innerHTML = '<h2>Appearance</h2>';

    const themeLabel = document.createElement('div');
    themeLabel.className = 'muted';
    themeLabel.style.margin = '12px 0 6px';
    themeLabel.textContent = 'Theme';
    card.appendChild(themeLabel);

    const seg = document.createElement('div');
    seg.className = 'seg';
    [['dark', 'Dark'], ['amoled', 'AMOLED'], ['light', 'Light']].forEach(([id, label]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.className = readSetting(THEME_KEY, 'dark') === id ? 'active' : '';
      b.addEventListener('click', () => {
        writeSetting(THEME_KEY, id);
        applyTheme(id);
        seg.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      });
      seg.appendChild(b);
    });
    card.appendChild(seg);

    const accentLabel = document.createElement('div');
    accentLabel.className = 'muted';
    accentLabel.style.margin = '16px 0 6px';
    accentLabel.textContent = 'Accent colour';
    card.appendChild(accentLabel);

    const swatches = document.createElement('div');
    swatches.className = 'swatches';
    const activeAccent = readSetting(ACCENT_KEY, 'sky');
    for (const a of ACCENTS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch' + (a.id === activeAccent ? ' active' : '');
      b.style.background = a.color;
      b.title = tr(a.name);
      b.setAttribute('aria-label', tr(a.name));
      b.addEventListener('click', () => {
        writeSetting(ACCENT_KEY, a.id);
        applyTheme(undefined, a.id);
        swatches.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('active', x === b));
      });
      swatches.appendChild(b);
    }
    card.appendChild(swatches);

    const wallLabel = document.createElement('div');
    wallLabel.className = 'muted';
    wallLabel.style.margin = '16px 0 6px';
    wallLabel.textContent = 'Chat wallpaper';
    card.appendChild(wallLabel);

    const walls = document.createElement('div');
    walls.className = 'wall-grid';
    const activeWall = currentWallpaper().id;
    for (const w of WALLPAPERS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'wall' + (w.id === activeWall ? ' active' : '');
      b.title = tr(w.name);
      b.setAttribute('aria-label', tr(w.name));
      b.style.backgroundImage = w.css === 'none' ? 'none' : w.css;
      if (w.id === 'none') b.textContent = tr('None');
      b.addEventListener('click', () => {
        writeSetting(WALL_KEY, w.id);
        applyTheme();
        walls.querySelectorAll('.wall').forEach((x) => x.classList.toggle('active', x === b));
      });
      walls.appendChild(b);
    }
    card.appendChild(walls);

    /* Text size and bubble radius. Both are applied as CSS variables so the whole app follows
       immediately, on every screen, with no re-render. */
    const sizeLabel = document.createElement('div');
    sizeLabel.className = 'muted';
    sizeLabel.style.margin = '18px 0 6px';
    sizeLabel.textContent = 'Message text size';
    card.appendChild(sizeLabel);
    const sizeRow = document.createElement('div');
    sizeRow.className = 'row';
    const sizeValue = document.createElement('span');
    sizeValue.className = 'muted';
    sizeValue.style.minWidth = '48px';
    sizeValue.style.textAlign = 'right';
    const sizeRange = document.createElement('input');
    sizeRange.type = 'range';
    sizeRange.min = '12';
    sizeRange.max = '20';
    sizeRange.step = '1';
    sizeRange.value = readSetting(SIZE_KEY, '15');
    sizeValue.textContent = sizeRange.value + ' px';
    const applySize = (v) => {
      document.body.style.setProperty('--msg-size', v + 'px');
      sizeValue.textContent = v + ' px';
      writeSetting(SIZE_KEY, String(v));
    };
    sizeRange.addEventListener('input', () => applySize(sizeRange.value));
    sizeRow.appendChild(sizeRange);
    sizeRow.appendChild(sizeValue);
    card.appendChild(sizeRow);

    const radiusLabel = document.createElement('div');
    radiusLabel.className = 'muted';
    radiusLabel.style.margin = '16px 0 6px';
    radiusLabel.textContent = 'Bubble corners';
    card.appendChild(radiusLabel);
    const radiusRow = document.createElement('div');
    radiusRow.className = 'row';
    const radiusValue = document.createElement('span');
    radiusValue.className = 'muted';
    radiusValue.style.minWidth = '48px';
    radiusValue.style.textAlign = 'right';
    const radiusRange = document.createElement('input');
    radiusRange.type = 'range';
    radiusRange.min = '4';
    radiusRange.max = '22';
    radiusRange.step = '1';
    radiusRange.value = readSetting(RADIUS_KEY, '16');
    radiusValue.textContent = radiusRange.value + ' px';
    const applyRadius = (v) => {
      document.body.style.setProperty('--bubble-radius', v + 'px');
      radiusValue.textContent = v + ' px';
      writeSetting(RADIUS_KEY, String(v));
    };
    radiusRange.addEventListener('input', () => applyRadius(radiusRange.value));
    radiusRow.appendChild(radiusRange);
    radiusRow.appendChild(radiusValue);
    card.appendChild(radiusRow);

    const folderLabel = document.createElement('div');
    folderLabel.className = 'muted';
    folderLabel.style.margin = '16px 0 6px';
    folderLabel.textContent = 'Folders';
    card.appendChild(folderLabel);

    const folderRow = document.createElement('div');
    folderRow.className = 'row';
    folderRow.appendChild(button('New folder', 'small', () => openFolderEditor(null)));
    if (S.folders.length) {
      folderRow.appendChild(button('Edit “' + S.folders[0].title + '”', 'small ghost', () => openFolderEditor(S.folders[0])));
    }
    card.appendChild(folderRow);

    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.style.marginTop = '16px';
    actions.appendChild(button('Done', 'primary', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* gesture layer: swipe-to-reply, edge-swipe back                       */
  /* ------------------------------------------------------------------ */
  /* Pointer events with a 12 px intent threshold: a mostly-vertical move is left to the
     browser's scroll, and only a clearly horizontal drag moves a bubble. */
  function attachSwipeReply(row, m) {
    if (row._swipe) return;
    row._swipe = true;    let startX = 0;
    let startY = 0;
    let active = false;
    let axis = 0;
    let offset = 0;
    row.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' || e.button !== 0) return;
      if (e.target.closest('a, button, video, audio, input, .poll, .msg-media')) return;
      startX = e.clientX;
      startY = e.clientY;
      active = true;
      axis = 0;
      offset = 0;
    });
    row.addEventListener('pointermove', (e) => {
      if (!active) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!axis) {
        if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
        axis = Math.abs(dx) > Math.abs(dy) ? 1 : 2;
        if (axis === 2) { active = false; return; }
        /* Capture keeps the gesture alive if the finger leaves the row. It throws when the
           pointer id is no longer active (or synthetic), and the swipe still works without it. */
        try { if (row.setPointerCapture) row.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
      /* Only the incoming direction that means "reply": right on a received bubble, left on
         your own. The other direction is damped so it feels like a wall. */
      const toward = m.sender.id === S.me.id ? -1 : 1;
      const drag = Math.max(-96, Math.min(96, dx * toward));
      offset = drag;
      row.style.transform = 'translateX(' + (drag > 0 ? drag : drag * 0.25) * toward + 'px)';
      row.classList.toggle('swipe-reply', drag > 52);
    });
    const finish = () => {
      if (!active) return;
      active = false;
      row.style.transform = '';
      row.classList.remove('swipe-reply');
      if (offset > 52) startReply(m);
      offset = 0;
    };
    row.addEventListener('pointerup', finish);
    row.addEventListener('pointercancel', () => {
      active = false;
      row.style.transform = '';
      row.classList.remove('swipe-reply');
      offset = 0;
    });
  }

  /* Swipe in from the left edge of the chat pane to go back to the list. Only on touch, and
     only the first 24 px of the screen, so it never fights the message list's own gestures. */
  function attachEdgeSwipeBack() {
    const chat = $('chat');
    if (!chat || chat._edgeSwipe) return;
    chat._edgeSwipe = true;
    let startX = 0;
    let startY = 0;
    let tracking = false;
    let engaged = false;
    chat.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      if (!t || t.clientX > 24) return;
      tracking = true;
      engaged = false;
      startX = t.clientX;
      startY = t.clientY;
    }, { passive: true });
    chat.addEventListener('touchmove', (e) => {
      if (!tracking) return;
      const t = e.touches[0];
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;
      if (!engaged) {
        if (Math.abs(dx) < 14 && Math.abs(dy) < 14) return;
        if (Math.abs(dy) > Math.abs(dx) || dx < 0) { tracking = false; return; }
        engaged = true;
      }
      chat.style.transform = 'translateX(' + Math.min(dx, 140) + 'px)';
      chat.style.transition = 'none';
    }, { passive: true });
    const end = (e) => {
      if (!tracking) return;
      tracking = false;
      if (!engaged) return;
      engaged = false;
      const t = e.changedTouches && e.changedTouches[0];
      const dx = t ? t.clientX - startX : 0;
      chat.style.transition = 'transform .18s cubic-bezier(.2,.9,.2,1)';
      chat.style.transform = '';
      if (dx > 70) closeChat();
    };
    chat.addEventListener('touchend', end, { passive: true });
    chat.addEventListener('touchcancel', end, { passive: true });
  }

  /* Save and restore the scroll position around a DOM change that is not a plain append, so
     loading older history never makes the reading position jump. */
  function withScrollAnchor(fn) {
    const el = $('messages');
    const fromBottom = el.scrollHeight - el.scrollTop;
    fn();
    el.scrollTop = el.scrollHeight - fromBottom;
  }

  function renderMessages() {
    setUnreadBelow(0);
    for (const player of activePlayers) {
      try { player.pause(); } catch (e) { /* ignore */ }
    }
    activePlayers.clear();
    const inner = $('messagesInner');
    inner.innerHTML = '';
    S.lastDay = null;
    const all = S.messages.get(S.activeId) || [];
    /* A forum shows one topic at a time. Topic ids are on every message, so filtering the
       cached page is enough; General is the null topic and is what a non-forum chat has. */
    const chat = S.chats.get(S.activeId);
    const list = chat && chat.topicsEnabled && S.activeTopic
      ? all.filter((m) => m.topicId === S.activeTopic || m.type === 'system')
      : all;
    let prev = null;
    for (let i = 0; i < list.length; i += 1) {
      const m = list[i];
      if (m.type === 'system') {
        const sys = document.createElement('div');
        sys.className = 'sys';
        sys.textContent = m.text || '';
        inner.appendChild(sys);
        prev = m;
        continue;
      }
      const day = dayKey(m.createdAt);
      if (day !== S.lastDay) {
        S.lastDay = day;
        const d = document.createElement('div');
        d.className = 'day';
        d.textContent = dayLabel(m.createdAt);
        inner.appendChild(d);
      }
      /* A batch of photos shares an albumId: one mosaic bubble, one row to skip past. */
      const run = albumRunAt(list, i);
      if (run) {
        inner.appendChild(buildAlbumMessage(run));
        prev = run[run.length - 1];
        i += run.length - 1;
        continue;
      }
      inner.appendChild(buildMessage(m, isGrouped(prev, m), tailAt(list, i)));
      prev = m;
    }
    updateTicks();
    registerChannelViews(list);
  }

  function appendMessage(m) {
    const inner = $('messagesInner');
    if (m.type === 'system') {
      const sys = document.createElement('div');
      sys.className = 'sys';
      sys.textContent = m.text || '';
      inner.appendChild(sys);
      return;
    }
    const arr = S.messages.get(S.activeId) || [];
    const idx = arr.findIndex((x) => String(x.id) === String(m.id) ||
      (m.clientId && x.clientId === m.clientId));
    const prev = idx > 0 ? arr[idx - 1] : null;
    const day = dayKey(m.createdAt);
    if (day !== S.lastDay) {
      S.lastDay = day;
      const d = document.createElement('div');
      d.className = 'day';
      d.textContent = dayLabel(m.createdAt);
      inner.appendChild(d);
    }
    /* The message before this one has just stopped being the end of its run. */
    const before = inner.lastElementChild;
    if (prev && before && before.classList.contains('msg') && isGrouped(prev, m)) {
      before.classList.remove('tail');
      before.classList.add('no-tail');
    }
    inner.appendChild(buildMessage(m, isGrouped(prev, m), true));
    updateTicks();
    /* If the user is reading history, the new row lands below the fold and the pill is what
       tells them so. Following the bottom here would fight the scroll position — except for
       the reader's own message, which is always worth jumping to. */
    if (isNearBottom() || m.sender.id === S.me.id) scrollBottom(false);
    else updateJumpPill();
  }

  /* Tail = last of a run from the same sender; that is the only bubble with a pointed corner. */
  function tailAt(arr, idx) {
    return !isGrouped(arr[idx], arr[idx + 1]);
  }

  function findNode(m) {
    const nodes = $('messagesInner').querySelectorAll('.msg');
    for (const node of nodes) {
      if (node.dataset.id === String(m.id)) return node;
      if (m.clientId && node.dataset.cid === m.clientId) return node;
    }
    return null;
  }

  /* Rebuild the open conversation from the in-memory list. Used when a setting changes what
     the bubbles should show (auto-download rules); it reuses the same path as a socket update,
     so grouping, tails and the day dividers stay correct. */
  function repaintHistory() {
    if (!S.activeId) return;
    const arr = S.messages.get(S.activeId) || [];
    const inner = $('messagesInner');
    if (!inner) return;
    const keepTop = inner.scrollTop;
    inner.innerHTML = '';
    let prev = null;
    for (let i = 0; i < arr.length; i += 1) {
      const m = arr[i];
      inner.appendChild(buildMessage(m, isGrouped(prev, m), tailAt(arr, i)));
      prev = m;
    }
    inner.scrollTop = keepTop;
    updateTicks();
  }

  function replaceNode(m) {
    const old = findNode(m);
    const arr = S.messages.get(S.activeId) || [];
    const idx = arr.findIndex((x) => String(x.id) === String(m.id) ||
      (m.clientId && x.clientId === m.clientId));
    const prev = idx > 0 ? arr[idx - 1] : null;
    if (old) old.replaceWith(buildMessage(m, isGrouped(prev, m), tailAt(arr, idx)));
    else appendMessage(m);
    updateTicks();
    registerChannelViews(arr);
  }

  function removeNode(id) {
    const nodes = $('messagesInner').querySelectorAll('.msg');
    for (const node of nodes) {
      if (node.dataset.id === String(id)) { node.remove(); return; }
    }
  }

  function tickState(m, chat) {
    if (!chat || chat.type !== 'dm') return '';
    const other = chat.members.find((x) => x.id !== S.me.id);
    if (!other) return 'sent';
    if (other.lastReadSeq >= m.seq) return 'read';
    if (other.lastDeliveredSeq >= m.seq) return 'delivered';
    return 'sent';
  }

  function updateTicks() {
    const chat = S.chats.get(S.activeId);
    if (!chat) return;
    const arr = S.messages.get(S.activeId) || [];
    const byId = new Map(arr.map((m) => [String(m.id), m]));
    $('messagesInner').querySelectorAll('.msg.out').forEach((node) => {
      const m = byId.get(node.dataset.id);
      const ticks = node.querySelector('.ticks');
      if (!m || !ticks) return;
      ticks.classList.toggle('failed', !!m.failed);
      if (m.failed) {
        ticks.innerHTML = icon('refresh');
        ticks.classList.remove('read');
        ticks.title = tr('Not sent — tap to retry');
        ticks.onclick = (e) => {
          e.stopPropagation();
          retryMessage(m);
        };
        return;
      }
      if (m.pending) {
        ticks.innerHTML = icon('clock');
        ticks.classList.remove('read');
        return;
      }
      const state = tickState(m, chat);
      ticks.innerHTML = icon(state === 'sent' ? 'check' : 'check-check');
      ticks.classList.toggle('read', state === 'read');
    });
  }

  function scrollToMessage(id) {
    const nodes = $('messagesInner').querySelectorAll('.msg');
    for (const node of nodes) {
      if (node.dataset.id === String(id)) {
        node.scrollIntoView({ block: 'center', behavior: 'smooth' });
        node.style.transition = 'box-shadow .3s';
        node.style.boxShadow = '0 0 0 2px rgba(97,169,232,.7)';
        setTimeout(() => { node.style.boxShadow = ''; }, 1200);
        return;
      }
    }
    toast('Message is not in the loaded history');
  }

  /* Channel view counting. A post is read when it has been on screen for a moment, which is
     what a view means; counting at render time would count every post in a long scrollback.
     The observer is re-used across re-renders and the server deduplicates per reader. */
  let viewObserver = null;
  const countedViews = new Set();

  function registerChannelViews(list) {
    const chat = S.chats.get(S.activeId);
    if (!chat || chat.type !== 'channel') return;
    if (typeof IntersectionObserver !== 'function') return;
    if (!viewObserver) {
      viewObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const node = entry.target;
          const id = Number(node.dataset.id);
          if (!id || countedViews.has(id)) continue;
          if (node.classList.contains('out')) { countedViews.add(id); continue; }
          countedViews.add(id);
          api('/api/messages/' + id + '/view', { method: 'POST', body: '{}' })
            .then((res) => {
              if (!res || typeof res.views !== 'number') return;
              const arr2 = S.messages.get(S.activeId) || [];
              const found = arr2.find((x) => Number(x.id) === id);
              if (!found) return;
              found.views = res.views;
              const viewsEl = node.querySelector('.msg-views');
              if (viewsEl) viewsEl.textContent = res.views + (res.views === 1 ? ' view' : ' views');
            })
            .catch(() => {});
        }
      }, { threshold: 0.6 });
    }
    for (const node of $('messagesInner').querySelectorAll('.msg')) {
      if (node.classList.contains('out')) continue;
      if (countedViews.has(Number(node.dataset.id))) continue;
      viewObserver.observe(node);
    }
  }

  /* Self-destruct countdown. One interval for the whole app updates every visible TTL badge;
     a message whose time is up is removed locally and the server's sweeper will delete it for
     everyone. This is the part that makes a secret chat feel like one. */
  let ttlTimer = null;

  function startTtlWatch() {
    if (ttlTimer) return;
    ttlTimer = setInterval(() => {
      const nowTs = Date.now();
      let vanished = false;
      for (const node of $('messagesInner').querySelectorAll('.ttl-mark')) {
        const at = Number(node.dataset.expires);
        if (!Number.isFinite(at)) continue;
        const left = at - nowTs;
        const label = node.querySelector('span');
        if (left <= 0) {
          const row = node.closest('.msg');
          if (row) { row.remove(); vanished = true; }
          continue;
        }
        if (label) label.textContent = left < 60000 ? tr(Math.ceil(left / 1000) + 's') : tr(Math.ceil(left / 60000) + 'm');
      }
      if (vanished) {
        const arr = S.messages.get(S.activeId) || [];
        const keep = arr.filter((m) => !m.expiresAt || m.expiresAt > nowTs);
        if (keep.length !== arr.length) S.messages.set(S.activeId, keep);
      }
    }, 1000);
  }


  function markRead() {
    if (!S.activeId || !S.socket || !S.socket.connected) return;
    const chat = S.chats.get(S.activeId);
    const arr = S.messages.get(S.activeId) || [];
    const last = arr[arr.length - 1];
    if (!chat || !last) return;
    if (last.seq > (chat.lastReadSeq || 0)) {
      S.socket.emit('read', { chatId: chat.id, seq: last.seq });
      chat.lastReadSeq = last.seq;
      chat.unread = 0;
      scheduleChatList();
    }
    /* Reading a chat is the same statement as dismissing its banner. Android posts one
       notification per chat, so cancelling by chat id clears exactly the right rows. */
    if (nativePlugin()) nativeCall('cancelNotification', { chatId: String(chat.id) }, null);
  }

  /* ------------------------------------------------------------------ */
  /* media players                                                       */
  /* ------------------------------------------------------------------ */
  function resample(values, count) {
    if (!values || !values.length) return [];
    const out = [];
    const step = values.length / count;
    for (let i = 0; i < count; i += 1) {
      const from = Math.floor(i * step);
      const to = Math.max(from + 1, Math.floor((i + 1) * step));
      let max = 0;
      for (let j = from; j < to && j < values.length; j += 1) max = Math.max(max, Number(values[j]) || 0);
      out.push(max);
    }
    return out;
  }
  function seedWave(seed, count) {
    let h = 2166136261;
    const str = String(seed || 'nest');
    for (let i = 0; i < str.length; i += 1) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    const out = [];
    for (let i = 0; i < count; i += 1) {
      h = Math.imul(h ^ (i + 1), 2246822519);
      out.push(18 + Math.abs(h % 78));
    }
    return out;
  }
  function waveformValues(media) {
    if (media && Array.isArray(media.waveform) && media.waveform.length) {
      return resample(media.waveform, 44);
    }
    return seedWave(media ? media.id : 'nest', 44);
  }
  function pauseOtherPlayers(except) {
    for (const player of activePlayers) {
      if (player !== except && typeof player.pause === 'function') player.pause();
    }
  }
  function fmtClock(sec) {
    const n = Number(sec);
    const s = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function finiteDuration(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  /* ------------------------------------------------------------------ */
  /* background audio: Media Session + screen wake lock                   */
  /* ------------------------------------------------------------------ */
  /* A voice message that keeps playing with the phone locked is the whole
     point of Media Session: the OS draws the notification/lock-screen card
     from this metadata and routes its buttons back to the element. */
  function setMediaSession(audio, meta) {
    if (!('mediaSession' in navigator) || !window.MediaMetadata) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: meta.title || 'Nest',
        artist: meta.artist || '',
        album: 'Nest',
        artwork: meta.artwork || [],
      });
      navigator.mediaSession.setActionHandler('play', () => { audio.play().catch(() => {}); });
      navigator.mediaSession.setActionHandler('pause', () => audio.pause());
      if (typeof meta.onSeek === 'function') {
        navigator.mediaSession.setActionHandler('seekto', (d) => {
          if (typeof d.seekTime === 'number') meta.onSeek(d.seekTime);
        });
        navigator.mediaSession.setActionHandler('seekbackward', () => {
          meta.onSeek(Math.max(0, audio.currentTime - 10));
        });
        navigator.mediaSession.setActionHandler('seekforward', () => {
          meta.onSeek(Math.min(audio.duration || 1e9, audio.currentTime + 10));
        });
      }
      navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
    } catch (e) { /* unsupported action names throw on older browsers */ }
  }

  /* The screen must not sleep during a call or a long voice note: the OS would suspend
     the tab and drop the WebRTC connection or the playback stream. */
  const wake = { lock: null, want: false };

  async function acquireWakeLock() {
    wake.want = true;
    if (!('wakeLock' in navigator) || wake.lock) return;
    try {
      wake.lock = await navigator.wakeLock.request('screen');
      wake.lock.addEventListener('release', () => { wake.lock = null; });
    } catch (e) {
      wake.lock = null;
    }
  }

  function releaseWakeLock() {
    wake.want = false;
    if (wake.lock) {
      try { wake.lock.release(); } catch (e) { /* ignore */ }
      wake.lock = null;
    }
  }

  /* A wake lock is dropped automatically when the page is hidden, so it has to be
     re-requested on return — but only if something still needs it. */
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && wake.want) acquireWakeLock();
    /* A draft typed just before the phone was locked must not depend on a 700 ms timer that
       the frozen tab never fires. */
    if (document.visibilityState === 'hidden') flushDraft();
  });

  function buildAudioPlayer(url, media, opts) {
    opts = opts || {};
    const wrap = document.createElement('div');
    wrap.className = 'audio-player';
    wrap.addEventListener('pointerdown', (e) => e.stopPropagation());

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ap-btn';
    btn.title = tr('Play');
    btn.innerHTML = icon('play');

    const wave = document.createElement('div');
    wave.className = 'waveform';
    const values = waveformValues(media);
    const bars = values.map((v) => {
      const bar = document.createElement('i');
      bar.style.setProperty('--h', Math.max(10, Math.min(100, v)) + '%');
      wave.appendChild(bar);
      return bar;
    });

    const meta = document.createElement('div');
    meta.className = 'ap-meta';
    const time = document.createElement('span');
    time.className = 'ap-time';
    time.textContent = fmtClock(media && media.duration ? media.duration : 0);
    const speed = document.createElement('button');
    speed.type = 'button';
    speed.className = 'ap-speed';
    speed.title = tr('Playback speed');
    speed.textContent = '1x';
    meta.appendChild(time);
    meta.appendChild(speed);

    wrap.appendChild(btn);
    wrap.appendChild(wave);
    wrap.appendChild(meta);

    const audio = new Audio(url);
    audio.preload = 'metadata';
    audio.setAttribute('playsinline', '');
    let duration = Number(media && media.duration) || 0;
    let seeking = false;
    let speedIndex = 0;
    const speeds = [1, 1.5, 2];
    const player = {
      pause: () => audio.pause(),
      element: audio,
    };
    activePlayers.add(player);

    const paint = () => {
      const total = duration || finiteDuration(audio.duration) || 0;
      const ratio = total ? Math.min(1, audio.currentTime / total) : 0;
      bars.forEach((bar, i) => bar.classList.toggle('on', i / bars.length <= ratio));
    };

    btn.addEventListener('click', () => {
      if (audio.paused) {
        pauseOtherPlayers(player);
        audio.play().catch(() => toast('Could not play audio'));
      } else {
        audio.pause();
      }
    });
    audio.addEventListener('play', () => {
      btn.innerHTML = icon('pause');
      btn.title = tr('Pause');
      setMediaSession(audio, {
        title: opts.title || tr('Voice message'),
        artist: opts.artist || 'Nest',
        artwork: opts.artwork || [],
        onSeek: (t) => { try { audio.currentTime = t; } catch (e) { /* ignore */ } },
      });
    });
    audio.addEventListener('pause', () => {
      btn.innerHTML = icon('play');
      btn.title = tr('Play');
      if ('mediaSession' in navigator && navigator.mediaSession.playbackState === 'playing') {
        navigator.mediaSession.playbackState = 'paused';
      }
    });
    audio.addEventListener('ended', () => {
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'none';
    });
    audio.addEventListener('error', () => {
      btn.innerHTML = icon('play');
      time.textContent = tr('error');
    });
    audio.addEventListener('loadedmetadata', () => {
      duration = finiteDuration(audio.duration) || duration;
      time.textContent = fmtClock(duration);
      paint();
    });
    audio.addEventListener('timeupdate', paint);
    audio.addEventListener('ended', () => {
      audio.currentTime = 0;
      paint();
    });

    const seekAt = (clientX) => {
      const rect = wave.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      const total = duration || finiteDuration(audio.duration) || 0;
      if (!total) return;
      audio.currentTime = total * ratio;
      paint();
    };
    wave.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      seeking = true;
      wave.setPointerCapture(e.pointerId);
      seekAt(e.clientX);
    });
    wave.addEventListener('pointermove', (e) => {
      if (seeking) seekAt(e.clientX);
    });
    wave.addEventListener('pointerup', () => { seeking = false; });
    wave.addEventListener('pointercancel', () => { seeking = false; });

    speed.addEventListener('click', () => {
      speedIndex = (speedIndex + 1) % speeds.length;
      const rate = speeds[speedIndex];
      /* Playing a voice note at 2× must not turn the speaker into a chipmunk; every browser
         that supports the property supports this, and the prefixed one covers old Firefox. */
      audio.preservesPitch = true;
      audio.mozPreservesPitch = true;
      audio.webkitPreservesPitch = true;
      audio.playbackRate = rate;
      speed.textContent = rate + 'x';
    });

    /* On-device transcription lives under the player, and only for voice notes: a music track
       is not something the browser's speech service can help with. A note that already carries
       a transcript (recognised while it was recorded) shows it without asking again. */
    if (opts.voice) addTranscribeButton(wrap, url, media && media.transcript);
    return wrap;
  }

  /* ------------------------------------------------------------------ */
  /* auto-download rules                                                 */
  /* ------------------------------------------------------------------ */
  /* Which attachments load by themselves. Telegram's model: photos always arrive (they are
     small and a chat that does not show them is useless), while video, voice and files wait
     for a tap on mobile data and load on Wi-Fi under a size limit. The rule is per device
     because the answer depends on the connection the device is on, not the account. */
  const AUTO_KEY = 'nest_autodownload';
  const AUTO_DEFAULTS = {
    photos: true,
    videoWifi: true,
    videoMobile: false,
    voiceWifi: true,
    voiceMobile: true,
    filesWifi: false,
    filesMobile: false,
    limitMb: 20,
  };

  function autoRules() {
    const raw = readSetting(AUTO_KEY, '');
    let parsed = null;
    if (raw) { try { parsed = JSON.parse(raw); } catch (e) { parsed = null; } }
    return Object.assign({}, AUTO_DEFAULTS, parsed || {});
  }

  function setAutoRules(next) {
    writeSetting(AUTO_KEY, JSON.stringify(Object.assign(autoRules(), next)));
  }

  /* `navigator.connection` is not everywhere and it is a hint, not a promise; a missing
     `saveData`/`type` means "assume Wi-Fi", which is the less surprising default on a desktop
     that has no idea what it is plugged into. */
  function onMeteredConnection() {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (!conn) return false;
    if (conn.saveData) return true;
    return /^(cellular|2g|3g|slow-2g)$/i.test(String(conn.type || conn.effectiveType || ''));
  }

  function shouldAutoLoad(m, kind) {
    if (!m.media) return true;
    if (S.forceLoad && S.forceLoad.has(String(m.id))) return true;
    const rules = autoRules();
    if (kind === 'photo') return rules.photos !== false;
    const metered = onMeteredConnection();
    const key = kind + (metered ? 'Mobile' : 'Wifi');
    if (!rules[key]) return false;
    /* The size limit applies to the two kinds that can be large; a photo is already capped by
       the upload pipeline and a voice note is a few hundred kilobytes. */
    if (kind !== 'voice' && rules.limitMb) {
      const limit = Number(rules.limitMb) * 1024 * 1024;
      if (m.media.size && m.media.size > limit) return false;
    }
    return true;
  }

  /* The placeholder a withheld attachment shows. Tapping it loads only that message, so a chat
     full of videos still opens instantly on a slow link and the reader chooses what to spend
     their data on. */
  function buildMediaGate(m, kind) {
    const gate = document.createElement('button');
    gate.type = 'button';
    gate.className = 'media-gate';
    const label = document.createElement('span');
    label.className = 'mg-title';
    /* The fallback ("Video", "Photo") is interface text; a real file name is not. */
    if (m.media && m.media.name) label.setAttribute('data-no-i18n', '');
    label.textContent = m.media && m.media.name
      ? m.media.name
      : kind === 'video' ? tr('Video') : kind === 'audio' ? tr('Audio') : kind === 'voice' ? tr('Voice message') : tr('Photo');
    const sub = document.createElement('span');
    sub.className = 'mg-sub';
    sub.textContent = tr('Tap to download') + (m.media && m.media.size ? ' · ' + tr(fmtSize(m.media.size)) : '');
    const ic = document.createElement('span');
    ic.className = 'mg-icon';
    ic.innerHTML = icon(kind === 'audio' || kind === 'voice' ? 'download' : kind === 'video' ? 'film' : 'image');
    gate.appendChild(ic);
    gate.appendChild(label);
    gate.appendChild(sub);
    gate.addEventListener('click', (e) => {
      e.stopPropagation();
      /* One message is exempted, then the bubble is rebuilt. Nothing else changes, so the
         exemption does not leak into the next render of a different message. */
      S.forceLoad.add(String(m.id));
      replaceNode(m);
    });
    return gate;
  }

  function buildVideoPlayer(url, media) {
    const wrap = document.createElement('div');
    wrap.className = 'video-player';
    wrap.addEventListener('pointerdown', (e) => e.stopPropagation());

    const video = document.createElement('video');
    video.src = url;
    video.playsInline = true;
    video.preload = 'metadata';
    /* The poster is the server's still frame, so the bubble shows the video's content before
       any bytes are decoded and a scroll past a dozen videos costs almost nothing. */
    video.poster = url + '?thumb=1';
    if (media && media.width && media.height) {
      video.style.aspectRatio = media.width + ' / ' + media.height;
    }

    const overlay = document.createElement('div');
    overlay.className = 'vp-overlay';
    const big = document.createElement('button');
    big.type = 'button';
    big.className = 'vp-big';
    big.title = tr('Play');
    big.innerHTML = icon('play');
    big.querySelector('svg').classList.add('fill');
    overlay.appendChild(big);

    const controls = document.createElement('div');
    controls.className = 'vp-controls';
    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'icon-btn';
    playBtn.innerHTML = icon('play');
    const range = document.createElement('input');
    range.type = 'range';
    range.min = '0';
    range.max = '1000';
    range.value = '0';
    range.className = 'vp-range';
    const time = document.createElement('span');
    time.className = 'vp-time';
    time.textContent = '0:00';
    const muteBtn = document.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'icon-btn vp-mute';
    muteBtn.innerHTML = icon('volume');
    const fsBtn = document.createElement('button');
    fsBtn.type = 'button';
    fsBtn.className = 'icon-btn';
    fsBtn.innerHTML = icon('maximize');
    controls.appendChild(playBtn);
    controls.appendChild(range);
    controls.appendChild(time);
    controls.appendChild(muteBtn);
    controls.appendChild(fsBtn);

    wrap.appendChild(video);
    wrap.appendChild(overlay);
    wrap.appendChild(controls);

    let duration = Number(media && media.duration) || 0;
    let hideTimer = null;
    const player = { pause: () => video.pause(), element: video };
    activePlayers.add(player);

    const paintTime = () => {
      const total = duration || finiteDuration(video.duration) || 0;
      const cur = video.currentTime || 0;
      if (!range.matches(':active')) range.value = total ? String(Math.round((cur / total) * 1000)) : '0';
      time.textContent = fmtClock(cur) + ' / ' + fmtClock(total);
    };
    const toggle = () => {
      if (video.paused) {
        pauseOtherPlayers(player);
        video.play().catch(() => toast('Could not play video'));
      } else {
        video.pause();
      }
    };
    const setPlaying = (playing) => {
      wrap.classList.toggle('playing', playing);
      playBtn.innerHTML = icon(playing ? 'pause' : 'play');
      big.innerHTML = icon(playing ? 'pause' : 'play');
      big.querySelector('svg').classList.add('fill');
      if (playing) {
        wrap.classList.remove('controls-off');
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => {
          if (!video.paused) wrap.classList.add('controls-off');
        }, 2600);
      } else {
        wrap.classList.remove('controls-off');
      }
    };

    video.addEventListener('click', toggle);
    big.addEventListener('click', toggle);
    playBtn.addEventListener('click', toggle);
    video.addEventListener('play', () => setPlaying(true));
    video.addEventListener('pause', () => setPlaying(false));
    video.addEventListener('timeupdate', paintTime);
    video.addEventListener('loadedmetadata', () => {
      duration = finiteDuration(video.duration) || duration;
      paintTime();
    });
    video.addEventListener('ended', () => {
      setPlaying(false);
      video.currentTime = 0;
      paintTime();
    });
    video.addEventListener('volumechange', () => {
      muteBtn.innerHTML = icon(video.muted || video.volume === 0 ? 'volume-x' : 'volume');
    });
    range.addEventListener('input', () => {
      const total = duration || finiteDuration(video.duration) || 0;
      if (!total) return;
      video.currentTime = (Number(range.value) / 1000) * total;
      paintTime();
    });
    range.addEventListener('change', () => {
      if (video.paused && Number(range.value) < 1000) {
        // seeking should not auto-play; keep the frame visible
        wrap.classList.remove('playing');
      }
    });
    muteBtn.addEventListener('click', () => {
      video.muted = !video.muted;
    });
    fsBtn.addEventListener('click', () => {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else if (wrap.requestFullscreen) wrap.requestFullscreen().catch(() => {});
      else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
    });

    return wrap;
  }

  function buildVideoNote(url, media) {
    const wrap = document.createElement('div');
    wrap.className = 'video-note';
    wrap.addEventListener('pointerdown', (e) => e.stopPropagation());

    const video = document.createElement('video');
    video.src = url;
    video.playsInline = true;
    video.preload = 'metadata';
    /* The poster is the server's still frame, so the bubble shows the video's content before
       any bytes are decoded and a scroll past a dozen videos costs almost nothing. */
    video.poster = url + '?thumb=1';
    video.loop = false;

    const ring = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    ring.setAttribute('class', 'vn-ring');
    ring.setAttribute('viewBox', '0 0 100 100');
    const track = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    track.setAttribute('cx', '50');
    track.setAttribute('cy', '50');
    track.setAttribute('r', '48');
    const progress = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    progress.setAttribute('cx', '50');
    progress.setAttribute('cy', '50');
    progress.setAttribute('r', '48');
    progress.setAttribute('class', 'on');
    progress.setAttribute('pathLength', '100');
    progress.setAttribute('stroke-dasharray', '100');
    progress.setAttribute('stroke-dashoffset', '100');
    ring.appendChild(track);
    ring.appendChild(progress);

    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'vn-play';
    play.title = tr('Play video message');
    const badge = document.createElement('span');
    badge.className = 'vn-badge';
    badge.innerHTML = icon('play');
    badge.querySelector('svg').classList.add('fill');
    play.appendChild(badge);

    const mute = document.createElement('button');
    mute.type = 'button';
    mute.className = 'vn-mute';
    mute.title = tr('Mute');
    mute.innerHTML = icon('volume');

    const time = document.createElement('span');
    time.className = 'vn-time';
    time.textContent = fmtClock(media && media.duration ? media.duration : 0);

    /* Tap the circle to expand (unmute + play); tap again or the corner button to collapse. */
    const collapse = document.createElement('button');
    collapse.type = 'button';
    collapse.className = 'vn-collapse';
    collapse.title = tr('Collapse');
    collapse.innerHTML = icon('collapse');

    wrap.appendChild(video);
    wrap.appendChild(ring);
    wrap.appendChild(play);
    wrap.appendChild(mute);
    wrap.appendChild(collapse);
    wrap.appendChild(time);

    let duration = Number(media && media.duration) || 0;
    const player = { pause: () => video.pause(), element: video };
    activePlayers.add(player);

    const paint = () => {
      const total = duration || finiteDuration(video.duration) || 0;
      const ratio = total ? Math.min(1, video.currentTime / total) : 0;
      progress.setAttribute('stroke-dashoffset', String(100 - ratio * 100));
      time.textContent = fmtClock(Math.max(0, total - video.currentTime));
    };
    const toggle = () => {
      if (video.paused) {
        pauseOtherPlayers(player);
        video.play().catch(() => toast('Could not play video message'));
      } else {
        video.pause();
      }
    };

    /* Compact view: muted preview inside the bubble. Tap expands the circle over the whole
       screen and unmutes; tap the circle again (or the backdrop) to collapse. Playback
       position is kept, so collapsing never restarts the clip. */
    let backdrop = null;
    let saveStyle = null;

    const setExpanded = (on) => {
      if (wrap.classList.contains('expanded') === on) return;
      wrap.classList.toggle('expanded', on);
      if (on) {
        /* Park the node in <body> so no ancestor can clip the fixed overlay. */
        saveStyle = { parent: wrap.parentNode, next: wrap.nextSibling, cssText: wrap.style.cssText };
        document.body.appendChild(wrap);
        backdrop = document.createElement('div');
        backdrop.className = 'vn-backdrop';
        backdrop.addEventListener('click', () => setExpanded(false));
        document.body.appendChild(backdrop);
        document.body.classList.add('vn-open');
        video.muted = false;
        mute.innerHTML = icon('volume');
        mute.title = tr('Mute');
        if (navigator.vibrate) { try { navigator.vibrate(8); } catch (err) { /* ignore */ } }
        if (video.paused) {
          pauseOtherPlayers(player);
          video.play().catch(() => {});
        }
      } else {
        if (backdrop) { backdrop.remove(); backdrop = null; }
        document.body.classList.remove('vn-open');
        video.muted = true;
        mute.innerHTML = icon('volume-x');
        mute.title = tr('Unmute');
        if (saveStyle && saveStyle.parent) {
          wrap.style.cssText = saveStyle.cssText;
          if (saveStyle.next && saveStyle.next.parentNode === saveStyle.parent) {
            saveStyle.parent.insertBefore(wrap, saveStyle.next);
          } else {
            saveStyle.parent.appendChild(wrap);
          }
        }
        saveStyle = null;
      }
    };

    const onCircleTap = (e) => {
      e.stopPropagation();
      e.preventDefault();
      setExpanded(!wrap.classList.contains('expanded'));
    };

    play.addEventListener('click', onCircleTap);
    video.addEventListener('click', onCircleTap);
    collapse.addEventListener('click', (e) => {
      e.stopPropagation();
      setExpanded(false);
    });
    document.addEventListener('keydown', function escClose(ev) {
      if (ev.key === 'Escape' && wrap.classList.contains('expanded')) {
        setExpanded(false);
        document.removeEventListener('keydown', escClose);
      }
    });

    video.addEventListener('play', () => {
      wrap.classList.add('playing');
      badge.innerHTML = icon('pause');
      badge.querySelector('svg').classList.add('fill');
    });
    video.addEventListener('pause', () => {
      wrap.classList.remove('playing');
      badge.innerHTML = icon('play');
      badge.querySelector('svg').classList.add('fill');
    });
    video.addEventListener('timeupdate', paint);
    video.addEventListener('loadedmetadata', () => {
      duration = finiteDuration(video.duration) || duration;
      time.textContent = fmtClock(duration);
      paint();
    });
    video.addEventListener('ended', () => {
      wrap.classList.remove('playing');
      progress.setAttribute('stroke-dashoffset', '100');
      time.textContent = fmtClock(duration);
      setExpanded(false);
    });
    mute.addEventListener('click', (e) => {
      e.stopPropagation();
      video.muted = !video.muted;
      mute.innerHTML = icon(video.muted ? 'volume-x' : 'volume');
      mute.title = tr(video.muted ? 'Unmute' : 'Mute');
    });

    /* Telegram-style: the small circle plays a silent preview as soon as it scrolls into
       view, so a video message reads as a moving avatar rather than a still. Sound only
       starts when the circle is expanded. */
    video.muted = true;
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            if (video.paused && !wrap.classList.contains('expanded')) {
              video.play().then(() => { video.pause(); video.currentTime = 0; }).catch(() => {});
            }
          }
        }
      }, { threshold: 0.6 });
      io.observe(wrap);
    }
    /* A video message carries speech too. The note's soundtrack is routed into recognition as
       a media track — no playback involved. */
    addTranscribeButton(wrap, url, media && media.transcript);
    return wrap;
  }

  function fileIconFor(media) {
    const mime = String((media && media.mime) || '');
    const name = String((media && media.name) || '');
    if (/^image\//.test(mime)) return 'image';
    if (/^video\//.test(mime)) return 'film';
    if (/^audio\//.test(mime)) return 'music';
    if (/\.(txt|md|json|js|css|html?|csv|log|xml|ya?ml)$/i.test(name)) return 'file';
    return 'file';
  }

  function buildFileCard(m) {
    const media = m.media;
    const card = document.createElement('div');
    card.className = 'file-card';
    card.setAttribute('role', 'button');
    card.tabIndex = 0;
    card.title = tr('Open preview');

    const ic = document.createElement('div');
    ic.className = 'file-icon';
    ic.innerHTML = icon(fileIconFor(media));
    ic.querySelector('svg').classList.remove('ic');
    ic.querySelector('svg').classList.add('ic');

    const meta = document.createElement('div');
    meta.className = 'file-meta';
    const name = document.createElement('div');
    name.className = 'file-name';
    name.setAttribute('data-no-i18n', '');
    name.textContent = media.name || tr('File');
    const size = document.createElement('div');
    size.className = 'file-size';
    size.textContent = tr(fmtSize(media.size));
    meta.appendChild(name);
    meta.appendChild(size);

    const dl = document.createElement('button');
    dl.type = 'button';
    dl.className = 'icon-btn';
    dl.title = tr('Download');
    dl.innerHTML = icon('download');
    dl.addEventListener('click', (e) => {
      e.stopPropagation();
      downloadMedia('/media/' + media.id, media.name || 'file');
    });

    card.appendChild(ic);
    card.appendChild(meta);
    card.appendChild(dl);
    const open = () => openFilePreview(m);
    card.addEventListener('click', open);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
    });
    return card;
  }

  function isTextMedia(media) {
    const mime = String((media && media.mime) || '');
    const name = String((media && media.name) || '');
    return /^text\//.test(mime) || /\.(txt|md|json|js|css|html?|csv|log|xml|ya?ml|ini|conf)$/i.test(name);
  }

  async function openFilePreview(m) {
    const media = m && m.media;
    if (!media) return;
    const url = '/media/' + media.id;
    const card = document.createElement('div');
    const title = document.createElement('h2');
    title.setAttribute('data-no-i18n', '');
    title.textContent = media.name || tr('File');
    card.appendChild(title);
    const subtitle = document.createElement('p');
    subtitle.className = 'muted';
    subtitle.style.marginTop = '-6px';
    subtitle.textContent = tr(fmtSize(media.size)) + (media.mime ? ' · ' + media.mime : '');
    card.appendChild(subtitle);

    if (media.kind === 'image') {
      const img = document.createElement('img');
      img.src = url;
      img.alt = media.name || tr('Photo');
      img.style.cssText = 'display:block;max-width:100%;max-height:60dvh;margin:0 auto;border-radius:12px;cursor:zoom-in';
      img.addEventListener('click', () => openLightbox(url));
      card.appendChild(img);
    } else if (media.kind === 'video' || media.kind === 'video_note') {
      const player = media.kind === 'video_note'
        ? buildVideoNote(url, media)
        : buildVideoPlayer(url, media);
      player.style.margin = '10px auto 0';
      card.appendChild(player);
    } else if (media.kind === 'voice' || /^audio\//.test(media.mime || '')) {
      card.appendChild(buildAudioPlayer(url, media, { audio: true }));
    } else if (isTextMedia(media)) {
      const pre = document.createElement('pre');
      pre.className = 'text-preview';
      pre.style.cssText = 'max-height:52dvh;overflow:auto;margin:10px 0 0;padding:12px;background:rgba(11,17,24,.7);border:1px solid var(--line);border-radius:10px;font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere';
      pre.textContent = tr('Loading…');
      card.appendChild(pre);
      try {
        const res = await fetch(url, {
          headers: S.token ? { Authorization: 'Bearer ' + S.token } : {},
        });
        if (!res.ok) throw new Error('Preview failed');
        const text = await res.text();
        pre.textContent = text.slice(0, 250000) + (text.length > 250000 ? '\n\n' + tr('… preview truncated') : '');
      } catch (err) {
        pre.textContent = tr('Could not load text preview. Download the file instead.');
      }
    } else {
      const box = document.createElement('div');
      box.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:10px;padding:24px 10px;color:var(--muted)';
      box.innerHTML = icon(fileIconFor(media));
      box.querySelector('svg').style.cssText = 'width:54px;height:54px';
      const p = document.createElement('p');
      p.textContent = tr('Preview is not available for this type.');
      box.appendChild(p);
      card.appendChild(box);
    }

    const actions = document.createElement('div');
    actions.className = 'actions';
    const dl = document.createElement('a');
    dl.className = 'btn ghost';
    dl.href = url;
    dl.download = media.name || 'file';
    dl.innerHTML = icon('download') + ' ' + esc(tr('Download'));
    dl.style.textDecoration = 'none';
    dl.addEventListener('click', (e) => {
      e.preventDefault();
      downloadMedia(url, media.name || 'file');
    });
    actions.appendChild(dl);
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card, true);
  }

  function anchorDownload(url, name) {
    const a = document.createElement('a');
    a.href = url;
    a.download = name || 'file';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  /* On Android the WebView ignores `download` for a cross-origin response that needs a
     bearer token, so the file simply never appears. DownloadManager takes the URL *and* the
     Authorization header, shows progress in the notification shade and writes to Downloads.
     The anchor stays as the browser/desktop fallback. */
  function downloadMedia(url, name) {
    const target = window.nestUrl ? window.nestUrl(url) : url;
    if (nativePlugin() && /^https?:/i.test(target)) {
      nativeCall('downloadFile', {
        url: target,
        name: name || 'file',
        token: S.token,
      }, { started: false }).then((res) => {
        if (res && res.started) toast('Downloading…');
        else anchorDownload(target, name);
      }).catch(() => anchorDownload(target, name));
      return;
    }
    anchorDownload(target, name);
  }

  function openLightbox(url) {
    const lb = $('lightbox');
    $('lightboxImg').src = url;
    lb.hidden = false;
  }

  /* ------------------------------------------------------------------ */
  /* attachments / preview                                               */
  /* ------------------------------------------------------------------ */
  function clipboardFiles(event) {
    const dt = event && event.clipboardData;
    if (!dt) return [];
    if (dt.files && dt.files.length) return Array.from(dt.files);
    const out = [];
    const items = dt.items || [];
    for (const item of items) {
      if (item.kind === 'file' && item.type && item.type.indexOf('image/') === 0) {
        const file = item.getAsFile();
        if (file) out.push(file);
      }
    }
    return out;
  }

  function attachmentKindFor(file) {
    if (!file) return 'file';
    if (/^image\//.test(file.type)) return 'image';
    if (/^video\//.test(file.type)) return 'video';
    if (/^audio\//.test(file.type)) return 'audio';
    return 'file';
  }

  function probeAttachment(item) {
    return new Promise((resolve) => {
      if (item.kind === 'image') {
        const img = new Image();
        img.onload = () => { item.width = img.naturalWidth; item.height = img.naturalHeight; resolve(item); };
        img.onerror = () => resolve(item);
        img.src = item.url;
      } else if (item.kind === 'video' || item.kind === 'video_note' || item.kind === 'audio') {
        const el = document.createElement(item.kind === 'audio' ? 'audio' : 'video');
        el.preload = 'metadata';
        el.onloadedmetadata = () => {
          item.duration = Math.round(el.duration || 0);
          item.width = el.videoWidth || null;
          item.height = el.videoHeight || null;
          resolve(item);
        };
        el.onerror = () => resolve(item);
        el.src = item.url;
      } else {
        resolve(item);
      }
    });
  }

  async function addPendingFiles(files, forceKind) {
    if (!S.activeId) return toast('Open a chat first');
    const list = Array.from(files || []).slice(0, 10);
    if (!list.length) return;
    const added = [];
    for (const file of list) {
      let kind = forceKind || attachmentKindFor(file);
      if (kind === 'image' && !/^image\/(png|jpeg|gif|webp|avif)$/.test(file.type)) {
        kind = 'file';
      }
      if (kind === 'video_note' && !/^video\//.test(file.type)) {
        toast('Choose a video for a video message');
        continue;
      }
      const limit = LIMITS[kind] || LIMITS.file;
      if (file.size > limit) {
        toast((file.name || tr('File')) + ' is too large (max ' + fmtSize(limit) + ')');
        continue;
      }
      const item = {
        id: uid(),
        file,
        kind,
        name: file.name || (kind === 'video_note' ? 'video-message' : kind),
        url: URL.createObjectURL(file),
        size: file.size,
      };
      await probeAttachment(item);
      S.pending.push(item);
      added.push(item);
    }
    if (added.length) openAttachmentPreview();
  }

  function addPendingBlob(blob, kind, name, extra) {
    if (!S.activeId) return;
    const item = {
      id: uid(),
      file: new File([blob], name, { type: blob.type || 'application/octet-stream' }),
      kind,
      name,
      url: URL.createObjectURL(blob),
      size: blob.size,
      duration: extra && extra.duration,
      width: extra && extra.width,
      height: extra && extra.height,
      waveform: extra && extra.waveform,
    };
    S.pending.push(item);
    openAttachmentPreview();
  }

  function openAttachmentPreview() {
    if (!S.pending.length) {
      if (!$('modal').hidden) closeModal();
      return;
    }
    const card = document.createElement('div');
    const h2 = document.createElement('h2');
    h2.textContent = S.pending.length === 1 ? 'Send attachment' : 'Send ' + S.pending.length + ' attachments';
    card.appendChild(h2);

    const list = document.createElement('div');
    list.className = 'preview-list';
    S.pending.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'preview-item';
      const thumb = document.createElement('div');
      thumb.className = 'preview-thumb';
      if (item.kind === 'image') {
        const img = document.createElement('img');
        img.src = item.url;
        img.alt = '';
        thumb.appendChild(img);
      } else if (item.kind === 'video' || item.kind === 'video_note') {
        const vid = document.createElement('video');
        vid.src = item.url;
        vid.muted = true;
        vid.playsInline = true;
        vid.preload = 'metadata';
        thumb.appendChild(vid);
      } else if (item.kind === 'audio') {
        thumb.innerHTML = icon('music');
      } else {
        thumb.innerHTML = icon(fileIconFor(item));
      }
      const info = document.createElement('div');
      info.className = 'preview-info';
      const name = document.createElement('div');
      name.className = 'preview-name';
      name.setAttribute('data-no-i18n', '');
      name.textContent = item.name || tr('File');
      const size = document.createElement('div');
      size.className = 'preview-size';
      size.textContent = tr(fmtSize(item.size)) + (item.duration ? ' · ' + fmtDuration(item.duration) : '');
      info.appendChild(name);
      info.appendChild(size);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'preview-remove';
      remove.title = tr('Remove');
      remove.innerHTML = icon('x');
      remove.addEventListener('click', () => {
        S.pending = S.pending.filter((p) => p.id !== item.id);
        if (item.url) URL.revokeObjectURL(item.url);
        if (!S.pending.length) {
          S.pendingCaption = '';
          closeModal();
          return;
        }
        openAttachmentPreview();
      });
      row.appendChild(thumb);
      row.appendChild(info);
      row.appendChild(remove);
      list.appendChild(row);
    });
    card.appendChild(list);

    const caption = document.createElement('textarea');
    caption.id = 'previewCaption';
    caption.className = 'preview-caption';
    caption.placeholder = 'Add a caption…';
    caption.maxLength = 4000;
    caption.rows = 2;
    const previous = $('previewCaption');
    caption.value = previous ? previous.value : S.pendingCaption;
    caption.addEventListener('input', () => { S.pendingCaption = caption.value; });
    card.appendChild(caption);

    /* View-once applies to the attachment, so it belongs on the preview card, not in the
       attach sheet. Turning it on for text-only messages is meaningless and is refused
       server-side anyway. */
    const onceOnly = S.pending.every((p) => p.kind === 'image' || p.kind === 'video');
    const hasVisual = S.pending.some((p) => p.kind === 'image' || p.kind === 'video');
    if (!onceOnly) COMPOSER.viewOnce = false;
    if (!hasVisual) COMPOSER.spoiler = false;
    if (onceOnly && S.pending.length) {
      const onceRow = document.createElement('label');
      onceRow.className = 'check';
      onceRow.style.margin = '4px 0 8px';
      const onceCb = document.createElement('input');
      onceCb.type = 'checkbox';
      onceCb.checked = !!COMPOSER.viewOnce;
      onceCb.addEventListener('change', () => { COMPOSER.viewOnce = onceCb.checked; });
      onceRow.appendChild(onceCb);
      onceRow.appendChild(document.createTextNode(' Send as view-once'));
      card.appendChild(onceRow);
    }

    /* Spoiler: the attachment arrives blurred and is revealed with a tap. Only visual media
       can be spoiled; blurring a PDF makes no sense. */
    if (hasVisual) {
      const spRow = document.createElement('label');
      spRow.className = 'check';
      spRow.style.margin = '0 0 8px';
      const spCb = document.createElement('input');
      spCb.type = 'checkbox';
      spCb.checked = !!COMPOSER.spoiler;
      spCb.addEventListener('change', () => { COMPOSER.spoiler = spCb.checked; });
      spRow.appendChild(spCb);
      spRow.appendChild(document.createTextNode(' Hide with a spoiler'));
      card.appendChild(spRow);
    }

    const actions = document.createElement('div');
    actions.className = 'preview-actions';
    const more = button('Add more', 'ghost', () => $('fileInput').click());
    const spacer = document.createElement('span');
    spacer.className = 'spacer';
    const cancel = button('Cancel', '', () => {
      closeModal();
      cancelPending();
    });
    const send = button('Send', 'primary', sendPending);
    actions.appendChild(more);
    actions.appendChild(spacer);
    actions.appendChild(cancel);
    actions.appendChild(send);
    card.appendChild(actions);

    openModal(card);
    /* Clearing is handled here for every dismissal path (Cancel, Escape, backdrop). */
    modalCancel = cancelPending;
    setTimeout(() => caption.focus(), 80);
  }

  async function uploadMedia(blob, kind, name, extra, chatId) {
    const target = chatId || S.activeId;
    if (!target) throw new Error('Open a chat first');
    const params = new URLSearchParams({ kind, name: name || 'file' });
    if (extra) {
      if (extra.duration) params.set('duration', String(extra.duration));
      if (extra.width) params.set('width', String(extra.width));
      if (extra.height) params.set('height', String(extra.height));
      if (extra.waveform && extra.waveform.length) params.set('waveform', extra.waveform.join(','));
      /* Recognised on this device while the note was recorded. Sent as a query parameter so the
         single-shot route needs no second request; empty means "not transcribed". */
      if (extra.transcript) params.set('transcript', String(extra.transcript).slice(0, 4000));
    }
    const res = await fetch('/api/chats/' + target + '/upload?' + params.toString(), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + S.token,
        'Content-Type': blob.type || 'application/octet-stream',
      },
      body: blob,
    });
    let data = {};
    try { data = await res.json(); } catch (e) { data = {}; }
    if (!res.ok) {
      /* 413 means the server limit is lower than the client's copy of it; 401 means the
         session died mid-upload. Both deserve a real message, not "Upload failed". */
      if (res.status === 413) throw new Error('File too large for this server');
      if (res.status === 415) throw new Error(data.error || 'Unsupported media format');
      throw new Error(data.error || 'Upload failed (' + res.status + ')');
    }
    return data.media;
  }

  async function uploadSticker(file) {
    const params = new URLSearchParams({ name: file.name || 'sticker' });
    const res = await fetch('/api/stickers/upload?' + params.toString(), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + S.token,
        'Content-Type': file.type || 'application/octet-stream',
      },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Upload failed');
    return data.media;
  }

  async function sendMediaMessage(media, type, text, replyTo, chatId, opts) {
    const target = chatId || S.activeId;
    if (!target) throw new Error('Open a chat first');
    const flags = opts || takeComposerFlags();
    /* A scheduled send is armed by the schedule picker and consumed here, exactly like the
       text path: the server parks the row and fires it later, so this call returns no
       message and the caller must not wait for one. An album captures the time once for the
       whole batch (sendPending passes it down), otherwise the second photo would send now. */
    const scheduledAt = 'scheduledAt' in flags ? flags.scheduledAt : COMPOSER.scheduleAt;
    if (COMPOSER.scheduleAt) COMPOSER.scheduleAt = null;
    const payload = {
      chatId: target,
      type,
      text: text || null,
      mediaId: media.id,
      replyTo: replyTo || null,
      clientId: uid(),
      silent: !!flags.silent,
      effect: flags.effect || null,
      viewOnce: !!flags.viewOnce,
      spoiler: !!flags.spoiler,
      albumId: flags.albumId || null,
      topicId: S.activeTopic || null,
    };
    if (scheduledAt) {
      /* Over REST, not the socket: the reply is `{scheduled}`, which the socket ack path below
         has no shape for. One request, one answer. */
      const res = await api('/api/chats/' + target + '/messages', {
        method: 'POST',
        body: JSON.stringify(Object.assign({}, payload, { scheduledAt })),
      });
      return res.scheduled || null;
    }
    if (S.socket && S.socket.connected) {
      return new Promise((resolve, reject) => {
        S.socket.emit('message:send', payload, (ack) => {
          if (ack && ack.ok) resolve(ack.message);
          else reject(new Error((ack && ack.error) || 'Send failed'));
        });
      });
    }
    const res = await api('/api/chats/' + target + '/messages', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.message;
  }

  /* Send a recorded blob straight to the chat. Voice notes and video notes never go through
     the attachment preview: Telegram-like behaviour is "release → it is in the chat", and
     the preview card was the place where slow mobile uploads looked like a failure. */
  async function sendRecordedBlob(blob, kind, name, extra, opts) {
    const chatId = S.activeId;
    if (!chatId) return toast('Open a chat first');
    const label = kind === 'video_note' ? 'Video message' : kind === 'voice' ? 'Voice message' : 'File';
    const pendingRow = showOutgoingPlaceholder(kind, name || tr('File'));
    S.uploading += 1;
    try {
      const media = await uploadMedia(blob, kind, name, extra);
      await sendMediaMessage(media, kind === 'voice' ? 'voice' : kind === 'video_note' ? 'video_note' : kind, '', null, chatId, opts || null);
    } catch (err) {
      toast(tr(label) + ': ' + tr(err.message || 'upload failed'));
    } finally {
      S.uploading -= 1;
      removeOutgoingPlaceholder(pendingRow);
    }
  }

  /* A tiny "Uploading…" bubble so a slow 3G upload is visibly in progress instead of looking
     like the message vanished. It is removed as soon as the real message arrives. */
  function showOutgoingPlaceholder(kind, name) {
    const inner = $('messagesInner');
    if (!inner) return null;
    const row = document.createElement('div');
    row.className = 'msg out pending-upload';
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    const spin = document.createElement('span');
    spin.className = 'spin';
    bubble.appendChild(spin);
    /* The bubble is skipped by the DOM translator as message content, so the status label
       has to be localized explicitly; a file name is user content and stays untouched. */
    let status = 'Uploading…';
    if (kind === 'image') status = 'Uploading photo…';
    else if (kind === 'video') status = 'Uploading video…';
    const label = document.createElement('span');
    label.textContent = ' ' + tr(status);
    bubble.appendChild(label);
    if (kind !== 'image' && kind !== 'video' && name) {
      const fileName = document.createElement('span');
      fileName.setAttribute('data-no-i18n', '');
      fileName.textContent = ' ' + name;
      bubble.appendChild(fileName);
    }
    row.appendChild(bubble);
    inner.appendChild(row);
    $('messages').scrollTop = $('messages').scrollHeight;
    return row;
  }
  function removeOutgoingPlaceholder(row) {
    if (row && row.parentNode) row.parentNode.removeChild(row);
  }

  async function sendPending() {
    const items = S.pending.slice();
    if (!items.length) return;
    const captionEl = $('previewCaption');
    const caption = captionEl ? captionEl.value.trim() : '';
    const reply = S.reply;
    const replyQuote = S.replyQuote;
    /* Captured before the loop clears composer state: every attachment in one batch keeps
       the flags that were on the preview card when Send was tapped. The schedule time is
       read once here, so the whole album is parked for the same instant instead of the first
       item being scheduled and the rest sent immediately. */
    const flags = takeComposerFlags();
    if (COMPOSER.scheduleAt) {
      flags.scheduledAt = COMPOSER.scheduleAt;
      COMPOSER.scheduleAt = null;
    }
    const scheduled = !!flags.scheduledAt;
    S.pending = [];
    closeModal();
    clearComposerContext();
    const chatId = S.activeId;

    /* Two or more visual attachments in one send become a single album: the server groups
       them by albumId and the chat draws them as one mosaic bubble. A file mixed into the
       batch keeps its own bubble but still shares the caption batch. */
    const visual = items.filter((it) => it.kind === 'image' || it.kind === 'video');
    const albumId = visual.length > 1 ? 'alb-' + uid() : null;
    let captionUsed = false;
    let replyUsed = false;
    const failed = [];
    let firstError = '';

    S.uploading += items.length;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      let kind = item.kind;
      let blob = item.file;
      let name = item.name;
      let extra = {
        duration: item.duration,
        width: item.width,
        height: item.height,
        waveform: item.waveform,
      };
      let type = kind;
      const isVisual = kind === 'image' || kind === 'video';
      const row = showOutgoingPlaceholder(kind, name || tr('File'));
      let sent = false;
      try {
        if (kind === 'image' && item.file.type !== 'image/gif' && /^image\/(png|jpeg|webp|avif)$/.test(item.file.type)) {
          try {
            const out = await compressImage(item.file);
            blob = out.blob;
            name = (item.name || 'image').replace(/\.[^.]+$/, '') + '.jpg';
            extra.width = out.width;
            extra.height = out.height;
          } catch (err) {
            // fall back to the original image
          }
        }
        if (kind === 'image' && !/^image\/(png|jpeg|gif|webp|avif)$/.test(blob.type || '')) {
          kind = 'file';
          type = 'file';
        }
        if (kind === 'audio') type = 'audio';
        /* The caption and reply ride on the first item; repeating them under every photo of an
           album would print them four times. They are only consumed once the message really
           arrived, so a failed first item leaves them for the retry. */
        const text = !captionUsed && caption ? caption : '';
        const replyTo = !replyUsed && reply ? reply.id : null;
        const media = await uploadChunked(blob, kind, name, Object.assign({}, extra, {
          onProgress: (ratio) => paintUploadRing(row, ratio),
        }), chatId);
        await sendMediaMessage(media, type, text, replyTo, chatId,
          Object.assign({}, flags, {
            albumId: isVisual ? albumId : null,
            viewOnce: isVisual && !!flags.viewOnce,
            spoiler: isVisual && !!flags.spoiler,
          }));
        if (text) captionUsed = true;
        if (replyTo) replyUsed = true;
        sent = true;
      } catch (err) {
        failed.push(item);
        if (!firstError) firstError = err.message || 'Upload failed';
      } finally {
        if (sent && item.url) URL.revokeObjectURL(item.url);
        removeOutgoingPlaceholder(row);
        S.uploading -= 1;
      }
    }
    if (failed.length) {
      if (S.activeId === chatId) {
        /* Put the failed attachments back into a fresh preview so Fix/Retry is possible. A
           caption or reply that already rode on a delivered attachment is not repeated; the
           send flags are restored so the retry keeps silent/view-once/spoiler choices. */
        S.pendingCaption = captionUsed ? '' : caption;
        COMPOSER.viewOnce = !!flags.viewOnce;
        COMPOSER.spoiler = !!flags.spoiler;
        COMPOSER.silent = !!flags.silent;
        $('sendBtn').classList.toggle('silent', COMPOSER.silent);
        if (!$('sendBtn').classList.contains('effect')) {
          $('sendBtn').title = tr(COMPOSER.silent ? 'Silent send — no sound' : 'Send (hold to pick an effect)');
        }
        if (!replyUsed && reply && !S.reply && !S.editing) {
          S.reply = reply;
          S.replyQuote = replyQuote;
          showComposerContext();
        }
        S.pending = failed.concat(S.pending);
        openAttachmentPreview();
      } else {
        failed.forEach((it) => { if (it.url) URL.revokeObjectURL(it.url); });
      }
      const failedName = failed[0].name || tr('File');
      toast(failedName + ': ' + tr(firstError) + (failed.length > 1 ? ' (+' + (failed.length - 1) + ')' : ''));
      return;
    }
    S.pendingCaption = '';
    toast(scheduled
      ? tr('Scheduled for') + ' ' + new Date(flags.scheduledAt).toLocaleString(uiLocale())
      : (items.length === 1 ? 'Sent' : 'Sent ' + items.length + ' attachments'));
  }

  /* A progress ring on the placeholder bubble. Written as a plain percentage first, which
     works even if the SVG ring is unavailable; the text is what a user actually reads. */
  function paintUploadRing(row, ratio) {
    if (!row) return;
    const pct = Math.max(0, Math.min(100, Math.round((ratio || 0) * 100)));
    let ring = row.querySelector('.upload-ring');
    if (!ring) {
      ring = document.createElement('div');
      ring.className = 'upload-ring';
      const bubble = row.querySelector('.bubble');
      if (bubble) bubble.appendChild(ring);
    }
    ring.textContent = pct + '%';
  }

  function openAttachSheet() {
    $('attachSheet').hidden = false;
  }
  function closeAttachSheet() {
    $('attachSheet').hidden = true;
  }

  function fmtDuration(sec) {
    return fmtDur(sec);
  }

  /* ------------------------------------------------------------------ */
  /* composer                                                            */
  /* ------------------------------------------------------------------ */
  function autosize() {
    const ta = $('input');
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 136) + 'px';
  }

  function clearComposerContext() {
    S.reply = null;
    S.replyQuote = null;
    S.editing = null;
    $('replyBar').hidden = true;
    $('input').placeholder = 'Message';
  }

  function showComposerContext() {
    const bar = $('replyBar');
    if (S.editing) {
      bar.hidden = false;
      $('replyTitle').textContent = 'Editing message';
      $('replyText').textContent = summary(S.editing);
      $('input').placeholder = 'Edit message';
    } else if (S.reply) {
      bar.hidden = false;
      $('replyTitle').textContent = tr('Reply to ' + senderName(S.reply));
      $('replyText').textContent = S.replyQuote ? '“' + S.replyQuote + '”' : summary(S.reply);
      $('input').placeholder = 'Reply…';
    } else {
      bar.hidden = true;
      $('input').placeholder = 'Message';
    }
  }

  /* Composer state that is not the text itself: the effect picked for the next send, and
     whether that send is silent. Both reset after a send, because carrying "confetti" into
     the next message by accident is exactly the kind of thing that annoys a group. */
  const COMPOSER = { effect: null, silent: false, scheduleAt: null, viewOnce: false, spoiler: false };

  /* Read the per-send switches and clear them in one place. A batch of attachments keeps the
     flags it was composed with; the next message starts neutral. */
  function takeComposerFlags() {
    const flags = {
      silent: COMPOSER.silent,
      effect: COMPOSER.effect,
      viewOnce: COMPOSER.viewOnce,
      spoiler: COMPOSER.spoiler,
    };
    COMPOSER.silent = false;
    COMPOSER.effect = null;
    COMPOSER.viewOnce = false;
    COMPOSER.spoiler = false;
    $('sendBtn').classList.remove('silent', 'effect');
    return flags;
  }

  /* Cloud draft: debounced so typing does not cost one request per keystroke, and flushed on
     chat switch so leaving a half-written message does not lose it. */
  let draftTimer = 0;
  let draftPending = null;

  function draftRequest(chatId, text) {
    const body = { text, replyTo: text.trim() && S.reply ? S.reply.id : null };
    fetch('/api/chats/' + chatId + '/draft', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + S.token },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => {});
  }

  function saveDraft(chatId, text) {
    if (!chatId) return;
    /* Local copy first: a draft typed with no network must survive the app being closed,
       and the server copy is only a convenience for the other devices. */
    if (window.NestDB) window.NestDB.saveDraft(chatId, text).catch(() => {});
    if (text.trim()) S.draftCache.set(chatId, { chatId, text, replyTo: S.reply ? S.reply.id : null });
    else S.draftCache.delete(chatId);
    clearTimeout(draftTimer);
    draftPending = { chatId, text };
    if (!text.trim()) {
      draftPending = null;
      draftRequest(chatId, '');
      return;
    }
    draftTimer = setTimeout(() => {
      const pending = draftPending;
      draftPending = null;
      if (pending) draftRequest(pending.chatId, pending.text);
    }, 700);
  }

  /* Called when the chat is left or the tab is hidden: a 700 ms debounce that fires after the
     page is gone would lose the sentence. */
  function flushDraft() {
    clearTimeout(draftTimer);
    const pending = draftPending;
    draftPending = null;
    if (pending) draftRequest(pending.chatId, pending.text);
  }

  /* Drafts are cached per chat for the session so flipping between two chats does not cost a
     round trip each time. Local typing updates the cache immediately; on the first open the
     server copy wins, and when offline (or when the server has no draft) the IndexedDB copy
     written while typing is used instead. */
  async function applyDraft(chatId) {
    try {
      let draft = S.draftCache.get(chatId);
      if (draft === undefined) {
        try {
          const data = await api('/api/drafts');
          for (const d of data.drafts || []) {
            if (!S.draftCache.has(d.chatId)) S.draftCache.set(d.chatId, d);
          }
        } catch (err) { /* offline: fall through to the local copy */ }
        draft = S.draftCache.get(chatId) || null;
        if (!draft && window.NestDB) {
          const local = await window.NestDB.loadDraft(chatId).catch(() => '');
          if (local) draft = { chatId, text: local };
        }
      }
      if (S.activeId !== chatId) return;
      const ta = $('input');
      if (!draft || !draft.text || (ta.value && ta.value.trim())) return;
      ta.value = draft.text;
      autosize();
      if (!S.reply && draft.replyTo) {
        const arr = S.messages.get(chatId) || [];
        const target = arr.find((m) => Number(m.id) === Number(draft.replyTo));
        if (target) startReply(target);
      }
    } catch (err) { /* a missing draft is not an error worth showing */ }
  }

  /* Apply markdown markers around the selection (or the word at the caret). The toolbar and
     the Ctrl+B/I shortcuts both come through here, so they always behave the same. */
  const FMT_MARKERS = {
    bold: ['**', '**'],
    italic: ['*', '*'],
    underline: ['++', '++'],
    strike: ['~~', '~~'],
    code: ['`', '`'],
    spoiler: ['||', '||'],
  };
  function wrapSelection(kind) {
    const ta = $('input');
    if (!ta) return;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    if (kind === 'link') {
      const sel = ta.value.slice(start, end) || 'link';
      const url = prompt(tr('Link address'), 'https://');
      if (!url || !/^https?:\/\//i.test(url)) return;
      const insert = '[' + sel + '](' + url + ')';
      ta.setRangeText(insert, start, end, 'end');
      ta.focus();
      saveDraft(S.activeId, ta.value);
      return;
    }
    if (kind === 'quote') {
      const lineStart = ta.value.lastIndexOf('\n', start - 1) + 1;
      ta.setRangeText('> ', lineStart, lineStart, 'end');
      ta.focus();
      saveDraft(S.activeId, ta.value);
      return;
    }
    const pair = FMT_MARKERS[kind];
    if (!pair) return;
    const sel = ta.value.slice(start, end);
    const insert = pair[0] + sel + pair[1];
    ta.setRangeText(insert, start, end, sel ? 'end' : 'end');
    if (!sel) {
      ta.selectionStart = start + pair[0].length;
      ta.selectionEnd = start + pair[0].length;
    }
    ta.focus();
    saveDraft(S.activeId, ta.value);
  }

  /* A draft is cloud state, so it is fetched when the chat opens rather than with the chat
     list. If the local field already has text (the user started typing during the fetch), the
     local text wins: never overwrite what someone is actively writing. */

  /* Long-press on Send opens the effect picker; a tap sends normally. The timer is what tells
     the two apart, and the click that follows a long press is swallowed once. */
  let sendHoldTimer = 0;
  let sendHoldFired = false;
  function wireSendButton() {
    const btn = $('sendBtn');
    if (!btn) return;
    btn.addEventListener('pointerdown', () => {
      sendHoldFired = false;
      sendHoldTimer = setTimeout(() => {
        sendHoldFired = true;
        openEffectPicker();
      }, 460);
    });
    const cancel = () => clearTimeout(sendHoldTimer);
    btn.addEventListener('pointerup', cancel);
    btn.addEventListener('pointerleave', cancel);
    btn.addEventListener('pointercancel', cancel);
    btn.addEventListener('click', (e) => {
      if (!sendHoldFired) return;
      e.preventDefault();
      e.stopPropagation();
      sendHoldFired = false;
    }, true);
  }

  /* One table drives the picker, the send button title and the outbox badge, so the three
     cannot drift apart. */
  const EFFECTS_UI = [
    ['confetti', 'Confetti', '🎉'], ['hearts', 'Hearts', '❤️'], ['fire', 'Fire', '🔥'],
    ['fireworks', 'Fireworks', '🎆'], ['thumbs', 'Thumbs up', '👍'], ['party', 'Party', '🥳'],
  ];
  const EFFECT_LABEL = Object.fromEntries(EFFECTS_UI.map(([id, label]) => [id, label]));

  function openEffectPicker() {
    const card = document.createElement('div');
    card.innerHTML = '<h2>Send with effect</h2><p class="muted">The animation plays for everyone when the message arrives.</p>';
    const grid = document.createElement('div');
    grid.className = 'effect-grid';
    for (const [id, label, emoji] of EFFECTS_UI) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'effect-btn';
      b.innerHTML = '<span class="fx-emoji">' + emoji + '</span><span>' + tr(label) + '</span>';
      b.addEventListener('click', () => {
        COMPOSER.effect = id;
        $('sendBtn').classList.add('effect');
        $('sendBtn').title = tr(label + ' effect — send now');
        closeModal();
        sendText();
      });
      grid.appendChild(b);
    }
    card.appendChild(grid);
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Send without effect', 'ghost', () => {
      COMPOSER.effect = null;
      $('sendBtn').classList.remove('effect');
      closeModal();
      sendText();
    }));
    actions.appendChild(button('Cancel', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  function openSchedulePicker() {
    const card = document.createElement('div');
    card.innerHTML = '<h2>Schedule message</h2>';
    const grid = document.createElement('div');
    grid.className = 'effect-grid';
    const presets = [
      ['In 5 minutes', 5 * 60e3],
      ['In 30 minutes', 30 * 60e3],
      ['In 1 hour', 60 * 60e3],
      ['Tomorrow 9:00', null],
    ];
    const commit = (at) => {
      if (!at || at < Date.now() + 5000) return toast('Pick a time at least a minute ahead');
      /* Two things can be scheduled: typed text, or the attachments already on the preview
         card. Either one is enough; with neither there is nothing to park, and arming the
         flag anyway would silently delay the user's next message. */
      const hasText = !!$('input').value.trim();
      const hasFiles = S.pending.length > 0;
      if (!hasText && !hasFiles) return toast('Type a message or attach something first');
      COMPOSER.scheduleAt = at;
      closeModal();
      if (hasFiles) sendPending();
      else sendText();
    };
    for (const [label, delta] of presets) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'effect-btn';
      b.innerHTML = '<span class="fx-emoji">🕒</span><span>' + label + '</span>';
      b.addEventListener('click', () => {
        let at;
        if (delta) at = Date.now() + delta;
        else {
          const d = new Date();
          d.setDate(d.getDate() + 1);
          d.setHours(9, 0, 0, 0);
          at = d.getTime();
        }
        commit(at);
      });
      grid.appendChild(b);
    }
    card.appendChild(grid);

    /* A phone has no native datetime picker worth trusting, so this is a plain
       datetime-local input with the server's own minimum enforced on submit. */
    const field = document.createElement('label');
    field.className = 'field';
    field.innerHTML = '<span>Or pick a date and time</span>';
    const when = document.createElement('input');
    when.type = 'datetime-local';
    const soon = new Date(Date.now() + 60 * 60e3);
    soon.setSeconds(0, 0);
    when.value = new Date(soon.getTime() - soon.getTimezoneOffset() * 60e3).toISOString().slice(0, 16);
    field.appendChild(when);
    card.appendChild(field);

    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Schedule', 'primary', () => commit(new Date(when.value).getTime())));
    actions.appendChild(button('Cancel', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  async function openScheduledList() {
    let data;
    try { data = await api('/api/scheduled'); } catch (err) { return toast(err.message); }
    const card = document.createElement('div');
    card.innerHTML = '<h2>Scheduled messages</h2>';
    if (!data.scheduled.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'Nothing scheduled.';
      card.appendChild(p);
    }
    for (const item of data.scheduled) {
      const row = document.createElement('div');
      row.className = 'sched-row';
      const chat = S.chats.get(item.chatId);
      /* Badges mirror the bubble marks: a message that will arrive silently, or with an
         animation, should say so in the outbox before it fires, not after. */
      const marks = [];
      if (item.silent) marks.push(icon('bell-off'));
      if (item.effect) marks.push('<span>' + esc(tr(EFFECT_LABEL[item.effect] || item.effect)) + '</span>');
      if (item.quoteText) marks.push('<span>' + esc(tr('quoting “' + item.quoteText.slice(0, 40) + '”')) + '</span>');
      const body = document.createElement('div');
      body.className = 'grow';
      const textLine = document.createElement('div');
      if (item.text) {
        textLine.setAttribute('data-no-i18n', '');
        textLine.textContent = plainText(item.text);
      } else {
        textLine.textContent = tr('Media');
      }
      body.appendChild(textLine);
      if (marks.length) {
        const markRow = document.createElement('div');
        markRow.className = 'sched-marks';
        markRow.innerHTML = marks.join(' ');
        body.appendChild(markRow);
      }
      const metaLine = document.createElement('div');
      metaLine.className = 'muted';
      if (chat && chat.title) {
        const chatTitle = document.createElement('span');
        chatTitle.setAttribute('data-no-i18n', '');
        chatTitle.textContent = chat.title;
        metaLine.appendChild(chatTitle);
        metaLine.appendChild(document.createTextNode(' · ' + new Date(item.sendAt).toLocaleString(uiLocale())));
      } else {
        metaLine.textContent = tr('Chat') + ' · ' + new Date(item.sendAt).toLocaleString(uiLocale());
      }
      body.appendChild(metaLine);
      row.appendChild(body);
      row.appendChild(button('Cancel', 'small danger', async () => {
        try {
          await api('/api/scheduled/' + item.id, { method: 'DELETE' });
          openScheduledList();
        } catch (err) { toast(err.message); }
      }));
      card.appendChild(row);
    }
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  async function sendText() {
    const input = $('input');
    const raw = input.value.trim();
    if (!raw) return;

    const parsed = parseMarkdown(raw);
    const text = parsed.text;
    if (!text.trim()) return;
    /* Resolve `:shortcode:` into emoji entities before the message leaves the composer. The
       server validates every id again, so a stale cache cannot point at another user's media
       of the wrong kind. */
    /* `entities` is null when the text carries no formatting, so it is normalised to a list
       before the emoji pass appends to it. */
    const parsedEnts = parsed.entities || [];
    const emojiEnts = await resolveCustomEmoji(text).catch(() => []);
    let entities = parsedEnts.concat(emojiEnts.filter((e) =>
      !parsedEnts.some((p) => p.offset === e.offset && p.length === e.length)));
    if (!entities.length) entities = null;

    if (S.editing) {
      const target = S.editing;
      try {
        await api('/api/messages/' + target.id, {
          method: 'PATCH',
          body: JSON.stringify({ text, entities }),
        });
        input.value = '';
        autosize();
        clearComposerContext();
      } catch (err) { toast(err.message); }
      return;
    }

    if (!S.activeId) return;
    const chatId = S.activeId;
    const reply = S.reply;
    const clientId = uid();
    const flags = takeComposerFlags();
    const effect = flags.effect;
    const silent = flags.silent;
    const scheduledAt = COMPOSER.scheduleAt;
    COMPOSER.scheduleAt = null;
    const temp = {
      id: 'tmp-' + clientId,
      clientId,
      chatId,
      seq: 1e15,
      sender: { id: S.me.id, username: S.me.username, displayName: S.me.displayName, color: S.me.color },
      type: 'text',
      text,
      entities,
      silent,
      effect,
      reply: reply ? {
        id: reply.id,
        seq: reply.seq,
        text: reply.text,
        type: reply.type,
        sender: reply.senderDeleted ? tr('Deleted user') : reply.sender.displayName,
        senderDeleted: !!reply.senderDeleted,
        deleted: !!reply.deleted,
      } : null,
      quoteText: S.replyQuote || null,
      reactions: [],
      createdAt: Date.now(),
      pending: !scheduledAt,
      scheduled: !!scheduledAt,
    };

    const arr = S.messages.get(chatId) || [];
    arr.push(temp);
    S.messages.set(chatId, arr);
    appendMessage(temp);
    if (isNearBottom()) scrollBottom(false);

    input.value = '';
    autosize();
    clearComposerContext();
    saveDraft(chatId, '');
    S.draftCache.delete(chatId);

    if (scheduledAt) {
      try {
        await api('/api/chats/' + chatId + '/messages', {
          method: 'POST',
          body: JSON.stringify({
            type: 'text',
            text,
            entities,
            replyTo: reply ? reply.id : null,
            clientId,
            silent,
            effect,
            quoteText: temp.quoteText,
            scheduledAt,
          }),
        });
        removeFromLocal(temp.id);
        toast('Scheduled for ' + new Date(scheduledAt).toLocaleString(uiLocale()));
      } catch (err) {
        removeFromLocal(temp.id);
        toast(err.message);
      }
      return;
    }

    const payload = {
      type: 'text', text, entities,
      replyTo: reply ? reply.id : null, clientId, silent, effect,
      quoteText: temp.quoteText,
    };
    queueOutbox(chatId, payload);
    if (!S.socket || !S.socket.connected) {
      await deliverText(temp, chatId, payload);
      return;
    }

    S.socket.emit('message:send', Object.assign({ chatId }, payload), (ack) => {
      if (!ack || !ack.ok) {
        temp.pending = false;
        temp.failed = true;
        temp.sendPayload = payload;
        replaceNode(temp);
        toast((ack && ack.error) || 'Send failed');
        return;
      }
      /* The send actually reached the server, so this is the moment the effect is honest. */
      settleOutbox(clientId);
      if (effect) playEffect(effect);
    });
  }

  /* One failed send used to leave a clock icon forever, with no way to find out whether the
     message left the phone. A failed bubble now says so and retrying re-sends the same
     clientId, so a message that did arrive is deduplicated instead of posted twice. */
  async function deliverText(temp, chatId, payload) {
    try {
      const res = await api('/api/chats/' + chatId + '/messages', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      settleOutbox(payload.clientId);
      onMessageNew({ chatId, message: res.message });
    } catch (err) {
      temp.pending = false;
      temp.failed = true;
      temp.sendPayload = payload;
      replaceNode(temp);
      toast(err.message);
    }
  }

  function retryMessage(m) {
    if (!m.failed || !m.sendPayload) return;
    m.failed = false;
    m.pending = true;
    replaceNode(m);
    const chatId = m.chatId;
    const payload = m.sendPayload;
    if (S.socket && S.socket.connected) {
      S.socket.emit('message:send', Object.assign({ chatId }, payload), (ack) => {
        if (!ack || !ack.ok) {
          m.pending = false;
          m.failed = true;
          replaceNode(m);
          toast((ack && ack.error) || 'Send failed');
        }
      });
      return;
    }
    deliverText(m, chatId, payload);
  }

  /* ------------------------------------------------------------------ */
  /* uploads                                                             */
  /* ------------------------------------------------------------------ */
  function compressImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        let w = img.naturalWidth;
        let h = img.naturalHeight;
        const scale = Math.min(1, 1600 / Math.max(w, h));
        w = Math.max(1, Math.round(w * scale));
        h = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#0e1621';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        let q = 0.86;
        const tryBlob = () => {
          canvas.toBlob((blob) => {
            if (!blob) return reject(new Error('Image conversion failed'));
            if (blob.size > 8 * 1024 * 1024 && q > 0.4) {
              q -= 0.1;
              tryBlob();
            } else {
              resolve({ blob, width: w, height: h });
            }
          }, 'image/jpeg', q);
        };
        tryBlob();
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Unsupported image')); };
      img.src = url;
    });
  }

  function handleFiles(files, forceKind) {
    const list = Array.from(files || []);
    if (!list.length) return;
    addPendingFiles(list, forceKind);
  }

  /* ------------------------------------------------------------------ */
  /* voice recording + waveform                                          */
  /* ------------------------------------------------------------------ */
  function pickVideoMime() {
    const candidates = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
      'video/mp4',
    ];
    for (const mime of candidates) {
      try {
        if (MediaRecorder.isTypeSupported(mime)) return mime;
      } catch (e) { /* ignore */ }
    }
    return '';
  }

  function pickAudioMime() {
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/ogg;codecs=opus',
      'audio/mp4',
      'audio/webm',
    ];
    for (const mime of candidates) {
      try {
        if (MediaRecorder.isTypeSupported(mime)) return mime;
      } catch (e) { /* ignore */ }
    }
    return '';
  }

  function drawRecWave() {
    const canvas = $('recWave');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth || 220;
    const h = canvas.clientHeight || 40;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const samples = S.recWaveform.slice(-70);
    const barW = Math.max(2, w / 70 - 2);
    const mid = h / 2;
    for (let i = 0; i < samples.length; i += 1) {
      const v = Math.max(0.04, samples[i] / 100);
      const bh = Math.max(3, v * (h - 6));
      ctx.fillStyle = i >= samples.length - 3 ? '#8fd3ff' : 'rgba(97,168,232,.62)';
      const x = (i / 70) * w;
      const r = Math.min(barW / 2, 2);
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x, mid - bh / 2, barW, bh, r) : ctx.rect(x, mid - bh / 2, barW, bh);
      ctx.fill();
    }
  }

  /* ------------------------------------------------------------------ */
  /* unified record engine: voice or video note from one button          */
  /* ------------------------------------------------------------------ */
  const REC_MAX_VOICE = 300;
  const REC_MAX_VIDEO = 90;

  function recActive() {
    return !!(S.rec && S.rec.active);
  }

  function recMode() {
    return S.recMode === 'video' ? 'video' : 'voice';
  }

  function setRecMode(mode) {
    S.recMode = mode === 'video' ? 'video' : 'voice';
    const btn = $('recBtn');
    if (!btn) return;
    btn.classList.toggle('video', S.recMode === 'video');
    const use = btn.querySelector('use');
    if (use) use.setAttribute('href', S.recMode === 'video' ? '#i-camera' : '#i-mic');
    btn.title = tr(S.recMode === 'video'
      ? 'Hold to record a video message; tap to switch to voice'
      : 'Hold to record a voice message; tap to switch to video');
    const hint = $('recHint');
    if (hint) hint.textContent = tr(S.recMode === 'video' ? 'Hold for video' : 'Hold for voice');
    try { localStorage.setItem('nest_rec_mode', S.recMode); } catch (e) { /* ignore */ }
  }

  function paintRecTimer() {
    const rec = S.rec;
    if (!rec) return;
    const elapsed = (Date.now() - rec.start) / 1000;
    const max = rec.mode === 'video' ? REC_MAX_VIDEO : REC_MAX_VOICE;
    const el = $('recTime');
    if (el) {
      /* Video counts down (what the user cares about), voice counts up. */
      el.textContent = rec.mode === 'video'
        ? fmtDur(Math.max(0, Math.ceil(max - elapsed)))
        : fmtDur(Math.floor(elapsed));
      el.classList.toggle('warn', rec.mode === 'video' && elapsed > max - 30);
      el.classList.toggle('danger', rec.mode === 'video' && elapsed > max - 12);
    }
    if (rec.mode === 'video') {
      const vnTime = $('vnRecTime');
      if (vnTime) {
        vnTime.textContent = fmtDur(Math.max(0, Math.ceil(max - elapsed)));
        vnTime.classList.toggle('warn', elapsed > max - 30);
        vnTime.classList.toggle('danger', elapsed > max - 12);
      }
    }
    paintRecProgress(rec, elapsed, max);
    if (elapsed >= max) {
      if (rec.mode === 'video') autoStopVideoNote();
      else finishRecord(true);
    }
  }

  /* The ring is drawn with stroke-dashoffset so it animates on the compositor instead of
     repainting the canvas every frame. */
  function paintRecProgress(rec, elapsed, max) {
    const ratio = Math.max(0, Math.min(1, elapsed / max));
    /* The full-screen recorder uses a 100-unit path, so the same ratio maps directly. */
    const vnRing = $('vnRecRing');
    if (vnRing) {
      const circle = vnRing.querySelector('circle.progress');
      if (circle) circle.style.strokeDashoffset = String(100 - ratio * 100);
      vnRing.classList.toggle('warn', rec.mode === 'video' && ratio > 0.62);
      vnRing.classList.toggle('danger', rec.mode === 'video' && ratio > 0.86);
    }
  }

  /* At the hard limit the clip stops by itself and goes to review — matching Telegram, where
     the circle completes and you get one last chance to look at what you recorded. */
  function autoStopVideoNote() {
    const rec = S.rec;
    if (!rec || rec.autoStopped) return;
    rec.autoStopped = true;
    if (navigator.vibrate) { try { navigator.vibrate([40, 60, 40]); } catch (e) { /* ignore */ } }
    finishRecord(true);
  }

  /* Build the analyser used for the live waveform in voice mode and the level ring in
     video mode. Failure is non-fatal: the recording itself does not depend on it. */
  function attachRecAnalyser(stream) {
    try {
      const ctx = audioCtx();
      if (!ctx) return;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      S.recSource = source;
      S.recAnalyser = analyser;
    } catch (e) { /* visual only */ }
  }

  function watchRecLevels() {
    const analyser = S.recAnalyser;
    if (!analyser) return;
    const data = new Uint8Array(analyser.fftSize);
    let lastSample = 0;
    const tick = () => {
      if (!S.rec || !S.rec.active) return;
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i += 1) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / data.length);
      const level = Math.max(3, Math.min(100, Math.round(rms * 280)));
      const ts = Date.now();
      if (ts - lastSample >= 90) {
        lastSample = ts;
        S.recWaveform.push(level);
        if (S.recWaveform.length > 1200) S.recWaveform.shift();
      }
      if (S.rec.mode === 'voice') drawRecWave();
      else drawRecRing(level);
      S.recRAF = requestAnimationFrame(tick);
    };
    S.recRAF = requestAnimationFrame(tick);
  }

  /* In video mode the pulsing red dot doubles as the live level meter. */
  function drawRecRing(level) {
    const dot = $('recordBar') && $('recordBar').querySelector('.rec-dot');
    if (dot) dot.style.setProperty('--lvl', String(1 + Math.min(1, level / 100) * 0.6));
  }

  function showRecBar(mode) {
    /* Video messages get the full-screen circular recorder. The old in-composer preview
       looked like a tiny avatar and never showed what the camera was framing. */
    if (mode === 'video') {
      $('recordBar').hidden = true;
      $('composer').classList.add('recording');
      const vn = $('vnRecorder');
      if (vn) {
        vn.hidden = false;
        vn.classList.add('starting');
        vn.classList.remove('locked', 'cancelling');
      }
      const hint = $('vnRecHint');
      if (hint) hint.textContent = 'Slide up to lock · slide left to cancel';
      const time = $('vnRecTime');
      if (time) {
        time.textContent = fmtDur(REC_MAX_VIDEO);
        time.classList.remove('warn', 'danger');
      }
      const ring = $('vnRecRing');
      if (ring) {
        ring.classList.remove('warn', 'danger');
        const circle = ring.querySelector('circle.progress');
        if (circle) circle.style.strokeDashoffset = '100';
      }
      const send = $('vnRecSend');
      if (send) send.disabled = true;
      return;
    }
    $('vnRecorder').hidden = true;
    $('recordBar').hidden = false;
    $('composer').classList.add('recording');
    $('recWave').hidden = false;
    $('recTime').textContent = '0:00';
    $('recTime').classList.remove('warn');
    $('recCancel').hidden = false;
    $('recSend').hidden = false;
  }

  function hideRecBar() {
    $('recordBar').hidden = true;
    $('composer').classList.remove('recording');
    $('recWave').hidden = false;
    const vn = $('vnRecorder');
    if (vn) {
      vn.hidden = true;
      vn.classList.remove('locked', 'starting', 'cancelling');
    }
    const video = $('vnRecVideo');
    if (video) video.srcObject = null;
    const send = $('vnRecSend');
    if (send) send.disabled = false;
  }

  async function beginRecord(mode) {
    if (recActive()) return;
    mode = mode === 'video' ? 'video' : 'voice';
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('Recording needs HTTPS');
      return;
    }
    if (!window.MediaRecorder) {
      toast('Recording is not supported in this browser');
      return;
    }
    /* The bar appears instantly so the gesture feels immediate, even while the
       camera or microphone warms up. */
    S.rec = {
      mode,
      active: false,
      starting: true,
      start: Date.now(),
      chunks: [],
      locked: false,
      cancelled: false,
      faceMode: S.faceMode || 'user',
      timer: null,
    };
    S.recWaveform = [];
    showRecBar(mode);
    $('recTime').textContent = '0:00';
    $('recordBar').classList.add('starting');

    let stream;
    try {
      const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
      stream = mode === 'video'
        ? await navigator.mediaDevices.getUserMedia({
            audio,
            video: {
              facingMode: S.rec.faceMode,
              width: { ideal: 720 },
              height: { ideal: 720 },
              frameRate: { ideal: 30, max: 30 },
            },
          })
        : await navigator.mediaDevices.getUserMedia({ audio });
    } catch (err) {
      /* Camera denied in video mode: keep the gesture useful by recording audio instead. */
      if (mode === 'video') {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
          S.rec.mode = 'voice';
          showRecBar('voice');
          toast('Camera blocked — recording audio only');
        } catch (e2) {
          S.rec = null;
          hideRecBar();
          return toast('Microphone blocked');
        }
      } else {
        S.rec = null;
        hideRecBar();
        return toast('Microphone blocked');
      }
    }

    if (!S.rec || S.rec.cancelled) {
      stream.getTracks().forEach((t) => t.stop());
      hideRecBar();
      return;
    }
    const rec = S.rec;
    rec.camera = stream;
    rec.mode = stream.getVideoTracks().length ? 'video' : 'voice';
    showRecBar(rec.mode);
    $('recordBar').classList.remove('starting');
    const vn = $('vnRecorder');
    if (vn) vn.classList.remove('starting');
    if (rec.mode === 'video') {
      const live = $('vnRecVideo');
      if (live) {
        live.srcObject = stream;
        live.play().catch(() => {});
      }
      const circle = $('vnRecCircle');
      if (circle) circle.classList.toggle('rear', rec.faceMode === 'environment');
      const flip = $('vnRecFlip');
      if (flip) flip.disabled = false;
      const send = $('vnRecSend');
      if (send) send.disabled = false;
    }

    /* Video notes are recorded from a canvas, not straight from the camera track. That is
       what makes a mid-recording front/rear switch possible: swapping camera tracks on a
       live MediaRecorder stops it on several browsers, but the canvas stream never changes.
       Audio comes from the microphone and is muxed in alongside the canvas frames. */
    let recordingStream = stream;
    let pump = null;
    if (rec.mode === 'video') {
      const cameraTrack = stream.getVideoTracks()[0];
      const size = cameraTrack && cameraTrack.getSettings ? cameraTrack.getSettings() : {};
      const side = Math.min(720, Math.max(360, Math.round(Math.min(size.width || 720, size.height || 720) || 720)));
      const canvas = document.createElement('canvas');
      canvas.width = side;
      canvas.height = side;
      const ctx = canvas.getContext('2d', { alpha: false });
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.srcObject = stream;
      const paint = () => {
        if (!rec.active && !rec.starting) return;
        /* Cover-crop the camera frame into the square note, mirroring the front camera so
           the sender sees themselves the way a mirror does. */
        try {
          if (video.readyState >= 2) {
            const vw = video.videoWidth || side;
            const vh = video.videoHeight || side;
            const scale = Math.max(side / vw, side / vh);
            const dw = vw * scale;
            const dh = vh * scale;
            ctx.save();
            if (rec.faceMode !== 'environment') {
              ctx.translate(side, 0);
              ctx.scale(-1, 1);
            }
            ctx.drawImage(video, (side - dw) / 2, (side - dh) / 2, dw, dh);
            ctx.restore();
          }
        } catch (e) { /* a frame can fail while switching cameras */ }
        rec.pump = requestAnimationFrame(paint);
      };
      rec.pump = requestAnimationFrame(paint);
      const audioTracks = stream.getAudioTracks();
      recordingStream = canvas.captureStream(30);
      for (const track of audioTracks) recordingStream.addTrack(track);
      rec.canvas = canvas;
      rec.previewVideo = video;
    }

    const mime = rec.mode === 'video' ? pickVideoMime() : pickAudioMime();
    let recorder;
    try {
      recorder = mime ? new MediaRecorder(recordingStream, { mimeType: mime }) : new MediaRecorder(recordingStream);
    } catch (e) {
      cancelAnimationFrame(rec.pump);
      stream.getTracks().forEach((t) => t.stop());
      S.rec = null;
      hideRecBar();
      return toast('Recording is not supported here');
    }
    rec.recorder = recorder;
    rec.mime = recorder.mimeType || mime || '';
    rec.recordingStream = recordingStream;
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) rec.chunks.push(e.data); };
    recorder.start(250);

    rec.active = true;
    rec.starting = false;
    rec.start = Date.now();
    pauseOtherPlayers(null);
    /* Recognition listens to the same microphone the recorder is writing, so the note carries
       its own transcript the moment it is sent. Started after `active` so a failure to start is
       never mistaken for a failed recording; a null session simply means this engine or this
       microphone cannot do it. */
    rec.transcription = startLiveTranscription(stream);
    attachRecAnalyser(stream);
    watchRecLevels();
    rec.timer = setInterval(paintRecTimer, 400);
    paintRecTimer();
  }

  function finishRecord(send) {
    const rec = S.rec;
    if (!rec) return;
    if (!rec.active) {
      /* Stopped during warm-up: cancel the pending stream as soon as it lands. */
      rec.cancelled = true;
      rec.active = false;
      hideRecBar();
      if (rec.stream) rec.stream.getTracks().forEach((t) => t.stop());
      if (rec.starting) S.rec = null;
      return;
    }
    const dur = Math.max(1, Math.round((Date.now() - rec.start) / 1000));
    const mode = rec.mode;
    rec.active = false;
    clearInterval(rec.timer);
    cancelAnimationFrame(S.recRAF);
    if (S.recSource) { try { S.recSource.disconnect(); } catch (e) { /* ignore */ } }
    S.recSource = null;
    S.recAnalyser = null;
    hideRecBar();
    $('recordBar').classList.remove('locked', 'starting');

    /* Stop recognition before the tracks go away, so the last phrases are flushed into the
       session rather than dropped with the stream. */
    const transcript = stopLiveTranscription(rec.transcription);
    const stream = rec.camera || rec.stream;
    const videoTrack = stream && stream.getVideoTracks()[0];
    const settings = videoTrack ? videoTrack.getSettings() : {};
    const side = rec.canvas ? rec.canvas.width : 0;
    const recorder = rec.recorder;
    S.rec = null;
    cancelAnimationFrame(rec.pump);
    if (rec.previewVideo) rec.previewVideo.srcObject = null;

    recorder.onstop = () => {
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (rec.recordingStream) {
        rec.recordingStream.getTracks().forEach((t) => {
          if (t.kind === 'video') { try { t.stop(); } catch (e) { /* ignore */ } }
        });
      }
      if (!send) return;
      const type = recorder.mimeType || rec.mime || (mode === 'video' ? 'video/webm' : 'audio/webm');
      const blob = new Blob(rec.chunks, { type });
      if (mode === 'video') {
        if (blob.size < 2000) return toast('Video message too short');
        const ext = type.indexOf('mp4') >= 0 ? 'mp4' : 'webm';
        /* Telegram sends the round note the moment the button is released. An extra review
           screen made the gesture feel like a camera app instead of a chat. */
        sendRecordedBlob(blob, 'video_note', 'video-message.' + ext, {
          duration: dur,
          width: side || settings.width || 480,
          height: side || settings.height || 480,
          transcript,
        });
      } else {
        if (blob.size < 1200) return toast('Recording too short');
        const ext = type.indexOf('ogg') >= 0 ? 'ogg' : type.indexOf('mp4') >= 0 ? 'm4a' : 'webm';
        const waveform = resample(S.recWaveform, 48).map((v) => Math.max(4, Math.min(100, Math.round(v))));
        sendRecordedBlob(blob, 'voice', 'voice.' + ext, { duration: dur, waveform, transcript });
      }
    };
    try { recorder.stop(); } catch (e) { /* already stopped */ }
  }

  function setRecLocked(on) {
    if (!S.rec) return;
    S.rec.locked = !!on;
    $('recordBar').classList.toggle('locked', !!on);
    $('recBtn').classList.toggle('locked', !!on);
    const vn = $('vnRecorder');
    if (vn) vn.classList.toggle('locked', !!on);
    const hint = $('vnRecHint');
    if (hint) hint.textContent = on ? 'Locked · tap Send when ready' : 'Slide up to lock · slide left to cancel';
  }

  /* Swap the video track of the running recording without restarting MediaRecorder.
     Chrome/Android continues recording the same clip when the track set changes. */
  /* Swap the live camera for a video note without touching MediaRecorder: the recorder
     reads from the canvas, so only the hidden <video> source changes. Works while the
     finger is still holding the record button (multi-touch). */
  async function flipRecCamera() {
    const rec = S.rec;
    if (!rec || !rec.active || rec.mode !== 'video') return;
    const next = rec.faceMode === 'user' ? 'environment' : 'user';
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: next,
          width: { ideal: 720 },
          height: { ideal: 720 },
          frameRate: { ideal: 30, max: 30 },
        },
      });
      if (!S.rec || S.rec !== rec || !rec.active) {
        fresh.getTracks().forEach((t) => t.stop());
        return;
      }
      const camera = rec.camera;
      if (!camera) { fresh.getTracks().forEach((t) => t.stop()); return; }
      const oldTrack = camera.getVideoTracks()[0];
      if (oldTrack) {
        camera.removeTrack(oldTrack);
        oldTrack.stop();
      }
      camera.addTrack(fresh.getVideoTracks()[0]);
      rec.faceMode = next;
      S.faceMode = next;
      const live = $('vnRecVideo');
      if (live) {
        live.srcObject = camera;
        live.play().catch(() => {});
      }
      const circle = $('vnRecCircle');
      if (circle) circle.classList.toggle('rear', next === 'environment');
      const feed = rec.previewVideo;
      if (feed) {
        feed.srcObject = null;
        feed.srcObject = camera;
        feed.play().catch(() => {});
      }
    } catch (err) {
      toast('Could not switch camera');
    }
  }

  /* ------------------------------------------------------------------ */
  /* media picker: emoji / stickers / GIFs                               */
  /* ------------------------------------------------------------------ */
  const EMOJI_CATEGORIES = [
    {
      name: 'Smileys & faces',
      keys: 'smile happy face laugh grin joy wink smiley grin lol funny emoji mood',
      items: '😀 😃 😄 😁 😆 😅 🤣 😂 😺 😸 😹 😻 😼 😽 🙀 😿 😾 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😙 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🫡 🤐 🤨 😐 😑 😶 🫥 😏 😒 🙄 😬 🫠 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 🥸 😎 🤓 🧐 😕 🫤 😟 🙁 ☹️ 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 💩 🤡 👹 👺 👻 👽 👾 🤖'.split(' '),
    },
    {
      name: 'People & hands',
      keys: 'people hand hands gesture wave thumbs love finger body person couple family',
      items: '👋 🤚 🖐 🖖 🫱 🫲 🫳 🫴 👌 🤌 🤏 ✌️ 🤞 🫰 🤟 🤘 🤙 👈 👉 👆 🖕 👇 ☝️ 🫵 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 🫶 👐 🤲 🤝 🙏 ✍️ 💅 🤳 💪 🦾 🦿 🦵 🦶 👂 🦻 👃 🧠 🫀 🫁 🦷 🦴 👀 👁 👅 👄 🫦 👶 🧒 👦 👧 🧑 👱 👨 🧔 👩 🧓 👴 👵 🙈 🙉 🙊 💏 💑 👪 👨‍👩‍👦 👩‍👩‍👧'.split(' '),
    },
    {
      name: 'Animals & nature',
      keys: 'animal nature dog cat flower plant tree weather sun moon water fire sky',
      items: '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🐤 🦆 🦅 🦉 🦇 🐺 🐗 🐴 🦄 🐝 🪱 🐛 🦋 🐌 🐞 🐜 🪰 🪲 🦗 🕷 🦂 🐢 🐍 🦎 🐙 🦑 🦐 🦞 🦀 🐡 🐠 🐟 🐬 🐳 🐋 🦈 🐊 🐅 🐆 🦓 🦍 🦧 🐘 🦛 🦏 🐪 🐫 🦒 🦘 🐃 🐂 🐄 🐎 🐖 🐏 🐑 🦙 🐐 🦌 🐕 🐩 🦮 🐈 🪶 🐓 🦃 🦚 🦜 🦢 🕊 🐇 🦝 🦔 🌵 🌲 🌳 🌴 🪵 🌱 🌿 ☘️ 🍀 🎍 🎋 🍃 🍂 🍁 🍄 🌾 💐 🌷 🌹 🥀 🌺 🌸 🌼 🌻 🌞 🌝 🌚 🌑 🌒 🌓 🌔 🌕 🌖 🌗 🌘 🌙 🌎 🌍 🌏 🪐 💫 ⭐ 🌟 ✨ ⚡ ☄️ 💥 🔥 🌪 🌈 ☀️ 🌤 ⛅ 🌥 ☁️ 🌦 🌧 ⛈ 🌩 🌨 ❄️ ☃️ ⛄ 🌬 💨 💧 💦 ☔ ☂️ 🌊 🌫'.split(' '),
    },
    {
      name: 'Food & drink',
      keys: 'food drink fruit vegetable eat meal coffee tea beer wine cake sweet',
      items: '🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🍈 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🍆 🥑 🥦 🥬 🥒 🌶 🫑 🥕 🧄 🧅 🥔 🍠 🥐 🥯 🍞 🥖 🥨 🧀 🥚 🍳 🧈 🥞 🧇 🥓 🥩 🍗 🍖 🦴 🌭 🍔 🍟 🍕 🥪 🥙 🧆 🌮 🌯 🫔 🥗 🥘 🫕 🥫 🍝 🍜 🍲 🍛 🍣 🍱 🥟 🦪 🍤 🍙 🍚 🍘 🍥 🥠 🥮 🍢 🍡 🍧 🍨 🍦 🥧 🧁 🍰 🎂 🍮 🍭 🍬 🍫 🍿 🍩 🍪 🌰 🥜 🍯 🥛 🍼 ☕ 🫖 🍵 🧃 🥤 🍶 🍺 🍻 🥂 🍷 🥃 🍸 🍹 🧉 🍾 🧊'.split(' '),
    },
    {
      name: 'Activity & sport',
      keys: 'sport game activity ball play music art trophy win dance',
      items: '⚽ 🏀 🏈 ⚾ 🥎 🎾 🏐 🏉 🥏 🎱 🪀 🏓 🏸 🏒 🏑 🥍 🏏 🪃 🥅 ⛳ 🪁 🏹 🎣 🤿 🥊 🥋 🎽 🛹 🛼 🛷 ⛸ 🥌 🎿 ⛷ 🏂 🪂 🏋️ 🤼 🤸 ⛹️ 🤺 🤾 🏌️ 🏇 🧘 🏄 🏊 🤽 🚣 🧗 🚵 🚴 🏆 🥇 🥈 🥉 🏅 🎖 🏵 🎗 🎫 🎟 🎪 🤹 🎭 🩰 🎨 🎬 🎤 🎧 🎼 🎹 🥁 🪘 🎷 🎺 🪗 🎸 🪕 🎻 🎲 ♟ 🎯 🎳 🎮 🎰 🧩'.split(' '),
    },
    {
      name: 'Travel & places',
      keys: 'travel place car train plane transport building home city map world',
      items: '🚗 🚕 🚙 🚌 🚎 🏎 🚓 🚑 🚒 🚐 🚚 🚛 🚜 🦯 🦽 🦼 🛴 🚲 🛵 🏍 🛺 🚨 🚔 🚍 🚘 🚖 🚡 🚠 🚟 🚃 🚋 🚞 🚝 🚄 🚅 🚈 🚂 🚆 🚇 🚊 🚉 ✈️ 🛫 🛬 🛩 💺 🛰 🚀 🛸 🚁 🛶 ⛵ 🚤 🛥 🛳 ⛴ 🚢 ⚓ 🪝 ⛽ 🚧 🚦 🚥 🚏 🗺 🗿 🗽 🗼 🏰 🏯 🏟 🎡 🎢 🎠 ⛲ ⛱ 🏖 🏝 🏜 🌋 ⛰ 🏔 🗻 🏕 ⛺ 🏠 🏡 🏘 🏚 🏗 🏭 🏢 🏬 🏣 🏤 🏥 🏦 🏨 🏪 🏫 🏩 💒 🏛 ⛪ 🕌 🕍 🛕 🕋 ⛩ 🛤 🛣 🗾 🎑 🏞 🌅 🌄 🌠 🎇 🎆 🌇 🌆 🏙 🌃 🌌 🌉 🌁'.split(' '),
    },
    {
      name: 'Objects',
      keys: 'object phone computer camera book tool key lock light money gift',
      items: '⌚ 📱 📲 💻 ⌨️ 🖥 🖨 🖱 🖲 🕹 🗜 💽 💾 💿 📀 📼 📷 📸 📹 🎥 📽 🎞 📞 ☎️ 📟 📠 📺 📻 🎙 🎚 🎛 🧭 ⏱ ⏲ ⏰ 🕰 ⌛ ⏳ 📡 🔋 🪫 🔌 💡 🔦 🕯 🪔 🧯 🛢 💸 💵 💰 💳 🧾 💎 ⚖️ 🪜 🧰 🪛 🔧 🔨 ⚒️ 🛠 ⛏️ 🪝 🔩 ⚙️ 🧱 ⛓ 🧲 🔫 💣 🧨 🪓 🔪 🗡 ⚔️ 🛡 🚬 ⚰️ 🪦 ⚱️ 🏺 🔮 📿 🧿 💈 ⚗️ 🔭 🔬 🕳 🩹 🩺 💊 💉 🩸 🧬 🦠 🧫 🧪 🌡 🧹 🧺 🧻 🚽 🚰 🚿 🛁 🛀 🧼 🪥 🧽 🧴 🛎 🔑 🗝 🚪 🪑 🛋 🛏 🛌 🧸 🪆 🖼 🪞 🪟 🛍 🛒 🎁 🎈 🎏 🎀 🪄 🪅 🎊 🎉 🎎 🏮 🎐 🧧 ✉️ 📩 📨 📧 💌 📥 📤 📦 🏷 🪧 📪 📫 📬 📭 📮 📯 📜 📃 📄 📑 📊 📈 📉 🗒 🗓 📆 📅 🗑 📇 🗃 🗳 🗄 📋 📁 📂 🗂 🗞 📰 📓 📔 📒 📕 📗 📘 📙 📚 📖 🔖 🧷 🔗 📎 🖇 📐 📏 🧮 📌 📍 ✂️ 🖊 🖋 ✒️ 🖌 🖍 📝 ✏️ 🔍 🔎 🔏 🔐 🔒 🔓'.split(' '),
    },
    {
      name: 'Symbols',
      keys: 'symbol heart love sign star arrow check warning flag number',
      items: '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 ☮️ ✝️ ☪️ 🕉 ☸️ ✡️ 🔯 🕎 ☯️ ☦️ 🛐 ⛎ ♈ ♉ ♊ ♋ ♌ ♍ ♎ ♏ ♐ ♑ ♒ ♓ 🆔 ⚛️ 🉑 ☢️ ☣️ 📴 📳 🈶 🈚 🈸 🈺 🈷️ ✴️ 🆚 💮 🉐 ㊙️ ㊗️ 🈴 🈵 🈹 🈲 🅰️ 🅱️ 🆎 🆑 🅾️ 🆘 ❌ ⭕ 🛑 ⛔ 📛 🚫 💯 💢 ♨️ 🚷 🚯 🚳 🚱 🔞 📵 🚭 ❗ ❕ ❓ ❔ ‼️ ⁉️ 🔅 🔆 〽️ ⚠️ 🚸 🔱 ⚜️ 🔰 ♻️ ✅ 🈯 💹 ❇️ ✳️ ❎ 🌐 💠 Ⓜ️ 🌀 💤 🏧 🚾 ♿ 🅿️ 🛗 🈳 🈂️ 🛂 🛃 🛄 🛅 🚹 🚺 🚼 🚻 🚮 🎦 📶 🈁 🔣 ℹ️ 🔤 🔡 🔠 🆖 🆗 🆙 🆒 🆕 🆓 🔟 🔢 #️⃣ *️⃣ ⏏️ ▶️ ⏸ ⏯ ⏹ ⏺ ⏭ ⏮ ⏩ ⏪ ⏫ ⏬ ◀️ 🔼 🔽 ➡️ ⬅️ ⬆️ ⬇️ ↗️ ↘️ ↙️ ↖️ ↕️ ↔️ ↪️ ↩️ ⤴️ ⤵️ 🔀 🔁 🔂 🔄 🔃 🎵 🎶 ➕ ➖ ➗ ✖️ ♾️ 💲 💱 ™️ ©️ ®️ 〰️ ➰ ➿ 🔚 🔙 🔛 🔝 🔜 ✔️ ☑️ 🔘 🔴 🟠 🟡 🟢 🔵 🟣 ⚫ ⚪ 🟤 🔺 🔻 🔸 🔹 🔶 🔷 🔳 🔲 ▪️ ▫️ ◾ ◽ ◼️ ◻️ 🟥 🟧 🟨 🟩 🟦 🟪 ⬛ ⬜ 🟫 🔈 🔇 🔉 🔊 🔔 🔕 📣 📢 💬 💭 🗯 🗨 🗣 👥 👤 🫂'.split(' '),
    },
  ];
  const EMOJI_INDEX = EMOJI_CATEGORIES.flatMap((c) => c.items.map((e) => ({ e, cat: c.name })));

  function loadEmojiRecent() {
    try { S.emojiRecent = JSON.parse(localStorage.getItem('nest_emoji_recent') || '[]'); }
    catch (e) { S.emojiRecent = []; }
  }

  function pushEmojiRecent(emoji) {
    if (!emoji || emoji.length > 8) return;
    S.emojiRecent = [emoji].concat(S.emojiRecent.filter((e) => e !== emoji)).slice(0, 24);
    try { localStorage.setItem('nest_emoji_recent', JSON.stringify(S.emojiRecent)); } catch (e) { /* ignore */ }
  }

  /* The full CLDR keyword index (1124 emoji, ~42 KB) is fetched the first time the picker
     is opened, so it never delays startup. Until it arrives search falls back to the
     category names, which keeps typing responsive and offline-tolerant. */
  async function loadEmojiIndex() {
    if (S.emojiIndex || S.emojiIndexLoading) return;
    S.emojiIndexLoading = true;
    try {
      const res = await fetchWithTimeout('/emoji-index.json', {}, 8000);
      if (res.ok) {
        const map = await res.json();
        S.emojiIndex = Object.entries(map).map(([emoji, words]) => ({ emoji, words: words.toLowerCase() }));
      }
    } catch (e) { /* search keeps working from category keywords */ }
    S.emojiIndexLoading = false;
    if (!$('picker').hidden && S.pickerPane === 'emoji') {
      renderEmojiPane($('emojiSearch') ? $('emojiSearch').value : '');
    }
  }

  /* Word-boundary keyword search over the CLDR index. A query word must equal one of
     the emoji's keywords (prefix matches allowed for 3+ letters), so "cat" no longer
     matches "category" and "crying cat" needs both words on the same emoji. When nothing
     matches by keyword the category fallback still answers broad words like "food". */
  function emojiSearchHits(query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    const terms = q.split(/\s+/).filter(Boolean);
    const scored = [];
    for (const row of S.emojiIndex || []) {
      const words = row.words.split(' ');
      let score = 0;
      let all = true;
      for (const term of terms) {
        const hit = words.some((w) => w === term) ? 3
          : words.some((w) => term.length >= 3 && w.startsWith(term)) ? 2
            : row.emoji === term ? 4 : 0;
        if (!hit) { all = false; break; }
        score += hit;
      }
      if (all) scored.push({ emoji: row.emoji, score });
      if (scored.length > 400) break;
    }
    if (scored.length) {
      return scored.sort((a, b) => b.score - a.score).map((x) => x.emoji);
    }
    const byKey = new Set();
    for (const cat of EMOJI_CATEGORIES) {
      const name = cat.name.toLowerCase();
      if (cat.keys.split(' ').includes(q) || name.split(/\s+/).includes(q) || name.includes(q)) {
        cat.items.forEach((e) => byKey.add(e));
      }
    }
    return Array.from(byKey);
  }

  function renderEmojiPane(query) {
    const list = $('emojiList');
    if (!list) return;
    list.innerHTML = '';
    const grid = (items) => {
      const g = document.createElement('div');
      g.className = 'emoji-grid';
      for (const emoji of items) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = emoji;
        b.setAttribute('aria-label', emoji);
        b.addEventListener('click', () => onEmojiPicked(emoji));
        g.appendChild(b);
      }
      return g;
    };
    const heading = (label) => {
      const h = document.createElement('div');
      h.className = 'emoji-cat';
      h.textContent = label;
      list.appendChild(h);
    };

    const q = String(query || '').trim();
    if (q) {
      const hits = emojiSearchHits(q);
      if (!hits.length) {
        const empty = document.createElement('div');
        empty.className = 'gif-note';
        empty.textContent = 'No emoji found. Try a word like "food", "heart" or "travel".';
        list.appendChild(empty);
        return;
      }
      heading(hits.length + ' result' + (hits.length === 1 ? '' : 's'));
      list.appendChild(grid(hits));
      return;
    }

    if (S.emojiRecent.length) {
      heading('Recent');
      list.appendChild(grid(S.emojiRecent));
    }
    for (const cat of EMOJI_CATEGORIES) {
      heading(cat.name);
      list.appendChild(grid(cat.items));
    }
  }

  function onEmojiPicked(emoji) {
    if (S.pickerTarget === 'reaction' && S.reactTarget) {
      addReactionToMessage(S.reactTarget, emoji);
      closePicker();
      return;
    }
    insertAtCursor(emoji);
    pushEmojiRecent(emoji);
  }

  function insertAtCursor(text) {
    const input = $('input');
    if (!input) return;
    const start = input.selectionStart == null ? input.value.length : input.selectionStart;
    const end = input.selectionEnd == null ? input.value.length : input.selectionEnd;
    input.value = input.value.slice(0, start) + text + input.value.slice(end);
    const pos = start + text.length;
    try { input.setSelectionRange(pos, pos); } catch (e) { /* ignore */ }
    input.focus();
    autosize();
  }

  async function loadStickerPacks(force) {
    if (S.stickerPacks.length && !force) return S.stickerPacks;
    try {
      const data = await api('/api/stickers');
      S.stickerPacks = data.packs || [];
      if (!S.activePack && S.stickerPacks.length) S.activePack = S.stickerPacks[0].id;
    } catch (e) { /* offline */ }
    return S.stickerPacks;
  }

  function renderStickerPacks() {
    const bar = $('stickerPacks');
    if (!bar) return;
    bar.innerHTML = '';
    for (const pack of S.stickerPacks) {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('data-no-i18n', '');
      b.title = pack.name;
      b.classList.toggle('active', pack.id === S.activePack);
      const first = pack.stickers && pack.stickers[0];
      if (first && first.url && /^image\//.test(first.mime || '')) {
        const img = document.createElement('img');
        img.src = first.url;
        img.alt = pack.name;
        b.appendChild(img);
      } else {
        b.textContent = pack.icon || '⭐';
      }
      b.addEventListener('click', () => {
        S.activePack = pack.id;
        renderStickerPacks();
        renderStickerGrid();
      });
      bar.appendChild(b);
    }
  }

  function renderStickerGrid() {
    const grid = $('stickerGrid');
    if (!grid) return;
    grid.innerHTML = '';
    const pack = S.stickerPacks.find((p) => p.id === S.activePack) || S.stickerPacks[0];
    const empty = (text) => {
      const div = document.createElement('div');
      div.className = 'gif-note';
      div.textContent = text;
      grid.appendChild(div);
    };
    if (!pack) return empty('No sticker packs yet. Create one below.');
    if (!pack.stickers || !pack.stickers.length) return empty('This pack is empty. Add a picture below.');

    for (const sticker of pack.stickers) {
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'sticker-cell';
      cell.setAttribute('data-no-i18n', '');
      cell.title = sticker.emoji;
      if (sticker.url) {
        if (/^video\//.test(sticker.mime || '')) {
          const v = document.createElement('video');
          v.src = sticker.url;
          v.autoplay = true;
          v.loop = true;
          v.muted = true;
          v.playsInline = true;
          cell.appendChild(v);
        } else {
          const img = document.createElement('img');
          img.src = sticker.url;
          img.alt = sticker.emoji;
          img.loading = 'lazy';
          cell.appendChild(img);
        }
      } else {
        cell.textContent = sticker.emoji;
      }
      if (!pack.builtin) {
        const del = document.createElement('span');
        del.className = 'del';
        del.innerHTML = icon('x');
        del.addEventListener('click', async (e) => {
          e.stopPropagation();
          try {
            await api('/api/stickers/' + sticker.id, { method: 'DELETE' });
            pack.stickers = pack.stickers.filter((s) => s.id !== sticker.id);
            renderStickerGrid();
          } catch (err) { toast(err.message); }
        });
        cell.appendChild(del);
      }
      cell.addEventListener('click', () => onStickerPicked(sticker));
      grid.appendChild(cell);
    }
  }

  function onStickerPicked(sticker) {
    if (S.pickerTarget === 'reaction' && S.reactTarget) {
      addReactionToMessage(S.reactTarget, sticker.mediaId ? 'sticker:' + sticker.mediaId : sticker.emoji);
      closePicker();
      return;
    }
    /* Builtin pack stickers are emoji, not files: they are inserted into the composer and the
       picker must close for the tap to feel like a choice. It used to stay open, which left the
       composer covered and the send button unreachable. */
    if (!sticker.mediaId) {
      insertAtCursor(sticker.emoji);
      closePicker();
      return;
    }
    if (!S.activeId) { closePicker(); return toast('Open a chat first'); }
    closePicker();
    S.socket.emit('message:send', {
      chatId: S.activeId,
      type: 'sticker',
      mediaId: sticker.mediaId,
      clientId: uid(),
    }, (res) => {
      if (!res || !res.ok) toast((res && res.error) || 'Could not send sticker');
    });
  }

  /* Small curated set of openly hotlinkable GIFs, so the grid works with no API key and
     no third-party script. Search filters on tags; tapping uploads a copy into the chat. */
  /* Curated GIF catalog. Thumbnails and the downloaded GIF both come from this server
     (/api/gifs/:id), which proxies and caches Tenor: no API key, no CORS, and the page CSP
     never has to trust an external host. */
  const GIF_FALLBACK = [
    { id: 'hello', tags: 'hello hi wave hey' },
    { id: 'thumbs', tags: 'thumbs up ok nice good like' },
    { id: 'laugh', tags: 'laugh lol haha funny' },
    { id: 'party', tags: 'party celebrate yay hooray' },
    { id: 'no', tags: 'no nope stop' },
    { id: 'yes', tags: 'yes sure ok agreed' },
    { id: 'love', tags: 'love heart hearts' },
    { id: 'sad', tags: 'sad cry crying tears' },
    { id: 'dance', tags: 'dance dancing happy' },
    { id: 'wow', tags: 'wow omg surprise shock' },
    { id: 'thanks', tags: 'thank thanks please' },
    { id: 'sleep', tags: 'sleep tired night zzz' },
    { id: 'cat', tags: 'cat cute kitten' },
    { id: 'dog', tags: 'dog puppy happy' },
    { id: 'clap', tags: 'clap applause bravo' },
    { id: 'facepalm', tags: 'facepalm fail oops' },
    { id: 'coffee', tags: 'coffee morning sleepy' },
    { id: 'fire', tags: 'fire burn cool wow' },
    { id: 'unicorn', tags: 'rainbow unicorn magic' },
    { id: 'shrug', tags: 'shrug whatever idk' },
  ];



  function gifList() {
    return S.gifs && S.gifs.length ? S.gifs : GIF_FALLBACK.map((g) => ({ ...g, thumb: '/api/gifs/' + g.id }));
  }

  async function loadGifCatalog() {
    if (S.gifs) return S.gifs;
    try {
      const res = await fetchWithTimeout('/api/gifs', { headers: { Authorization: 'Bearer ' + S.token } }, 6000);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.gifs) && data.gifs.length) S.gifs = data.gifs;
      }
    } catch (e) { /* fall back to the built-in ids */ }
    return gifList();
  }

  function renderGifPane(query) {
    const grid = $('gifGrid');
    const note = $('gifNote');
    if (!grid) return;
    grid.innerHTML = '';
    const q = String(query || '').trim().toLowerCase();
    const items = gifList().filter((g) => !q || g.tags.includes(q));
    for (const gif of items) {
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'gif-cell';
      const img = document.createElement('img');
      img.src = gif.thumb || '/api/gifs/' + gif.id;
      img.alt = gif.tags;
      img.loading = 'lazy';
      img.decoding = 'async';
      cell.appendChild(img);
      const cap = document.createElement('span');
      cap.textContent = gif.tags.split(' ')[0];
      cell.appendChild(cap);
      cell.addEventListener('click', () => sendGif(gif));
      grid.appendChild(cell);
    }
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'gif-note';
      empty.textContent = 'No GIFs match that search.';
      grid.appendChild(empty);
    }
    if (note) note.textContent = 'Tap a GIF to send it into the current chat.';
  }

  async function sendGif(gif) {
    if (!S.activeId) return toast('Open a chat first');
    closePicker();
    try {
      toast('Sending GIF…');
      const url = gif.thumb || '/api/gifs/' + gif.id;
      const res = await fetchWithTimeout(url, { headers: { Authorization: 'Bearer ' + S.token } }, 20000);
      if (!res.ok) throw new Error('download failed');
      const blob = await res.blob();
      const type = blob.type || 'image/gif';
      const ext = /gif/.test(type) ? 'gif' : /mp4/.test(type) ? 'mp4' : 'webp';
      addPendingBlob(blob, /video/.test(type) ? 'video' : 'image', 'animation.' + ext, {});
    } catch (e) {
      toast('Could not send that GIF');
    }
  }

  /* Position the desktop popover above the button that opened it (the emoji button in the
     composer or the "+" in a reaction sheet), clamped to the viewport. Mobile keeps the
     bottom-sheet layout from CSS. */
  function placePicker() {
    if (window.matchMedia('(max-width: 960px)').matches) {
      document.getElementById('pickerBody').style.removeProperty('--picker-x');
      document.getElementById('pickerBody').style.removeProperty('--picker-y');
      return;
    }
    const body = $('pickerBody');
    const anchor = S.pickerTarget === 'reaction' && S.reactTarget
      ? (S.reactTarget.querySelector ? S.reactTarget.querySelector('.bubble') || S.reactTarget : null)
      : $('emojiBtn');
    if (!body || !anchor) return;
    const box = anchor.getBoundingClientRect();
    const width = 392;
    const left = Math.max(12, Math.min(window.innerWidth - width - 12, box.left - 12));
    const height = Math.min(window.innerHeight * 0.56, 460);
    const bottom = Math.max(12, window.innerHeight - box.top + 8);
    body.style.setProperty('--picker-x', left + 'px');
    body.style.setProperty('--picker-y', Math.min(bottom, window.innerHeight - height - 12) + 'px');
  }

  function openPicker(pane, target) {
    S.pickerTarget = target || 'composer';
    if (S.pickerTarget !== 'reaction') S.reactTarget = null;
    $('picker').hidden = false;
    placePicker();
    setPickerPane(pane || S.pickerPane || 'emoji');
    const hint = $('pickerReactHint');
    if (S.pickerTarget === 'reaction') {
      if (!hint) {
        const div = document.createElement('div');
        div.className = 'picker-hint';
        div.id = 'pickerReactHint';
        div.textContent = 'Pick any emoji or sticker to react';
        $('pickerBody').insertBefore(div, $('pickerBody').children[0].nextSibling);
      }
    } else if (hint) {
      hint.remove();
    }
  }

  function closePicker() {
    $('picker').hidden = true;
    S.reactTarget = null;
    S.pickerTarget = 'composer';
    const hint = $('pickerReactHint');
    if (hint) hint.remove();
  }

  function setPickerPane(pane) {
    S.pickerPane = pane;
    document.querySelectorAll('.picker-tab').forEach((b) => b.classList.toggle('active', b.dataset.pane === pane));
    document.querySelectorAll('.picker-pane').forEach((p) => { p.hidden = p.dataset.pane !== pane; });
    if (pane === 'emoji') {
      renderEmojiPane($('emojiSearch') ? $('emojiSearch').value : '');
      loadEmojiIndex();
    }
    if (pane === 'stickers') {
      loadStickerPacks().then(() => { renderStickerPacks(); renderStickerGrid(); });
    }
    if (pane === 'gif') {
      renderGifPane($('gifSearch') ? $('gifSearch').value : '');
      loadGifCatalog().then(() => renderGifPane($('gifSearch') ? $('gifSearch').value : ''));
    }
  }

  function wirePicker() {
    const btn = $('emojiBtn');
    if (btn) btn.addEventListener('click', () => {
      if ($('picker').hidden) openPicker('emoji', 'composer');
      else closePicker();
    });
    const close = $('pickerClose');
    if (close) close.addEventListener('click', closePicker);
    const wrap = $('picker');
    if (wrap) wrap.addEventListener('click', (e) => { if (e.target === wrap) closePicker(); });
    /* Desktop popover: close on any click outside the panel (the wrap is click-through). */
    document.addEventListener('pointerdown', (e) => {
      if ($('picker').hidden) return;
      if (!window.matchMedia('(min-width: 961px)').matches) return;
      const body = $('pickerBody');
      if (body && body.contains(e.target)) return;
      if (e.target.closest && e.target.closest('#emojiBtn, #pickerToggle, .emoji-more')) return;
      closePicker();
    });
    window.addEventListener('resize', () => { if (!$('picker').hidden) placePicker(); });

    document.querySelectorAll('.picker-tab').forEach((b) => {
      b.addEventListener('click', () => setPickerPane(b.dataset.pane));
    });
    const es = $('emojiSearch');
    if (es) es.addEventListener('input', () => renderEmojiPane(es.value));
    const gs = $('gifSearch');
    if (gs) gs.addEventListener('input', () => renderGifPane(gs.value));

    const newPack = $('stickerNewPack');
    if (newPack) newPack.addEventListener('click', async () => {
      const name = await promptDialog('New sticker pack', 'Pack name');
      if (!name) return;
      try {
        await api('/api/stickers/packs', { method: 'POST', body: JSON.stringify({ name, icon: '⭐' }) });
        await loadStickerPacks(true);
        S.activePack = S.stickerPacks[S.stickerPacks.length - 1].id;
        renderStickerPacks();
        renderStickerGrid();
        toast('Pack created');
      } catch (err) { toast(err.message); }
    });

    const add = $('stickerAdd');
    if (add) add.addEventListener('click', () => {
      const pack = S.stickerPacks.find((p) => p.id === S.activePack);
      if (!pack) return toast('Create a pack first');
      if (pack.builtin) return toast('Create your own pack to add stickers');
      /* The picker sits above the modal layer, so it has to go before the studio opens or
         the studio is visible but untouchable. */
      closePicker();
      startStickerAdd(pack);
    });

    loadEmojiRecent();
  }

  /* ------------------------------------------------------------------ */
  /* Sticker Studio                                                      */
  /* ------------------------------------------------------------------ */
  /* Canvas editor: fit/crop to 512×512, freehand brush, eraser, magic-wand
     background removal, draggable text and emoji overlays with an optional
     white contour. Animated sources (GIF, animated WebP, APNG) are never
     flattened — the browser would decode one frame and destroy the animation,
     so those are uploaded byte-for-byte after a confirmation. */

  const STICKER_SIZE = 512;

  function isAnimatedBytes(buf, mime) {
    const b = new Uint8Array(buf);
    const type = String(mime || '').toLowerCase();
    if (type === 'image/gif') {
      let frames = 0;
      for (let i = 0; i + 2 < b.length; i += 1) {
        if (b[i] === 0x21 && b[i + 1] === 0xf9 && b[i + 2] === 0x04) frames += 1;
        if (frames > 1) return true;
      }
      return false;
    }
    const has = (tag) => {
      const t = tag.split('').map((c) => c.charCodeAt(0));
      outer: for (let i = 0; i + t.length <= b.length; i += 1) {
        for (let j = 0; j < t.length; j += 1) if (b[i + j] !== t[j]) continue outer;
        return true;
      }
      return false;
    };
    if (type === 'image/png' || type === 'image/apng') return has('acTL');
    if (type === 'image/webp') return has('ANIM');
    return false;
  }

  /* An animation can only survive if it is uploaded untouched, so this decides between the
     canvas editor and a direct upload. Sniffing the container is the only honest answer:
     decoding with createImageBitmap would hand back one frame and always look "static". */
  async function isAnimatedFile(file) {
    if (/^video\//.test(file.type || '')) return true;
    if (!/^image\//.test(file.type || '')) return false;
    try {
      /* A GIF's loop block and frame descriptors live near the start; APNG's acTL and
         WebP's ANIM chunk are in the first few KB too. */
      const head = await file.slice(0, 256 * 1024).arrayBuffer();
      return isAnimatedBytes(head, file.type);
    } catch (e) {
      return false;
    }
  }

  /* Ask for the emoji tag that shows in the sticker drawer, then upload. */
  function openStickerTagDialog(file, pack, animated) {
    return new Promise((resolve) => {
      const card = document.createElement('div');
      card.innerHTML = '<h2>Add sticker</h2>';
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = animated
        ? 'Animated sticker — it is uploaded as-is so the animation survives.'
        : 'Pick the emoji that best matches this sticker.';
      card.appendChild(p);

      const emojiInput = document.createElement('input');
      emojiInput.type = 'text';
      emojiInput.value = '🙂';
      emojiInput.maxLength = 8;
      emojiInput.className = 'emoji-tag';
      emojiInput.setAttribute('aria-label', 'Sticker emoji');
      card.appendChild(emojiInput);

      const preview = document.createElement('div');
      preview.className = 'sticker-preview';
      const url = URL.createObjectURL(file);
      if (animated && /^video\//.test(file.type || '')) {
        const v = document.createElement('video');
        v.src = url; v.autoplay = true; v.loop = true; v.muted = true; v.playsInline = true;
        preview.appendChild(v);
      } else {
        const img = document.createElement('img');
        img.src = url; img.alt = '';
        preview.appendChild(img);
      }
      card.appendChild(preview);

      const actions = document.createElement('div');
      actions.className = 'actions';
      const done = (value) => { URL.revokeObjectURL(url); closeModal(); resolve(value); };
      actions.appendChild(button('Cancel', 'ghost', () => done(null)));
      actions.appendChild(button('Add to pack', 'primary', () => done({
        emoji: emojiInput.value.trim() || '🙂',
        file,
      })));
      card.appendChild(actions);
      openModal(card);
      modalCancel = () => done(null);
      setTimeout(() => emojiInput.focus(), 50);
    });
  }

  async function saveStickerFile(blob, emoji, pack) {
    const media = await uploadSticker(new File([blob], 'sticker.png', { type: blob.type || 'image/png' }));
    await api('/api/stickers/packs/' + pack.id + '/stickers', {
      method: 'POST',
      body: JSON.stringify({ mediaId: media.id, emoji: emoji || '🙂' }),
    });
    await loadStickerPacks(true);
    S.activePack = pack.id;
    renderStickerPacks();
    renderStickerGrid();
  }

  function openStickerStudio(file, pack) {
    const stage = document.createElement('div');
    stage.className = 'studio';
    stage.innerHTML = [
      '<div class="studio-top">',
      '  <div class="studio-title">Sticker Studio</div>',
      '  <div class="studio-emoji"><span class="muted">Tag</span><input id="stEmoji" class="emoji-tag" maxlength="8" value="🙂" aria-label="Sticker emoji" /></div>',
      '</div>',
      '<div class="studio-stage-wrap">',
      '  <div class="studio-stage" id="stStage"><canvas id="stCanvas" width="512" height="512"></canvas></div>',
      '</div>',
      '<div class="studio-tools" role="toolbar" aria-label="Sticker tools">',
      '  <button type="button" class="stool active" data-tool="move" title="Move / crop"><svg class="ic"><use href="#i-move"></use></svg></button>',
      '  <button type="button" class="stool" data-tool="brush" title="Brush"><svg class="ic"><use href="#i-brush"></use></svg></button>',
      '  <button type="button" class="stool" data-tool="eraser" title="Eraser"><svg class="ic"><use href="#i-eraser"></use></svg></button>',
      '  <button type="button" class="stool" data-tool="wand" title="Remove background"><svg class="ic"><use href="#i-wand"></use></svg></button>',
      '  <button type="button" class="stool" data-tool="text" title="Text"><svg class="ic"><use href="#i-text"></use></svg></button>',
      '  <button type="button" class="stool" data-tool="emoji" title="Emoji"><svg class="ic"><use href="#i-smile"></use></svg></button>',
      '  <button type="button" class="stool" data-tool="undo" title="Undo"><svg class="ic"><use href="#i-undo"></use></svg></button>',
      '</div>',
      '<div class="studio-opts" id="stOpts"></div>',
      '<div class="studio-actions">',
      '  <button type="button" class="btn ghost" id="stCancel">Cancel</button>',
      '  <button type="button" class="btn primary" id="stSave">Save sticker</button>',
      '</div>',
    ].join('');

    openModal(stage, true);
    const canvas = stage.querySelector('#stCanvas');
    const ctx = canvas.getContext('2d');
    const stageEl = stage.querySelector('#stStage');

    const st = {
      tool: 'move',
      img: null,
      /* transform of the source image inside the 512 box */
      scale: 1,
      ox: 0,
      oy: 0,
      /* vector layers so undo is cheap and text stays crisp */
      strokes: [],
      texts: [],
      emojis: [],
      color: '#ff4d6d',
      size: 14,
      outline: false,
      pendingText: '',
      pendingEmoji: '🙂',
      drag: null,
      history: [],
    };

    function render() {
      ctx.clearRect(0, 0, STICKER_SIZE, STICKER_SIZE);
      if (st.img) {
        ctx.save();
        ctx.translate(st.ox, st.oy);
        ctx.scale(st.scale, st.scale);
        ctx.drawImage(st.img, 0, 0);
        ctx.restore();
      }
      for (const stroke of st.strokes) drawStroke(stroke);
      for (const t of st.texts) drawText(t);
      for (const e of st.emojis) drawEmoji(e);
      if (st.drag && st.drag.kind === 'text') {
        ctx.save();
        ctx.strokeStyle = 'rgba(143,211,255,.9)';
        ctx.setLineDash([6, 6]);
        ctx.lineWidth = 1.5;
        const box = textBox(st.drag.item);
        ctx.strokeRect(box.x - 4, box.y - 4, box.w + 8, box.h + 8);
        ctx.restore();
      }
    }

    function drawStroke(stroke) {
      if (stroke.points.length < 1) return;
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.lineWidth = stroke.size;
      ctx.strokeStyle = stroke.color;
      if (stroke.erase) ctx.globalCompositeOperation = 'destination-out';
      ctx.beginPath();
      const p0 = stroke.points[0];
      ctx.moveTo(p0.x, p0.y);
      if (stroke.points.length === 1) ctx.lineTo(p0.x + 0.01, p0.y);
      for (let i = 1; i < stroke.points.length; i += 1) {
        const p = stroke.points[i];
        ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
      ctx.restore();
    }

    function drawText(t) {
      ctx.save();
      ctx.font = '700 ' + t.size + 'px system-ui, "Segoe UI", Roboto, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (t.outline) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(3, t.size * 0.16);
        ctx.strokeStyle = '#fff';
        ctx.strokeText(t.text, t.x, t.y);
      }
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, t.y);
      ctx.restore();
    }

    function drawEmoji(e) {
      ctx.save();
      ctx.font = e.size + 'px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (e.outline) {
        /* A white halo behind a colour emoji: draw the glyph as a stroke mask via shadow. */
        ctx.shadowColor = '#fff';
        ctx.shadowBlur = Math.max(4, e.size * 0.13);
        ctx.fillStyle = '#fff';
        ctx.fillText(e.ch, e.x, e.y);
        ctx.fillText(e.ch, e.x, e.y);
        ctx.shadowBlur = 0;
      }
      ctx.fillText(e.ch, e.x, e.y);
      ctx.restore();
    }

    function textBox(t) {
      ctx.save();
      ctx.font = '700 ' + t.size + 'px system-ui, "Segoe UI", Roboto, sans-serif';
      const w = ctx.measureText(t.text).width;
      ctx.restore();
      return { x: t.x - w / 2, y: t.y - t.size / 2, w, h: t.size };
    }

    /* --- coordinate mapping: pointer in stage px -> canvas px --- */
    function toCanvas(ev) {
      const r = canvas.getBoundingClientRect();
      return {
        x: ((ev.clientX - r.left) / r.width) * STICKER_SIZE,
        y: ((ev.clientY - r.top) / r.height) * STICKER_SIZE,
      };
    }

    function hitTest(pt) {
      for (let i = st.texts.length - 1; i >= 0; i -= 1) {
        const b = textBox(st.texts[i]);
        if (pt.x >= b.x - 8 && pt.x <= b.x + b.w + 8 && pt.y >= b.y - 8 && pt.y <= b.y + b.h + 8) {
          return { kind: 'text', item: st.texts[i], index: i };
        }
      }
      for (let i = st.emojis.length - 1; i >= 0; i -= 1) {
        const e = st.emojis[i];
        if (Math.abs(pt.x - e.x) < e.size * 0.6 && Math.abs(pt.y - e.y) < e.size * 0.6) {
          return { kind: 'emoji', item: e, index: i };
        }
      }
      return null;
    }

    /* --- pointer handling --- */
    canvas.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      canvas.setPointerCapture(ev.pointerId);
      const pt = toCanvas(ev);

      if (st.tool === 'move') {
        const hit = hitTest(pt);
        if (hit) { st.drag = { ...hit, dx: pt.x - hit.item.x, dy: pt.y - hit.item.y, moved: true }; render(); return; }
        /* Nothing under the pointer: drag the background image itself. */
        st.drag = { kind: 'image', sx: pt.x, sy: pt.y, ox: st.ox, oy: st.oy, moved: true };
        return;
      }
      if (st.tool === 'brush' || st.tool === 'eraser') {
        snapshot();
        const stroke = {
          points: [pt],
          color: st.color,
          size: st.tool === 'eraser' ? st.size * 2.2 : st.size,
          erase: st.tool === 'eraser',
        };
        st.strokes.push(stroke);
        st.drag = { kind: 'stroke', stroke, moved: true };
        render();
        return;
      }
      if (st.tool === 'wand') {
        snapshot();
        magicWand(pt);
        return;
      }
      if (st.tool === 'text' || st.tool === 'emoji') {
        const hit = hitTest(pt);
        if (hit) { st.drag = { ...hit, dx: pt.x - hit.item.x, dy: pt.y - hit.item.y, moved: true }; render(); return; }
        addOverlayAt(pt);
      }
    });

    canvas.addEventListener('pointermove', (ev) => {
      if (!st.drag) return;
      const pt = toCanvas(ev);
      if (st.drag.kind === 'stroke') {
        st.drag.stroke.points.push(pt);
        render();
        return;
      }
      if (st.drag.kind === 'image') {
        st.ox = st.drag.ox + (pt.x - st.drag.sx);
        st.oy = st.drag.oy + (pt.y - st.drag.sy);
        render();
        return;
      }
      st.drag.item.x = pt.x - st.drag.dx;
      st.drag.item.y = pt.y - st.drag.dy;
      render();
    });

    canvas.addEventListener('pointerup', (ev) => {
      if (st.drag) {
        /* A brush stroke that never moved is a dot; keep it, but a click with an empty
           stroke list must not leave a no-op in the history. */
        try { canvas.releasePointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
        st.drag = null;
        render();
      }
    });
    canvas.addEventListener('pointercancel', () => { st.drag = null; render(); });

    /* pinch / wheel zoom for the crop step */
    stageEl.addEventListener('wheel', (ev) => {
      if (st.tool !== 'move' || !st.img) return;
      ev.preventDefault();
      const pt = toCanvas(ev);
      const factor = ev.deltaY < 0 ? 1.08 : 1 / 1.08;
      zoomAt(pt, factor);
    }, { passive: false });

    function zoomAt(pt, factor) {
      const next = Math.max(0.2, Math.min(8, st.scale * factor));
      const k = next / st.scale;
      st.ox = pt.x - (pt.x - st.ox) * k;
      st.oy = pt.y - (pt.y - st.oy) * k;
      st.scale = next;
      render();
    }

    /* --- overlays --- */
    /* Text and emoji are typed into the toolbar, not a dialog: a second modal would replace
       the studio's own card (openModal reuses one container) and throw the work away. */
    function addOverlayAt(pt) {
      if (st.tool === 'text') {
        const text = (st.pendingText || '').trim();
        if (!text) {
          const field = stage.querySelector('#stText');
          if (field) field.focus();
          return toast('Type the text first, then tap the canvas');
        }
        snapshot();
        st.texts.push({ text, x: pt.x, y: pt.y, size: st.size * 3, color: st.color, outline: st.outline });
        render();
        return;
      }
      if (st.tool === 'emoji') {
        const ch = (st.pendingEmoji || '🙂').trim() || '🙂';
        snapshot();
        st.emojis.push({ ch, x: pt.x, y: pt.y, size: st.size * 4, outline: st.outline });
        render();
      }
    }

    /* --- magic wand: flood-fill transparent from the clicked pixel --- */
    function magicWand(pt) {
      const data = ctx.getImageData(0, 0, STICKER_SIZE, STICKER_SIZE);
      const w = STICKER_SIZE;
      const idx = (Math.round(pt.y) * w + Math.round(pt.x)) * 4;
      const target = [data.data[idx], data.data[idx + 1], data.data[idx + 2], data.data[idx + 3]];
      const tol = 42;
      const stack = [[Math.round(pt.x), Math.round(pt.y)]];
      const seen = new Uint8Array(w * w);
      let removed = 0;
      while (stack.length) {
        const [x, y] = stack.pop();
        if (x < 0 || y < 0 || x >= w || y >= w) continue;
        const p = y * w + x;
        if (seen[p]) continue;
        seen[p] = 1;
        const i = p * 4;
        const d = data.data;
        const dist = Math.abs(d[i] - target[0]) + Math.abs(d[i + 1] - target[1]) +
          Math.abs(d[i + 2] - target[2]) + Math.abs(d[i + 3] - target[3]);
        if (dist > tol) continue;
        d[i + 3] = 0;
        removed += 1;
        stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
      }
      if (!removed) return toast('Nothing to remove here');
      /* getImageData was taken from the fully rendered frame, so writing it back *is* the
         result: the removed pixels now have alpha 0 and everything else is untouched.
         The overlays that were drawn into that frame are baked in, so the vector layers
         are cleared to avoid drawing them a second time. */
      const patch = document.createElement('canvas');
      patch.width = STICKER_SIZE;
      patch.height = STICKER_SIZE;
      patch.getContext('2d').putImageData(data, 0, 0);
      st.img = patch;
      st.strokes = [];
      st.texts = [];
      st.emojis = [];
      st.scale = 1;
      st.ox = 0;
      st.oy = 0;
      render();
      toast('Background removed');
    }

    /* --- toolbar --- */
    const tools = stage.querySelectorAll('.stool');
    tools.forEach((b) => b.addEventListener('click', () => {
      const tool = b.dataset.tool;
      if (tool === 'undo') return undo();
      st.tool = tool;
      tools.forEach((x) => x.classList.toggle('active', x === b));
      refreshToolOpts();
    }));

    /* Undo works on whole-state snapshots: a stroke, a text, a delete and a background
       removal are all one step each, in the order the user did them. Deep-copying the
       layers is cheap at this size and avoids per-tool bookkeeping. */
    function snapshot() {
      st.history.push({
        strokes: st.strokes.map((x) => ({ ...x, points: x.points.map((p) => ({ ...p })) })),
        texts: st.texts.map((x) => ({ ...x })),
        emojis: st.emojis.map((x) => ({ ...x })),
        img: st.img,
        scale: st.scale,
        ox: st.ox,
        oy: st.oy,
      });
      if (st.history.length > 40) st.history.shift();
    }

    function undo() {
      if (st.drag || !st.history.length) return;
      const prev = st.history.pop();
      st.strokes = prev.strokes;
      st.texts = prev.texts;
      st.emojis = prev.emojis;
      st.img = prev.img;
      st.scale = prev.scale;
      st.ox = prev.ox;
      st.oy = prev.oy;
      render();
      refreshToolOpts();
    }

    function refreshToolOpts() {
      const box = stage.querySelector('#stOpts');
      box.innerHTML = '';
      if (st.tool === 'text' || st.tool === 'emoji' || st.tool === 'brush') {
        const colors = ['#ffffff', '#0b1118', '#ff4d6d', '#ffb020', '#3ddc84', '#4ea8ff', '#b06cff'];
        const row = document.createElement('div');
        row.className = 'st-colors';
        for (const c of colors) {
          const sw = document.createElement('button');
          sw.type = 'button';
          sw.className = 'st-color' + (c === st.color ? ' active' : '');
          sw.style.background = c;
          sw.setAttribute('aria-label', 'Colour ' + c);
          sw.addEventListener('click', () => { st.color = c; refreshToolOpts(); });
          row.appendChild(sw);
        }
        box.appendChild(row);
      }
      if (st.tool === 'brush' || st.tool === 'eraser' || st.tool === 'text' || st.tool === 'emoji') {
        const wrap = document.createElement('label');
        wrap.className = 'st-size';
        wrap.innerHTML = '<span>Size</span>';
        const range = document.createElement('input');
        range.type = 'range';
        range.min = '3';
        range.max = '48';
        range.value = String(st.size);
        range.addEventListener('input', () => { st.size = Number(range.value); });
        wrap.appendChild(range);
        box.appendChild(wrap);
      }
      if (st.tool === 'text') {
        const wrap = document.createElement('label');
        wrap.className = 'st-field';
        wrap.innerHTML = '<span>Text</span>';
        const field = document.createElement('input');
        field.id = 'stText';
        field.type = 'text';
        field.placeholder = 'Type, then tap the sticker';
        field.maxLength = 40;
        field.value = st.pendingText || '';
        field.addEventListener('input', () => { st.pendingText = field.value; });
        field.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); field.blur(); }
        });
        wrap.appendChild(field);
        box.appendChild(wrap);
      }
      if (st.tool === 'emoji') {
        const wrap = document.createElement('label');
        wrap.className = 'st-field';
        wrap.innerHTML = '<span>Emoji</span>';
        const field = document.createElement('input');
        field.type = 'text';
        field.className = 'emoji-tag';
        field.maxLength = 8;
        field.value = st.pendingEmoji || '🙂';
        field.addEventListener('input', () => { st.pendingEmoji = field.value; });
        field.addEventListener('keydown', (e) => e.stopPropagation());
        wrap.appendChild(field);
        box.appendChild(wrap);
      }
      if (st.tool === 'text' || st.tool === 'emoji') {
        const lbl = document.createElement('label');
        lbl.className = 'st-check';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = st.outline;
        cb.addEventListener('change', () => { st.outline = cb.checked; });
        lbl.appendChild(cb);
        lbl.appendChild(document.createTextNode('White contour'));
        box.appendChild(lbl);
      }
      if (st.tool === 'move') {
        const hint = document.createElement('span');
        hint.className = 'muted st-hint';
        hint.textContent = 'Drag to reposition · scroll to zoom';
        box.appendChild(hint);
      }
      if (st.tool === 'wand') {
        const hint = document.createElement('span');
        hint.className = 'muted st-hint';
        hint.textContent = 'Tap a colour in the picture to erase it';
        box.appendChild(hint);
      }
    }

    stage.querySelector('#stCancel').addEventListener('click', closeModal);
    stage.querySelector('#stSave').addEventListener('click', async () => {
      if (!st.img) return toast('Pick an image first');
      const emoji = stage.querySelector('#stEmoji').value.trim() || '🙂';
      const btn = stage.querySelector('#stSave');
      btn.disabled = true;
      btn.textContent = 'Saving…';
      try {
        const out = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (!out) throw new Error('Could not export the sticker');
        await saveStickerFile(out, emoji, pack);
        closeModal();
        toast('Sticker added');
      } catch (err) {
        toast(err.message);
        btn.disabled = false;
        btn.textContent = 'Save sticker';
      }
    });

    /* --- load the source --- */
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      /* "cover" fit: the shortest side fills the box, so no transparent margins. */
      const scale = Math.max(STICKER_SIZE / img.width, STICKER_SIZE / img.height);
      st.img = img;
      st.scale = scale;
      st.ox = (STICKER_SIZE - img.width * scale) / 2;
      st.oy = (STICKER_SIZE - img.height * scale) / 2;
      URL.revokeObjectURL(url);
      render();
      refreshToolOpts();
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      closeModal();
      toast('That file could not be decoded');
    };
    img.src = url;
    refreshToolOpts();
    render();
  }

  /* Entry point used by the picker: animated files skip the editor. */
  async function startStickerAdd(pack) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/webp,image/jpeg,image/gif,image/apng,image/*';
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      if (file.size > 8 * 1024 * 1024) return toast('Sticker must be under 8 MB');
      let animated = false;
      try { animated = await isAnimatedFile(file); } catch (e) { animated = false; }
      if (animated) {
        const tag = await openStickerTagDialog(file, pack, true);
        if (!tag) return;
        try {
          await saveStickerFile(tag.file, tag.emoji, pack);
          toast('Sticker added');
        } catch (err) { toast(err.message); }
        return;
      }
      openStickerStudio(file, pack);
    });
    input.click();
  }

  /* ------------------------------------------------------------------ */
  /* unified record button gestures                                      */
  /* ------------------------------------------------------------------ */
  /* Gesture map (mirrors the v3 spec):
       tap            -> switch between voice and video
       press & hold   -> record in the selected mode, release to send
       swipe up       -> hands-free lock, then Cancel/Send stay visible
       swipe left/down-> discard without sending
     Recording starts after a ~130 ms press threshold so a pure tap never flashes the
     camera or asks for microphone access. */
  function wireRecordButton() {
    const btn = $('recBtn');
    if (!btn) return;
    try {
      const saved = localStorage.getItem('nest_rec_mode');
      if (saved) S.recMode = saved === 'video' ? 'video' : 'voice';
    } catch (e) { /* ignore */ }
    setRecMode(S.recMode);

    let pointerId = null;   /* the finger that started the gesture */
    let startX = 0;
    let startY = 0;
    let pressAt = 0;
    let pressTimer = null;
    let pressed = false;
    let dragged = false;

    const isRecording = () => !!(S.rec && (S.rec.active || S.rec.starting));

    const onMove = (e) => {
      /* Ignore a second finger: flipping the camera must not disturb the gesture. */
      if (!pressed || e.pointerId !== pointerId) return;
      const dy = startY - e.clientY;
      const dx = e.clientX - startX;
      if (!S.rec || !S.rec.active) return;
      if (!S.rec.locked && dy > 44 && Math.abs(dx) < 80) {
        dragged = true;
        setRecLocked(true);
        if (navigator.vibrate) { try { navigator.vibrate(18); } catch (err) { /* ignore */ } }
        return;
      }
      if (!S.rec.locked && !S.rec.cancelled && (dx < -70 || e.clientY - startY > 64)) {
        dragged = true;
        S.rec.cancelled = true;
        finishRecord(false);
        teardown();
      }
    };

    function teardown() {
      pressed = false;
      dragged = false;
      pointerId = null;
      clearTimeout(pressTimer);
      pressTimer = null;
      btn.classList.remove('holding');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    }

    function onCancel(e) {
      if (!pressed || (pointerId != null && e && e.pointerId !== pointerId)) return;
      teardown();
      if (S.rec && !S.rec.locked) finishRecord(false);
    }

    function onUp(e) {
      if (!pressed) return;
      if (pointerId != null && e && e.pointerId != null && e.pointerId !== pointerId) return;
      const quick = Date.now() - pressAt < 220;
      const flew = dragged;
      teardown();
      if (!S.rec) {
        if (quick && !flew) {
          setRecMode(recMode() === 'video' ? 'voice' : 'video');
          if (navigator.vibrate) { try { navigator.vibrate(10); } catch (err) { /* ignore */ } }
        }
        return;
      }
      if (S.rec.locked) return;             /* hands-free: Send / Cancel own the rest */
      if (S.rec.cancelled) return;
      finishRecord(true);
    }

    const press = (e) => {
      if (e.button != null && e.button !== 0) return;
      if (isRecording()) {
        /* Tapping the button while hands-free sends the recording. */
        if (S.rec.locked) finishRecord(true);
        return;
      }
      if (pressed) return;                  /* already tracking another finger */
      pointerId = e.pointerId == null ? null : e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      pressAt = Date.now();
      pressed = true;
      dragged = false;
      btn.classList.add('holding');
      if (e.cancelable) e.preventDefault();
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      clearTimeout(pressTimer);
      /* Short press threshold: a pure tap never flashes the camera or asks for the mic. */
      pressTimer = setTimeout(() => {
        pressTimer = null;
        if (!pressed) return;
        beginRecord(recMode());
      }, 130);
    };

    if (window.PointerEvent) {
      btn.addEventListener('pointerdown', press);
    } else {
      /* Old Android WebViews shipped without Pointer Events. Map touch to the same
         handlers so hold/lock/cancel still work there. */
      btn.addEventListener('touchstart', (e) => {
        const t = e.touches && e.touches[0];
        if (!t) return;
        press({ clientX: t.clientX, clientY: t.clientY, pointerId: null, cancelable: true, preventDefault: () => e.preventDefault() });
      }, { passive: false });
      window.addEventListener('touchmove', (e) => {
        const t = e.touches && e.touches[0];
        if (t) onMove({ clientX: t.clientX, clientY: t.clientY, pointerId: null });
      }, { passive: true });
      window.addEventListener('touchend', () => onUp({ pointerId: null }), { passive: true });
      window.addEventListener('touchcancel', () => onCancel({ pointerId: null }), { passive: true });
    }
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    /* Keyboard accessibility: Enter/Space toggles mode; hold is touch/pointer only. */
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setRecMode(recMode() === 'video' ? 'voice' : 'video');
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* message actions                                                     */
  /* ------------------------------------------------------------------ */
  function openSheet(m) {
    if (!m) return;
    S.sheetMsg = m;
    const own = m.sender.id === S.me.id;
    const chat = S.chats.get(m.chatId || S.activeId);
    const admin = chat && (chat.role === 'owner' || chat.role === 'admin');
    const sheet = $('sheetBody');
    sheet.querySelector('[data-act="edit"]').hidden = !(own && ['text', 'image', 'video', 'file'].includes(m.type));
    sheet.querySelector('[data-act="delete"]').hidden = !(own || admin);
    sheet.querySelector('[data-act="pin"]').hidden = !(chat && (chat.type === 'dm' || admin));
    sheet.querySelector('[data-act="copy"]').hidden = !m.text;
    /* Tags exist only in Saved Messages, and only for the owner: a tag on someone else's
       message would be a private bookmark the server refuses anyway. */
    const savedChat = chat && chat.isSelf;
    const tagBtn = sheet.querySelector('[data-act="tag"]');
    if (tagBtn) tagBtn.hidden = !(savedChat && m.sender.id === S.me.id);
    sheet.querySelector('[data-act="reply"]').hidden = false;
    sheet.querySelector('[data-act="forward"]').hidden = false;

    const row = $('sheetEmojis');
    row.innerHTML = '';
    for (const emoji of EMOJIS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = emoji;
      b.setAttribute('aria-label', 'React ' + emoji);
      b.addEventListener('click', () => {
        toggleReaction(m, emoji);
        closeSheet();
      });
      row.appendChild(b);
    }
    /* Any emoji or any sticker from the full picker, not just the eight presets. */
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'emoji-more';
    more.title = tr('Any emoji or sticker');
    more.innerHTML = '<svg class="ic"><use href="#i-plus-circle"></use></svg>';
    more.addEventListener('click', () => {
      const target = m;
      closeSheet();
      S.reactTarget = target;
      openPicker('emoji', 'reaction');
    });
    row.appendChild(more);
    row.hidden = false;
    $('sheet').hidden = false;
  }

  function closeSheet() {
    $('sheet').hidden = true;
    S.sheetMsg = null;
  }

  async function toggleReaction(m, emoji) {
    S.flashReaction = { msgId: m.id, emoji };
    try {
      await api('/api/messages/' + m.id + '/react', {
        method: 'POST',
        body: JSON.stringify({ emoji }),
      });
    } catch (err) {
      S.flashReaction = null;
      toast(err.message);
    }
  }

  function addReactionToMessage(m, emoji) {
    toggleReaction(m, emoji);
  }

  function openDeleteConfirm(m) {
    const chat = S.chats.get(m.chatId || S.activeId);
    const admin = chat && (chat.role === 'owner' || chat.role === 'admin');
    const card = document.createElement('div');
    card.innerHTML = '<h2>Delete message</h2><p class="muted">Choose how to delete it.</p>';
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.style.flexWrap = 'wrap';

    actions.appendChild(button('Delete for me', 'ghost', async () => {
      try {
        await api('/api/messages/' + m.id + '?scope=me', { method: 'DELETE' });
        removeFromLocal(m.id);
        closeModal();
      } catch (err) { toast(err.message); }
    }));

    if (m.sender.id === S.me.id || admin) {
      actions.appendChild(button('Delete for everyone', 'danger', async () => {
        try {
          await api('/api/messages/' + m.id, { method: 'DELETE' });
          closeModal();
        } catch (err) { toast(err.message); }
      }));
    }
    actions.appendChild(button('Cancel', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  function removeFromLocal(id) {
    const arr = S.messages.get(S.activeId) || [];
    const idx = arr.findIndex((m) => String(m.id) === String(id));
    if (idx >= 0) arr.splice(idx, 1);
    removeNode(id);
  }

  /* Shared by the reply action and swipe-to-reply. */
  function startReply(m, quote) {
    if (!m) return;
    S.reply = m;
    S.replyQuote = quote || null;
    S.editing = null;
    showComposerContext();
    try { $('input').focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }

  async function doSheetAction(act) {
    const m = S.sheetMsg;
    if (!m) return;
    closeSheet();
    if (act === 'reply') {
      /* A selected phrase inside the message means the user wants to answer that phrase;
         otherwise reply to the whole message. */
      const sel = String(window.getSelection ? window.getSelection().toString() : '').trim();
      startReply(m, sel && sel.length <= 400 ? sel : null);
    } else if (act === 'copy') {
      try { await navigator.clipboard.writeText(m.text || ''); toast('Copied'); }
      catch (e) { toast('Copy failed'); }
    } else if (act === 'forward') {
      openForward(m);
    } else if (act === 'pin') {
      try {
        await api('/api/messages/' + m.id + '/pin', { method: 'POST', body: '{}' });
        toast(m.pinned ? 'Unpinned' : 'Pinned');
      } catch (err) { toast(err.message); }
    } else if (act === 'edit') {
      S.editing = m;
      S.reply = null;
      S.replyQuote = null;
      $('input').value = m.text || '';
      autosize();
      showComposerContext();
      $('input').focus();
    } else if (act === 'delete') {
      openDeleteConfirm(m);
    } else if (act === 'tag') {
      openTagEditor(m);
    }
  }

  /* ------------------------------------------------------------------ */
  /* modals                                                              */
  /* ------------------------------------------------------------------ */
  /* Promise-based editors need to hear about a backdrop click or Escape, not only their own
     Cancel button. Without this the dialog closed while the awaiting caller sat forever with a
     disabled button, and its object URL was never revoked. */
  let modalCancel = null;
  function openModal(node, wide) {
    const card = $('modalCard');
    modalCancel = null;
    card.innerHTML = '';
    card.classList.toggle('wide', !!wide);
    if (typeof node === 'string') card.innerHTML = node;
    else card.appendChild(node);
    $('modal').hidden = false;
  }
  function closeModal() {
    modalCancel = null;
    $('modal').hidden = true;
    $('modalCard').innerHTML = '';
    $('modalCard').classList.remove('wide');
  }
  function dismissModal() {
    const cancel = modalCancel;
    modalCancel = null;
    if (cancel) cancel();
    closeModal();
  }

  function button(text, cls, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn ' + (cls || '');
    b.textContent = text;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  /* Small promise-based text prompt (Telegram-style), used by sticker pack creation. */
  function promptDialog(title, placeholder, value) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        closeModal();
        resolve(result);
      };
      const card = document.createElement('div');
      const h = document.createElement('h2');
      h.textContent = title;
      card.appendChild(h);
      const input = document.createElement('input');
      input.type = 'text';
      input.placeholder = placeholder || '';
      input.value = value || '';
      input.maxLength = 60;
      card.appendChild(input);
      const actions = document.createElement('div');
      actions.className = 'actions';
      actions.appendChild(button('Cancel', 'ghost', () => finish(null)));
      actions.appendChild(button('OK', 'primary', () => finish(input.value.trim() || null)));
      card.appendChild(actions);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); finish(input.value.trim() || null); }
        if (e.key === 'Escape') { e.preventDefault(); finish(null); }
      });
      openModal(card);
      /* Backdrop/Escape must settle the promise too, or the caller waits forever. */
      modalCancel = () => finish(null);
      setTimeout(() => input.focus(), 60);
    });
  }

  async function openNewChat() {
    const card = document.createElement('div');
    card.innerHTML = '<h2>New chat</h2><div class="seg" id="ncSeg">' +
      '<button type="button" data-t="dm" class="active">Direct</button>' +
      '<button type="button" data-t="group">Group</button>' +
      '<button type="button" data-t="channel">Channel</button></div><div id="ncBody"></div>';
    openModal(card);
    const body = card.querySelector('#ncBody');

    const render = (type) => {
      card.querySelectorAll('#ncSeg button').forEach((b) => b.classList.toggle('active', b.dataset.t === type));
      body.innerHTML = '';
      if (type === 'dm') {
        /* The directory: everybody the server knows, sorted A→Z with sticky letter
           headers. Typing filters the same list instead of switching to a different
           endpoint, so results never disagree with what is on screen. */
        const searchWrap = document.createElement('div');
        searchWrap.className = 'dir-search';
        const input = document.createElement('input');
        input.type = 'search';
        input.placeholder = 'Search people';
        input.autocomplete = 'off';
        searchWrap.appendChild(input);
        const list = document.createElement('div');
        list.className = 'dir-list';
        body.appendChild(searchWrap);
        body.appendChild(list);

        let people = null;
        let loading = true;

        const rowFor = (u) => {
          const row = document.createElement('button');
          row.type = 'button';
          row.className = 'list-item';
          const av = document.createElement('div');
          av.className = 'avatar sm';
          paintAvatar(av, u);
          if (u.online) av.classList.add('online');
          const txt = document.createElement('div');
          txt.className = 'grow';
          const nameLine = document.createElement('div');
          nameLine.setAttribute('data-no-i18n', '');
          nameLine.textContent = u.displayName;
          const subLine = document.createElement('div');
          subLine.className = 'muted';
          subLine.setAttribute('data-no-i18n', '');
          subLine.textContent = '@' + u.username + (u.online ? ' · ' + tr('online') : '');
          txt.appendChild(nameLine);
          txt.appendChild(subLine);
          row.appendChild(av);
          row.appendChild(txt);
          row.addEventListener('click', () => {
            if (u.directChatId) {
              closeModal();
              openChat(u.directChatId);
            } else {
              createDM(u.username);
            }
          });
          return row;
        };

        const renderList = () => {
          list.innerHTML = '';
          if (loading) {
            for (let i = 0; i < 5; i += 1) {
              const sk = document.createElement('div');
              sk.className = 'list-item skeleton';
              sk.innerHTML = '<span class="sk-av"></span><span class="sk-lines"><i></i><i></i></span>';
              list.appendChild(sk);
            }
            return;
          }
          const q = input.value.trim().toLowerCase().replace(/^@/, '');
          const rows = (people || []).filter((u) => !q ||
            u.displayName.toLowerCase().includes(q) || u.username.toLowerCase().includes(q));
          if (!rows.length) {
            const p = document.createElement('p');
            p.className = 'dir-empty';
            p.textContent = people && people.length ? 'Nobody matches “' + input.value.trim() + '”' : 'No other accounts yet. Invite someone by sharing the URL.';
            list.appendChild(p);
            return;
          }
          /* Section by the first character that actually forms a letter (A–Z, А–Я), with
             everything else under "#". */
          let current = '';
          for (const u of rows) {
            const ch = (u.displayName || u.username || '#').trim().charAt(0).toUpperCase();
            const letter = /[A-ZА-ЯЁ]/.test(ch) ? ch : '#';
            if (letter !== current) {
              current = letter;
              const head = document.createElement('div');
              head.className = 'dir-letter';
              head.textContent = letter;
              list.appendChild(head);
            }
            list.appendChild(rowFor(u));
          }
        };

        input.addEventListener('input', renderList);
        renderList();
        api('/api/users/directory')
          .then((data) => {
            /* SQLite's NOCASE collation is ASCII-only, so a Russian name sorts after "Z"
               no matter what. Sorting here with the user's own locale interleaves Latin and
               Cyrillic correctly: А, Б, В … Z is the order a person reading the list expects. */
            people = (data.users || []).slice().sort((a, b) => {
              const an = a.displayName || a.username || '';
              const bn = b.displayName || b.username || '';
              const byName = an.localeCompare(bn, undefined, { sensitivity: 'base', numeric: true });
              return byName !== 0 ? byName : (a.username || '').localeCompare(b.username || '');
            });
          })
          .catch((err) => { people = []; toast(err.message); })
          .finally(() => { loading = false; renderList(); });
        setTimeout(() => input.focus(), 40);
      } else {
        const title = document.createElement('input');
        title.placeholder = type === 'group' ? 'Group name' : 'Channel name';
        title.maxLength = 64;
        const members = document.createElement('input');
        members.placeholder = 'Members: @alex, @bob';
        members.style.marginTop = '8px';
        const create = button('Create ' + type, 'primary', async () => {
          const names = members.value.split(',').map((x) => x.trim()).filter(Boolean);
          if (!title.value.trim()) return toast('Title is required');
          try {
            const data = await api('/api/chats', {
              method: 'POST',
              body: JSON.stringify({ type, title: title.value.trim(), usernames: names }),
            });
            S.chats.set(data.chat.id, data.chat);
            closeModal();
            renderChatList();
            openChat(data.chat.id);
          } catch (err) { toast(err.message); }
        });
        create.style.marginTop = '12px';
        body.appendChild(title);
        body.appendChild(members);
        body.appendChild(create);
        title.focus();
      }
    };

    card.querySelectorAll('#ncSeg button').forEach((b) => {
      b.addEventListener('click', () => render(b.dataset.t));
    });
    render('dm');
  }

  async function createDM(username) {
    try {
      const data = await api('/api/chats', {
        method: 'POST',
        body: JSON.stringify({ type: 'dm', username }),
      });
      S.chats.set(data.chat.id, data.chat);
      closeModal();
      renderChatList();
      openChat(data.chat.id);
    } catch (err) { toast(err.message); }
  }

  /* The three-dot button opens a small menu, not a full modal: profile, mute, in-chat
     search, clear history and delete/leave. Everything it needs already exists on the
     server, so each item is one call and one list refresh. */
  let chatMenuEl = null;

  function closeChatMenu() {
    if (!chatMenuEl) return;
    chatMenuEl.remove();
    chatMenuEl = null;
    document.removeEventListener('pointerdown', onChatMenuOutside, true);
    document.removeEventListener('keydown', onChatMenuKey, true);
  }

  function onChatMenuOutside(e) {
    if (!chatMenuEl) return;
    if (chatMenuEl.contains(e.target) || e.target.closest('#chatMenuBtn')) return;
    closeChatMenu();
  }

  function onChatMenuKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); closeChatMenu(); }
  }

  /* What the header avatar and the menu's first item both do: a direct chat opens the other
     person's profile, a group opens its info card. They used to disagree — the avatar always
     led to the group-style card, even in a DM, where there is no group to show. */
  function openChatProfile() {
    const chat = S.chats.get(S.activeId);
    if (!chat) return;
    if (chat.type === 'dm' && chat.other) return openProfileSheet(chat.other.id);
    if (chat.isSelf) return openProfile();
    return openChatInfo();
  }

  function openChatMenu() {
    if (!S.activeId) return;
    if (chatMenuEl) return closeChatMenu();
    const chat = S.chats.get(S.activeId);
    if (!chat) return;

    const menu = document.createElement('div');
    menu.className = 'menu-pop';
    menu.setAttribute('role', 'menu');

    const item = (iconName, label, opts, onClick) => {
      opts = opts || {};
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      if (opts.danger) b.className = 'danger';
      if (opts.checked) b.setAttribute('aria-checked', 'true');
      b.innerHTML = '<svg class="ic"><use href="#i-' + iconName + '"></use></svg><span>' + esc(label) + '</span>';
      b.addEventListener('click', () => { closeChatMenu(); onClick(); });
      return b;
    };

    menu.appendChild(item(
      chat.type === 'dm' ? 'user' : 'users',
      chat.type === 'dm' ? 'View profile' : (chat.type === 'channel' ? 'Channel info' : 'Group info'),
      {},
      openChatProfile
    ));
    menu.appendChild(item(chat.muted ? 'volume' : 'bell-off', chat.muted ? 'Unmute notifications' : 'Mute notifications', {}, () => toggleChatMute(chat)));
    menu.appendChild(item('search', 'Search in chat', {}, openChatSearch));
    menu.appendChild(item(chat.archived ? 'archive-out' : 'archive', chat.archived ? 'Unarchive' : 'Archive', {}, () => setArchived(chat.id, !chat.archived)));
    /* Topics, invite links and the admin panel only exist for chats where they mean
       something, so they are inserted rather than shown disabled. */
    if (chat.topicsEnabled) {
      menu.appendChild(item('grid', 'Topics', {}, openTopics));
    }
    if (chat.type === 'group' || chat.type === 'channel') {
      if (chat.role === 'owner' || chat.role === 'admin') {
        menu.appendChild(item('lock', 'Group settings', {}, () => openAdminTools(chat)));
      }
    }
    /* A one-to-one chat can become a secret chat: the timer is per chat and both sides see
       it, which is the honest local equivalent of Telegram's secret chat. */
    if (chat.type === 'dm') {
      menu.appendChild(item('clock', chat.ttlSeconds ? 'Self-destruct: ' + fmtTtl(chat.ttlSeconds) : 'Self-destruct timer', {}, () => openTtlPicker(chat)));
      if (chat.isSecret) menu.appendChild(item('lock', 'Secret chat', { checked: true }, () => toast('This chat self-destructs')));
    }
    /* Saved Messages is the only place tags make sense, and the only place the filter is
       offered. */
    const selfChat = chat.type === 'dm' && (chat.other === null || !chat.other);
    if (selfChat) menu.appendChild(item('pin', 'Tags', {}, () => openTagFilter(chat.id)));
    menu.appendChild(item('image', 'Shared media', {}, () => openSharedMedia(chat.type === 'dm' && chat.other ? chat.other.id : S.me.id)));
    menu.appendChild(document.createElement('hr'));
    menu.appendChild(item('trash', 'Clear for me', {}, () => clearChatHistory('me')));
    /* Only offer "for everyone" where the server would allow it: a DM participant, or an
       admin of a group. Offering it and then failing with 403 is worse than not showing it. */
    if (chat.type === 'dm' || chat.role === 'owner' || chat.role === 'admin') {
      menu.appendChild(item('eraser', 'Clear for everyone', { danger: true }, () => clearChatHistory('all')));
    }
    menu.appendChild(item('x', chat.type === 'dm' || chat.role === 'owner' ? 'Delete chat' : 'Leave chat', { danger: true }, () => {
      const label = chat.type === 'dm' || chat.role === 'owner' ? 'Delete this chat for everyone?' : 'Leave this chat?';
      if (!confirm(tr(label))) return;
      const req = chat.type === 'dm' || chat.role === 'owner'
        ? api('/api/chats/' + chat.id, { method: 'DELETE' })
        : api('/api/chats/' + chat.id + '/members/' + S.me.id, { method: 'DELETE' });
      req.then(() => { if (S.activeId === chat.id) closeChat(); }).catch((err) => toast(err.message));
    }));

    document.body.appendChild(menu);
    chatMenuEl = menu;
    placeChatMenu(menu);
    setTimeout(() => {
      const first = menu.querySelector('button');
      if (first) first.focus({ preventScroll: true });
    }, 30);
    document.addEventListener('pointerdown', onChatMenuOutside, true);
    document.addEventListener('keydown', onChatMenuKey, true);
  }

  function placeChatMenu(menu) {
    const btn = $('chatMenuBtn');
    if (!btn) return;
    if (window.matchMedia('(max-width: 960px)').matches) return; /* CSS pins it as a sheet */
    const r = btn.getBoundingClientRect();
    const w = menu.offsetWidth || 246;
    const h = menu.offsetHeight || 220;
    let left = r.right - w;
    let top = r.bottom + 6;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
  }

  async function toggleChatMute(chat) {
    const muted = !!chat.muted;
    try {
      const res = await api('/api/chats/' + chat.id + '/mute', {
        method: 'POST',
        body: JSON.stringify({ hours: muted ? 0 : 8 * 365 }),
      });
      chat.muted = !!res.mutedUntil;
      chat.mutedUntil = res.mutedUntil;
      S.chats.set(chat.id, chat);
      renderChatList();
      renderChatHeader();
      toast(chat.muted ? 'Notifications muted' : 'Notifications on');
    } catch (err) { toast(err.message); }
  }

  /* Two separate actions, because "clear for me" and "clear for everyone" are not the same
     thing and the old single button silently did the former while reading like the latter. */
  async function clearChatHistory(scope) {
    if (!S.activeId) return;
    const id = S.activeId;
    const everyone = scope === 'all';
    const question = everyone
      ? 'Delete this history for everyone in the chat? This cannot be undone.'
      : 'Clear this history on this device? Other members keep their copy.';
    if (!confirm(tr(question))) return;
    try {
      await api('/api/chats/' + id + '/messages' + (everyone ? '?scope=all' : ''), { method: 'DELETE' });
      S.messages.set(id, []);
      S.hasMore.set(id, false);
      S.lastDay = null;
      renderMessages();
      scheduleChatList();
      toast(everyone ? 'History cleared for everyone' : 'History cleared');
    } catch (err) { toast(err.message); }
  }

  /* Global search: every chat at once, grouped by conversation, plus a day picker that jumps
     to everything sent on a date. Both modes are the same request; the calendar just fills
     the `from`/`to` bounds instead of `q`. */
  function openGlobalSearch(seed) {
    const card = document.createElement('div');
    card.className = 'gsheet';
    card.innerHTML = '<h2>Search messages</h2>';
    const input = document.createElement('input');
    input.type = 'search';
    input.placeholder = 'Search all chats';
    input.value = seed || '';
    const results = document.createElement('div');
    results.className = 'gsheet-results';
    card.appendChild(input);

    /* A date strip: "Any day" plus the last week, plus an explicit date. Picking one clears the
       text query, because mixing the two silently returns nothing and looks broken. */
    const dayRow = document.createElement('div');
    dayRow.className = 'gsheet-days';
    const dayButtons = [];
    const dayOptions = [['Any day', 0]];
    for (let i = 0; i < 7; i += 1) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      dayOptions.push([i === 0 ? 'Today' : i === 1 ? 'Yesterday' : d.toLocaleDateString(uiLocale(), { weekday: 'short' }), d]);
    }
    let pickedDay = 0;
    const paintDays = () => {
      for (const b of dayButtons) b.classList.toggle('active', Number(b.dataset.day) === pickedDay);
    };
    for (const [label, value] of dayOptions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'gsheet-day';
      b.dataset.day = value instanceof Date ? String(value.getTime()) : '0';
      b.textContent = label;
      b.addEventListener('click', () => {
        if (value instanceof Date) {
          pickedDay = value.getTime();
          input.value = '';
        } else {
          pickedDay = 0;
        }
        paintDays();
        run();
      });
      dayButtons.push(b);
      dayRow.appendChild(b);
    }
    /* A native date field covers "some day last month" without a calendar widget. */
    const datePick = document.createElement('input');
    datePick.type = 'date';
    datePick.className = 'gsheet-datefield';
    datePick.addEventListener('change', () => {
      if (!datePick.value) return;
      pickedDay = new Date(datePick.value + 'T00:00:00').getTime();
      input.value = '';
      paintDays();
      dayButtons.forEach((b) => b.classList.remove('active'));
      run();
    });
    dayRow.appendChild(datePick);
    card.appendChild(dayRow);
    card.appendChild(results);
    paintDays();

    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
    setTimeout(() => input.focus(), 40);

    let timer = null;
    const run = async () => {
      const q = input.value.trim();
      results.innerHTML = '';
      if (!q && !pickedDay) {
        const p = document.createElement('p');
        p.className = 'muted';
        p.textContent = 'Type a word, or pick a day.';
        results.appendChild(p);
        return;
      }
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (pickedDay) {
        /* A "day" is local midnight to midnight; the server takes epoch milliseconds. The
           button stores the day's own timestamp, so normalising here handles both sources. */
        const d = new Date(pickedDay);
        d.setHours(0, 0, 0, 0);
        const end = new Date(d);
        end.setHours(23, 59, 59, 999);
        params.set('from', String(d.getTime()));
        params.set('to', String(end.getTime()));
      }
      let data;
      try {
        data = await api('/api/search?' + params.toString());
      } catch (err) { return toast(err.message); }
      if (!data.results.length) {
        const p = document.createElement('p');
        p.className = 'muted';
        p.textContent = 'Nothing found';
        results.appendChild(p);
        return;
      }
      const byChat = new Map();
      for (const hit of data.results) {
        if (!byChat.has(hit.chatId)) byChat.set(hit.chatId, { hits: [], chat: null });
        byChat.get(hit.chatId).hits.push(hit.message);
      }
      for (const c of data.chats) {
        if (byChat.has(c.id)) byChat.get(c.id).chat = c;
      }
      for (const [chatId, group] of byChat) {
        const head = document.createElement('div');
        head.className = 'gsheet-chat';
        if (group.chat && group.chat.title) {
          const title = document.createElement('span');
          title.setAttribute('data-no-i18n', '');
          title.textContent = group.chat.title;
          head.appendChild(title);
          head.appendChild(document.createTextNode(' · ' + group.hits.length));
        } else {
          head.textContent = tr('Chat') + ' · ' + group.hits.length;
        }
        results.appendChild(head);
        for (const m of group.hits) {
          const row = document.createElement('button');
          row.type = 'button';
          row.className = 'list-item';
          /* Message preview and sender are user content; summary() already translates the
             app's own labels (Photo, Poll, a system line) explicitly. */
          row.setAttribute('data-no-i18n', '');
          const who = m.type === 'system' ? tr('System') : senderName(m);
          row.innerHTML = '<div class="grow"><div>' + esc(summary(m)) + '</div>' +
            '<div class="muted">' + esc(who) + ' · ' +
            new Date(m.createdAt).toLocaleDateString(uiLocale(), { day: '2-digit', month: 'short' }) +
            ' ' + esc(fmtTime(m.createdAt)) + '</div></div>';
          row.addEventListener('click', async () => {
            closeModal();
            await openChatAtMessage(chatId, m);
          });
          results.appendChild(row);
        }
      }
    };
    input.addEventListener('input', () => {
      clearTimeout(timer);
      pickedDay = 0;
      paintDays();
      timer = setTimeout(run, 220);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { clearTimeout(timer); run(); }
    });
    if (seed) run();
  }

  /* In-chat search: a small sheet listing matches; tapping one jumps to that message. */
  function openChatSearch() {    const card = document.createElement('div');
    card.innerHTML = '<h2>Search in chat</h2>';
    const input = document.createElement('input');
    input.type = 'search';
    input.placeholder = 'Find a message';
    const results = document.createElement('div');
    results.style.marginTop = '10px';
    card.appendChild(input);
    card.appendChild(results);
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
    setTimeout(() => input.focus(), 40);

    let timer = null;
    const run = async () => {
      const q = input.value.trim();
      results.innerHTML = '';
      if (q.length < 2) return;
      try {
        const data = await api('/api/chats/' + S.activeId + '/search?q=' + encodeURIComponent(q));
        if (!data.messages.length) {
          const p = document.createElement('p');
          p.className = 'muted';
          p.textContent = 'Nothing found';
          results.appendChild(p);
          return;
        }
        for (const m of data.messages) {
          const row = document.createElement('button');
          row.type = 'button';
          row.className = 'list-item';
          /* sender name and message preview are user content, not interface text */
          row.setAttribute('data-no-i18n', '');
          const txt = document.createElement('div');
          txt.className = 'grow';
          txt.innerHTML = '<div>' + esc(summary(m)) + '</div><div class="muted">' +
            esc(m.sender.displayName) + ' · ' + esc(fmtTime(m.createdAt)) + '</div>';
          row.appendChild(txt);
          row.addEventListener('click', () => {
            closeModal();
            jumpToMessage(m.id);
          });
          results.appendChild(row);
        }
      } catch (err) { toast(err.message); }
    };
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(run, 220);
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(timer); run(); } });
  }

  /* Open a chat and land on one specific message, loading a window *around* it when the target
     is older than what is in memory. Used by global search, the notification tap and a deep
     link, all of which can point at a message from last week. */
  async function openChatAt(chatId, messageId) {
    if (S.activeId !== chatId) await openChat(chatId);
    if (!messageId) return;
    const arr = S.messages.get(chatId) || [];
    const known = arr.find((m) => String(m.id) === String(messageId));
    if (!known) {
      try {
        const hist = await api('/api/chats/' + chatId + '/messages?around=' + messageId + '&limit=40');
        if (S.activeId !== chatId) return;
        /* Replace the window rather than merge: the anchor may be far from the newest page,
           and keeping both would leave an invisible gap in the thread. */
        if (hist.messages && hist.messages.length) {
          S.messages.set(chatId, hist.messages);
          S.hasMore.set(chatId, !!hist.hasMore);
          renderMessages();
          /* The jump happens after the render that created the node. */
          requestAnimationFrame(() => jumpToMessage(messageId));
          return;
        }
      } catch (err) { /* fall through: jumpToMessage reports if it could not land */ }
    }
    jumpToMessage(messageId);
  }

  async function openChatAtMessage(chatId, message) {
    if (!message) { await openChat(chatId); return; }
    return openChatAt(chatId, message.id);
  }

  function jumpToMessage(id) {
    const node = document.querySelector('[data-id="' + id + '"]');
    if (node) {
      node.scrollIntoView({ block: 'center', behavior: 'smooth' });
      node.classList.add('flash');
      setTimeout(() => node.classList.remove('flash'), 1400);
      return;
    }
    toast('That message is older than the loaded page');
  }

  /* User profile sheet: identity, presence, bio, shared media tabs and the four quick
     actions. Media tabs are filled from /api/users/:id, which only counts chats the viewer
     also belongs to. */
  async function openProfileSheet(userId) {
    let data;
    try { data = await api('/api/users/' + userId); }
    catch (err) { return toast(err.message); }
    const user = data.user;

    const card = document.createElement('div');
    card.className = 'profile-sheet';

    const head = document.createElement('div');
    head.className = 'profile-head';
    /* The cover pattern is painted behind the avatar, like Telegram's profile card. */
    const bg = cardBackground(user.card);
    if (bg) {
      head.classList.add('has-card');
      head.style.backgroundImage = bg;
    }
    const av = document.createElement('div');
    av.className = 'avatar xl';
    paintAvatar(av, user);
    const meta = document.createElement('div');
    meta.className = 'profile-meta';
    const nameEl = document.createElement('div');
    nameEl.className = 'profile-name';
    paintName(nameEl, user.displayName, user.status);
    meta.appendChild(nameEl);
    const sub = document.createElement('div');
    sub.className = 'muted';
    sub.setAttribute('data-no-i18n', '');
    sub.textContent = '@' + user.username;
    meta.appendChild(sub);
    const statusLine = document.createElement('div');
    statusLine.className = 'profile-status ' + (user.online ? 'on' : '');
    statusLine.textContent = user.online ? tr('online') : timeAgo(user.lastSeen);
    meta.appendChild(statusLine);
    /* Birthday shows only when the person chose to publish it. Today gets a cake. */
    if (user.card && user.card.birthday) {
      const bd = document.createElement('div');
      bd.className = 'profile-birthday';
      bd.textContent = (isBirthdayToday(user.card.birthday) ? '🎂 ' : '') + birthdayLabel(user.card.birthday);
      meta.appendChild(bd);
    }
    head.appendChild(av);
    head.appendChild(meta);
    card.appendChild(head);

    if (user.bio) {
      const bio = document.createElement('p');
      bio.className = 'profile-bio';
      bio.textContent = user.bio;
      card.appendChild(bio);
    }

    if (user.pinnedTrack) {
      card.appendChild(buildTrackBar(user.pinnedTrack, user.displayName));
    }

    const actions = document.createElement('div');
    actions.className = 'profile-actions';
    const act = (iconName, label, handler) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'profile-act';
      b.innerHTML = '<svg class="ic"><use href="#i-' + iconName + '"></use></svg><span>' + esc(label) + '</span>';
      b.addEventListener('click', handler);
      return b;
    };
    actions.appendChild(act('send', 'Message', async () => {
      closeModal();
      if (data.directChatId) return openChat(data.directChatId);
      try {
        const res = await api('/api/chats', { method: 'POST', body: JSON.stringify({ type: 'dm', username: user.username }) });
        await loadChats();
        openChat(res.chat.id);
      } catch (err) { toast(err.message); }
    }));
    actions.appendChild(act('phone', 'Call', () => {
      closeModal();
      if (!data.directChatId) return toast('Open a direct chat to call');
      openChat(data.directChatId).then(() => startCall('audio'));
    }));
    actions.appendChild(act('video', 'Video', () => {
      closeModal();
      if (!data.directChatId) return toast('Open a direct chat to call');
      openChat(data.directChatId).then(() => startCall('video'));
    }));
    actions.appendChild(act('bell-off', 'Mute', async () => {
      if (!data.directChatId) return toast('Open a direct chat first');
      const chat = S.chats.get(data.directChatId);
      if (chat) toggleChatMute(chat);
      closeModal();
    }));
    /* Highlights are per-profile and have their own sheet. Without this button the manager
       was only reachable from inside its own "Create highlight" callback, so nobody could
       open it at all. */
    actions.appendChild(act('image', 'Highlights', () => {
      closeModal();
      openHighlightManager(user.id);
    }));
    card.appendChild(actions);

    /* The photo gallery sits above the shared-media tabs, the way Telegram's profile shows the
       album strip before the conversation history. Loaded separately because it is a different
       permission (`photos`) from shared media, and a private gallery must not blank the tabs. */
    const gallery = document.createElement('div');
    gallery.className = 'profile-photos';
    card.appendChild(gallery);
    loadPhotoGallery(gallery, user.id, false);

    /* Shared media tabs. Empty tabs stay visible with a count so the layout never jumps. */
    const tabs = document.createElement('div');
    tabs.className = 'profile-tabs';
    const panes = document.createElement('div');
    panes.className = 'profile-media';
    const groups = [
      ['photo', 'Media'],
      ['video', 'Videos'],
      ['stories', 'Stories'],
      ['file', 'Files'],
      ['music', 'Music'],
      ['voice', 'Voice'],
      ['gif', 'GIFs'],
      ['links', 'Links'],
    ];
    let active = 'photo';
    /* One place that answers "how many things are in this tab", so the label and the empty
       state can never disagree. Links, stories and albums do not live under `media`. */
    const countFor = (key) => {
      if (key === 'links') return (data.links || []).length;
      if (key === 'stories') return (data.stories || []).length;
      return ((data.media && data.media[key]) || []).length;
    };
    const emptyText = (key) => (key === 'links' ? 'No links shared yet'
      : key === 'stories' ? 'No profile stories'
        : key === 'music' ? 'No music shared yet'
          : 'Nothing shared yet');
    const renderPane = () => {
      tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.k === active));
      panes.innerHTML = '';
      if (active === 'links') {
        const list = data.links || [];
        if (!list.length) {
          const p = document.createElement('p');
          p.className = 'muted';
          p.textContent = emptyText(active);
          panes.appendChild(p);
          return;
        }
        const wrap = document.createElement('div');
        wrap.className = 'link-list';
        for (const item of list) {
          const a = document.createElement('a');
          a.className = 'link-row';
          a.href = item.url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          /* The URL is shown, not a title: there is no crawler here, and inventing one would be
             a lie about what the server knows. */
          a.textContent = item.url.replace(/^https?:\/\//, '');
          wrap.appendChild(a);
        }
        panes.appendChild(wrap);
        return;
      }
      if (active === 'stories') {
        const list = data.stories || [];
        if (!list.length) {
          const p = document.createElement('p');
          p.className = 'muted';
          p.textContent = emptyText(active);
          panes.appendChild(p);
          return;
        }
        const wrap = document.createElement('div');
        wrap.className = 'highlight-grid';
        for (const h of list) {
          const cell = document.createElement('button');
          cell.type = 'button';
          cell.className = 'highlight-cell';
          if (h.coverUrl) {
            const img = document.createElement('img');
            img.src = h.coverUrl;
            img.alt = h.title;
            img.loading = 'lazy';
            cell.appendChild(img);
          } else {
            const ph = document.createElement('span');
            ph.className = 'highlight-ph';
            ph.textContent = '★';
            cell.appendChild(ph);
          }
          const cap = document.createElement('span');
          cap.setAttribute('data-no-i18n', '');
          cap.textContent = h.title + (h.count ? ' · ' + h.count : '');
          cell.appendChild(cap);
          /* A highlight is a collection, not a single picture: tapping it used to open only
             the cover in the lightbox. Open the whole set in the story viewer instead. */
          cell.addEventListener('click', async () => {
            closeModal();
            try { await openHighlightViewer(h.id, h.title, h.coverUrl); }
            catch (err) { toast(err.message); }
          });
          wrap.appendChild(cell);
        }
        panes.appendChild(wrap);
        return;
      }
      const items = (data.media && data.media[active]) || [];
      if (!items.length) {
        const p = document.createElement('p');
        p.className = 'muted';
        p.textContent = emptyText(active);
        panes.appendChild(p);
        return;
      }
      const grid = document.createElement('div');
      grid.className = 'media-grid';
      for (const item of items) {
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'media-cell';
        if (active === 'photo' || active === 'gif') {
          const img = document.createElement('img');
          img.src = item.url;
          img.loading = 'lazy';
          img.alt = '';
          cell.appendChild(img);
          cell.addEventListener('click', () => openLightbox(item.url));
        } else {
          const fallback = tr(active === 'voice' ? 'Voice message' : 'File');
          cell.innerHTML = '<svg class="ic"><use href="#i-' +
            (active === 'video' ? 'video' : active === 'voice' ? 'mic'
              : active === 'music' ? 'music' : 'file') + '"></use></svg>' +
            '<span' + (item.name ? ' data-no-i18n' : '') + '>' +
            esc(item.name || fallback) + '</span>';
          cell.addEventListener('click', () => {
            /* Media opens in the same preview used inside a chat, so a voice note from the
               profile plays with its waveform and speed control instead of a bare new tab. */
            if (active === 'video' || active === 'voice' || active === 'music') {
              openFilePreview({ media: Object.assign({ kind: active === 'music' ? 'audio' : active }, item) });
            } else {
              downloadMedia(item.url, item.name);
            }
          });
        }
        grid.appendChild(cell);
      }
      panes.appendChild(grid);
    };
    for (const [key, label] of groups) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.k = key;
      const count = countFor(key);
      b.textContent = label + (count ? ' · ' + count : '');
      b.addEventListener('click', () => { active = key; renderPane(); });
      tabs.appendChild(b);
    }
    card.appendChild(tabs);
    card.appendChild(panes);
    renderPane();

    const close = document.createElement('div');
    close.className = 'actions';
    close.appendChild(button('Close', '', closeModal));
    card.appendChild(close);
    openModal(card);

    if (!S.chats.has(data.directChatId) && data.directChatId) loadChats();
  }

  async function openChatInfo() {
    if (!S.activeId) return;
    let data;
    try { data = await api('/api/chats/' + S.activeId); }
    catch (err) { return toast(err.message); }
    const chat = data.chat;
    S.chats.set(chat.id, chat);
    S.pinned = data.pins || [];
    renderPinned();
    renderChatHeader();

    const card = document.createElement('div');
    const head = document.createElement('div');
    head.className = 'row';
    const av = document.createElement('div');
    av.className = 'avatar';
    paintAvatar(av, chat);
    const info = document.createElement('div');
    info.className = 'grow';
    const infoTitle = document.createElement('div');
    infoTitle.style.fontWeight = '650';
    infoTitle.setAttribute('data-no-i18n', '');
    infoTitle.textContent = chat.title || '';
    info.appendChild(infoTitle);
    const infoSub = document.createElement('div');
    infoSub.className = 'muted';
    if (chat.type === 'dm') {
      const at = document.createElement('span');
      at.setAttribute('data-no-i18n', '');
      at.textContent = '@' + (chat.other ? chat.other.username : '');
      infoSub.appendChild(at);
    } else {
      infoSub.textContent = tr(chat.type === 'group' ? 'Group' : chat.type === 'channel' ? 'Channel' : 'Chat');
    }
    info.appendChild(infoSub);
    head.appendChild(av);
    head.appendChild(info);
    card.appendChild(head);

    const isAdmin = chat.role === 'owner' || chat.role === 'admin';

    if (chat.type !== 'dm' && isAdmin) {
      const rename = document.createElement('div');
      rename.className = 'row';
      const input = document.createElement('input');
      input.value = chat.title || '';
      input.maxLength = 64;
      rename.appendChild(input);
      rename.appendChild(button('Save', 'small', async () => {
        try {
          await api('/api/chats/' + chat.id, { method: 'PATCH', body: JSON.stringify({ title: input.value.trim() }) });
          toast('Saved');
          openChatInfo();
        } catch (err) { toast(err.message); }
      }));
      card.appendChild(rename);
    }

    /* Group photo: only admins can change it, and only groups/channels have one. */
    if (chat.type !== 'dm' && isAdmin) {
      const photoRow = document.createElement('div');
      photoRow.className = 'row';
      const photoPick = button(chat.avatarUrl ? 'Change photo' : 'Set photo', 'small ghost', () => {
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = 'image/png,image/jpeg,image/webp';
        fileInput.addEventListener('change', async () => {
          const file = fileInput.files && fileInput.files[0];
          if (!file) return;
          if (file.size > 8 * 1024 * 1024) return toast('Photo must be under 8 MB');
          const prepared = await openAvatarEditor(file);
          if (!prepared) return;
          try {
            const data = await uploadAvatarBlob(prepared, chat.id);
            S.chats.set(chat.id, data.chat);
            toast('Photo updated');
            openChatInfo();
          } catch (err) { toast(err.message); }
        });
        fileInput.click();
      });
      photoRow.appendChild(photoPick);
      if (chat.avatarUrl) {
        photoRow.appendChild(button('Remove', 'small danger', async () => {
          try {
            const res = await api('/api/chats/' + chat.id, { method: 'PATCH', body: JSON.stringify({ avatarMediaId: null }) });
            S.chats.set(chat.id, res.chat);
            openChatInfo();
          } catch (err) { toast(err.message); }
        }));
      }
      card.appendChild(photoRow);
    }

    /* Per-chat wallpaper: shared with the other side, and clearer than the global one because
       it belongs to this conversation. "Default" removes it and falls back to the personal
       background. */
    {
      const wallTitle = document.createElement('div');
      wallTitle.className = 'muted';
      wallTitle.style.margin = '14px 0 6px';
      wallTitle.textContent = 'Chat wallpaper';
      card.appendChild(wallTitle);
      const wallRow = document.createElement('div');
      wallRow.className = 'wall-grid';
      const activeWall = chat.wallpaper ? (chat.wallpaper.id || 'custom') : 'default';

      const paintWalls = () => {
        wallRow.querySelectorAll('.wall').forEach((b) => {
          b.classList.toggle('active', b.dataset.wall === activeWall);
        });
      };
      const chooser = [['default', 'Default', 'none']].concat(
        WALLPAPERS.filter((w) => w.id !== 'none').map((w) => [w.id, w.name, w.css])
      );
      for (const [id, label, css] of chooser) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'wall';
        b.dataset.wall = id;
        b.title = label;
        b.setAttribute('aria-label', label);
        b.style.backgroundImage = css === 'none' ? 'none' : css;
        if (css === 'none') b.textContent = label;
        b.addEventListener('click', async () => {
          try {
            const res = await api('/api/chats/' + chat.id + '/wallpaper', {
              method: 'POST',
              body: JSON.stringify({ wallpaper: id === 'default' ? null : { id } }),
            });
            S.chats.set(chat.id, res.chat);
            if (S.activeId === chat.id) applyChatWallpaper(res.chat);
            if (id === 'default') {
              activeWall = 'default';
            }
            /* Re-open so the tick follows the server, not the click. */
            openChatInfo();
          } catch (err) { toast(err.message); }
        });
        wallRow.appendChild(b);
      }
      paintWalls();
      card.appendChild(wallRow);
      const wallNote = document.createElement('div');
      wallNote.className = 'muted';
      wallNote.style.fontSize = '12px';
      wallNote.textContent = 'Both sides of this chat see this background.';
      card.appendChild(wallNote);
    }

    if (chat.type !== 'dm') {
      const membersTitle = document.createElement('div');
      membersTitle.className = 'muted';
      membersTitle.style.margin = '12px 0 4px';
      membersTitle.textContent = 'Members';
      card.appendChild(membersTitle);

      for (const m of chat.members) {
        const row = document.createElement('div');
        row.className = 'member-row';
        const a = document.createElement('div');
        a.className = 'avatar sm';
        paintAvatar(a, m);
        const name = document.createElement('div');
        name.className = 'grow';
        const nameLine = document.createElement('div');
        paintName(nameLine, m.displayName + (m.id === S.me.id ? ' ' + tr('(you)') : ''), m.status);
        const subLine = document.createElement('div');
        subLine.className = 'muted';
        subLine.textContent = '@' + m.username + ' · ' + m.role;
        name.appendChild(nameLine);
        name.appendChild(subLine);
        row.appendChild(a);
        row.appendChild(name);

        if (chat.role === 'owner' && m.id !== S.me.id) {
          const mini = document.createElement('div');
          mini.className = 'mini';
          mini.appendChild(button(m.role === 'admin' ? 'Demote' : 'Admin', 'small ghost', async () => {
            try {
              await api('/api/chats/' + chat.id + '/members/' + m.id, {
                method: 'PATCH',
                body: JSON.stringify({ role: m.role === 'admin' ? 'member' : 'admin' }),
              });
              openChatInfo();
            } catch (err) { toast(err.message); }
          }));
          mini.appendChild(button('Remove', 'small danger', async () => {
            try {
              await api('/api/chats/' + chat.id + '/members/' + m.id, { method: 'DELETE' });
              openChatInfo();
            } catch (err) { toast(err.message); }
          }));
          row.appendChild(mini);
        } else if (isAdmin && m.role === 'member') {
          row.appendChild(button('Remove', 'small danger', async () => {
            try {
              await api('/api/chats/' + chat.id + '/members/' + m.id, { method: 'DELETE' });
              openChatInfo();
            } catch (err) { toast(err.message); }
          }));
        }
        card.appendChild(row);
      }

      if (isAdmin) {
        const addRow = document.createElement('div');
        addRow.className = 'row';
        const input = document.createElement('input');
        input.placeholder = '@username';
        addRow.appendChild(input);
        addRow.appendChild(button('Add', 'small', async () => {
          try {
            await api('/api/chats/' + chat.id + '/members', {
              method: 'POST',
              body: JSON.stringify({ username: input.value.trim() }),
            });
            toast('Member added');
            openChatInfo();
          } catch (err) { toast(err.message); }
        }));
        card.appendChild(addRow);
      }
    }

    const actions = document.createElement('div');
    actions.className = 'actions';
    if (chat.type === 'dm' || chat.role === 'owner') {
      actions.appendChild(button('Delete chat', 'danger', () => {
        if (!confirm(tr('Delete this chat for everyone?'))) return;
        api('/api/chats/' + chat.id, { method: 'DELETE' }).then(() => {
          closeModal();
          if (S.activeId === chat.id) closeChat();
        }).catch((err) => toast(err.message));
      }));
    } else {
      actions.appendChild(button('Leave chat', 'danger', () => {
        if (!confirm(tr('Leave this chat?'))) return;
        api('/api/chats/' + chat.id + '/members/' + S.me.id, { method: 'DELETE' }).then(() => {
          closeModal();
          if (S.activeId === chat.id) closeChat();
        }).catch((err) => toast(err.message));
      }));
    }
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  function openForward(m) {
    const card = document.createElement('div');
    card.innerHTML = '<h2>Forward to…</h2>';

    /* Telegram's two switches. They are read at tap time, so the user can flip them after
       choosing the chat order in their head without the dialog closing. */
    const switches = document.createElement('div');
    switches.className = 'folder-checks';
    const hideLab = document.createElement('label');
    hideLab.className = 'check';
    const hideCb = document.createElement('input');
    hideCb.type = 'checkbox';
    hideLab.appendChild(hideCb);
    hideLab.appendChild(document.createTextNode(' Hide sender name'));
    switches.appendChild(hideLab);
    const stripLab = document.createElement('label');
    stripLab.className = 'check';
    const stripCb = document.createElement('input');
    stripCb.type = 'checkbox';
    stripCb.disabled = !m.text;
    stripLab.appendChild(stripCb);
    stripLab.appendChild(document.createTextNode(' Remove caption'));
    switches.appendChild(stripLab);
    card.appendChild(switches);

    const list = document.createElement('div');
    for (const c of S.chats.values()) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'list-item';
      const av = document.createElement('div');
      av.className = 'avatar sm';
      paintAvatar(av, c);
      const txt = document.createElement('div');
      txt.className = 'grow';
      txt.setAttribute('data-no-i18n', '');
      txt.textContent = c.title;
      row.appendChild(av);
      row.appendChild(txt);
      row.addEventListener('click', async () => {
        try {
          await api('/api/messages/' + m.id + '/forward', {
            method: 'POST',
            body: JSON.stringify({ chatId: c.id, hideSender: hideCb.checked, stripCaption: stripCb.checked }),
          });
          closeModal();
          toast(hideCb.checked ? 'Forwarded without the author' : 'Forwarded');
        } catch (err) { toast(err.message); }
      });
      list.appendChild(row);
    }
    card.appendChild(list);
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Cancel', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  function openPinnedModal() {
    const card = document.createElement('div');
    card.innerHTML = '<h2>Pinned messages</h2>';
    if (!S.pinned.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'No pinned messages';
      card.appendChild(p);
    }
    for (const m of S.pinned) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'list-item';
      /* Sender and preview are user content; summary() translates its own labels. */
      row.setAttribute('data-no-i18n', '');
      const txt = document.createElement('div');
      txt.className = 'grow';
      txt.innerHTML = '<div class="muted">' + esc(senderName(m)) + '</div><div>' + esc(summary(m)) + '</div>';
      row.appendChild(txt);
      row.addEventListener('click', () => {
        closeModal();
        scrollToMessage(m.id);
      });
      card.appendChild(row);
    }
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* avatar editor                                                       */
  /* ------------------------------------------------------------------ */
  /* A circular crop frame with drag-to-pan and a zoom slider, like every messaging app.
     The maths: the source image is drawn into a square canvas of AVATAR_PX, offset by the
     pan and scaled by the zoom, while CSS clips the preview to a circle. What the user sees
     in the frame is exactly what is uploaded, so "it looked right in the editor" cannot
     disagree with the result. */
  const AVATAR_PX = 512;
  const AVATAR_MAX_ZOOM = 3;

  function openAvatarEditor(file, onDone) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        let settled = false;
        const done = (result) => {
          if (settled) return;
          settled = true;
          URL.revokeObjectURL(url);
          resolve(result);
          if (result && onDone) onDone(result);
        };
        const cancel = () => done(null);
        buildAvatarEditor(img, url, done, cancel);
        /* Set after buildAvatarEditor: its openModal call clears the previous hook. */
        modalCancel = cancel;
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        toast('That file is not an image');
        resolve(null);
      };
      img.src = url;
    });
  }

  function buildAvatarEditor(img, url, finish, cancel) {
    const card = document.createElement('div');
    card.className = 'avatar-editor';

    const title = document.createElement('h2');
    title.textContent = 'Profile photo';
    card.appendChild(title);

    const frame = document.createElement('div');
    frame.className = 'avatar-frame';
    const canvas = document.createElement('canvas');
    canvas.width = AVATAR_PX;
    canvas.height = AVATAR_PX;
    canvas.className = 'avatar-canvas';
    frame.appendChild(canvas);
    card.appendChild(frame);

    const state = { zoom: 1, x: 0, y: 0, minZoom: 1 };

    /* Draw the source so it always covers the square: the base scale is "cover", and the
       user's zoom multiplies it. Panning is clamped so no empty corner can be shown. */
    const draw = () => {
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, AVATAR_PX, AVATAR_PX);
      const cover = Math.max(AVATAR_PX / img.naturalWidth, AVATAR_PX / img.naturalHeight);
      const scale = cover * state.zoom;
      const w = img.naturalWidth * scale;
      const h = img.naturalHeight * scale;
      const maxX = Math.max(0, (w - AVATAR_PX) / 2);
      const maxY = Math.max(0, (h - AVATAR_PX) / 2);
      state.x = Math.max(-maxX, Math.min(maxX, state.x));
      state.y = Math.max(-maxY, Math.min(maxY, state.y));
      ctx.drawImage(img, AVATAR_PX / 2 - w / 2 + state.x, AVATAR_PX / 2 - h / 2 + state.y, w, h);
    };
    draw();

    /* Pointer drag. Pointer capture is guarded: a synthetic event has no pointerId and
       setPointerCapture throws on it, which used to break the whole gesture. */
    let drag = null;
    const onDown = (e) => {
      drag = { x: e.clientX, y: e.clientY, ox: state.x, oy: state.y };
      if (canvas.setPointerCapture && e.pointerId !== undefined) {
        try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
      frame.classList.add('dragging');
      e.preventDefault();
    };
    const onMove = (e) => {
      if (!drag) return;
      const rect = frame.getBoundingClientRect();
      const ratio = AVATAR_PX / Math.max(1, rect.width);
      state.x = drag.ox + (e.clientX - drag.x) * ratio;
      state.y = drag.oy + (e.clientY - drag.y) * ratio;
      draw();
    };
    const onUp = () => {
      drag = null;
      frame.classList.remove('dragging');
    };
    frame.addEventListener('pointerdown', onDown);
    frame.addEventListener('pointermove', onMove);
    frame.addEventListener('pointerup', onUp);
    frame.addEventListener('pointercancel', onUp);
    frame.addEventListener('pointerleave', onUp);

    /* Wheel zoom on desktop, pinch on phones. Pinch distance is tracked per pointer so a
       two-finger gesture does not fight the pan handler. */
    frame.addEventListener('wheel', (e) => {
      e.preventDefault();
      state.zoom = Math.max(state.minZoom, Math.min(AVATAR_MAX_ZOOM, state.zoom - e.deltaY * 0.0015));
      zoom.value = String(state.zoom);
      draw();
    }, { passive: false });

    const pointers = new Map();
    let pinchStart = 0;
    let pinchZoom = 1;
    frame.addEventListener('pointerdown', (e) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const [a, b] = Array.from(pointers.values());
        pinchStart = Math.hypot(a.x - b.x, a.y - b.y);
        pinchZoom = state.zoom;
      }
    });
    frame.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2 && pinchStart > 0) {
        const [a, b] = Array.from(pointers.values());
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        state.zoom = Math.max(state.minZoom, Math.min(AVATAR_MAX_ZOOM, pinchZoom * (dist / pinchStart)));
        zoom.value = String(state.zoom);
        drag = null;
        draw();
      }
    });
    const forget = (e) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinchStart = 0;
    };
    frame.addEventListener('pointerup', forget);
    frame.addEventListener('pointercancel', forget);

    const zoomRow = document.createElement('div');
    zoomRow.className = 'zoom-row';
    zoomRow.innerHTML = '<svg class="ic sm"><use href="#i-image"></use></svg>';
    const zoom = document.createElement('input');
    zoom.type = 'range';
    zoom.min = String(state.minZoom);
    zoom.max = String(AVATAR_MAX_ZOOM);
    zoom.step = '0.01';
    zoom.value = '1';
    zoom.addEventListener('input', () => {
      state.zoom = Number(zoom.value) || 1;
      draw();
    });
    zoomRow.appendChild(zoom);
    zoomRow.innerHTML += '<svg class="ic sm lg"><use href="#i-zoom"></use></svg>';
    card.appendChild(zoomRow);

    const actions = document.createElement('div');
    actions.className = 'actions';
    const reset = button('Reset', 'ghost', () => {
      state.zoom = 1;
      state.minZoom = 1;
      state.x = 0;
      state.y = 0;
      zoom.value = '1';
      draw();
    });
    const cancelBtn = button('Cancel', '', () => {
      closeModal();
      cancel();
    });
    const save = button('Save', 'primary', () => {
      save.disabled = true;
      save.textContent = 'Saving…';
      canvas.toBlob((blob) => {
        if (!blob) {
          save.disabled = false;
          save.textContent = 'Save';
          return toast('Could not prepare the photo');
        }
        const out = new File([blob], 'avatar.jpg', { type: 'image/jpeg' });
        closeModal();
        finish(out);
      }, 'image/jpeg', 0.9);
    });
    actions.appendChild(reset);
    actions.appendChild(cancelBtn);
    actions.appendChild(save);
    card.appendChild(actions);

    card.appendChild(Object.assign(document.createElement('p'), {
      className: 'muted avatar-hint small',
      textContent: 'Drag to move, pinch or scroll to zoom.',
    }));

    openModal(card);
  }

  /* Upload a prepared square blob to either the personal or the group avatar route. */
  async function uploadAvatarBlob(blob, chatId) {
    const path = chatId ? '/api/chats/' + chatId + '/avatar' : '/api/me/avatar';
    const res = await fetch(path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + S.token, 'Content-Type': blob.type || 'image/jpeg' },
      body: blob,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Upload failed');
    return data;
  }

  /* ------------------------------------------------------------------ */
  /* server connection (native LAN + tunnel)                             */
  /* ------------------------------------------------------------------ */
  /* The native bundles are self-contained: the UI is local, so the phone server address has
     to be chosen once and can then fail over automatically between home Wi-Fi and the tunnel.
     This screen is the one place that writes those addresses, shows them as a QR code for a
     family member, and scans the code the host displays. */
  function normaliseServerInput(value) {
    let v = String(value || '').trim().replace(/\/+$/, '');
    if (!v) return '';
    if (!/^https?:\/\//i.test(v)) {
      const host = v.split('/')[0].split(':')[0].toLowerCase();
      const local = host === 'localhost' || host === '[::1]' ||
        /^127\./.test(host) || /^10\./.test(host) ||
        /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
        /\.local$/.test(host);
      v = (local ? 'http://' : 'https://') + v;
    }
    try {
      const u = new URL(v);
      return u.hostname ? u.origin : '';
    } catch (e) { return ''; }
  }

  function connectionSnapshot() {
    let remote = '';
    let lan = '';
    try {
      remote = localStorage.getItem('nest_remote') || '';
      lan = localStorage.getItem('nest_lan') || '';
    } catch (e) { /* private mode */ }
    const info = typeof window.nestConnectionInfo === 'function' ? window.nestConnectionInfo() : {};
    const active = info.active || window.NEST_SERVER || '';
    return {
      native: !!window.NEST_NATIVE,
      remote: info.remote || remote || (window.NEST_NATIVE ? '' : location.origin),
      lan: info.lan || lan,
      active: active || location.origin,
    };
  }

  function parseConnectionPayload(text) {
    const raw = String(text || '').trim();
    if (!raw) return null;
    try {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') {
        const remote = normaliseServerInput(obj.remote || obj.server || obj.url || '');
        const lan = normaliseServerInput(obj.lan || obj.local || '');
        if (remote || lan) return { remote, lan };
      }
    } catch (e) { /* not JSON */ }
    const query = /[?&](?:server|url)=([^&]+)/i.exec(raw);
    if (query) return { remote: normaliseServerInput(decodeURIComponent(query[1])), lan: '' };
    const direct = normaliseServerInput(raw);
    return direct ? { remote: direct, lan: '' } : null;
  }

  async function probeServer(url, timeout) {
    const target = normaliseServerInput(url);
    if (!target) throw new Error('Enter a valid address first');
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => { if (controller) controller.abort(); }, timeout || 2500);
    const started = Date.now();
    try {
      const res = await fetch(target + '/healthz', {
        cache: 'no-store',
        signal: controller ? controller.signal : undefined,
        headers: { 'tuna-skip-browser-warning': '1' },
      });
      clearTimeout(timer);
      if (!res.ok && res.status !== 204) throw new Error('HTTP ' + res.status);
      return { url: target, ms: Date.now() - started };
    } catch (err) {
      clearTimeout(timer);
      throw new Error('No answer from ' + target.replace(/^https?:\/\//, ''));
    }
  }

  function renderConnectionQr(container, text) {
    container.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'conn-qr';
    let drawn = false;
    try {
      if (typeof qrcode === 'function') {
        const qr = qrcode(0, 'M');
        qr.addData(text);
        qr.make();
        const holder = document.createElement('div');
        holder.innerHTML = qr.createSvgTag(4, 0);
        const svg = holder.querySelector('svg');
        if (svg) {
          svg.setAttribute('width', '220');
          svg.setAttribute('height', '220');
          svg.style.display = 'block';
          box.appendChild(svg);
          drawn = true;
        }
      }
    } catch (e) { drawn = false; }
    if (!drawn) {
      const p = document.createElement('p');
      p.className = 'conn-qr-label';
      p.textContent = 'QR unavailable — copy the link instead.';
      box.appendChild(p);
    }
    const label = document.createElement('div');
    label.className = 'conn-qr-label';
    label.textContent = text;
    box.appendChild(label);
    container.appendChild(box);
  }

  async function scanConnectionQr(container, onText) {
    /* Prefer the native scanner (no WebView camera permission quirks). */
    try {
      const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.BarcodeScanner;
      if (plugin && typeof plugin.scan === 'function') {
        const result = await plugin.scan({ formats: ['QR_CODE'] });
        const value = result && result.barcodes && result.barcodes[0] && result.barcodes[0].rawValue;
        if (value) onText(value);
        return;
      }
    } catch (e) { /* fall through to the web scanner */ }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('This device has no camera scanner — paste the link instead');
      return;
    }
    let stream = null;
    let timer = 0;
    let detector = null;
    const stop = () => {
      clearInterval(timer);
      if (stream) stream.getTracks().forEach((track) => { try { track.stop(); } catch (e) { /* ignore */ } });
      container.classList.remove('on');
      container.innerHTML = '';
    };
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      const video = document.createElement('video');
      video.playsInline = true;
      video.muted = true;
      video.setAttribute('playsinline', '');
      video.srcObject = stream;
      const hint = document.createElement('div');
      hint.className = 'conn-scan-hint';
      hint.textContent = 'Point the camera at the connection QR code';
      container.innerHTML = '';
      container.appendChild(video);
      container.appendChild(hint);
      container.classList.add('on');
      await video.play().catch(() => {});
      const Detector = window.BarcodeDetector;
      if (!Detector) {
        stop();
        toast('QR scanning needs a newer WebView — paste the link instead');
        return;
      }
      detector = new Detector({ formats: ['qr_code'] });
      timer = setInterval(async () => {
        try {
          const codes = await detector.detect(video);
          if (codes && codes.length && codes[0].rawValue) {
            const text = codes[0].rawValue;
            stop();
            onText(text);
          }
        } catch (e) { /* a frame that cannot be decoded is normal */ }
      }, 350);
    } catch (err) {
      stop();
      toast('Camera unavailable: ' + (err && err.message ? err.message : 'permission denied'));
    }
  }

  function openServerConnection() {
    const snap = connectionSnapshot();
    const card = document.createElement('div');
    card.innerHTML = '<h2>Server connection</h2>';

    const intro = document.createElement('p');
    intro.className = 'muted';
    intro.textContent = snap.native
      ? 'The app is installed locally. Enter the phone server’s tunnel address and, optionally, its home Wi-Fi address. The faster one is used automatically.'
      : 'This browser is already talking to the server that served the page. The fields below are used by the installed Android and desktop apps.';
    card.appendChild(intro);

    const form = document.createElement('div');
    form.className = 'conn-form';

    const remoteField = document.createElement('label');
    remoteField.className = 'conn-field';
    const remoteLabel = document.createElement('span');
    remoteLabel.textContent = 'Remote / tunnel address';
    const remoteInput = document.createElement('input');
    remoteInput.type = 'url';
    remoteInput.inputMode = 'url';
    remoteInput.autocomplete = 'off';
    remoteInput.spellcheck = false;
    remoteInput.placeholder = 'https://merry-squid-2022.a.tuna.free';
    remoteInput.value = snap.remote;
    remoteField.appendChild(remoteLabel);
    remoteField.appendChild(remoteInput);
    form.appendChild(remoteField);

    const lanField = document.createElement('label');
    lanField.className = 'conn-field';
    const lanLabel = document.createElement('span');
    lanLabel.textContent = 'Home Wi-Fi (LAN) address — optional';
    const lanInput = document.createElement('input');
    lanInput.type = 'url';
    lanInput.inputMode = 'url';
    lanInput.autocomplete = 'off';
    lanInput.spellcheck = false;
    lanInput.placeholder = 'http://192.168.1.105:3000';
    lanInput.value = snap.lan;
    lanField.appendChild(lanLabel);
    lanField.appendChild(lanInput);
    form.appendChild(lanField);
    card.appendChild(form);

    const status = document.createElement('div');
    status.className = 'conn-status';
    status.textContent = 'Active: ' + (snap.active || 'not configured');
    card.appendChild(status);

    const setStatus = (text, kind) => {
      status.className = 'conn-status' + (kind ? ' ' + kind : '');
      status.textContent = text;
    };

    const actions = document.createElement('div');
    actions.className = 'conn-actions';

    const testBtn = button('Test both', 'ghost', async () => {
      const remote = normaliseServerInput(remoteInput.value);
      const lan = normaliseServerInput(lanInput.value);
      if (!remote && !lan) return setStatus('Enter at least one address', 'bad');
      setStatus('Testing…');
      const probes = [];
      if (lan) probes.push(probeServer(lan, 1200).then((r) => ({ ok: true, r })).catch((e) => ({ ok: false, e })));
      if (remote) probes.push(probeServer(remote, 3000).then((r) => ({ ok: true, r })).catch((e) => ({ ok: false, e })));
      const results = await Promise.all(probes);
      const good = results.filter((x) => x.ok).map((x) => x.r).sort((a, b) => a.ms - b.ms);
      if (!good.length) {
        setStatus('Neither address answered. Check the server and the tunnel.', 'bad');
        return;
      }
      const fastest = good[0];
      setStatus('Fastest: ' + fastest.url.replace(/^https?:\/\//, '') + ' (' + fastest.ms + ' ms)', 'ok');
    });
    actions.appendChild(testBtn);

    const saveBtn = button('Save & reconnect', 'primary', () => {
      const remote = normaliseServerInput(remoteInput.value);
      const lan = normaliseServerInput(lanInput.value);
      const target = remote || lan;
      if (!target) return setStatus('Enter at least one address', 'bad');
      stopNativeCallWatch();
      if (typeof window.nestApplyServer === 'function') {
        window.nestApplyServer(target, { remote: remote || target, lan });
        setStatus('Saved — reconnecting…', 'ok');
        return;
      }
      try {
        localStorage.setItem('nest_remote', remote || target);
        localStorage.setItem('nest_lan', lan);
        localStorage.setItem('nest_server', target);
      } catch (e) { /* private mode */ }
      setStatus('Saved — reloading…', 'ok');
      setTimeout(() => location.reload(), 250);
    });
    actions.appendChild(saveBtn);

    const scanBtn = button('Scan QR', 'ghost', () => {
      scanContainer.classList.add('on');
      scanConnectionQr(scanContainer, (text) => {
        const parsed = parseConnectionPayload(text);
        if (!parsed) return setStatus('That code is not a connection code', 'bad');
        if (parsed.remote) remoteInput.value = parsed.remote;
        if (parsed.lan) lanInput.value = parsed.lan;
        setStatus('Code scanned. Tap Save & reconnect.', 'ok');
      });
    });
    actions.appendChild(scanBtn);

    const showQrBtn = button('Show my QR', 'ghost', () => {
      const remote = normaliseServerInput(remoteInput.value);
      const lan = normaliseServerInput(lanInput.value);
      if (!remote && !lan) return setStatus('Enter an address before showing a code', 'bad');
      qrContainer.hidden = false;
      renderConnectionQr(qrContainer, JSON.stringify({ nest: 1, remote, lan }));
      setStatus('Let a family member scan this from Server connection.', 'ok');
    });
    actions.appendChild(showQrBtn);

    if (snap.native) {
      actions.appendChild(button('Forget', 'danger', () => {
        try {
          localStorage.removeItem('nest_remote');
          localStorage.removeItem('nest_lan');
          localStorage.removeItem('nest_server');
        } catch (e) { /* ignore */ }
        if (window.nestDesktop && typeof window.nestDesktop.clearServer === 'function') {
          window.nestDesktop.clearServer().catch(() => {});
        }
        setStatus('Saved connection forgotten. Reloading…', 'ok');
        setTimeout(() => location.reload(), 250);
      }));
    }
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);

    const scanContainer = document.createElement('div');
    scanContainer.className = 'conn-scan';
    card.appendChild(scanContainer);

    const qrContainer = document.createElement('div');
    qrContainer.hidden = true;
    qrContainer.style.marginTop = '12px';
    card.appendChild(qrContainer);

    openModal(card, true);
    setTimeout(() => remoteInput.focus(), 60);
  }

  /* The interface language is a device preference, but push text is rendered on the server,
     so the choice is also written to the account. Switching reloads: the page is always
     built in English first, and translating in place is one-way. */
  function openLanguage() {
    const card = document.createElement('div');
    card.innerHTML = '<h2>Language</h2>' +
      '<p class="muted">Choose the interface language. Push notifications follow it too.</p>';
    const actions = document.createElement('div');
    actions.className = 'actions';
    const current = window.NestI18n ? NestI18n.language : 'en';
    const choose = (code, label) => button(
      label + (current === code ? ' ✓' : ''),
      current === code ? 'primary' : '',
      async () => {
        if (current === code) return closeModal();
        if (window.NestI18n) NestI18n.setLanguage(code);
        try {
          await api('/api/me', { method: 'PATCH', body: JSON.stringify({ language: code }) });
        } catch (err) { /* the local choice still applies */ }
        location.reload();
      }
    );
    actions.appendChild(choose('en', 'English'));
    actions.appendChild(choose('ru', 'Русский'));
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* Keep the account's push language in step with this device. An explicit local choice wins;
     otherwise the language detected from the phone is adopted by the account, and a choice
     made on another device is adopted here once. */
  function syncLanguageWithServer() {
    if (!window.NestI18n || !S.me) return;
    const stored = NestI18n.storedLanguage();
    if (stored) {
      if (S.me.language !== stored) {
        api('/api/me', { method: 'PATCH', body: JSON.stringify({ language: stored }) })
          .catch(() => {});
      }
      return;
    }
    /* No explicit choice: a Russian phone should also get Russian pushes, so record what the
       detector picked without pinning it in localStorage (the next launch may differ). */
    if (NestI18n.language === 'ru') {
      if (S.me.language !== 'ru') {
        api('/api/me', { method: 'PATCH', body: JSON.stringify({ language: 'ru' }) })
          .catch(() => {});
      }
      return;
    }
    if (S.me.language === 'ru') {
      NestI18n.setLanguage('ru');
      location.reload();
    }
  }

  function openProfile() {
    const card = document.createElement('div');
    card.innerHTML = '<h2>My profile</h2>';

    /* Avatar + identity block, mirroring the sheet shown for other people. */
    const head = document.createElement('div');
    head.className = 'profile-head';
    const av = document.createElement('div');
    av.className = 'avatar xl';
    paintAvatar(av, S.me);
    const avatarPick = document.createElement('button');
    avatarPick.type = 'button';
    avatarPick.className = 'btn ghost small';
    avatarPick.textContent = 'Change photo';
    avatarPick.addEventListener('click', () => {
      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = 'image/png,image/jpeg,image/webp';
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        if (file.size > 8 * 1024 * 1024) return toast('Photo must be under 8 MB');
        /* Crop first, upload second: the editor hands back a 512 px square, so the server
           never has to guess which part of a tall photo the user meant. */
        const prepared = await openAvatarEditor(file);
        if (!prepared) return;
        avatarPick.disabled = true;
        avatarPick.textContent = 'Uploading…';
        try {
          const data = await uploadAvatarBlob(prepared);
          S.me = data.user;
          paintAvatar($('profileBtn'), S.me);
          paintAvatar(av, S.me);
          renderChatList(true);
          avatarPick.textContent = 'Change photo';
          avatarPick.disabled = false;
          if (resetAvatar) resetAvatar.hidden = !S.me.avatarUrl;
          /* The avatar is also a gallery photo now, so the strip below has to show it without
             closing and reopening the editor. `gallery` is declared later in this function but
             this handler runs after it exists. */
          if (gallery) loadPhotoGallery(gallery, S.me.id, true);
          toast('Photo updated');
        } catch (err) {
          toast(err.message);
          avatarPick.textContent = 'Change photo';
          avatarPick.disabled = false;
        }
      });
      fileInput.click();
    });
    head.appendChild(av);
    head.appendChild(avatarPick);

    /* Remove the photo entirely: back to initials, for every device. */
    const resetAvatar = button('Reset avatar', 'ghost small', async () => {
      if (!S.me.avatarUrl) return;
      try {
        const data = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ avatarMediaId: null }) });
        S.me = data.user;
        paintAvatar($('profileBtn'), S.me);
        paintAvatar(av, S.me);
        renderChatList(true);
        resetAvatar.hidden = true;
        if (gallery) loadPhotoGallery(gallery, S.me.id, true);
        toast('Photo removed');
      } catch (err) { toast(err.message); }
    });
    resetAvatar.hidden = !S.me.avatarUrl;
    const avatarCol = document.createElement('div');
    avatarCol.className = 'avatar-col';
    avatarCol.appendChild(avatarPick);
    avatarCol.appendChild(resetAvatar);
    head.appendChild(avatarCol);
    card.appendChild(head);

    const handle = document.createElement('p');
    handle.className = 'muted';
    handle.setAttribute('data-no-i18n', '');
    handle.textContent = '@' + S.me.username;
    card.appendChild(handle);

    const nameInput = document.createElement('input');
    nameInput.value = S.me.displayName;
    nameInput.maxLength = 64;
    nameInput.placeholder = 'Display name';
    card.appendChild(nameInput);

    const bioInput = document.createElement('textarea');
    bioInput.rows = 3;
    bioInput.maxLength = 300;
    bioInput.placeholder = 'About me';
    bioInput.value = S.me.bio || '';
    bioInput.style.marginTop = '8px';
    card.appendChild(bioInput);

    /* Profile music: a track shown under the bio on the profile, and in the mini-player at the
       top of the app while it plays. Uploading reuses /api/me/track, which is not tied to a
       chat, exactly like the avatar route above. */
    card.appendChild(buildTrackEditor());

    /* ---- status badge ---- */
    const statusTitle = document.createElement('div');
    statusTitle.className = 'muted';
    statusTitle.style.margin = '18px 0 6px';
    statusTitle.textContent = 'Status';
    card.appendChild(statusTitle);

    const currentStatus = S.me.status;
    const statusPreview = document.createElement('div');
    statusPreview.className = 'status-preview';
    const previewText = document.createElement('span');
    previewText.textContent = currentStatus ? currentStatus.emoji : 'No status';
    statusPreview.appendChild(previewText);
    if (currentStatus) {
      const clear = button('Clear', 'small ghost', async () => {
        try {
          const data = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ statusEmoji: null }) });
          S.me = data.user;
          previewText.textContent = 'No status';
          toast('Status cleared');
        } catch (err) { toast(err.message); }
      });
      statusPreview.appendChild(clear);
    }
    card.appendChild(statusPreview);

    /* A grid of allowed emoji. Picking one sets it with the chosen duration, so the badge is
       gone by itself instead of lingering for days because the user forgot. */
    const statusGrid = document.createElement('div');
    statusGrid.className = 'status-grid';
    const durations = [
      ['1 hour', 1],
      ['8 hours', 8],
      ['2 days', 48],
      ['Forever', 0],
    ];
    const statusPick = async (emoji, hours) => {
      try {
        const data = await api('/api/me', {
          method: 'PATCH',
          body: JSON.stringify({ statusEmoji: emoji, statusDuration: hours }),
        });
        S.me = data.user;
        previewText.textContent = data.user.status ? data.user.status.emoji : 'No status';
        toast('Status updated');
      } catch (err) { toast(err.message); }
    };
    for (const [label, hours] of durations) {
      const row = document.createElement('div');
      row.className = 'status-row';
      const rowLabel = document.createElement('span');
      rowLabel.className = 'muted';
      rowLabel.textContent = label;
      row.appendChild(rowLabel);
      const picker = document.createElement('div');
      picker.className = 'status-row-emoji';
      /* A short, useful subset: a full emoji keyboard is the chat picker's job. */
      ['😀','😎','🥳','🤩','😴','🔥','⚡','💎','🎯','🎧','🎮','📚','☕','🍀','🌙','☀️','🌊','🚀','🏆','❤️','💚','💙','💜','🖤']
        .forEach((emoji) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'status-emoji';
          b.textContent = emoji;
          b.setAttribute('aria-label', 'Set status to ' + emoji + ' for ' + label);
          b.addEventListener('click', () => statusPick(emoji, hours));
          picker.appendChild(b);
        });
      row.appendChild(picker);
      statusGrid.appendChild(row);
    }
    card.appendChild(statusGrid);

    /* ---- profile card ---- */
    const cardTitle = document.createElement('div');
    cardTitle.className = 'muted';
    cardTitle.style.margin = '18px 0 6px';
    cardTitle.textContent = 'Profile colour';
    card.appendChild(cardTitle);
    const colourRow = document.createElement('div');
    colourRow.className = 'card-colours';
    let pickedColor = (S.me.card && S.me.card.color) || null;
    const colourSwatches = [];
    const applyColourPreview = () => {
      for (const sw of colourSwatches) sw.classList.toggle('active', sw.dataset.color === (pickedColor || ''));
      const bg = cardBackground({ color: pickedColor, pattern: pickedPattern });
      if (bg) {
        head.style.backgroundImage = bg;
        head.classList.add('has-card');
      } else {
        head.style.backgroundImage = '';
        head.classList.remove('has-card');
      }
    };
    const COLOUR_LABELS = {
      blue: 'Blue', violet: 'Violet', green: 'Green', rose: 'Rose', amber: 'Amber',
      graphite: 'Graphite', crimson: 'Crimson', teal: 'Teal', plum: 'Plum', slate: 'Slate',
    };
    for (const [id, hex] of Object.entries(CARD_COLORS)) {
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.className = 'swatch';
      sw.dataset.color = id;
      sw.style.background = hex;
      const colourName = tr(COLOUR_LABELS[id] || id);
      sw.title = colourName;
      sw.setAttribute('aria-label', tr('Profile colour') + ' ' + colourName);
      sw.addEventListener('click', async () => {
        pickedColor = pickedColor === id ? null : id;
        applyColourPreview();
        try {
          const data = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ profileColor: pickedColor }) });
          S.me = data.user;
        } catch (err) { toast(err.message); }
      });
      colourSwatches.push(sw);
      colourRow.appendChild(sw);
    }
    card.appendChild(colourRow);

    const patternTitle = document.createElement('div');
    patternTitle.className = 'muted';
    patternTitle.style.margin = '14px 0 6px';
    patternTitle.textContent = 'Cover pattern';
    card.appendChild(patternTitle);
    const patternRow = document.createElement('div');
    patternRow.className = 'card-colours';
    let pickedPattern = (S.me.card && S.me.card.pattern) || 'none';
    const patternButtons = [];
    const applyPatternPreview = () => {
      for (const b of patternButtons) b.classList.toggle('active', b.dataset.pattern === pickedPattern);
      applyColourPreview();
    };
    const PATTERN_LABELS = {
      none: 'None', waves: 'Waves', dots: 'Dots', grid: 'Grid', rings: 'Rings', diagonal: 'Diagonal',
    };
    for (const id of ['none', 'waves', 'dots', 'grid', 'rings', 'diagonal']) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pattern-chip';
      b.dataset.pattern = id;
      b.textContent = tr(PATTERN_LABELS[id]);
      b.addEventListener('click', async () => {
        pickedPattern = id;
        applyPatternPreview();
        try {
          const data = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ profilePattern: id }) });
          S.me = data.user;
        } catch (err) { toast(err.message); }
      });
      patternButtons.push(b);
      patternRow.appendChild(b);
    }
    card.appendChild(patternRow);
    applyColourPreview();
    applyPatternPreview();

    /* ---- birthday ---- */
    const bdTitle = document.createElement('div');
    bdTitle.className = 'muted';
    bdTitle.style.margin = '18px 0 6px';
    bdTitle.textContent = 'Birthday';
    card.appendChild(bdTitle);
    const bdField = document.createElement('label');
    bdField.className = 'field';
    const bdInput = document.createElement('input');
    bdInput.type = 'date';
    /* `date` inputs want a full date, so an MM-DD row is shown as 2000-MM-DD and the year is
       dropped on save when the user never set one. The plain field beside it is the escape
       hatch for "day and month only", which is what Telegram asks for. */
    const existing = (S.me.card && S.me.card.birthday) || '';
    const bdMatch = /^(?:(\d{4})-)?(\d{2})-(\d{2})$/.exec(existing);
    if (bdMatch) bdInput.value = (bdMatch[1] || '2000') + '-' + bdMatch[2] + '-' + bdMatch[3];
    bdField.appendChild(bdInput);
    card.appendChild(bdField);
    const bdNote = document.createElement('div');
    bdNote.className = 'muted';
    bdNote.style.fontSize = '12px';
    bdNote.textContent = 'A birthday shows on your profile. Leave it empty to hide it.';
    card.appendChild(bdNote);

    const saveCard = button('Save birthday', 'small', async () => {
      let value = bdInput.value || '';
      /* Dropping the placeholder year keeps "12 March" for someone who did not share the year. */
      if (value && bdMatch && !bdMatch[1]) value = value.slice(5);
      try {
        const data = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ birthday: value }) });
        S.me = data.user;
        toast('Birthday saved');
      } catch (err) { toast(err.message); }
    });
    saveCard.style.marginTop = '8px';
    card.appendChild(saveCard);

    /* ---- profile photo gallery ---- */
    const galleryTitle = document.createElement('div');
    galleryTitle.className = 'muted';
    galleryTitle.style.margin = '18px 0 6px';
    galleryTitle.textContent = 'Profile photos';
    card.appendChild(galleryTitle);
    const gallery = document.createElement('div');
    card.appendChild(gallery);
    loadPhotoGallery(gallery, S.me.id, true);

    /* ---- family badge ---- */
    const badgeTitle = document.createElement('div');
    badgeTitle.className = 'muted';
    badgeTitle.style.margin = '18px 0 6px';
    badgeTitle.textContent = 'Family badge';
    card.appendChild(badgeTitle);
    const badgeRow = document.createElement('div');
    badgeRow.className = 'card-colours';
    const BADGES = [['star', '⭐'], ['crown', '👑'], ['heart', '❤️'], ['shield', '🛡️'], ['spark', '✨'], ['moon', '🌙']];
    const BADGE_NAMES = { star: 'Star', crown: 'Crown', heart: 'Heart', shield: 'Shield', spark: 'Spark', moon: 'Moon' };
    for (const [id, glyph] of BADGES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pattern-chip' + (S.me.badge === id ? ' active' : '');
      b.dataset.badge = id;
      b.textContent = glyph;
      /* The title and aria-label are UI text and get translated, so the active state is tracked
         by data-badge rather than by comparing the (possibly translated) title. */
      const badgeName = tr(BADGE_NAMES[id] || id);
      b.title = badgeName;
      b.setAttribute('aria-label', badgeName);
      b.addEventListener('click', async () => {
        const next = S.me.badge === id ? null : id;
        try {
          const data = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ badge: next }) });
          S.me = data.user;
          badgeRow.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x.dataset.badge === S.me.badge));
          renderChatList(true);
          toast(next ? 'Badge set' : 'Badge cleared');
        } catch (err) { toast(err.message); }
      });
      badgeRow.appendChild(b);
    }
    card.appendChild(badgeRow);

    /* ---- profile photo gallery ends ---- */

    const save = button('Save profile', 'primary', async () => {
      try {
        const data = await api('/api/me', {
          method: 'PATCH',
          body: JSON.stringify({ displayName: nameInput.value.trim(), bio: bioInput.value }),
        });
        S.me = data.user;
        paintAvatar($('profileBtn'), S.me);
        toast('Saved');
      } catch (err) { toast(err.message); }
    });
    save.style.marginTop = '8px';
    card.appendChild(save);

    const pwTitle = document.createElement('div');
    pwTitle.className = 'muted';
    pwTitle.style.margin = '16px 0 6px';
    pwTitle.textContent = 'Change password';
    card.appendChild(pwTitle);
    const currentPw = document.createElement('input');
    currentPw.type = 'password';
    currentPw.placeholder = 'Current password';
    currentPw.autocomplete = 'current-password';
    currentPw.style.marginBottom = '8px';
    const nextPw = document.createElement('input');
    nextPw.type = 'password';
    nextPw.placeholder = 'New password (6+ characters)';
    nextPw.autocomplete = 'new-password';
    const changePw = button('Change password', '', async () => {
      try {
        await api('/api/me/password', {
          method: 'POST',
          body: JSON.stringify({
            currentPassword: currentPw.value,
            newPassword: nextPw.value,
          }),
        });
        currentPw.value = '';
        nextPw.value = '';
        toast('Password changed');
      } catch (err) { toast(err.message); }
    });
    changePw.style.marginTop = '8px';
    card.appendChild(currentPw);
    card.appendChild(nextPw);
    card.appendChild(changePw);

    const actions = document.createElement('div');
    actions.className = 'actions';
    const notifyBtn = button(
      notifySupported() && Notification.permission === 'granted' ? 'Notifications on' : 'Enable notifications',
      '',
      requestNotifications
    );
    actions.appendChild(notifyBtn);
    actions.appendChild(button('Appearance', '', openAppearance));
    actions.appendChild(button('Language', '', openLanguage));
    actions.appendChild(button('Server connection', '', openServerConnection));
    actions.appendChild(button('Sessions', '', openSessions));
    actions.appendChild(button('Privacy', '', openPrivacy));
    actions.appendChild(button('Security', '', openSecurity));
    actions.appendChild(button('Storage', '', openStorage));
    actions.appendChild(button('Animated emoji', '', openCustomEmoji));
    actions.appendChild(button('Notifications & tones', '', openNotificationSettings));
    actions.appendChild(button('People', '', openDirectory));
    actions.appendChild(button('Scheduled messages', '', openScheduledList));
    actions.appendChild(button('Log out', 'danger', logout));
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* Active sessions: what is signed in, when it last moved, and a way to end everything else.
     This device is marked and cannot be terminated from here, because that would be a logout
     with a worse error message. */
  async function openSessions() {
    let data;
    try { data = await api('/api/sessions'); }
    catch (err) { return toast(err.message); }
    const card = document.createElement('div');
    card.innerHTML = '<h2>Active sessions</h2>';
    const list = document.createElement('div');
    list.className = 'session-list';
    if (!data.sessions.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'No sessions.';
      list.appendChild(p);
    }
    for (const s of data.sessions) {
      const row = document.createElement('div');
      row.className = 'session-row' + (s.current ? ' current' : '');
      const info = document.createElement('div');
      info.className = 'grow';
      const line = document.createElement('div');
      line.className = 'session-device';
      line.textContent = s.device + (s.current ? ' · this device' : '');
      info.appendChild(line);
      const meta = document.createElement('div');
      meta.className = 'muted';
      const bits = [];
      if (s.ip) bits.push(s.ip);
      bits.push(s.lastSeen ? tr('seen ' + relativeAgo(s.lastSeen)) : tr('unknown'));
      meta.textContent = bits.join(' · ');
      info.appendChild(meta);
      row.appendChild(info);
      if (!s.current) {
        row.appendChild(button('End', 'small danger', async () => {
          try {
            await api('/api/sessions/' + s.id, { method: 'DELETE' });
            row.remove();
            toast('Session ended');
          } catch (err) { toast(err.message); }
        }));
      }
      list.appendChild(row);
    }
    card.appendChild(list);
    const actions = document.createElement('div');
    actions.className = 'actions';
    if (data.sessions.length > 1) {
      actions.appendChild(button('End all other sessions', 'danger', async () => {
        if (!confirm(tr('Sign out every other device?'))) return;
        try {
          const res = await api('/api/sessions/terminate-others', { method: 'POST' });
          toast('Ended ' + res.terminated + ' session' + (res.terminated === 1 ? '' : 's'));
          openSessions();
        } catch (err) { toast(err.message); }
      }));
    }
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* profile music + global mini-player                                  */
  /* ------------------------------------------------------------------ */  /* One <audio> element for the whole app, so navigating between chats and profiles never
     interrupts the song. The bar above the shell reads its state and follows it. */

  function miniAudio() { return $('miniAudio'); }

  function fmtTrackTime(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function playTrack(track) {
    if (!track || !track.url) return;
    const audio = miniAudio();
    S.miniTrack = track;
    if (audio.dataset.src !== track.url) {
      audio.dataset.src = track.url;
      audio.src = track.url;
    }
    audio.loop = true;
    S.miniPlaying = true;
    audio.play().catch(() => {
      S.miniPlaying = false;
      updateMiniPlayer();
      toast('Tap play to start the track');
    });
    updateMiniPlayer();
  }

  function toggleMiniPlay() {
    const audio = miniAudio();
    if (!S.miniTrack) return;
    if (audio.paused) {
      audio.play().catch(() => toast('Could not play the track'));
      S.miniPlaying = true;
    } else {
      audio.pause();
      S.miniPlaying = false;
    }
    updateMiniPlayer();
  }

  function stopTrack() {
    const audio = miniAudio();
    audio.pause();
    audio.removeAttribute('src');
    delete audio.dataset.src;
    audio.load();
    S.miniTrack = null;
    S.miniPlaying = false;
    updateMiniPlayer();
  }

  function updateMiniPlayer() {
    const bar = $('miniPlayer');
    if (!bar) return;
    const track = S.miniTrack;
    bar.hidden = !track;
    if (!track) return;
    const title = $('miniTitle');
    const sub = $('miniSub');
    if (title) {
      const nextTitle = track.name || tr('Pinned track');
      if (title.textContent !== nextTitle) title.textContent = nextTitle;
      if (track.name) title.setAttribute('data-no-i18n', '');
      else title.removeAttribute('data-no-i18n');
    }
    const who = track.own ? tr('Your profile')
      : track.displayName ? tr('Profile') + ': ' + track.displayName : tr('Profile track');
    if (sub) sub.setAttribute('data-no-i18n', '');
    const label = track.duration ? who + ' · ' + fmtTrackTime(track.duration) : who;
    if (sub && sub.dataset.label !== label) {
      sub.dataset.label = label;
      sub.textContent = label;
    }
    setIcon($('miniPlay'), S.miniPlaying ? 'pause' : 'play');
    refreshMiniBar();
  }

  function refreshMiniBar() {
    const fill = $('miniBar');
    const audio = miniAudio();
    if (!fill) return;
    const d = audio.duration || 0;
    fill.style.width = d ? Math.min(100, (audio.currentTime / d) * 100) + '%' : '0%';
  }

  /* The small player inside a profile: title, artist line and a play/pause button. `own` is a
     separate flag, not a "You" display name: someone can actually be called "You". */
  function buildTrackBar(track, owner, own) {
    const wrap = document.createElement('div');
    wrap.className = 'profile-track';
    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'pt-play';
    play.innerHTML = icon('play');
    const meta = document.createElement('div');
    meta.className = 'pt-meta';
    const t = document.createElement('div');
    t.className = 'pt-title';
    if (track.name) t.setAttribute('data-no-i18n', '');
    t.textContent = track.name || tr('Pinned track');
    const sub = document.createElement('div');
    sub.className = 'pt-sub';
    sub.setAttribute('data-no-i18n', '');
    sub.textContent = own ? tr('You · profile music')
      : owner ? owner + ' · ' + tr('profile music') : tr('Profile music');
    meta.appendChild(t);
    meta.appendChild(sub);
    play.addEventListener('click', () => {
      const same = S.miniTrack && S.miniTrack.id === track.id;
      if (same) toggleMiniPlay();
      else playTrack(Object.assign({}, track, { displayName: owner, own: !!own }));
      setIcon(play, S.miniPlaying && S.miniTrack && S.miniTrack.id === track.id ? 'pause' : 'play');
    });
    wrap.appendChild(play);
    wrap.appendChild(meta);
    return wrap;
  }

  /* Own-profile editor: pin a file, or remove the current one. */
  function buildTrackEditor() {
    const wrap = document.createElement('div');
    const label = document.createElement('div');
    label.className = 'muted';
    label.style.margin = '16px 0 6px';
    label.textContent = 'Profile music';
    wrap.appendChild(label);

    const current = S.me && S.me.pinnedTrack;
    if (current) wrap.appendChild(buildTrackBar(current, null, true));

    const row = document.createElement('div');
    row.className = 'actions';
    row.style.marginTop = '8px';
    const pick = button(current ? 'Replace track' : 'Pin a track', '', () => {
      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = 'audio/mpeg,audio/mp4,audio/ogg,audio/wav,audio/x-wav,.mp3,.m4a,.ogg,.wav';
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        if (file.size > 20 * 1024 * 1024) return toast('Track must be under 20 MB');
        pick.disabled = true;
        pick.textContent = 'Uploading…';
        try {
          const res = await fetch('/api/me/track?name=' + encodeURIComponent(file.name), {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + S.token, 'Content-Type': file.type || 'audio/mpeg' },
            body: file,
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || 'Upload failed');
          const pinned = await api('/api/me/pinned-track', {
            method: 'PUT',
            body: JSON.stringify({ mediaId: data.media.id }),
          });
          S.me = pinned.user;
          toast('Profile music updated');
          closeModal();
          openProfile();
        } catch (err) {
          toast(err.message);
          pick.disabled = false;
          pick.textContent = current ? 'Replace track' : 'Pin a track';
        }
      });
      fileInput.click();
    });
    row.appendChild(pick);

    if (current) {
      const clear = button('Remove', 'ghost', async () => {
        try {
          const res = await api('/api/me/pinned-track', {
            method: 'PUT',
            body: JSON.stringify({ mediaId: null }),
          });
          S.me = res.user;
          if (S.miniTrack && S.miniTrack.id === current.id) stopTrack();
          toast('Profile music removed');
          closeModal();
          openProfile();
        } catch (err) { toast(err.message); }
      });
      row.appendChild(clear);
    }
    wrap.appendChild(row);
    return wrap;
  }

  /* ------------------------------------------------------------------ */
  /* calls                                                               */
  /* ------------------------------------------------------------------ */
  function ensureCallMedia(video) {
    const hasAudio = S.localStream &&
      S.localStream.getAudioTracks().some((t) => t.readyState === 'live');
    const hasVideo = S.localStream &&
      S.localStream.getVideoTracks().some((t) => t.readyState === 'live');
    if (hasAudio && (!video || hasVideo)) return Promise.resolve(S.localStream);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return Promise.reject(new Error('Camera and microphone need HTTPS'));
    }
    const constraints = {
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: video ? {
        facingMode: S.facingMode || 'user',
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30, max: 30 },
      } : false,
    };
    return navigator.mediaDevices.getUserMedia(constraints).then((stream) => {
      if (S.localStream) S.localStream.getTracks().forEach((t) => t.stop());
      S.localStream = stream;
      /* Remembered separately from the stream so stopping a screen share can put the camera
         back without asking the user for permission a second time. */
      if (S.call) S.call.cameraTrack = stream.getVideoTracks()[0] || null;
      const local = $('localVideo');
      local.srcObject = stream;
      local.play().catch(() => {});
      return stream;
    });
  }

  /* Mesh calls are a full mesh: every participant has one RTCPeerConnection to every other.
     That is why the server caps the roster — n people means n(n−1)/2 connections. */
  const CALL_CAP = { audio: 6, video: 4 };

  function startCall(kind) {
    kind = kind === 'video' ? 'video' : 'audio';
    const chat = S.chats.get(S.activeId);
    if (!chat || (chat.type !== 'dm' && chat.type !== 'group')) {
      return toast('Calls work in direct and group chats');
    }
    if (S.call) return toast('Already in a call');
    if (!S.socket || !S.socket.connected) return toast('Not connected');
    const cap = CALL_CAP[kind];
    if (chat.members && chat.members.length > cap) {
      return toast('A call here is limited to ' + cap + ' people');
    }
    S.socket.emit('call:start', { chatId: chat.id, kind }, (ack) => {
      if (!ack || !ack.ok) toast((ack && ack.error) || 'Call failed');
    });
  }

  function showCall() {
    pauseOtherPlayers(null);
    acquireWakeLock();
    /* A ringing call interrupts a story, the same way it interrupts everything else. The call
       screen now outranks the viewer in z-order; closing the viewer too stops its timer from
       advancing behind the call and leaves the story where it was. */
    if (!$('storyViewer').hidden) closeStoryViewer();
    $('call').hidden = false;
    hidePip();
    renderCall();
  }

  /* Leaving the call screen without hanging up: the call keeps running in a small card so
     the user can read chats while still talking. */
  function showPip() {
    if (!S.call) return;
    const call = S.call.call;
    const box = $('pipCall');
    if (!box) return;
    const peer = callPeerName(S.call);
    paintAvatar($('pipAv'), peer);
    $('pipName').textContent = peer.name;
    box.hidden = false;
    updatePip();
  }

  function hidePip() {
    const box = $('pipCall');
    if (box) box.hidden = true;
  }

  function updatePip() {
    if (!S.call) return hidePip();
    /* The timer calls this once a second, and the document PiP window is independent of the
       in-app card: it must repaint even when the card is hidden, which is the normal state
       while a call is in a system window. */
    if (callPip) paintCallPip();
    const box = $('pipCall');
    if (!box || box.hidden) return;
    const s = S.call;
    let status;
    if (s.phase === 'ringing') status = tr('Ringing…');
    else if (s.phase === 'incoming') status = tr('Incoming…');
    else if (s.phase === 'connecting') status = tr('Connecting…');
    else status = fmtDur((Date.now() - (s.startedAt || Date.now())) / 1000);
    if (s.call.group) status = tr(s.call.joinedCount + ' on the call · ' + status);
    const el = $('pipStatus');
    if (el && el.textContent !== status) el.textContent = status;
  }

  /* ------------------------------------------------------------------ */
  /* Picture-in-Picture                                                  */
  /* ------------------------------------------------------------------ */
  /* Three paths, because the platforms differ. A browser with the Document Picture-in-Picture
     API gets a small window we own: the remote video when there is one, otherwise the avatar,
     with mute and end. A browser without it can still float the call's <video> through the
     standard element PiP. Android is native: MainActivity enters PiP itself when the user
     leaves, and reports the mode change back so the call chrome can get out of the way.
     `callPip` holds the window we built, if any. */
  let callPip = null;

  function pipStatusText(session) {
    let status;
    if (session.phase === 'ringing') status = tr('Ringing…');
    else if (session.phase === 'incoming') status = tr('Incoming…');
    else if (session.phase === 'connecting') status = tr('Connecting…');
    else if (session.phase === 'failed') status = tr('Call failed');
    else status = fmtDur((Date.now() - (session.startedAt || Date.now())) / 1000);
    if (session.call.group) status = tr(session.call.joinedCount + ' on the call · ' + status);
    return status;
  }

  /* The picture to show: the active speaker in a group, the peer in a 1:1. A voice call with
     a screen share has video too, so the test is the track, never the call kind. */
  function pipVideoStream(session) {
    const live = (stream) => stream && stream.getVideoTracks &&
      stream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled);
    if (!session.call.group) return live(S.remoteStream) ? S.remoteStream : null;
    const order = [];
    if (session.activeSpeaker) order.push(Number(session.activeSpeaker));
    for (const id of S.remoteStreams.keys()) order.push(Number(id));
    for (const id of order) {
      const stream = S.remoteStreams.get(id);
      if (live(stream)) return stream;
    }
    return null;
  }

  function callPipAvailable() {
    if (nativeIsAndroid()) return true;
    if (window.documentPictureInPicture) return true;
    const video = $('remoteVideo');
    return !!(document.pictureInPictureEnabled && video && video.srcObject &&
      video.srcObject.getVideoTracks && video.srcObject.getVideoTracks().length);
  }

  function paintPipAvatar(el, peer) {
    const name = peer.name || '';
    el.style.background = peer.color || 'hsl(210, 40%, 45%)';
    el.textContent = '';
    if (peer.avatarUrl) {
      const doc = el.ownerDocument;
      const img = doc.createElement('img');
      img.src = peer.avatarUrl + (peer.avatarUrl.indexOf('/media/') === 0 ? '?thumb=1' : '');
      img.alt = '';
      img.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:50%';
      el.appendChild(img);
    } else {
      el.textContent = initials(name);
    }
  }

  /* The PiP document has no stylesheet from the app, so the few rules it needs are copied in.
     Everything is a plain element: a Document PiP window is a separate document and the app's
     sprite sheet is not there. */
  function buildCallPip(win) {
    const doc = win.document;
    doc.documentElement.style.cssText = 'height:100%;margin:0';
    doc.body.style.cssText = 'margin:0;height:100%;background:#05080c;color:#eaf1f8;' +
      'font:13px system-ui,-apple-system,Segoe UI,Roboto,sans-serif;overflow:hidden';
    const style = doc.createElement('style');
    style.textContent = [
      '.stage{position:relative;height:100%;display:grid;place-items:center;background:#05080c;cursor:pointer}',
      '.stage video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;background:#000}',
      '.avatar{position:relative;width:76px;height:76px;border-radius:50%;display:grid;place-items:center;',
      'font-size:26px;font-weight:800;overflow:hidden;box-shadow:0 8px 24px rgba(0,0,0,.5)}',
      '.bar{position:absolute;left:0;right:0;bottom:0;display:flex;align-items:center;gap:8px;',
      'padding:8px 10px;background:linear-gradient(0deg,rgba(0,0,0,.86),rgba(0,0,0,.25) 70%,transparent)}',
      '.meta{flex:1;min-width:0}',
      '.name{font-size:12.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.status{font-size:10.5px;color:#9fb3c6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.ctl{width:32px;height:32px;flex:none;border:0;border-radius:50%;display:grid;place-items:center;',
      'background:rgba(255,255,255,.14);color:#fff;cursor:pointer;padding:0}',
      '.ctl.on{background:rgba(255,255,255,.32)}',
      '.ctl.end{background:#e05a5a}',
      '.ctl svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}',
      '[hidden]{display:none!important}',
    ].join('');
    doc.head.appendChild(style);

    const stage = doc.createElement('div');
    stage.className = 'stage';
    const video = doc.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    video.hidden = true;
    const avatar = doc.createElement('div');
    avatar.className = 'avatar';
    stage.appendChild(video);
    stage.appendChild(avatar);

    const bar = doc.createElement('div');
    bar.className = 'bar';
    const meta = doc.createElement('div');
    meta.className = 'meta';
    const name = doc.createElement('div');
    name.className = 'name';
    const status = doc.createElement('div');
    status.className = 'status';
    meta.appendChild(name);
    meta.appendChild(status);

    const svg = (paths) => {
      const s = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
      s.setAttribute('viewBox', '0 0 24 24');
      for (const d of paths) {
        const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', d);
        s.appendChild(path);
      }
      return s;
    };
    const micPaths = [
      'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3Z',
      'M5 11a7 7 0 0 0 14 0',
      'M12 18v3',
    ];
    const micOffPaths = [
      'M3 3l18 18',
      'M9 9v2a3 3 0 0 0 4.5 2.6',
      'M15 9V6a3 3 0 0 0-5.4-1.8',
      'M5 11a7 7 0 0 0 10.7 6',
      'M19 11a7 7 0 0 1-1 3.6',
      'M12 18v3',
    ];
    const endPaths = ['M3 14c5-4 13-4 18 0', 'M7 13l-1.5 4', 'M17 13l1.5 4'];

    const mute = doc.createElement('button');
    mute.type = 'button';
    mute.className = 'ctl';
    mute.title = tr('Mute');
    mute.appendChild(svg(micPaths));
    const end = doc.createElement('button');
    end.type = 'button';
    end.className = 'ctl end';
    end.title = tr('End call');
    end.appendChild(svg(endPaths));

    mute.addEventListener('click', (e) => { e.stopPropagation(); toggleMute(); });
    end.addEventListener('click', (e) => { e.stopPropagation(); endCall(true, false); });
    /* Tapping the picture is the way back: close the small window and raise the app. */
    stage.addEventListener('click', () => {
      try { win.close(); } catch (err) { /* already closed */ }
      try { window.focus(); } catch (err) { /* not focusable */ }
    });

    bar.appendChild(meta);
    bar.appendChild(mute);
    bar.appendChild(end);
    doc.body.appendChild(stage);
    doc.body.appendChild(bar);

    const state = { win, doc, video, avatar, name, status, mute, micPaths, micOffPaths, svg };
    win.addEventListener('pagehide', () => { if (callPip === state) callPip = null; });
    return state;
  }

  function paintCallPip() {
    if (!callPip) return;
    if (!S.call) { closeCallPip(); return; }
    const session = S.call;
    const pip = callPip;
    const peer = callPeerName(session);
    if (pip.name.textContent !== peer.name) pip.name.textContent = peer.name;
    const status = pipStatusText(session);
    if (pip.status.textContent !== status) pip.status.textContent = status;

    const stream = pipVideoStream(session);
    if (stream) {
      pip.video.hidden = false;
      pip.avatar.hidden = true;
      if (pip.video.srcObject !== stream) {
        pip.video.srcObject = stream;
        pip.video.play().catch(() => {});
      }
    } else {
      pip.video.hidden = true;
      pip.avatar.hidden = false;
      if (pip.avatar._peerName !== peer.name || pip.avatar._peerUrl !== (peer.avatarUrl || '')) {
        pip.avatar._peerName = peer.name;
        pip.avatar._peerUrl = peer.avatarUrl || '';
        paintPipAvatar(pip.avatar, peer);
      }
    }

    pip.mute.classList.toggle('on', !!session.muted);
    pip.mute.title = tr(session.muted ? 'Unmute' : 'Mute');
    pip.mute.setAttribute('aria-label', pip.mute.title);
    pip.mute.replaceChildren(pip.svg(session.muted ? pip.micOffPaths : pip.micPaths));
  }

  async function enterCallPip() {
    if (!S.call) return;
    if (callPip) {
      try { callPip.win.focus(); } catch (err) { /* optional */ }
      return;
    }
    const stream = pipVideoStream(S.call);
    /* Android's activity knows how to enter the system PiP window; the web APIs are not
       involved and the call screen stays the same, just scaled. */
    if (nativeIsAndroid()) {
      const out = await nativeCall('enterPictureInPicture', { video: !!stream }, { entered: false });
      if (out && out.entered) return;
    }
    if (window.documentPictureInPicture && typeof window.documentPictureInPicture.requestWindow === 'function') {
      let win;
      try {
        win = await window.documentPictureInPicture.requestWindow({
          width: stream ? 300 : 260,
          height: stream ? 190 : 260,
        });
      } catch (err) {
        toast('Picture-in-Picture was blocked');
        return;
      }
      callPip = buildCallPip(win);
      paintCallPip();
      return;
    }
    /* Standard element PiP: it can only float a playing video, which is exactly the case
       when this is a video call (or a screen share) on a browser without Document PiP. */
    const video = $('remoteVideo');
    if (document.pictureInPictureEnabled && video && video.srcObject &&
      typeof video.requestPictureInPicture === 'function') {
      try {
        await video.requestPictureInPicture();
        return;
      } catch (err) { /* fall through to the honest message */ }
    }
    toast('Picture-in-Picture is not available here');
  }

  function closeCallPip() {
    if (callPip) {
      const win = callPip.win;
      callPip = null;
      try { win.close(); } catch (err) { /* already closed */ }
    }
    const video = $('remoteVideo');
    if (document.pictureInPictureElement && document.pictureInPictureElement === video &&
      typeof document.exitPictureInPicture === 'function') {
      document.exitPictureInPicture().catch(() => {});
    }
    document.body.classList.remove('native-pip');
  }

  /* Android reports the mode change so the call chrome can be hidden while the window is
     small. The listener is optional: a browser never fires it. */
  function bindNativePip() {
    const plugin = nativePlugin();
    if (!plugin || typeof plugin.addListener !== 'function') return;
    try {
      plugin.addListener('pipChanged', ({ active }) => {
        document.body.classList.toggle('native-pip', !!active);
        if (active && S.call) {
          $('call').hidden = false;
          hidePip();
          renderCall();
        }
      });
    } catch (err) { /* the plugin is optional */ }
  }

  /* Who the call is "about": the peer in a 1:1, the group in a group call. */
  function callPeerName(session) {
    const call = session.call;
    if (call.group) {
      const chat = S.chats.get(call.chatId);
      return { name: (chat && chat.title) || tr('Group call'), color: (chat && chat.color) || '#3a6f9e' };
    }
    const other = (session.role === 'caller' ? call.callee : call.caller) || call.caller;
    return { name: other ? other.displayName : tr('Call'), color: other ? other.color : '#3a6f9e' };
  }

  function renderCall() {
    if (!S.call) return;
    const session = S.call;
    const call = session.call;
    const group = !!call.group;
    const peer = callPeerName(session);
    paintAvatar($('callAvatar'), peer);
    $('callName').textContent = peer.name;

    const isVideo = session.kind === 'video';
    const cameraOff = session.cameraOff && isVideo;
    $('call').classList.toggle('video', isVideo && session.phase !== 'incoming' && !group);
    $('call').classList.toggle('camera-off', !!cameraOff);

    let status = '';
    if (session.phase === 'incoming') {
      status = tr(isVideo ? 'Incoming video call…' : 'Incoming call…');
      if (group) status = peer.name + ' · ' + status;
    } else if (session.phase === 'ringing') {
      status = group
        ? tr('Calling ' + ((call.participants || []).length - 1) + ' people…')
        : tr('Ringing…');
    } else if (session.phase === 'connecting') {
      status = tr('Connecting…');
    } else if (session.phase === 'active') {
      status = fmtDur((Date.now() - (session.startedAt || Date.now())) / 1000);
      if (group) status = tr(call.joinedCount + ' on the call · ' + status);
    } else if (session.phase === 'failed') {
      status = tr('Call failed');
    }
    const statusEl = $('callStatus');
    if (statusEl.dataset.text !== status) {
      statusEl.dataset.text = status;
      statusEl.textContent = status;
    }
    statusEl.classList.toggle('warn', session.phase === 'failed');
    if (callPip) paintCallPip();

    /* Group calls get a tile per participant; 1:1 keeps the original avatar/video stage. */
    const stage = $('callStage');
    const grid = $('callGrid');
    const showGrid = group && session.phase !== 'incoming';
    const cols = Math.min(6, Math.max(1, call.joinedCount || 1));
    stage.classList.toggle('grid', showGrid);
    stage.classList.remove('n1', 'n2', 'n3', 'n4', 'n5', 'n6');
    if (showGrid) {
      stage.classList.add('n' + cols);
      grid.hidden = false;
      grid.className = 'call-grid n' + cols;
      renderCallTiles();
    } else {
      grid.hidden = true;
      if (grid.children.length) grid.innerHTML = '';
    }

    const controls = $('callControls');
    controls.innerHTML = '';
    const incoming = $('callIncoming');
    incoming.hidden = session.phase !== 'incoming';
    controls.hidden = session.phase === 'incoming';
    if (session.phase === 'incoming') return;

    const add = (name, label, opts, handler) => {
      opts = opts || {};
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'call-ctl' + (opts.on ? ' on' : '') + (opts.off ? ' off' : '') + (opts.end ? ' end' : '');
      const orb = document.createElement('span');
      orb.className = 'orb';
      orb.innerHTML = icon(name);
      const txt = document.createElement('span');
      txt.textContent = label;
      b.appendChild(orb);
      b.appendChild(txt);
      b.addEventListener('click', handler);
      controls.appendChild(b);
      return b;
    };

    if (session.phase === 'ringing' || session.phase === 'connecting' || session.phase === 'active') {
      add(session.muted ? 'mic-off' : 'mic', session.muted ? 'Unmute' : 'Mute', { off: session.muted }, toggleMute);
      /* One button that opens a device picker, instead of a blind earpiece/speaker toggle.
         Android has no setSinkId but does have real system routes, so the button stays. */
      if (audioOutputSupported() || nativeIsAndroid()) {
        add('volume', 'Audio', {}, openOutputSheet);
      }
      /* Reactions: in a group call a floating emoji is cheaper than unmuting to say "nice". */
      if (session.phase === 'active' && (group || isVideo)) {
        add('smile', 'React', {}, openCallReactions);
      }
      if (isVideo && session.phase !== 'ringing') {
        add(session.cameraOff ? 'video-off' : 'video', session.cameraOff ? 'Camera on' : 'Camera off', { off: session.cameraOff }, toggleCamera);
        add('camera-flip', 'Flip', {}, flipCamera);
      }
      if (group && canShareScreen()) {
        add('screen', session.sharing ? 'Stop share' : 'Share screen', { on: session.sharing }, () => {
          toggleScreenShare();
        });
      }
      /* The in-app card and the system window are different things: Minimise keeps the call
         inside Nest, Picture-in-Picture keeps it visible over other apps. */
      if (callPipAvailable()) add('pip', 'Picture-in-Picture', {}, enterCallPip);
      add('collapse', 'Minimise', {}, () => { $('call').hidden = true; showPip(); });
      /* In a group, leaving is per-person; only the starter sees "End for all". */
      const endAll = group && call.caller.id === S.me.id;
      add('phone-off', group ? 'Leave' : 'End', { end: true }, () => endCall(true, endAll));
    } else {
      add('phone-off', 'Close', { end: true }, () => endCall(true));
    }
  }

  /* Tracks reach a peer one by one (audio first, video later when a screen is shared) and
     `ontrack` can fire before the other kind arrives. Merge whatever the connection currently
     carries into the peer's stream so the tile and the audio element always see everything. */
  function peerStreamFor(remoteId) {
    const key = Number(remoteId);
    let stream = S.remoteStreams.get(key) || null;
    const entry = S.peers.get(key);
    if (!entry) return stream;
    for (const receiver of entry.pc.getReceivers()) {
      const track = receiver.track;
      if (!track || track.readyState === 'ended') continue;
      if (!stream) stream = new MediaStream();
      if (!stream.getTracks().includes(track)) stream.addTrack(track);
    }
    if (stream) S.remoteStreams.set(key, stream);
    return stream;
  }

  /* One tile per live participant, including me. Keyed by user id so re-renders patch
     instead of rebuilding, which would restart every <video> element. */
  function renderCallTiles() {
    const grid = $('callGrid');
    if (!grid || !S.call) return;
    const call = S.call.call;
    const live = (call.participants || []).filter((p) => p.state === 'joined');
    const wantIds = live.map((p) => String(p.id));
    for (const el of Array.from(grid.children)) {
      if (!wantIds.includes(el.dataset.user)) el.remove();
    }
    for (const p of live) {
      const id = String(p.id);
      let tile = grid.querySelector('.call-tile[data-user="' + id + '"]');
      if (!tile) {
        tile = document.createElement('div');
        tile.className = 'call-tile';
        tile.dataset.user = id;
        const av = document.createElement('div');
        av.className = 'tile-avatar';
        tile.appendChild(av);
        const vid = document.createElement('video');
        vid.autoplay = true;
        vid.playsInline = true;
        vid.hidden = true;
        tile.appendChild(vid);
        const name = document.createElement('span');
        name.className = 'tile-name';
        tile.appendChild(name);
        const mute = document.createElement('span');
        mute.className = 'tile-mute';
        mute.hidden = true;
        mute.innerHTML = icon('mic-off');
        tile.appendChild(mute);
        tile._parts = { av, vid, name, mute };
      }
      const parts = tile._parts;
      const mine = p.id === S.me.id;
      paintAvatar(parts.av, p);
      const shownName = mine ? tr('You') : (p.deleted ? tr('Deleted user') : p.displayName);
      if (parts.name.textContent !== shownName) parts.name.textContent = shownName;
      parts.mute.hidden = !(p.muted || (mine && S.call.muted));
      tile.classList.toggle('sharing', !!(p.sharing || (mine && S.call.sharing)));
      const stream = mine ? S.localStream : peerStreamFor(p.id);
      const hasVideo = stream && stream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled);
      /* A shared screen is video too, and it must show in a voice call — that is the whole
         point of sharing into one. */
      const wantVideo = hasVideo && (S.call.kind === 'video' || p.sharing || (mine && S.call.sharing));
      if (wantVideo) {
        if (parts.vid.srcObject !== stream) parts.vid.srcObject = stream;
        parts.vid.hidden = false;
        parts.av.hidden = true;
        parts.vid.muted = true;
      } else {
        if (parts.vid.srcObject) { parts.vid.srcObject = null; }
        parts.vid.hidden = true;
        parts.av.hidden = false;
      }
      tile.classList.toggle('speaking', S.call.activeSpeaker === p.id);
      grid.appendChild(tile);
    }
  }

  /* ------------------------------------------------------------------ */
  /* call audio visualizer                                              */
  /* ------------------------------------------------------------------ */
  let vizState = null;

  function startCallViz(stream) {
    stopCallViz();
    const canvas = $('callViz');
    if (!canvas || !stream) return;
    /* createMediaStreamSource throws on a stream with no audio tracks, which happens when a
       video-only stream arrives first. The meter is cosmetic; skip it instead of throwing. */
    if (!stream.getAudioTracks().length) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    let ctx;
    try { ctx = new Ctx(); } catch (e) { return; }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.75;
    src.connect(analyser);
    /* Deliberately not connected to ctx.destination: that would play the remote voice twice. */
    const bins = new Uint8Array(analyser.frequencyBinCount);
    const g = canvas.getContext('2d');
    const bars = 24;
    const state = { ctx, raf: 0, alive: true };
    vizState = state;

    const draw = () => {
      if (!state.alive) return;
      analyser.getByteFrequencyData(bins);
      const w = canvas.width;
      const h = canvas.height;
      g.clearRect(0, 0, w, h);
      const bw = w / bars;
      for (let i = 0; i < bars; i += 1) {
        const from = Math.floor((i / bars) * bins.length * 0.62);
        const to = Math.floor(((i + 1) / bars) * bins.length * 0.62);
        let sum = 0;
        for (let k = from; k < to; k += 1) sum += bins[k];
        const level = sum / Math.max(1, to - from) / 255;
        const bh = Math.max(3, level * h * 1.35);
        const x = i * bw + 1;
        const y = (h - bh) / 2;
        const grad = g.createLinearGradient(0, y, 0, y + bh);
        grad.addColorStop(0, 'rgba(143,211,255,.95)');
        grad.addColorStop(1, 'rgba(139,124,246,.5)');
        g.fillStyle = grad;
        const r = Math.min(bw / 2 - 1, 4);
        g.beginPath();
        if (g.roundRect) g.roundRect(x, y, Math.max(2, bw - 2), bh, r);
        else g.rect(x, y, Math.max(2, bw - 2), bh);
        g.fill();
      }
      state.raf = requestAnimationFrame(draw);
    };
    draw();
  }

  function stopCallViz() {
    if (!vizState) return;
    vizState.alive = false;
    cancelAnimationFrame(vizState.raf);
    try { vizState.ctx.close(); } catch (e) { /* ignore */ }
    vizState = null;
    const canvas = $('callViz');
    if (canvas) canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
  }

  /* A notification action is only a hint: the call itself arrives through the socket replay.
     This applies that hint to the call screen once the same call is on it. */
  function applyPendingCallAction(call) {
    if (S.callWaitTimer) {
      clearTimeout(S.callWaitTimer);
      S.callWaitTimer = null;
    }
    if (!call) return;
    if (S.pendingCallId && String(call.id) !== String(S.pendingCallId)) return;
    const action = S.pendingCallAction;
    S.pendingCallId = null;
    S.pendingCallAction = '';
    if (!action) return;
    setTimeout(() => {
      if (!S.call || S.call.phase !== 'incoming') return;
      if (action === 'accept') acceptCall();
      else if (action === 'decline') declineCall();
    }, 250);
  }

  async function acceptCall() {
    if (!S.call || S.call.phase !== 'incoming') return;
    stopRingtone();
    if (navigator.vibrate) { try { navigator.vibrate(0); } catch (e) { /* ignore */ } }
    const isVideo = S.call.kind === 'video';
    try {
      await ensureCallMedia(isVideo);
      if (!isVideo) {
        // camera denied but audio is fine; retry audio only
      }
    } catch (err) {
      toast(err.message);
      declineCall();
      return;
    }
    if (!S.call) return;
    S.call.phase = 'connecting';
    renderCall();
    S.socket.emit('call:accept', { callId: S.call.call.id }, (ack) => {
      if (ack && ack.ok) {
        if (ack.call) S.call.call = ack.call;
        syncMesh();
      } else {
        toast((ack && ack.error) || 'Could not join the call');
        cleanupCall(false);
      }
    });
  }

  function declineCall() {
    if (!S.call) return;
    S.socket.emit('call:decline', { callId: S.call.call.id });
    cleanupCall(false);
    toast('Call declined');
  }

  async function beginCaller() {
    if (!S.call) return;
    try {
      await ensureCallMedia(S.call.kind === 'video');
      /* The roster comes back with the call; dial whoever is already on the line. In a 1:1
         call the callee has not joined yet, so there is nothing to dial until `call:roster`
         announces the accept. */
      await syncMesh();
    } catch (err) {
      toast(err.message);
      endCall(true);
    }
  }

  /* ICE servers come from the backend when TURN is configured, otherwise STUN only.
     Fetching is cached per session so a call never waits on the network twice. */
  async function loadIceServers() {
    if (S.iceServers) return S.iceServers;
    /* Two STUN hosts is plenty; browsers warn past five total ICE servers, which slows
       candidate gathering on mobile data. TURN entries from the backend are appended. */
    const stun = { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] };
    try {
      const res = await fetchWithTimeout('/api/turn', {
        headers: { Authorization: 'Bearer ' + S.token },
      }, 5000);
      if (res.ok) {
        const data = await res.json();
        if (data && Array.isArray(data.iceServers) && data.iceServers.length) {
          S.iceServers = data.iceServers.concat([stun]);
          return S.iceServers;
        }
      }
    } catch (e) { /* TURN is optional */ }
    S.iceServers = [stun];
    return S.iceServers;
  }

  /* ---------------- mesh peer connections ---------------- */
  /* In a mesh, the caller does not connect to "the call" — it connects to every other person.
     Each connection is keyed by user id. The server only relays signalling, so all of this
     logic lives here. */
  async function peerFor(remoteId) {
    const key = Number(remoteId);
    if (!key) return null;
    let entry = S.peers.get(key);
    if (entry) return entry.pc;

    const iceServers = await loadIceServers();
    const pc = new RTCPeerConnection({
      iceServers,
      iceTransportPolicy: 'all',
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
      iceCandidatePoolSize: 2,
    });
    entry = { pc, pendingIce: [], remoteId: key };
    S.peers.set(key, entry);
    if (S.localStream) {
      S.localStream.getTracks().forEach((t) => pc.addTrack(t, S.localStream));
    }
    /* Reserve a video m-line before the first offer, even in a voice call. Screen sharing then
       only swaps a track into a slot both sides already negotiated, which is deterministic.

       Adding the track mid-call instead needs a fresh offer over a link that is already busy;
       Firefox drops some of those and a share then appears on the sharer's screen only. */
    const wantsVideoSlot = S.call && S.call.call.group;
    const hasVideoSender = pc.getSenders().some((sd) => sd.track && sd.track.kind === 'video');
    if (wantsVideoSlot && !hasVideoSender) {
      try { pc.addTransceiver('video', { direction: 'sendrecv' }); } catch (e) { /* old browser */ }
    }

    /* Kept as a fallback for the rare case where a track really has to be added later. */
    pc.onnegotiationneeded = () => { entry.renegotiate = true; renegotiate(key); };

    pc.onicecandidate = (e) => {
      if (e.candidate && S.call) {
        S.socket.emit('rtc:signal', {
          callId: S.call.call.id,
          toUserId: key,
          data: { type: 'candidate', candidate: e.candidate },
        });
      }
    };

    pc.ontrack = (e) => {
      /* A peer sends audio and video as separate tracks. `e.streams[0]` is present when the
         sender bundled them, but a track added by replaceTrack arrives without one — so
         accumulate into one stream per peer instead of overwriting it. Overwriting was losing
         the audio as soon as a screen share started. */
      let stream = S.remoteStreams.get(key) || (e.streams && e.streams[0]) || null;
      if (!stream) stream = new MediaStream();
      if (!stream.getTracks().includes(e.track)) stream.addTrack(e.track);
      const group = !!(S.call && S.call.call.group);
      /* In a 1:1 the call screen already owns one <audio>. In a group every peer needs its own
         element, because a single media element cannot play several separate streams. */
      if (group) {
        let audio = S.peerAudio.get(key);
        if (!audio) {
          audio = document.createElement('audio');
          audio.autoplay = true;
          audio.playsInline = true;
          audio.dataset.peer = String(key);
          document.body.appendChild(audio);
          S.peerAudio.set(key, audio);
          if (audioOutputSupported() && S.outputDeviceId) applySinkTo(audio, S.outputDeviceId);
        }
        audio.srcObject = stream;
        audio.play().catch(() => {});
      }
      S.remoteStreams.set(key, stream);
      if (!group && S.call) {
        S.remoteStream = stream;
        const remote = $('remoteAudio');
        if (remote) {
          remote.srcObject = stream;
          if (audioOutputSupported() && S.outputDeviceId) applySinkTo(remote, S.outputDeviceId);
          remote.play().catch(() => {});
        }
        const video = $('remoteVideo');
        if (video && S.call.kind === 'video') {
          video.srcObject = stream;
          video.muted = true;
          video.play().catch(() => {});
        }
        startCallViz(stream);
      }
      renderCallTiles();
    };

    pc.onconnectionstatechange = () => {
      if (!S.call) return;
      if (pc.connectionState === 'connected') {
        if (S.call.phase !== 'active') {
          S.call.phase = 'active';
          S.call.startedAt = Date.now();
          startCallTimer();
          autoRoute(S.call.kind);
          startSpeakerWatch();
        }
        renderCall();
      } else if (pc.connectionState === 'failed') {
        /* Drop just that peer; the rest of the mesh keeps working. */
        closePeer(key);
        toast('Lost connection to a participant');
        renderCallTiles();
      }
    };
    return pc;
  }

  /* The signalling initiator is deterministic: the participant with the lower id offers.
     Without a rule both sides offer and the SDP glare handling gets ugly. */
  function shouldOffer(remoteId) {
    return Number(S.me.id) < Number(remoteId);
  }

  /* Push a pending renegotiation down one link, if that link is ready for one. Called from
     `negotiationneeded` and again after every exchange completes. */
  async function renegotiate(remoteId) {
    const key = Number(remoteId);
    const entry = S.peers.get(key);
    if (!entry || !entry.renegotiate || !S.call) return;
    const pc = entry.pc;
    if (pc.signalingState !== 'stable' || !pc.remoteDescription) return;
    entry.renegotiate = false;
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      S.socket.emit('rtc:signal', {
        callId: S.call.call.id,
        toUserId: key,
        data: { type: 'offer', sdp: pc.localDescription },
      });
    } catch (err) {
      entry.renegotiate = true;
    }
  }

  async function offerTo(remoteId) {
    if (!S.call) return;
    try {
      await ensureCallMedia(S.call.kind === 'video');
      const pc = await peerFor(remoteId);
      if (!pc || pc.signalingState !== 'stable') return;
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      S.peers.get(Number(remoteId)).renegotiate = false;
      S.socket.emit('rtc:signal', {
        callId: S.call.call.id,
        toUserId: Number(remoteId),
        data: { type: 'offer', sdp: pc.localDescription },
      });
    } catch (err) {
      console.warn('[offer]', err);
    }
  }

  async function flushIce(entry) {
    if (!entry || !entry.pc.remoteDescription) return;
    while (entry.pendingIce.length) {
      const c = entry.pendingIce.shift();
      try { await entry.pc.addIceCandidate(c); } catch (e) { /* ignore */ }
    }
  }

  async function handleSignal(payload) {
    if (!S.call || !payload || payload.callId !== S.call.call.id || !payload.data) return;
    const from = Number(payload.fromUserId);
    if (!from || from === S.me.id) return;
    const data = payload.data;
    try {
      if (data.type === 'offer') {
        await ensureCallMedia(S.call.kind === 'video');
        const pc = await peerFor(from);
        const entry = S.peers.get(from);
        /* Renegotiation can collide with an offer of our own; settle it by giving theirs way
           and answering, which is what a polite peer does. */
        if (pc.signalingState === 'have-local-offer') {
          try { await pc.setLocalDescription({ type: 'rollback' }); } catch (e) { /* older browser */ }
        }
        await pc.setRemoteDescription(data.sdp);
        await flushIce(entry);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        S.socket.emit('rtc:signal', {
          callId: S.call.call.id,
          toUserId: from,
          data: { type: 'answer', sdp: pc.localDescription },
        });
        /* The answering side may not know the rejoining peer's roster entry yet. */
        startCallViz(S.localStream);
        renegotiate(from);
      } else if (data.type === 'answer') {
        const entry = S.peers.get(from);
        if (entry && entry.pc.signalingState === 'have-local-offer') {
          await entry.pc.setRemoteDescription(data.sdp);
          await flushIce(entry);
        }
        renegotiate(from);
      } else if (data.type === 'candidate') {
        const pc = await peerFor(from);
        const entry = S.peers.get(from);
        if (!entry) return;
        if (pc.remoteDescription) {
          await pc.addIceCandidate(data.candidate).catch(() => {});
        } else {
          entry.pendingIce.push(data.candidate);
        }
      } else if (data.type === 'mute') {
        /* Remote mute state, so the tile can show the crossed microphone. */
        const p = (S.call.call.participants || []).find((x) => x.id === from);
        if (p) { p.muted = !!data.muted; renderCallTiles(); }
      } else if (data.type === 'sharing') {
        const p = (S.call.call.participants || []).find((x) => x.id === from);
        if (p) { p.sharing = !!data.sharing; }
        renderCallTiles();
        if (!data.sharing) return;
        /* The track arrives a moment after the announcement. If it is still missing a few
           seconds later, the offer that carried it was lost — ask for another one instead of
           leaving a green tile with no picture in it. Mobile links drop those regularly. */
        setTimeout(() => {
          if (!S.call) return;
          const stream = peerStreamFor(from);
          const hasVideo = stream && stream.getVideoTracks().some((t) => t.readyState === 'live');
          if (!hasVideo) {
            S.socket.emit('rtc:signal', { callId: S.call.call.id, toUserId: from, data: { type: 'renegotiate' } });
          } else {
            renderCallTiles();
          }
        }, 2500);
      } else if (data.type === 'renegotiate') {
        const entry = S.peers.get(from);
        if (entry) { entry.renegotiate = true; renegotiate(from); }
      } else if (data.type === 'reaction') {
        /* Validate before drawing: the emoji comes from another client, and rendering an
           arbitrary string into the stage is how a reaction becomes a layout bug. */
        const emoji = String(data.emoji || '').slice(0, 8);
        if (emoji) showCallReaction(from, emoji);
      }
    } catch (err) {
      console.warn('[signal]', err);
    }
  }

  function closePeer(remoteId) {
    const entry = S.peers.get(Number(remoteId));
    if (entry) {
      try {
        entry.pc.ontrack = null;
        entry.pc.onicecandidate = null;
        entry.pc.onconnectionstatechange = null;
        entry.pc.close();
      } catch (e) { /* ignore */ }
      S.peers.delete(Number(remoteId));
    }
    const audio = S.peerAudio.get(Number(remoteId));
    if (audio) {
      try { audio.pause(); audio.srcObject = null; audio.remove(); } catch (e) { /* ignore */ }
      S.peerAudio.delete(Number(remoteId));
    }
    S.remoteStreams.delete(Number(remoteId));
    if (S.call && !S.call.call.group && S.remoteStream) {
      S.remoteStream = null;
      stopCallViz();
    }
  }

  /* Dial everyone currently on the call who is not me and who I do not yet have a link to. */
  async function syncMesh() {
    if (!S.call || !S.call.call.participants) return;
    const live = S.call.call.participants.filter((p) => p.state === 'joined' && p.id !== S.me.id);
    const wanted = new Set(live.map((p) => Number(p.id)));
    for (const id of Array.from(S.peers.keys())) {
      if (!wanted.has(id)) closePeer(id);
    }
    for (const p of live) {
      if (S.peers.has(Number(p.id))) continue;
      if (shouldOffer(p.id)) await offerTo(p.id);
      else await peerFor(p.id);
    }
    renderCallTiles();
  }

  /* ------------------------------------------------------------------ */
  /* in-call reactions                                                   */
  /* ------------------------------------------------------------------ */
  /* A reaction is an `rtc:signal` with `{type:'reaction', emoji}`, which the server already
     fans out to the whole roster. Nothing is stored: a reaction lives for its animation and
     is gone, which is exactly what makes it feel like a gesture rather than a message. */
  const CALL_REACTIONS = ['❤️', '👍', '😂', '😮', '😢', '🎉'];

  function openCallReactions() {
    if (!S.call) return;
    const card = document.createElement('div');
    card.innerHTML = '<h2>Send a reaction</h2>';
    const grid = document.createElement('div');
    grid.className = 'reaction-grid';
    for (const emoji of CALL_REACTIONS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'reaction-btn';
      b.textContent = emoji;
      b.addEventListener('click', () => {
        sendCallReaction(emoji);
        closeModal();
      });
      grid.appendChild(b);
    }
    card.appendChild(grid);
    card.appendChild(button('Cancel', '', closeModal));
    openModal(card);
  }

  function sendCallReaction(emoji) {
    if (!S.call) return;
    const id = S.call.call.id;
    if (S.socket) S.socket.emit('rtc:signal', { callId: id, data: { type: 'reaction', emoji } });
    showCallReaction(S.me.id, emoji);
  }

  /* The same floating burst is used for the local reaction and every remote one, so the two
     can never look different. It is appended to the call stage and removed after the
     animation, whether or not the browser honours `animationend`. */
  function showCallReaction(userId, emoji) {
    const stage = $('callStage');
    if (!stage || !S.call) return;
    const who = (S.call.call.participants || []).find((p) => Number(p.id) === Number(userId));
    const span = document.createElement('div');
    span.className = 'call-reaction';
    span.textContent = emoji;
    if (S.call.call.group && who && Number(userId) !== Number(S.me.id)) {
      const label = document.createElement('span');
      label.className = 'call-reaction-who';
      label.textContent = who.deleted ? tr('Deleted user') : (who.displayName || who.username || '');
      span.appendChild(label);
    }
    /* A little horizontal jitter keeps ten simultaneous reactions from stacking exactly. */
    span.style.setProperty('--dx', (Math.random() * 60 - 30).toFixed(0) + 'px');
    stage.appendChild(span);
    setTimeout(() => span.remove(), 3200);
  }

  function toggleMute() {
    if (!S.call) return;
    S.call.muted = !S.call.muted;
    if (S.localStream) {
      S.localStream.getAudioTracks().forEach((t) => { t.enabled = !S.call.muted; });
    }
    /* Tell the others so their tile shows the crossed microphone; there is no server-side
       track to observe in a peer-to-peer mesh. */
    if (S.socket && S.call.call.group) {
      S.socket.emit('rtc:signal', {
        callId: S.call.call.id,
        data: { type: 'mute', muted: S.call.muted },
      });
    }
    renderCall();
    renderCallTiles();
    updatePip();
    toast(S.call.muted ? 'Microphone off' : 'Microphone on');
  }

  function toggleCamera() {
    if (!S.call || S.call.kind !== 'video') return;
    S.call.cameraOff = !S.call.cameraOff;
    if (S.localStream) {
      S.localStream.getVideoTracks().forEach((t) => { t.enabled = !S.call.cameraOff; });
    }
    $('localVideo').style.visibility = S.call.cameraOff ? 'hidden' : '';
    $('call').classList.toggle('camera-off', !!S.call.cameraOff);
    renderCall();
    renderCallTiles();
  }

  async function flipCamera() {
    if (!S.call || S.call.kind !== 'video' || !S.peers.size) return;
    S.facingMode = S.facingMode === 'environment' ? 'user' : 'environment';
    try {
      const next = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: S.facingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      const track = next.getVideoTracks()[0];
      if (!track) throw new Error('No camera');
      const old = S.localStream ? S.localStream.getVideoTracks()[0] : null;
      /* Replace the track in every peer, not only one: the mesh has a sender per connection. */
      for (const entry of S.peers.values()) {
        const sender = entry.pc.getSenders().find((s) => s.track && s.track.kind === 'video');
        if (sender) await sender.replaceTrack(track);
      }
      if (S.localStream) {
        if (old) { S.localStream.removeTrack(old); old.stop(); }
        S.localStream.addTrack(track);
        $('localVideo').srcObject = S.localStream;
      }
      track.enabled = !(S.call && S.call.cameraOff);
    } catch (err) {
      toast('Could not switch camera');
    }
  }

  /* Screen share rides the same mesh as the camera: the display track replaces the camera
     track on every peer connection and the local stream, so a second call to toggleScreenShare
     restores whatever the camera was sending. Screen audio is deliberately not captured —
     a shared tab's sound plus the microphone in one call is mostly feedback. */
  function canShareScreen() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
  }

  async function toggleScreenShare() {
    if (!S.call || !S.call.call.group) return toast('Screen sharing needs a group call');
    if (S.call.sharing) return stopScreenShare();
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 15, max: 30 } },
        audio: false,
      });
      const track = display.getVideoTracks()[0];
      if (!track) throw new Error('No screen');
      if (!S.localStream) S.localStream = new MediaStream();
      const previous = S.localStream.getVideoTracks()[0] || null;
      S.call.shareTrack = track;
      S.call.sharePrevious = previous && previous !== S.call.cameraTrack ? previous : null;
      if (previous && previous !== track) { S.localStream.removeTrack(previous); previous.stop(); }
      S.localStream.addTrack(track);
      for (const [key, entry] of S.peers) {
        /* Prefer the pre-negotiated transceiver, whose sender is empty until now; fall back to
           any video sender, then to adding a track if this link was built without a slot. */
        const slot = entry.pc.getTransceivers()
          .find((t) => t.receiver && t.receiver.track && t.receiver.track.kind === 'video');
        const sender = (slot && slot.sender) ||
          entry.pc.getSenders().find((sd) => sd.track && sd.track.kind === 'video');
        if (sender) await sender.replaceTrack(track).catch(() => {});
        else {
          try { entry.pc.addTrack(track, S.localStream); } catch (e) { entry.renegotiate = true; renegotiate(key); }
        }
      }
      S.call.sharing = true;
      /* The browser's own "Stop sharing" bar must end the share, not leave it running. */
      track.addEventListener('ended', () => { stopScreenShare().catch(() => {}); });
      if (S.socket) S.socket.emit('rtc:signal', { callId: S.call.call.id, data: { type: 'sharing', sharing: true } });
      const lv = $('localVideo');
      if (lv) { lv.srcObject = S.localStream; lv.play().catch(() => {}); }
      $('call').classList.add('sharing');
      renderCall();
      renderCallTiles();
      toast('Screen shared');
    } catch (err) {
      if (err && err.name === 'NotAllowedError') return;
      toast('Could not share the screen');
    }
  }

  async function stopScreenShare() {
    if (!S.call || !S.call.sharing) return;
    const track = S.call.shareTrack;
    if (track) track.stop();
    S.call.shareTrack = null;
    S.call.sharing = false;
    const camera = S.call.cameraTrack ||
      (S.localStream ? S.localStream.getVideoTracks().find((t) => t.readyState === 'live') : null);
    if (S.localStream && track) S.localStream.removeTrack(track);
    if (camera && S.localStream) {
      S.localStream.addTrack(camera);
      camera.enabled = !S.call.cameraOff;
    }
    const replacement = camera || null;
    for (const entry of S.peers.values()) {
      /* Keep the m-line even with no replacement: swapping the track back to null leaves the
         slot in place, so a second share needs no negotiation at all. */
      const slot = entry.pc.getTransceivers()
        .find((t) => t.receiver && t.receiver.track && t.receiver.track.kind === 'video');
      const sender = (slot && slot.sender) ||
        entry.pc.getSenders().find((sd) => sd.track === track || (sd.track && sd.track.kind === 'video'));
      if (sender) await sender.replaceTrack(replacement).catch(() => {});
    }
    if (S.socket) S.socket.emit('rtc:signal', { callId: S.call.call.id, data: { type: 'sharing', sharing: false } });
    const lv = $('localVideo');
    if (lv) { lv.srcObject = S.localStream; lv.play().catch(() => {}); }
    $('call').classList.remove('sharing');
    renderCall();
    renderCallTiles();
    toast('Screen sharing stopped');
  }

  /* Feature detection for audio output selection. iOS Safari and some desktops do not
     implement setSinkId, so the control is hidden instead of silently failing. */
  function audioOutputSupported() {
    if (S.outputSupported !== null) return S.outputSupported;
    let ok = false;
    try {
      ok = !!(typeof HTMLMediaElement !== 'undefined' &&
        HTMLMediaElement.prototype &&
        typeof HTMLMediaElement.prototype.setSinkId === 'function' &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.enumerateDevices === 'function');
    } catch (e) { ok = false; }
    S.outputSupported = ok;
    return ok;
  }

  async function listAudioOutputs() {
    if (!audioOutputSupported()) return [];
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter((d) => d.kind === 'audiooutput');
    } catch (e) {
      return [];
    }
  }

  /* A device is "external" when its label or id looks like a headset. Browsers only reveal
     labels for devices we have permission for, which the live call microphone already gives. */
  function isExternalOutput(d) {
    return /headset|headphone|bluetooth|airpods|earbud|buds|beats|jabra|galaxy buds|usb|hdmi|display/i
      .test((d.label || '') + ' ' + (d.deviceId || ''));
  }

  async function applySinkTo(el, deviceId) {
    if (!el || !audioOutputSupported()) return false;
    try {
      await el.setSinkId(deviceId || '');
      return true;
    } catch (e) {
      return false;
    }
  }

  /* One place that applies the chosen output to every element that makes sound during a
     call: the remote mix, each per-peer <audio>, and an incoming ringtone. On Android the
     system route is set as well, because setSinkId cannot reach the earpiece. */
  async function applyOutput(deviceId) {
    S.outputDeviceId = deviceId || null;
    const jobs = [applySinkTo($('remoteAudio'), deviceId)];
    for (const [, el] of S.peerAudio) jobs.push(applySinkTo(el, deviceId));
    await Promise.all(jobs);
    /* A deviceId of `native:earpiece` and friends is a system route, not a browser sink. */
    if (deviceId && deviceId.indexOf('native:') === 0) {
      await nativeAudioRoute(deviceId.slice(7));
    }
    if (S.outputSheetOpen) renderOutputSheet();
  }

  /* Pick the best device automatically: a wired/Bluetooth headset when one is plugged in,
     otherwise the speaker. Called on call start and whenever the device list changes, so
     plugging in earbuds mid-call moves the audio without the user pressing anything.
     An explicit choice the user made earlier wins while that device is still connected —
     otherwise the app would undo it on every call. */
  async function autoRoute(kind) {
    /* Android: the saved system route wins; otherwise a video call starts on the speaker and a
       voice call on the earpiece, matching what the phone would do for a real call. */
    if (nativeIsAndroid()) {
      const saved = savedOutputId();
      let route = saved && saved.indexOf('native:') === 0 ? saved.slice(7) : '';
      if (!route) {
        const bt = await nativeCall('bluetoothAvailable', {}, { available: false });
        route = bt && bt.available ? 'bluetooth' : (kind === 'video' ? 'speaker' : 'earpiece');
      }
      await nativeAudioRoute(route);
      S.outputDeviceId = 'native:' + route;
      return;
    }
    if (!audioOutputSupported()) return;
    const outputs = await listAudioOutputs();
    S.audioOutputs = outputs;
    if (!outputs.length) return;
    const saved = savedOutputId();
    if (saved) {
      const still = outputs.find((d) => d.deviceId === saved);
      if (still) {
        await applyOutput(saved);
        return;
      }
      /* Chosen output is gone (headphones unplugged between calls). The manual preference is
         spent, so the next call starts from the automatic choice instead of silently
         switching to something the user did not pick. */
      localStorage.removeItem('nest_output');
    }
    const external = outputs.find(isExternalOutput);
    if (external) {
      /* A headset is always the right choice: it is private and it is what the user just
         plugged in or connected. */
      await applyOutput(external.deviceId);
      toast(external.label ? 'Audio: ' + external.label : 'Audio: headset');
      return;
    }
    if (kind === 'video') {
      const speaker = outputs.find((d) => /speaker/i.test(d.label)) ||
        outputs.find((d) => d.deviceId === 'default') || outputs[0];
      if (speaker) await applyOutput(speaker.deviceId);
      return;
    }
    /* A voice call starts at the earpiece, like a phone. */
    const earpiece = outputs.find((d) => /earpiece|receiver|handset/i.test(d.label));
    if (earpiece) await applyOutput(earpiece.deviceId);
  }

  function savedOutputId() {
    try { return localStorage.getItem('nest_output') || ''; } catch (e) { return ''; }
  }

  function rememberOutput(deviceId) {
    try {
      if (deviceId) localStorage.setItem('nest_output', deviceId);
      else localStorage.removeItem('nest_output');
    } catch (e) { /* private mode */ }
  }

  /* devicechange is the only reliable signal that Bluetooth connected or unplugged. Chrome
     fires it with empty labels until permission exists, which an active call guarantees. */
  function watchAudioDevices() {
    if (S.deviceWatcher || !navigator.mediaDevices) return;
    if (typeof navigator.mediaDevices.addEventListener !== 'function') return;
    S.deviceWatcher = true;
    navigator.mediaDevices.addEventListener('devicechange', async () => {
      if (!S.call || S.call.phase === 'incoming') return;
      const prev = S.audioOutputs.slice();
      const before = prev.map((d) => d.deviceId).join(',');
      const outputs = await listAudioOutputs();
      S.audioOutputs = outputs;
      if (outputs.map((d) => d.deviceId).join(',') === before) return;
      const still = outputs.find((d) => d.deviceId === S.outputDeviceId);
      if (still) {
        await applyOutput(still.deviceId);
        if (S.outputSheetOpen) renderOutputSheet();
        return;
      }
      /* The device in use is gone — headphones unplugged, Bluetooth switched off. Say so, then
         move to the best remaining one rather than leaving the call inaudible. */
      const lost = (prev.find((d) => d.deviceId === S.outputDeviceId) || {}).label;
      rememberOutput('');
      await autoRoute(S.call.kind);
      toast(lost ? 'Audio: ' + lost + ' disconnected' : 'Audio output changed');
      if (S.outputSheetOpen) renderOutputSheet();
    });
  }

  function outputIcon(d) {
    if (/bluetooth|headphone|headset|airpods|earbud|buds|beats|jabra/i.test((d.label || '') + ' ' + (d.deviceId || ''))) return 'headphones';
    if (/earpiece|receiver|handset/i.test(d.label || '')) return 'volume';
    return 'speaker';
  }

  function outputLabel(d) {
    /* A real device name comes from the OS/Bluetooth and is shown verbatim; the two fallbacks
       are our own labels, so they follow the interface language. */
    if (d.label) return d.label;
    if (!d.deviceId || d.deviceId === 'default') return tr('System default');
    return tr('Audio device');
  }

  function renderOutputSheet() {
    const sheet = $('outputSheet');
    if (!sheet) return;
    sheet.innerHTML = '';
    const outputs = S.audioOutputs.length ? S.audioOutputs : [{ deviceId: '', label: 'System default' }];
    for (const d of outputs) {
      const b = document.createElement('button');
      b.type = 'button';
      const selected = (S.outputDeviceId || '') === (d.deviceId || '');
      if (selected) b.className = 'sel';
      b.innerHTML = icon(outputIcon(d)) + '<span></span>';
      b.querySelector('span').textContent = outputLabel(d);
      b.addEventListener('click', async () => {
        const ok = await applySinkTo($('remoteAudio'), d.deviceId) &&
          (await Promise.all(Array.from(S.peerAudio.values()).map((el) => applySinkTo(el, d.deviceId)))).every(Boolean);
        if (!ok) return toast('This device refused the switch');
        S.outputDeviceId = d.deviceId || null;
        rememberOutput(d.deviceId);
        renderOutputSheet();
        toast(d.label ? 'Audio: ' + outputLabel(d) : 'Audio: system default');
        closeOutputSheet();
      });
      sheet.appendChild(b);
    }
    if (!S.audioOutputs.length) {
      const p = document.createElement('div');
      p.className = 'os-empty';
      p.textContent = 'No separate outputs found. Use your phone\'s volume buttons.';
      sheet.appendChild(p);
    }
  }

  async function openOutputSheet() {
    /* On Android the system routes are the only ones that exist: a browser sink list inside a
       WebView is empty or misleading. Present the four real routes and let AudioManager pick. */
    if (nativeIsAndroid()) {
      const current = await nativeCurrentRoute();
      S.nativeRoutes = [
        { deviceId: 'native:earpiece', label: 'Earpiece', icon: 'volume' },
        { deviceId: 'native:speaker', label: 'Speaker', icon: 'speaker' },
        { deviceId: 'native:bluetooth', label: 'Bluetooth headset', icon: 'headphones' },
        { deviceId: 'native:wired', label: 'Wired headset', icon: 'headphones' },
      ];
      S.outputDeviceId = current && current.route ? 'native:' + current.route : S.outputDeviceId;
      S.outputSheetOpen = true;
      renderNativeOutputSheet();
      $('outputWrap').hidden = false;
      return;
    }
    if (!audioOutputSupported()) return toast('Use your phone volume buttons');
    S.audioOutputs = await listAudioOutputs();
    S.outputSheetOpen = true;
    renderOutputSheet();
    $('outputWrap').hidden = false;
  }

  /* The Android variant of the route sheet. Bluetooth is only listed when the phone reports a
     headset, so the row is not offered and then silently ignored. */
  function renderNativeOutputSheet() {
    const sheet = $('outputSheet');
    if (!sheet) return;
    sheet.innerHTML = '';
    const available = S.nativeRoutes || [];
    (async () => {
      const bt = await nativeCall('bluetoothAvailable', {}, { available: false });
      for (const route of available) {
        if (route.deviceId === 'native:bluetooth' && !(bt && bt.available)) continue;
        const b = document.createElement('button');
        b.type = 'button';
        if ((S.outputDeviceId || '') === route.deviceId) b.className = 'sel';
        b.innerHTML = icon(route.icon) + '<span></span>';
        /* These four routes are the app's own labels, not hardware names, so they translate. */
        b.querySelector('span').textContent = tr(route.label);
        b.addEventListener('click', async () => {
          const res = await nativeAudioRoute(route.deviceId.slice(7));
          if (res && res.applied === false) return toast('The phone refused that route');
          S.outputDeviceId = route.deviceId;
          rememberOutput(route.deviceId);
          renderNativeOutputSheet();
          toast('Audio: ' + tr(route.label));
          closeOutputSheet();
        });
        sheet.appendChild(b);
      }
    })();
  }

  function closeOutputSheet() {
    S.outputSheetOpen = false;
    $('outputWrap').hidden = true;
  }

  function startCallTimer() {
    clearInterval(S.callTimer);
    /* Android may only enter PiP while the activity knows a call is live; the flag is what
       onUserLeaveHint consults, and it is cleared in cleanupCall. */
    nativeCall('setCallActive', { active: true, video: !!(S.call && S.call.kind === 'video') }, null);
    /* A connected call needs a foreground service or Android freezes the microphone as soon
       as another app is in front. PiP is only the visible half of staying alive. */
    const callChat = S.call && S.call.call ? S.chats.get(S.call.call.chatId) : null;
    nativeCall('startCallService', {
      title: (callChat && (callChat.title || callChat.name)) || tr('Nest call'),
      video: !!(S.call && S.call.kind === 'video'),
    }, null);
    S.callTimer = setInterval(() => {
      if (!S.call || S.call.phase !== 'active') return;
      $('callStatus').textContent = fmtDur((Date.now() - S.call.startedAt) / 1000);
      updatePip();
      if (S.call.call.group) renderCall();
    }, 1000);
  }

  /* Active-speaker detection for the group grid. One analyser per remote stream; the loudest
     participant gets the green ring. Sampling at 5 Hz is plenty and costs almost nothing. */
  let speakerTimer = 0;
  let speakerCtx = null;

  function startSpeakerWatch() {
    stopSpeakerWatch();
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try { speakerCtx = new Ctx(); } catch (e) { return; }
    if (speakerCtx.state === 'suspended') speakerCtx.resume().catch(() => {});
    const analysers = new Map();
    const bins = new Uint8Array(128);
    speakerTimer = setInterval(() => {
      if (!S.call || !S.call.call.group) return;
      let best = 0;
      let bestLevel = 0.045;
      for (const [id, stream] of S.remoteStreams) {
        /* A screen share arrives as video only; there is nothing for an analyser to hear. */
        if (!stream.getAudioTracks().length) continue;
        let a = analysers.get(id);
        if (!a) {
          let src;
          try { src = speakerCtx.createMediaStreamSource(stream); } catch (e) { continue; }
          a = speakerCtx.createAnalyser();
          a.fftSize = 256;
          a.smoothingTimeConstant = 0.6;
          src.connect(a);
          analysers.set(id, a);
        }
        a.getByteFrequencyData(bins);
        let sum = 0;
        for (let i = 0; i < bins.length; i += 1) sum += bins[i];
        const level = sum / bins.length / 255;
        if (level > bestLevel) { bestLevel = level; best = id; }
      }
      if (S.call.activeSpeaker !== best) {
        S.call.activeSpeaker = best;
        renderCallTiles();
      }
    }, 200);
    S.speakerAnalysers = analysers;
  }

  function stopSpeakerWatch() {
    clearInterval(speakerTimer);
    speakerTimer = 0;
    S.speakerAnalysers = null;
    if (speakerCtx) {
      try { speakerCtx.close(); } catch (e) { /* ignore */ }
      speakerCtx = null;
    }
  }

  function startRingtone() {
    stopRingtone();
    S.ringTimer = setInterval(() => {
      tone(660, 0, 0.2, 0.16);
      tone(880, 0.24, 0.2, 0.15);
    }, 1800);
    tone(660, 0, 0.2, 0.16);
    tone(880, 0.24, 0.2, 0.15);
    if (navigator.vibrate) {
      try { navigator.vibrate([400, 250, 400, 250, 400]); } catch (e) { /* ignore */ }
    }
  }
  function stopRingtone() {
    clearInterval(S.ringTimer);
    S.ringTimer = null;
  }

  /* `endAll` is false when leaving a group call while it must continue for the others. */
  function endCall(send, endAll) {
    if (!S.call) return;
    if (send && S.socket) {
      if (S.call.call.group) {
        S.socket.emit(endAll ? 'call:end' : 'call:leave', { callId: S.call.call.id });
      } else {
        S.socket.emit('call:end', { callId: S.call.call.id });
      }
    }
    cleanupCall(false);
  }

  function cleanupCall() {
    releaseWakeLock();
    stopCallViz();
    stopSpeakerWatch();
    closeCallNote();
    clearInterval(S.callTimer);
    S.callTimer = null;
    stopRingtone();
    hidePip();
    closeCallPip();
    nativeCall('setCallActive', { active: false, video: false }, null);
    nativeCall('stopCallService', {}, null);
    closeOutputSheet();
    for (const id of Array.from(S.peers.keys())) closePeer(id);
    S.peers.clear();
    S.peerAudio.forEach((el) => {
      try { el.pause(); el.srcObject = null; el.remove(); } catch (e) { /* ignore */ }
    });
    S.peerAudio.clear();
    S.remoteStreams.clear();
    if (S.call && S.call.shareTrack) {
      try { S.call.shareTrack.stop(); } catch (e) { /* already ended */ }
    }
    if (S.localStream) {
      S.localStream.getTracks().forEach((t) => t.stop());
      S.localStream = null;
    }
    S.remoteStream = null;
    S.call = null;
    const audio = $('remoteAudio');
    if (audio) { audio.pause(); audio.srcObject = null; }
    const rv = $('remoteVideo');
    if (rv) { rv.pause(); rv.srcObject = null; }
    const lv = $('localVideo');
    if (lv) { lv.pause(); lv.srcObject = null; }
    const grid = $('callGrid');
    if (grid) { grid.innerHTML = ''; grid.hidden = true; }
    $('callControls').innerHTML = '';
    $('callIncoming').hidden = true;
    $('call').hidden = true;
    $('call').classList.remove('video', 'camera-off', 'sharing');
  }

  /* ------------------------------------------------------------------ */
  /* socket event handlers                                               */
  /* ------------------------------------------------------------------ */
  function onMessageNew(payload) {
    const chatId = payload.chatId;
    const message = payload.message;
    if (!message) return;
    const chat = S.chats.get(chatId);
    const arr = S.messages.get(chatId) || [];
    let idx = arr.findIndex((m) => String(m.id) === String(message.id) ||
      (message.clientId && m.clientId === message.clientId));
    const isNew = idx < 0;
    if (isNew) arr.push(message);
    else arr[idx] = message;
    arr.sort((a, b) => a.seq - b.seq);
    S.messages.set(chatId, arr);

    if (chat) {
      chat.lastMessage = message;
      chat.lastSeq = Math.max(chat.lastSeq || 0, message.seq);
      const hidden = document.visibilityState !== 'visible';
      /* Reading history when a message lands: bump the pill instead of yanking the view down. */
      if (chatId === S.activeId && isNew && !isNearBottom() && message.sender.id !== S.me.id) {
        setUnreadBelow(S.unreadBelow + 1);
      }
      if (chatId === S.activeId && !hidden) {
        chat.unread = 0;
        markRead();
      } else if (isNew && message.sender && message.sender.id !== S.me.id && message.type !== 'system') {
        chat.unread = (chat.unread || 0) + 1;
        if (!message.silent) sfx('msg');
        notifyMessage(chat, message);
      }
    }

    if (chatId === S.activeId) {
      if (isNew) appendMessage(message);
      else replaceNode(message);
      /* A message that arrives from someone else celebrates here. The sender's own echo is a
         replace of the optimistic bubble, so their effect plays on the ack below. */
      if (isNew && message.effect && message.sender.id !== S.me.id) playEffect(message.effect);
    }
    scheduleChatList();
    scheduleCacheSave();
  }

  function onMessageUpdated(payload) {
    const chatId = payload.chatId;
    const message = payload.message;
    const arr = S.messages.get(chatId) || [];
    const idx = arr.findIndex((m) => String(m.id) === String(message.id));
    if (idx >= 0) arr[idx] = message;
    const chat = S.chats.get(chatId);
    if (chat && chat.lastMessage && String(chat.lastMessage.id) === String(message.id)) {
      chat.lastMessage = message;
    }
    if (chatId === S.activeId) replaceNode(message);
    scheduleChatList();
    scheduleCacheSave();
  }

  function onMessageDeleted(payload) {
    const chatId = payload.chatId;
    const arr = S.messages.get(chatId) || [];
    const idx = arr.findIndex((m) => String(m.id) === String(payload.messageId));
    if (idx >= 0) arr.splice(idx, 1);
    const chat = S.chats.get(chatId);
    if (chat && chat.lastMessage && String(chat.lastMessage.id) === String(payload.messageId)) {
      chat.lastMessage = arr.length ? arr[arr.length - 1] : null;
    }
    if (chatId === S.activeId) removeNode(payload.messageId);
    scheduleChatList();
    scheduleCacheSave();
  }

  function onDelivered(payload) {
    const chat = S.chats.get(payload.chatId);
    if (!chat) return;
    const m = chat.members.find((x) => x.id === payload.userId);
    if (m) m.lastDeliveredSeq = Math.max(m.lastDeliveredSeq || 0, payload.seq);
    if (payload.chatId === S.activeId) updateTicks();
  }

  function onRead(payload) {
    const chat = S.chats.get(payload.chatId);
    if (!chat) return;
    const m = chat.members.find((x) => x.id === payload.userId);
    if (m) {
      m.lastReadSeq = Math.max(m.lastReadSeq || 0, payload.seq);
      m.lastDeliveredSeq = Math.max(m.lastDeliveredSeq || 0, payload.seq);
    }
    if (payload.userId === S.me.id) {
      chat.lastReadSeq = payload.seq;
      if (payload.chatId !== S.activeId) chat.unread = 0;
    }
    if (payload.chatId === S.activeId) updateTicks();
    scheduleChatList();
  }

  function onTyping(payload) {
    if (payload.chatId !== S.activeId) return;
    const el = $('typing');
    el.hidden = false;
    el.textContent = payload.user.displayName + ' is typing…';
    clearTimeout(S.typingTimer);
    S.typingTimer = setTimeout(() => { el.hidden = true; }, 4000);
  }

  function onPresence(payload) {
    for (const chat of S.chats.values()) {
      const m = chat.members.find((x) => x.id === payload.userId);
      if (m) {
        m.online = payload.online;
        m.lastSeen = payload.lastSeen;
      }
      if (chat.other && chat.other.id === payload.userId) {
        chat.other.online = payload.online;
        chat.other.lastSeen = payload.lastSeen;
      }
    }
    if (S.activeId) renderChatHeader();
    scheduleChatList();
  }

  function onChatNew(chat) {
    S.chats.set(chat.id, chat);
    renderChatList(true);
    if (chat.id !== S.activeId) toast('New chat: ' + chat.title);
  }

  function onUserUpdated(user) {
    if (!user) return;
    if (S.me && user.id === S.me.id) {
      S.me.displayName = user.displayName;
      S.me.color = user.color;
      S.me.avatarUrl = user.avatarUrl || null;
      /* Keep the pinned track in sync when it is changed from another device. */
      S.me.pinnedTrack = user.pinnedTrack || null;
      /* Status and card are set from this app's own editor, but also from a second device, so
         they are copied here too rather than only after a POST. */
      S.me.status = user.status || null;
      S.me.card = user.card || null;
      paintAvatar($('profileBtn'), S.me);
      if (!S.miniTrack && S.me.pinnedTrack) { /* do not autoplay; just keep the field fresh */ }
    }
    for (const chat of S.chats.values()) {
      const m = chat.members.find((x) => x.id === user.id);
      if (m) {
        m.displayName = user.displayName;
        m.color = user.color;
        m.avatarUrl = user.avatarUrl || null;
        m.status = user.status || null;
      }
      if (chat.other && chat.other.id === user.id) {
        chat.other.displayName = user.displayName;
        chat.other.color = user.color;
        chat.other.avatarUrl = user.avatarUrl || null;
        chat.other.status = user.status || null;
        if (chat.type === 'dm') chat.title = user.displayName;
        chat.color = user.color;
        if (chat.type === 'dm') chat.avatarUrl = user.avatarUrl || null;
      }
    }
    if (S.activeId) renderChatHeader();
    scheduleChatList();
  }

  /* Someone cleared the history for everyone. Drop the local copy immediately instead of
     waiting for a reload, so the phone in the pocket is not showing text the server deleted. */
  function onChatCleared(payload) {
    const chatId = Number(payload && payload.chatId);
    if (!chatId) return;
    S.messages.set(chatId, []);
    S.hasMore.set(chatId, false);
    const chat = S.chats.get(chatId);
    if (chat) chat.lastMessage = null;
    if (chatId === S.activeId) {
      S.lastDay = null;
      renderMessages();
    }
    scheduleChatList();
  }

  function onChatUpdated(chat) {
    S.chats.set(chat.id, chat);
    if (chat.id === S.activeId) S.archiveOpen = S.archiveOpen && !chat.archived;
    if (chat.id === S.activeId) {
      renderChatHeader();
      renderPinned();
    }
    scheduleChatList();
  }

  function onChatRemoved(payload) {
    S.chats.delete(payload.chatId);
    S.messages.delete(payload.chatId);
    S.hasMore.delete(payload.chatId);
    if (payload.chatId === S.activeId) closeChat();
    scheduleChatList();
  }

  function onPinsUpdated(payload) {
    if (payload.chatId !== S.activeId) return;
    S.pinned = payload.pins || [];
    renderPinned();
  }

  /* ------------------------------------------------------------------ */
  /* stories                                                             */
  /* ------------------------------------------------------------------ */
  /* Telegram's rail: a horizontal strip above the chat list. Your own tile is always first
     and doubles as the "add" button; everyone else appears only while they have a live story.
     The rail is fetched on login and on every `stories:updated`, and rebuilt from scratch
     because it is small (a dozen people at most). */
  async function loadStories() {
    if (!S.me) return;
    try {
      const data = await api('/api/stories');
      S.storyGroups = data.groups || [];
      renderStoryRail();
    } catch (err) {
      /* A failed rail fetch must never break the chat list; the next event retries. */
    }
  }

  function renderStoryRail() {
    const rail = $('storyRail');
    if (!rail) return;
    const mine = S.storyGroups.find((g) => g.user.id === S.me.id);
    rail.hidden = !S.me;
    rail.innerHTML = '';
    if (!S.me) return;

    /* Own tile: always visible, so publishing does not require finding a menu. */
    const own = document.createElement('button');
    own.type = 'button';
    own.className = 'story-item';
    own.title = tr(mine ? 'My story' : 'Add to my story');
    const ownRing = document.createElement('div');
    ownRing.className = 'story-ring ' + (mine ? (mine.hasUnviewed ? '' : 'seen') : 'mine');
    const ownAv = document.createElement('div');
    ownAv.className = 'avatar';
    paintAvatar(ownAv, S.me);
    ownRing.appendChild(ownAv);
    if (!mine) {
      const plus = document.createElement('span');
      plus.className = 'story-plus';
      plus.innerHTML = icon('plus');
      ownRing.appendChild(plus);
    }
    own.appendChild(ownRing);
    const ownLabel = document.createElement('div');
    ownLabel.className = 'story-label';
    /* The label sits in a user-content container so other people's names stay untouched, but
       this one is the app's own call to action. Telegram names the first cell "My story"
       whether or not anything has been posted; the plus badge is what says "add". */
    ownLabel.textContent = tr('My story');
    own.appendChild(ownLabel);
    own.addEventListener('click', () => {
      if (mine) openStoryViewer(mine.user.id);
      else openStoryComposer();
    });
    rail.appendChild(own);

    for (const g of S.storyGroups) {
      if (g.user.id === S.me.id || g.highlight) continue;
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'story-item';
      item.title = tr(g.user.displayName + ' — ' + g.stories.length + ' ' + (g.stories.length === 1 ? 'story' : 'stories'));
      const ring = document.createElement('div');
      ring.className = 'story-ring ' + (g.hasUnviewed ? '' : 'seen');
      const av = document.createElement('div');
      av.className = 'avatar';
      paintAvatar(av, g.user);
      ring.appendChild(av);
      item.appendChild(ring);
      const label = document.createElement('div');
      label.className = 'story-label';
      label.textContent = g.user.displayName;
      item.appendChild(label);
      item.addEventListener('click', () => openStoryViewer(g.user.id));
      rail.appendChild(item);
    }
  }

  /* Publish: pick a photo/video, then choose visibility and lifetime. The upload goes through
     the same chunked pipeline as any attachment, so a long story video does not hit a body
     limit. */
  function openStoryComposer() {
    const card = document.createElement('div');
    card.innerHTML = '<h2>New story</h2><p class="muted">A photo or a short video, visible for a day unless you choose otherwise.</p>';
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = 'image/*,video/*';
    card.appendChild(file);

    const ttlTitle = document.createElement('div');
    ttlTitle.className = 'muted';
    ttlTitle.style.margin = '14px 0 6px';
    ttlTitle.textContent = 'Visible for';
    card.appendChild(ttlTitle);
    let ttl = 24;
    const ttlRow = document.createElement('div');
    ttlRow.className = 'seg';
    for (const hours of [6, 12, 24, 48]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = hours + ' h';
      b.className = hours === 24 ? 'active' : '';
      b.addEventListener('click', () => {
        ttl = hours;
        ttlRow.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      });
      ttlRow.appendChild(b);
    }
    card.appendChild(ttlRow);

    const privTitle = document.createElement('div');
    privTitle.className = 'muted';
    privTitle.style.margin = '14px 0 6px';
    privTitle.textContent = 'Who can see it';
    card.appendChild(privTitle);
    let privacy = 'everyone';
    const privRow = document.createElement('div');
    privRow.className = 'seg';
    for (const [value, label] of [['everyone', 'Everyone'], ['contacts', 'Contacts'], ['close', 'Close friends'], ['except', 'Except…']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.className = value === 'everyone' ? 'active' : '';
      b.addEventListener('click', () => {
        privacy = value;
        privRow.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
        audienceBox.hidden = value !== 'close' && value !== 'except';
      });
      privRow.appendChild(b);
    }
    card.appendChild(privRow);

    /* The audience picker is a plain multi-select over the people you share a chat with; a
       full contact book does not exist here, and this is the same set that matters. */
    const audienceBox = document.createElement('div');
    audienceBox.hidden = true;
    const audienceTitle = document.createElement('div');
    audienceTitle.className = 'muted';
    audienceTitle.style.margin = '10px 0 6px';
    audienceTitle.textContent = 'People';
    audienceBox.appendChild(audienceTitle);
    const audienceList = document.createElement('div');
    audienceList.className = 'check-list';
    audienceBox.appendChild(audienceList);
    const chosen = new Set();
    (async () => {
      try {
        const data = await api('/api/users/directory');
        (data.users || []).filter((u) => u.id !== S.me.id).slice(0, 200).forEach((u) => {
          const row = document.createElement('label');
          row.className = 'check';
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.addEventListener('change', () => {
            if (cb.checked) chosen.add(u.id); else chosen.delete(u.id);
          });
          row.appendChild(cb);
          const who = document.createElement('span');
          who.setAttribute('data-no-i18n', '');
          who.textContent = ' ' + u.displayName;
          row.appendChild(who);
          audienceList.appendChild(row);
        });
      } catch (err) { /* an empty picker is not fatal */ }
    })();
    card.appendChild(audienceBox);


    /* A caption is stored as text rather than baked into the picture, so it is readable by
       screen readers and does not blur when the photo is scaled. */
    const caption = document.createElement('input');
    caption.placeholder = 'Add a caption…';
    caption.maxLength = 200;
    caption.style.marginTop = '10px';
    card.appendChild(caption);

    const editBtn = button('Edit photo', 'ghost small', async () => {
      const f = picked || (file.files && file.files[0]);
      if (!f) return toast('Pick a photo first');
      if (!/^image\//.test(f.type)) return toast('Only photos can be edited; videos go as they are');
      const edited = await openStoryEditor(f);
      /* The editor replaces the composer inside the single modal slot. Put the composer back
         with its chosen ttl/privacy/caption still in place, whether the edit was saved or not. */
      openModal(card);
      if (edited) {
        picked = edited;
        toast('Photo edited');
      }
    });
    editBtn.style.marginTop = '8px';
    card.appendChild(editBtn);

    /* A poll sticker on the story. The fields are always visible but two inputs only; an empty
       question means "no poll", so a story without one is the default rather than a mode. */
    const pollTitle = document.createElement('div');
    pollTitle.className = 'muted';
    pollTitle.style.margin = '14px 0 6px';
    pollTitle.textContent = 'Poll (optional)';
    card.appendChild(pollTitle);
    const pollQ = document.createElement('input');
    pollQ.placeholder = 'Ask a question';
    pollQ.maxLength = 120;
    card.appendChild(pollQ);
    const pollRow = document.createElement('div');
    pollRow.className = 'poll-edit-row';
    pollRow.style.marginTop = '6px';
    const pollA = document.createElement('input');
    pollA.placeholder = 'Yes';
    pollA.maxLength = 40;
    const pollB = document.createElement('input');
    pollB.placeholder = 'No';
    pollB.maxLength = 40;
    pollRow.appendChild(pollA);
    pollRow.appendChild(pollB);
    card.appendChild(pollRow);

    const actions = document.createElement('div');
    actions.className = 'actions';
    let picked = null;
    const publish = button('Publish', 'primary', async () => {
      const f = picked || (file.files && file.files[0]);
      if (!f) return toast('Pick a photo or video first');
      /* A poll needs all three fields; filling only one is a mistake worth naming rather
         than a poll silently left off the story. Validate before uploading, or a rejected
         poll leaves an orphaned media row behind. */
      const pollQuestion = pollQ.value.trim();
      const pollAValue = pollA.value.trim();
      const pollBValue = pollB.value.trim();
      const pollFilled = pollQuestion || pollAValue || pollBValue;
      if (pollFilled && !(pollQuestion && pollAValue && pollBValue)) {
        return toast('A story poll needs a question and two options');
      }
      publish.disabled = true;
      publish.textContent = 'Uploading…';
      try {
        /* `compressImage` returns { blob, width, height }, not a Blob. Passing the wrapper
           straight to uploadChunked left `blob.size` undefined, so the server rejected the
           upload with "Total size must be between 1 byte and 2 GB" before any bytes moved. */
        const compressible = /^image\/(png|jpeg|webp|avif)$/.test(f.type);
        const packed = compressible ? await compressImage(f) : null;
        const prepared = packed ? packed.blob : f;
        const kind = /^image\//.test(f.type) ? 'image' : 'video';
        const extra = packed ? { width: packed.width, height: packed.height } : {};
        const name = packed ? 'story.jpg' : (f.name || 'story');
        /* A story is not attached to a chat. Passing the open chat id here made a small
           photo go through the chat upload route, which is both unnecessary and wrong when
           the tab is open in the background. */
        const media = await uploadChunked(prepared, kind, name, extra, null);
        await api('/api/stories', {
          method: 'POST',
          body: JSON.stringify({
            mediaId: media.id,
            ttlHours: ttl,
            privacy,
            audience: privacy === 'close' || privacy === 'except' ? Array.from(chosen) : [],
            caption: caption.value.trim() || null,
            poll: pollFilled ? { question: pollQuestion, a: pollAValue, b: pollBValue } : null,
          }),
        });
        closeModal();
        toast('Story published');
        loadStories();
      } catch (err) {
        toast(err.message);
        publish.disabled = false;
        publish.textContent = 'Publish';
      }
    });
    file.addEventListener('change', () => {
      picked = file.files && file.files[0] || null;
    });
    actions.appendChild(publish);
    actions.appendChild(button('Cancel', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* The full-screen viewer. One story at a time; photos advance on a 5-second timer, videos
     when they end. Prev/next taps move within the author first, then to the next author in
     the rail, which is how a story feed is supposed to flow. */
  async function openStories(userId) {
    /* A link without an author (`nest://story`) means "the first unviewed story", which is
       what tapping the rail's first ring does. */
    if (!userId) {
      const first = S.storyGroups.find((g) => g.hasUnviewed) || S.storyGroups[0];
      if (!first) return toast('No stories right now');
      return openStoryViewer(first.user.id);
    }
    /* A deep link can point at somebody whose stories are not in the cached rail (old tab,
       freshly published). Fetch just that author before deciding there is nothing to show. */
    let group = S.storyGroups.find((g) => g.user.id === userId);
    if (!group) {
      try {
        const data = await api('/api/users/' + userId + '/stories');
        if (data.stories && data.stories.length) {
          group = {
            user: data.user,
            stories: data.stories,
            hasUnviewed: data.stories.some((s) => !s.mine),
            allViewed: data.stories.every((s) => s.mine),
          };
          S.storyGroups.push(group);
        }
      } catch (err) { /* fall through to the toast below */ }
    }
    if (!group || !group.stories.length) return toast('No stories right now');
    await openStoryViewer(userId);
  }

  async function openStoryViewer(userId) {
    const group = S.storyGroups.find((g) => g.user.id === userId);
    if (!group || !group.stories.length) return;
    /* Start where the new content is. Tapping a ring used to replay every already-seen
       story before reaching the one that made the ring look unviewed. */
    const firstUnviewed = group.stories.findIndex((s) => !s.mine);
    S.storyView = { userId, index: firstUnviewed >= 0 ? firstUnviewed : 0, group };
    S.storyPaused = false;
    S.storyPausedRemaining = 0;
    S.storyDeadline = 0;
    $('storyViewer').hidden = false;
    document.body.classList.add('story-open');
    /* paintStory marks the current story seen; doing it here as well sent two view POSTs
       for the same story on every open. */
    paintStory();
  }

  function closeStoryViewer() {
    clearTimeout(S.storyTimer);
    S.storyTimer = null;
    S.storyPaused = false;
    S.storyPausedRemaining = 0;
    S.storyDeadline = 0;
    const media = $('svMedia');
    media.innerHTML = '';
    /* The poll belongs to the story, so it is cleared with it; leaving it behind would show
       the previous story's question over the next one. */
    const pollHost = $('svPoll');
    if (pollHost) { pollHost.innerHTML = ''; pollHost.hidden = true; }
    $('storyViewer').hidden = true;
    document.body.classList.remove('story-open');
    S.storyView = null;
    /* A highlight is a temporary group added to S.storyGroups so the viewer can navigate it.
       Left behind, it rendered as an extra ring in the live rail after the viewer closed. */
    if (S.storyGroups.some((g) => g.highlight)) {
      S.storyGroups = S.storyGroups.filter((g) => !g.highlight);
      renderStoryRail();
    }
  }

  function markStorySeen(story) {
    if (!story || !S.me || story.userId === S.me.id) return;
    /* The server decides whether a view is recorded: it writes nothing when this viewer has
       stealth mode on, or when the story itself was published in stealth. The call is made
       either way because it is also what advances the author's count in the normal case. */
    story.mine = true;
    api('/api/stories/' + story.id + '/view', { method: 'POST', body: '{}' }).catch(() => {});
    const group = S.storyGroups.find((g) => g.user.id === story.userId);
    if (group) {
      /* The same story may also be open from a highlight; mark that copy too so the live
         rail does not keep showing it as unviewed until the next fetch. */
      const same = group.stories.find((s) => s.id === story.id);
      if (same) same.mine = true;
      group.hasUnviewed = group.stories.some((s) => !s.mine);
      renderStoryRail();
    }
  }

  /* The poll on a story. Votes are counted server-side, so the bar is the real split rather
     than a local guess, and tapping the same option again does not un-vote: the story asks a
     question, it is not a reaction that toggles. */
  function paintStoryPoll(story) {
    const host = $('svPoll');
    if (!host) return;
    host.innerHTML = '';
    host.hidden = !story.poll;
    if (!story.poll) return;
    const poll = story.poll;
    const q = document.createElement('div');
    q.className = 'sv-poll-q';
    q.textContent = poll.question;
    host.appendChild(q);
    const total = Math.max(1, poll.totalVotes);
    for (const opt of poll.options) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'sv-poll-opt' + (poll.myChoice === opt.id ? ' mine' : '');
      const fill = document.createElement('i');
      fill.style.width = poll.myChoice ? Math.round((opt.votes / total) * 100) + '%' : '0%';
      const label = document.createElement('span');
      label.textContent = opt.text;
      const count = document.createElement('b');
      count.textContent = poll.myChoice ? Math.round((opt.votes / total) * 100) + '%' : '';
      row.appendChild(fill);
      row.appendChild(label);
      row.appendChild(count);
      row.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          const res = await api('/api/stories/' + story.id + '/vote', {
            method: 'POST',
            body: JSON.stringify({ choice: opt.id }),
          });
          story.poll = res.poll;
          paintStoryPoll(story);
        } catch (err) { toast(err.message); }
      });
      host.appendChild(row);
    }
    const foot = document.createElement('div');
    foot.className = 'sv-poll-foot';
    foot.textContent = tr(poll.totalVotes + (poll.totalVotes === 1 ? ' vote' : ' votes'));
    host.appendChild(foot);
  }

  function paintStory() {
    const view = S.storyView;
    if (!view) return;
    const story = view.group.stories[view.index];
    if (!story) return closeStoryViewer();
    const total = view.group.stories.length;
    const bars = $('svBars');
    bars.innerHTML = '';
    for (let i = 0; i < total; i += 1) {
      const bar = document.createElement('i');
      if (i < view.index) bar.classList.add('done');
      if (i === view.index) {
        const fill = document.createElement('b');
        bar.appendChild(fill);
        /* A photo has a known lifetime. A video's duration is only known after metadata, so
           its bar waits for that instead of guessing 15 seconds and then restarting. */
        if (story.kind !== 'video') {
          requestAnimationFrame(() => {
            fill.style.transition = 'width 5000ms linear';
            fill.style.width = '100%';
          });
        }
      }
      bars.appendChild(bar);
    }

    paintAvatar($('svAvatar'), view.group.user);
    $('svName').textContent = view.group.user.displayName;
    $('svTime').textContent = tr(relativeAgo(story.createdAt)) + ' · ' + tr(story.ttlHours + ' h');

    S.storyPaused = false;
    S.storyPausedRemaining = 0;
    const media = $('svMedia');
    media.innerHTML = '';
    if (story.kind === 'video') {
      const v = document.createElement('video');
      v.src = '/media/' + story.mediaId;
      v.autoplay = true;
      v.playsInline = true;
      v.loop = false;
      /* A detached video can still deliver a late event; only the story on screen may react
         to it, or an old clip would advance the new one. */
      const stillCurrent = () => S.storyView === view && view.group.stories[view.index] === story;
      v.addEventListener('ended', () => { if (stillCurrent()) nextStory(); });
      /* A broken video must not trap the viewer on a frozen frame. */
      v.addEventListener('error', () => { if (stillCurrent()) nextStory(); });
      v.addEventListener('loadedmetadata', () => {
        if (!stillCurrent()) return;
        const bar = $('svBars').children[view.index];
        const fill = bar && bar.querySelector('b');
        const ms = Number.isFinite(v.duration) && v.duration > 0
          ? Math.max(1000, Math.round((v.duration - v.currentTime) * 1000))
          : 60000;
        if (S.storyPaused) return;
        if (fill) {
          fill.style.transition = 'width ' + ms + 'ms linear';
          fill.style.width = '100%';
        }
        /* `ended` advances the story; this timer is only a safety net for a stalled video.
           It uses the real duration, so a clip longer than a minute is not cut off. */
        clearTimeout(S.storyTimer);
        S.storyDeadline = Date.now() + ms;
        S.storyTimer = setTimeout(nextStory, ms + 1500);
      });
      media.appendChild(v);
      clearTimeout(S.storyTimer);
      /* Metadata has not arrived yet; give the download a generous window, then advance. */
      S.storyDeadline = Date.now() + 120000;
      S.storyTimer = setTimeout(nextStory, 120000);
    } else {
      const img = document.createElement('img');
      img.src = '/media/' + story.mediaId;
      img.alt = 'Story';
      media.appendChild(img);
      clearTimeout(S.storyTimer);
      S.storyDeadline = Date.now() + 5000;
      S.storyTimer = setTimeout(nextStory, 5000);
    }

    /* A story poll floats over the bottom of the picture, above the caption: it is the thing
       the viewer is meant to tap, so it must not be under a footer they scroll past. */
    paintStoryPoll(story);

    $('svCaption').textContent = story.caption || '';
    const footer = $('svFooter');
    footer.innerHTML = '';
    if (story.userId === S.me.id) {
      /* Owner view: reactions and a delete button, so a story can be removed without hunting
         through settings. */
      const views = document.createElement('span');
      views.className = 'muted';
      views.style.flex = '1';
      views.textContent = story.views + (story.views === 1 ? ' view' : ' views');
      footer.appendChild(views);
      /* Without this, somebody who already had a live story had no way to publish another
         one: their rail tile opens the viewer, and the viewer only offered Delete. */
      footer.appendChild(button('Add', 'ghost small', () => {
        closeStoryViewer();
        openStoryComposer();
      }));
      footer.appendChild(button('Delete', 'danger small', async () => {
        try {
          await api('/api/stories/' + story.id, { method: 'DELETE' });
          closeStoryViewer();
          loadStories();
        } catch (err) { toast(err.message); }
      }));
    } else {
      for (const emoji of ['❤️', '🔥', '😂', '😮', '👏']) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'sv-react' + (story.myReaction === emoji ? ' active' : '');
        b.textContent = emoji;
        b.addEventListener('click', async () => {
          /* Tapping the same reaction again removes it. The server stores the reaction on the
             view row, so "remove" has to be sent as a null emoji; the old code only cleared
             the local flag, and the reaction came back on the next fetch. */
          const next = story.myReaction === emoji ? null : emoji;
          try {
            await api('/api/stories/' + story.id + '/react', { method: 'POST', body: JSON.stringify({ emoji: next }) });
            story.myReaction = next;
            $('svFooter').querySelectorAll('.sv-react').forEach((x) => x.classList.toggle('active', x.textContent === story.myReaction));
          } catch (err) { toast(err.message); }
        });
        footer.appendChild(b);
      }
    }
    markStorySeen(story);
  }

  /* Holding a story pauses it: the timer is cleared, a video is actually paused and the
     progress bar freezes at its current percentage. Resuming continues from the real
     remaining time instead of restarting a fixed 5/15 seconds. */
  function pauseStory() {
    if (!S.storyView || S.storyPaused) return;
    S.storyPaused = true;
    S.storyPausedRemaining = Math.max(0, S.storyDeadline - Date.now());
    clearTimeout(S.storyTimer);
    S.storyTimer = null;
    const video = $('svMedia').querySelector('video');
    if (video && !video.paused) video.pause();
    const bar = $('svBars').children[S.storyView.index];
    const fill = bar && bar.querySelector('b');
    if (fill) {
      const parent = fill.parentElement.getBoundingClientRect().width;
      const width = fill.getBoundingClientRect().width;
      fill.style.transition = 'none';
      fill.style.width = (parent > 0 ? (width / parent) * 100 : 0) + '%';
    }
    $('svPause').hidden = false;
  }

  function resumeStory() {
    if (!S.storyView || !S.storyPaused) return;
    S.storyPaused = false;
    $('svPause').hidden = true;
    const story = S.storyView.group.stories[S.storyView.index];
    const video = $('svMedia').querySelector('video');
    let ms = S.storyPausedRemaining;
    if (video) {
      /* The media clock is the truth for a video: the element may have stopped a moment
         before the pointer handler ran. */
      ms = Number.isFinite(video.duration) && video.duration > 0
        ? Math.max(0, Math.round((video.duration - video.currentTime) * 1000))
        : ms;
      video.play().catch(() => {});
    }
    if (!Number.isFinite(ms) || ms <= 0) ms = story && story.kind === 'video' ? 15000 : 5000;
    const bar = $('svBars').children[S.storyView.index];
    const fill = bar && bar.querySelector('b');
    if (fill) {
      fill.style.transition = 'width ' + ms + 'ms linear';
      fill.style.width = '100%';
    }
    clearTimeout(S.storyTimer);
    S.storyDeadline = Date.now() + ms;
    S.storyTimer = setTimeout(nextStory, ms + (video ? 1500 : 0));
  }

  function nextStory() {
    const view = S.storyView;
    if (!view) return;
    clearTimeout(S.storyTimer);
    if (view.index + 1 < view.group.stories.length) {
      view.index += 1;
      paintStory();
      return;
    }
    /* A highlight is a closed collection, not a feed: finish it instead of flowing into
       somebody else's live stories. */
    if (view.group.highlight) return closeStoryViewer();
    /* End of this author: move to the next author in the rail that has something unseen,
       then wrap to the first. Closing is the fallback when there is nobody else. */
    const ordered = S.storyGroups.filter((g) => g.user.id !== S.me.id && !g.highlight);
    const pos = ordered.findIndex((g) => g.user.id === view.userId);
    const after = ordered.slice(pos + 1).concat(ordered.slice(0, Math.max(0, pos)));
    const target = after.find((g) => g.hasUnviewed) || after[0];
    if (target) {
      S.storyView = { userId: target.user.id, index: 0, group: target };
      paintStory();
    } else {
      closeStoryViewer();
    }
  }

  function prevStory() {
    const view = S.storyView;
    if (!view) return;
    clearTimeout(S.storyTimer);
    if (view.index > 0) {
      view.index -= 1;
      paintStory();
      return;
    }
    if (view.group.highlight) return closeStoryViewer();
    const ordered = S.storyGroups.filter((g) => g.user.id !== S.me.id && !g.highlight);
    const pos = ordered.findIndex((g) => g.user.id === view.userId);
    const before = ordered[pos - 1];
    if (before) {
      S.storyView = { userId: before.user.id, index: before.stories.length - 1, group: before };
      paintStory();
    } else {
      paintStory();
    }
  }

  /* ------------------------------------------------------------------ */
  /* story editor                                                        */
  /* ------------------------------------------------------------------ */
  /* A small canvas editor: draw with a finger, add a text caption, drop an emoji sticker.
     Everything happens on a canvas and is exported as one JPEG, so the story is a single
     uploaded file with no server-side compositing. */
  /* The pill Telegram puts on a story when you tag a place. Measured with the same context
     that draws it, so the rounded box always fits the text at any canvas size. */
  function drawPlaceSticker(ctx, canvas, place) {
    const pad = Math.round(canvas.width / 40) + 10;
    const size = Math.round(canvas.width / 18);
    ctx.font = '600 ' + size + 'px system-ui, sans-serif';
    const text = '📍 ' + place;
    const width = Math.min(canvas.width * 0.88, ctx.measureText(text).width + pad * 2);
    const height = size + pad * 1.4;
    const x = (canvas.width - width) / 2;
    const y = canvas.height * 0.72;
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,.55)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, width, height, height / 2);
    else ctx.rect(x, y, width, height);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + pad, y + height / 2, width - pad * 2);
    ctx.restore();
  }

  function openStoryEditor(file) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const scale = Math.min(1, 1080 / Math.max(img.naturalWidth, img.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const card = document.createElement('div');
        card.className = 'story-editor';
        card.innerHTML = '<h2>Edit story</h2>';
        card.appendChild(canvas);

        let mode = 'draw';
        let colour = '#ffd166';
        const tools = document.createElement('div');
        tools.className = 'seg';
        for (const [id, label] of [['draw', 'Draw'], ['text', 'Text'], ['sticker', 'Sticker'], ['place', 'Place'], ['erase', 'Undo']]) {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = label;
          if (id === 'draw') b.classList.add('active');
          b.addEventListener('click', () => {
            mode = id;
            tools.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
            if (id === 'erase') undo();
            if (id === 'text') {
              const text = window.prompt(tr('Text to add'));
              if (text) {
                ctx.font = 'bold ' + Math.round(canvas.width / 14) + 'px system-ui, sans-serif';
                ctx.fillStyle = colour;
                ctx.textAlign = 'center';
                ctx.fillText(text.slice(0, 80), canvas.width / 2, canvas.height * 0.82);
                mode = 'draw';
              }
            }
            if (id === 'sticker') {
              const emoji = window.prompt(tr('Emoji sticker'), '❤️');
              if (emoji) {
                ctx.font = Math.round(canvas.width / 6) + 'px system-ui, sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText(emoji.slice(0, 4), canvas.width * 0.7, canvas.height * 0.3);
                mode = 'draw';
              }
            }
            /* A place sticker is drawn into the picture like the other stickers, but as a pill
               rather than loose text: a bare place name over a photo reads as a caption. */
            if (id === 'place') {
              const place = window.prompt(tr('Place name'), '');
              if (place) drawPlaceSticker(ctx, canvas, place.slice(0, 40));
              mode = 'draw';
            }
          });
          tools.appendChild(b);
        }
        card.appendChild(tools);

        const colours = document.createElement('div');
        colours.className = 'swatches';
        for (const c of ['#ffd166', '#ff5c8a', '#6ab7ff', '#6ee7a8', '#ffffff']) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'swatch';
          b.style.background = c;
          b.addEventListener('click', () => { colour = c; });
          colours.appendChild(b);
        }
        card.appendChild(colours);

        const snapshots = [];
        let drawing = false;
        let last = null;
        const point = (e) => {
          const rect = canvas.getBoundingClientRect();
          return {
            x: ((e.clientX - rect.left) / rect.width) * canvas.width,
            y: ((e.clientY - rect.top) / rect.height) * canvas.height,
          };
        };
        canvas.addEventListener('pointerdown', (e) => {
          if (mode !== 'draw') return;
          snapshots.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
          if (snapshots.length > 16) snapshots.shift();
          drawing = true;
          last = point(e);
          canvas.setPointerCapture(e.pointerId);
        });
        canvas.addEventListener('pointermove', (e) => {
          if (!drawing) return;
          const p = point(e);
          ctx.strokeStyle = colour;
          ctx.lineWidth = Math.max(3, canvas.width / 120);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(last.x, last.y);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
          last = p;
        });
        canvas.addEventListener('pointerup', () => { drawing = false; });
        const undo = () => {
          const shot = snapshots.pop();
          if (shot) ctx.putImageData(shot, 0, 0);
        };

        const finish = (result) => { closeModal(); resolve(result); };
        const actions = document.createElement('div');
        actions.className = 'actions';
        actions.appendChild(button('Use photo', 'primary', () => {
          canvas.toBlob((blob) => {
            if (!blob) return finish(null);
            finish(new File([blob], (file.name || 'story').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' }));
          }, 'image/jpeg', 0.9);
        }));
        actions.appendChild(button('Cancel', '', () => finish(null)));
        card.appendChild(actions);
        openModal(card, true);
        /* Backdrop and Escape must settle the promise and return to the composer. */
        modalCancel = () => finish(null);
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
      img.src = url;
    });
  }

  /* ------------------------------------------------------------------ */
  /* story highlights                                                    */
  /* ------------------------------------------------------------------ */
  /* Open a saved highlight in the same full-screen viewer as a live story. The group gets a
     string key so it cannot collide with a numeric user id, and opening the same highlight
     twice replaces its group instead of piling up duplicates. */
  async function openHighlightViewer(highlightId, title, coverUrl) {
    const res = await api('/api/highlights/' + highlightId);
    if (!res.highlight.stories.length) return toast('That highlight is empty');
    const key = 'hl:' + highlightId;
    S.storyGroups = S.storyGroups.filter((g) => g.user.id !== key);
    S.storyGroups.push({
      user: { id: key, displayName: title || res.highlight.title || tr('Highlight'), avatarUrl: coverUrl || null },
      stories: res.highlight.stories,
      hasUnviewed: false,
      allViewed: true,
      highlight: true,
    });
    openStoryViewer(key);
  }

  async function openHighlightManager(userId) {
    let data;
    try { data = await api('/api/users/' + userId + '/stories'); }
    catch (err) { return toast(err.message); }
    const mine = S.me && userId === S.me.id;
    const card = document.createElement('div');
    card.innerHTML = '<h2>Highlights</h2><p class="muted">Highlights keep stories after they expire.</p>';
    const row = document.createElement('div');
    row.className = 'story-rail';
    row.style.borderBottom = '0';
    for (const h of data.highlights || []) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'story-item';
      const ring = document.createElement('div');
      ring.className = 'story-ring';
      const av = document.createElement('div');
      av.className = 'avatar';
      paintAvatar(av, { displayName: h.title, avatarUrl: h.coverUrl });
      ring.appendChild(av);
      item.appendChild(ring);
      const label = document.createElement('div');
      label.className = 'story-label';
      label.textContent = h.title;
      item.appendChild(label);
      item.addEventListener('click', async () => {
        closeModal();
        try { await openHighlightViewer(h.id, h.title, h.coverUrl); }
        catch (err) { toast(err.message); }
      });
      row.appendChild(item);
    }
    card.appendChild(row);

    if (mine && data.stories && data.stories.length) {
      const pick = document.createElement('div');
      pick.className = 'check-list';
      const chosen = new Set();
      for (const s of data.stories) {
        const label = document.createElement('label');
        label.className = 'check';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.addEventListener('change', () => {
          if (cb.checked) chosen.add(s.id); else chosen.delete(s.id);
        });
        label.appendChild(cb);
        label.appendChild(document.createTextNode(' Story from ' + new Date(s.createdAt).toLocaleString(uiLocale())));
        pick.appendChild(label);
      }
      card.appendChild(pick);
      const head = document.createElement('div');
      head.className = 'muted';
      head.style.margin = '12px 0 6px';
      head.textContent = 'New highlight from chosen stories';
      card.appendChild(head);
      const name = document.createElement('input');
      name.placeholder = 'Highlight name';
      name.maxLength = 32;
      card.appendChild(name);
      const mk = button('Create highlight', 'primary', async () => {
        if (!name.value.trim()) return toast('Name the highlight');
        if (!chosen.size) return toast('Pick at least one story');
        try {
          await api('/api/highlights', {
            method: 'POST',
            body: JSON.stringify({ title: name.value.trim(), storyIds: Array.from(chosen) }),
          });
          closeModal();
          toast('Highlight created');
          openHighlightManager(userId);
        } catch (err) { toast(err.message); }
      });
      mk.style.marginTop = '8px';
      card.appendChild(mk);
    }

    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* forum topics                                                        */
  /* ------------------------------------------------------------------ */
  async function loadTopics(chatId) {
    if (!chatId) return [];
    try {
      const data = await api('/api/chats/' + chatId + '/topics');
      S.topics = data.topics || [];
      return S.topics;
    } catch (err) {
      S.topics = [];
      return [];
    }
  }

  function openTopics() {
    const chat = S.chats.get(S.activeId);
    if (!chat || !chat.topicsEnabled) return;
    const card = document.createElement('div');
    card.innerHTML = '<h2>Topics</h2>';
    const list = document.createElement('div');
    list.className = 'topic-list';
    const paint = (topics) => {
      list.innerHTML = '';
      const general = document.createElement('button');
      general.type = 'button';
      general.className = 'topic-row';
      general.innerHTML = '<span class="topic-icon">💬</span><span class="topic-title">' + esc(tr('General')) + '</span>';
      general.addEventListener('click', () => {
        S.activeTopic = null;
        closeModal();
        renderMessages();
        toast('Showing General');
      });
      list.appendChild(general);
      for (const t of topics) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'topic-row';
        const ic = document.createElement('span');
        ic.className = 'topic-icon';
        ic.textContent = t.icon || '🏷️';
        const title = document.createElement('span');
        title.className = 'topic-title';
        title.setAttribute('data-no-i18n', '');
        title.textContent = t.title;
        const count = document.createElement('span');
        count.className = 'topic-count';
        count.textContent = String(t.messageCount);
        row.appendChild(ic);
        row.appendChild(title);
        row.appendChild(count);
        row.addEventListener('click', () => {
          S.activeTopic = t.id;
          closeModal();
          reloadActive();
        });
        list.appendChild(row);
      }
    };
    paint(S.topics);
    card.appendChild(list);
    const actions = document.createElement('div');
    actions.className = 'actions';
    if (chat.role === 'owner' || chat.role === 'admin') {
      actions.appendChild(button('New topic', 'primary', async () => {
        const title = await promptDialog('New topic', 'Topic name');
        if (!title) return;
        try {
          await api('/api/chats/' + S.activeId + '/topics', {
            method: 'POST',
            body: JSON.stringify({ title }),
          });
          const topics = await loadTopics(S.activeId);
          paint(topics);
        } catch (err) { toast(err.message); }
      }));
    }
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* secret chats and self-destruct                                      */
  /* ------------------------------------------------------------------ */
  const TTL_CHOICES = [
    ['Off', 0], ['1 s', 1], ['5 s', 5], ['10 s', 10], ['30 s', 30],
    ['1 min', 60], ['5 min', 300], ['1 h', 3600], ['1 day', 86400], ['1 week', 604800],
  ];

  function openTtlPicker(chat) {
    const grid = $('ttlGrid');
    grid.innerHTML = '';
    for (const [label, seconds] of TTL_CHOICES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      if ((chat.ttlSeconds || 0) === seconds) b.classList.add('active');
      b.addEventListener('click', async () => {
        try {
          const data = await api('/api/chats/' + chat.id + '/ttl', {
            method: 'POST',
            body: JSON.stringify({ ttlSeconds: seconds || null }),
          });
          S.chats.set(chat.id, data.chat);
          $('ttlSheet').hidden = true;
          renderChatHeader();
          renderChatList(true);
          toast(seconds ? 'Messages will self-destruct after ' + label : 'Self-destruct off');
        } catch (err) { toast(err.message); }
      });
      grid.appendChild(b);
    }
    $('ttlSheet').hidden = false;
  }

  /* ------------------------------------------------------------------ */
  /* supergroup admin tools                                              */
  /* ------------------------------------------------------------------ */
  function openAdminTools(chat) {
    const card = document.createElement('div');
    card.innerHTML = '<h2>Group settings</h2>';
    const role = chat.role;
    if (role !== 'owner' && role !== 'admin') {
      card.appendChild(document.createTextNode('Only admins can change these settings.'));
      card.appendChild(button('Close', '', closeModal));
      openModal(card);
      return;
    }

    /* Admin titles. A family group benefits from "Mom" beside the name more than from a badge. */
    const titleHead = document.createElement('div');
    titleHead.className = 'muted';
    titleHead.style.margin = '6px 0';
    titleHead.textContent = 'Admin titles';
    card.appendChild(titleHead);
    for (const m of chat.members || []) {
      if (m.role === 'member' && role !== 'owner') continue;
      const row = document.createElement('div');
      row.className = 'privacy-row';
      const name = document.createElement('span');
      name.className = 'privacy-label';
      const nameText = document.createElement('span');
      nameText.setAttribute('data-no-i18n', '');
      nameText.textContent = m.displayName;
      name.appendChild(nameText);
      if (m.role === 'owner') name.appendChild(document.createTextNode(' ' + tr('(owner)')));
      else if (m.role === 'admin') name.appendChild(document.createTextNode(' ' + tr('(admin)')));
      row.appendChild(name);
      const input = document.createElement('input');
      input.placeholder = 'Title';
      input.maxLength = 16;
      input.value = m.customTitle || '';
      input.style.maxWidth = '110px';
      input.addEventListener('change', async () => {
        try {
          await api('/api/chats/' + chat.id + '/members/' + m.id, {
            method: 'PATCH',
            body: JSON.stringify({ customTitle: input.value || null }),
          });
          toast('Title saved');
        } catch (err) { toast(err.message); }
      });
      row.appendChild(input);
      card.appendChild(row);
    }

    /* Restrictions. One switch per attachment class; sending text is never restricted. */
    const restrictHead = document.createElement('div');
    restrictHead.className = 'muted';
    restrictHead.style.margin = '14px 0 6px';
    restrictHead.textContent = 'Restrict a member';
    card.appendChild(restrictHead);
    const who = document.createElement('select');
    for (const m of chat.members || []) {
      if (m.id === S.me.id) continue;
      const opt = document.createElement('option');
      opt.value = String(m.id);
      opt.setAttribute('data-no-i18n', '');
      opt.textContent = m.displayName;
      who.appendChild(opt);
    }
    card.appendChild(who);
    const restrictRow = document.createElement('div');
    restrictRow.className = 'restrict-row';
    const flags = ['media', 'stickers', 'gifs', 'links', 'polls', 'voice', 'files'];
    const boxes = {};
    for (const flag of flags) {
      const label = document.createElement('label');
      label.className = 'check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.addEventListener('change', async () => {
        const target = (chat.members || []).find((m) => String(m.id) === who.value);
        if (!target) return;
        const next = Object.assign({}, target.restrictions || {});
        next[flag] = cb.checked;
        try {
          await api('/api/chats/' + chat.id + '/members/' + target.id, {
            method: 'PATCH',
            body: JSON.stringify({ restrictions: next }),
          });
          target.restrictions = next;
          toast('Restrictions updated');
        } catch (err) { toast(err.message); }
      });
      label.appendChild(cb);
      label.appendChild(document.createTextNode(' ' + flag));
      boxes[flag] = cb;
      restrictRow.appendChild(label);
    }
    const syncBoxes = () => {
      const target = (chat.members || []).find((m) => String(m.id) === who.value);
      for (const flag of flags) boxes[flag].checked = !!(target && target.restrictions && target.restrictions[flag]);
    };
    who.addEventListener('change', syncBoxes);
    syncBoxes();
    card.appendChild(restrictRow);

    /* Slow mode ladder. */
    const slowHead = document.createElement('div');
    slowHead.className = 'muted';
    slowHead.style.margin = '14px 0 6px';
    slowHead.textContent = 'Slow mode';
    card.appendChild(slowHead);
    const slowRow = document.createElement('div');
    slowRow.className = 'seg';
    for (const [label, seconds] of [['Off', 0], ['10 s', 10], ['30 s', 30], ['1 min', 60], ['5 min', 300], ['15 min', 900], ['1 h', 3600]]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      if ((chat.slowMode || 0) === seconds) b.classList.add('active');
      b.addEventListener('click', async () => {
        try {
          await api('/api/chats/' + chat.id + '/slow-mode', {
            method: 'POST',
            body: JSON.stringify({ seconds }),
          });
          chat.slowMode = seconds;
          slowRow.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
          toast(seconds ? 'Slow mode on' : 'Slow mode off');
        } catch (err) { toast(err.message); }
      });
      slowRow.appendChild(b);
    }
    card.appendChild(slowRow);

    /* Topics and invite links live behind their own screens, but the toggles belong here. */
    if (chat.type === 'group') {
      const topicRow = document.createElement('label');
      topicRow.className = 'check';
      const topicCb = document.createElement('input');
      topicCb.type = 'checkbox';
      topicCb.checked = !!chat.topicsEnabled;
      topicCb.addEventListener('change', async () => {
        try {
          const data = await api('/api/chats/' + chat.id + '/topics-enabled', {
            method: 'POST',
            body: JSON.stringify({ enabled: topicCb.checked }),
          });
          S.chats.set(chat.id, data.chat);
          toast(topicCb.checked ? 'Topics on' : 'Topics off');
          renderChatHeader();
        } catch (err) { toast(err.message); }
      });
      topicRow.appendChild(topicCb);
      topicRow.appendChild(document.createTextNode(' Topics (separate threads)'));
      topicRow.style.marginTop = '12px';
      card.appendChild(topicRow);
    }

    /* A channel's comments live in a group, so the link is a channel-only control. The list
       is every group the owner can admin, which is exactly the set the server would accept. */
    if (chat.type === 'channel') {
      const linkHead = document.createElement('div');
      linkHead.className = 'muted';
      linkHead.style.margin = '14px 0 6px';
      linkHead.textContent = 'Discussion group';
      card.appendChild(linkHead);
      const pick = document.createElement('select');
      const none = document.createElement('option');
      none.value = '';
      none.textContent = 'No discussion group';
      pick.appendChild(none);
      for (const c of S.chats.values()) {
        if (c.type !== 'group' || c.id === chat.id) continue;
        if (c.role !== 'owner' && c.role !== 'admin') continue;
        const opt = document.createElement('option');
        opt.value = String(c.id);
        if (c.title) {
          opt.setAttribute('data-no-i18n', '');
          opt.textContent = c.title;
        } else {
          opt.textContent = tr('Group');
        }
        if (String(chat.linkedChatId || '') === String(c.id)) opt.selected = true;
        pick.appendChild(opt);
      }
      if (!chat.linkedChatId) none.selected = true;
      pick.addEventListener('change', async () => {
        try {
          const data = await api('/api/chats/' + chat.id + '/linked', {
            method: 'POST',
            body: JSON.stringify({ linkedChatId: pick.value ? Number(pick.value) : null }),
          });
          chat.linkedChatId = data.linkedChatId || null;
          if (S.chats.has(chat.id)) S.chats.set(chat.id, Object.assign({}, S.chats.get(chat.id), {
            linkedChatId: data.linkedChatId || null,
          }));
          toast(data.linkedChatId ? 'Comments go to the group' : 'Discussion unlinked');
        } catch (err) { toast(err.message); }
      });
      if (pick.options.length === 1) {
        const hint = document.createElement('div');
        hint.className = 'muted';
        hint.style.fontSize = '12px';
        hint.textContent = 'Create a group first; only groups you admin can hold comments.';
        card.appendChild(hint);
      }
      card.appendChild(pick);
    }

    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Invite links', '', () => openInviteManager(chat)));
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* invite links                                                        */
  /* ------------------------------------------------------------------ */
  async function openInviteManager(chat) {
    const card = document.createElement('div');
    card.innerHTML = '<h2>Invite links</h2><p class="muted">A link lets someone join without being added by name. Expiry and a use cap are optional.</p>';
    const list = document.createElement('div');
    card.appendChild(list);
    const requests = document.createElement('div');
    card.appendChild(requests);

    const refresh = async () => {
      let data;
      try { data = await api('/api/chats/' + chat.id + '/invites'); }
      catch (err) { return toast(err.message); }
      list.innerHTML = '';
      if (!data.invites.length) {
        const empty = document.createElement('p');
        empty.className = 'muted';
        empty.textContent = 'No links yet.';
        list.appendChild(empty);
      }
      for (const inv of data.invites) {
        const row = document.createElement('div');
        row.className = 'privacy-row';
        const label = document.createElement('span');
        label.className = 'privacy-label';
        const inviteUrl = serverOrigin() + '/join/' + inv.code;
        label.textContent = inviteUrl.replace(/^https?:\/\//, '');
        label.title = inv.requiresApproval ? 'Requires approval' : '';
        row.appendChild(label);
        row.appendChild(button('Copy', 'ghost small', () => {
          navigator.clipboard.writeText(inviteUrl)
            .then(() => toast('Copied'))
            .catch(() => toast(inviteUrl));
        }));
        row.appendChild(button('Revoke', 'danger small', async () => {
          try {
            await api('/api/chats/' + chat.id + '/invites/' + inv.code, { method: 'DELETE' });
            refresh();
          } catch (err) { toast(err.message); }
        }));
        list.appendChild(row);
      }
      requests.innerHTML = '';
      if (data.requests && data.requests.length) {
        const head = document.createElement('div');
        head.className = 'muted';
        head.style.margin = '14px 0 6px';
        head.textContent = 'Waiting for approval';
        requests.appendChild(head);
        for (const req of data.requests) {
          const row = document.createElement('div');
          row.className = 'privacy-row';
          const label = document.createElement('span');
          label.className = 'privacy-label';
          label.setAttribute('data-no-i18n', '');
          label.textContent = req.display_name;
          row.appendChild(label);
          row.appendChild(button('Approve', 'small', async () => {
            try {
              await api('/api/chats/' + chat.id + '/join-requests/' + req.user_id, {
                method: 'POST', body: JSON.stringify({ approve: true }),
              });
              refresh();
            } catch (err) { toast(err.message); }
          }));
          row.appendChild(button('Decline', 'ghost small', async () => {
            try {
              await api('/api/chats/' + chat.id + '/join-requests/' + req.user_id, {
                method: 'POST', body: JSON.stringify({ approve: false }),
              });
              refresh();
            } catch (err) { toast(err.message); }
          }));
          requests.appendChild(row);
        }
      }
    };

    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('New link', 'primary', async () => {
      try {
        await api('/api/chats/' + chat.id + '/invites', {
          method: 'POST',
          body: JSON.stringify({ expiresInHours: 24 * 7, requiresApproval: false }),
        });
        refresh();
      } catch (err) { toast(err.message); }
    }));
    actions.appendChild(button('Link needing approval', '', async () => {
      try {
        await api('/api/chats/' + chat.id + '/invites', {
          method: 'POST',
          body: JSON.stringify({ requiresApproval: true }),
        });
        refresh();
      } catch (err) { toast(err.message); }
    }));
    actions.appendChild(button('Back', '', () => openAdminTools(S.chats.get(chat.id) || chat)));
    card.appendChild(actions);
    openModal(card);
    refresh();
  }

  /* Invite preview from a deep link. Joining is explicit: a preview that joins on open is
     how someone ends up in a group they only meant to look at. */
  async function openInviteLink(code) {
    let data;
    try { data = await api('/api/invites/' + encodeURIComponent(code)); }
    catch (err) { return toast(err.message); }
    const card = document.createElement('div');
    card.innerHTML = '<h2>Join chat</h2>';
    const head = document.createElement('div');
    head.className = 'profile-head';
    const av = document.createElement('div');
    av.className = 'avatar xl';
    paintAvatar(av, data.chat);
    head.appendChild(av);
    const meta = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'profile-name';
    name.textContent = data.chat.title;
    meta.appendChild(name);
    head.appendChild(meta);
    card.appendChild(head);
    const note = document.createElement('p');
    note.className = 'muted';
    note.textContent = data.invite.requiresApproval
      ? 'An admin must approve your request.'
      : 'You will join this chat.';
    card.appendChild(note);
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button(data.member ? 'Open' : 'Join', 'primary', async () => {
      try {
        if (!data.member) {
          const res = await api('/api/invites/' + encodeURIComponent(code) + '/join', { method: 'POST', body: '{}' });
          if (res.pending) {
            closeModal();
            return toast('Request sent');
          }
        }
        closeModal();
        await loadChats();
        openChat(data.chat.id);
      } catch (err) { toast(err.message); }
    }));
    actions.appendChild(button('Cancel', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* privacy matrix                                                      */
  /* ------------------------------------------------------------------ */
  const PRIVACY_LABELS = {
    phone: 'Phone number',
    lastSeen: 'Last seen & online',
    photos: 'Profile photos',
    calls: 'Voice & video calls',
    forwards: 'Forwarded messages',
    birthday: 'Birthday',
    stories: 'Stories',
  };

  async function openPrivacy() {
    let data;
    try { data = await api('/api/me/privacy'); }
    catch (err) { return toast(err.message); }
    const card = document.createElement('div');
    card.innerHTML = '<h2>Privacy</h2><p class="muted">“Contacts” means people who share a chat with you.</p>';
    const privacy = data.privacy;
    for (const key of data.keys) {
      const row = document.createElement('div');
      row.className = 'privacy-row';
      const label = document.createElement('span');
      label.className = 'privacy-label';
      label.textContent = PRIVACY_LABELS[key] || key;
      row.appendChild(label);
      const select = document.createElement('select');
      for (const [value, text] of [['everybody', 'Everybody'], ['contacts', 'Contacts'], ['nobody', 'Nobody']]) {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = text;
        if ((privacy[key] || 'everybody') === value) opt.selected = true;
        select.appendChild(opt);
      }
      select.addEventListener('change', async () => {
        privacy[key] = select.value;
        try {
          await api('/api/me', { method: 'PATCH', body: JSON.stringify({ privacy }) });
          toast('Saved');
        } catch (err) { toast(err.message); }
      });
      row.appendChild(select);
      card.appendChild(row);
    }
    /* Stealth mode is a viewer preference, so it lives with privacy rather than in the story
       composer: it applies to every story the person watches, not to one they publish. */
    const stealthHead = document.createElement('div');
    stealthHead.className = 'muted';
    stealthHead.style.margin = '16px 0 6px';
    stealthHead.textContent = 'Stories';
    card.appendChild(stealthHead);
    const stealthRow = document.createElement('label');
    stealthRow.className = 'check';
    const stealthBox = document.createElement('input');
    stealthBox.type = 'checkbox';
    stealthBox.checked = !!(S.me && S.me.storyStealth);
    stealthBox.addEventListener('change', async () => {
      try {
        const res = await api('/api/me', {
          method: 'PATCH',
          body: JSON.stringify({ storyStealth: stealthBox.checked }),
        });
        if (res.user) S.me = res.user;
        toast(stealthBox.checked ? 'Watching anonymously' : 'Views are visible again');
      } catch (err) { toast(err.message); }
    });
    stealthRow.appendChild(stealthBox);
    stealthRow.appendChild(document.createTextNode(' Stealth mode: watch stories anonymously'));
    card.appendChild(stealthRow);

    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* two-step verification and passcode                                  */
  /* ------------------------------------------------------------------ */
  function openSecurity() {
    const card = document.createElement('div');
    card.innerHTML = '<h2>Security</h2>';

    const t2 = document.createElement('div');
    t2.className = 'muted';
    t2.style.margin = '4px 0 6px';
    t2.textContent = S.me.twofa
      ? 'Two-step verification is on. A cloud password is required after your main password.'
      : 'Two-step verification adds a cloud password after your main password.';
    card.appendChild(t2);

    if (!S.me.twofa) {
      const pw = document.createElement('input');
      pw.type = 'password';
      pw.placeholder = 'Cloud password';
      pw.autocomplete = 'new-password';
      const main = document.createElement('input');
      main.type = 'password';
      main.placeholder = 'Your current account password';
      main.autocomplete = 'current-password';
      main.style.marginTop = '8px';
      card.appendChild(pw);
      card.appendChild(main);
      const enable = button('Turn on 2FA', 'primary', async () => {
        try {
          const res = await api('/api/me/2fa', {
            method: 'POST',
            body: JSON.stringify({ currentPassword: main.value, password: pw.value }),
          });
          S.me = res.user;
          closeModal();
          toast('Two-step verification on');
        } catch (err) { toast(err.message); }
      });
      enable.style.marginTop = '8px';
      card.appendChild(enable);
    } else {
      const pw = document.createElement('input');
      pw.type = 'password';
      pw.placeholder = 'Cloud password';
      const remove = button('Turn off 2FA', 'danger', async () => {
        try {
          const res = await api('/api/me/2fa', {
            method: 'POST',
            body: JSON.stringify({ twofaPassword: pw.value, password: null }),
          });
          S.me = res.user;
          closeModal();
          toast('Two-step verification off');
        } catch (err) { toast(err.message); }
      });
      card.appendChild(pw);
      remove.style.marginTop = '8px';
      card.appendChild(remove);
    }

    /* Passcode lock: a short numeric code, separate from 2FA and not a login credential. */
    const pcHead = document.createElement('div');
    pcHead.className = 'muted';
    pcHead.style.margin = '18px 0 6px';
    pcHead.textContent = S.me.passcode ? 'Passcode lock is on.' : 'Passcode lock protects the app when it opens.';
    card.appendChild(pcHead);
    const code = document.createElement('input');
    code.type = 'password';
    code.inputMode = 'numeric';
    code.placeholder = '4–8 digits';
    code.maxLength = 8;
    card.appendChild(code);
    const pcBtn = button(S.me.passcode ? 'Change / remove passcode' : 'Set passcode', '', async () => {
      try {
        const body = S.me.passcode
          ? { currentPassword: code.value, passcode: null }
          : { accountPassword: await askAccountPassword(), passcode: code.value };
        const res = await api('/api/me/passcode', { method: 'POST', body: JSON.stringify(body) });
        S.me = res.user;
        closeModal();
        toast(S.me.passcode ? 'Passcode updated' : 'Passcode removed');
      } catch (err) { toast(err.message); }
    });
    pcBtn.style.marginTop = '8px';
    card.appendChild(pcBtn);

    /* Fingerprint / face unlock, offered only where the device reports a platform
       authenticator. It reuses the passcode screen's own modal, so the row is a shortcut, not
       a second security model. */
    const bioRow = document.createElement('div');
    bioRow.id = 'biometricRow';
    bioRow.style.margin = '10px 0 0';
    card.appendChild(bioRow);
    biometricAvailable().then((ok) => {
      if (!ok) return;
      const bioBtn = button('', '', async () => {
        if (biometricUnlockConfigured()) disableBiometric();
        else await enrollBiometric();
        const still = biometricUnlockConfigured();
        bioBtn.textContent = still ? 'Fingerprint unlock: on (tap to remove)' : 'Set up fingerprint unlock';
        bioBtn.className = 'btn ' + (still ? 'ghost' : '');
      });
      const initial = biometricUnlockConfigured();
      bioBtn.textContent = initial ? 'Fingerprint unlock: on (tap to remove)' : 'Set up fingerprint unlock';
      bioBtn.className = 'btn ' + (initial ? 'ghost' : '');
      bioRow.appendChild(bioBtn);
    });

    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  function askAccountPassword() {
    return new Promise((resolve) => {
      const card = document.createElement('div');
      card.innerHTML = '<h2>Confirm password</h2><p class="muted">Enter your account password to set a passcode.</p>';
      const input = document.createElement('input');
      input.type = 'password';
      input.autocomplete = 'current-password';
      card.appendChild(input);
      const finish = (value) => { closeModal(); resolve(value); };
      const actions = document.createElement('div');
      actions.className = 'actions';
      actions.appendChild(button('Confirm', 'primary', () => finish(input.value)));
      actions.appendChild(button('Cancel', '', () => finish('')));
      card.appendChild(actions);
      openModal(card);
      /* Backdrop and Escape must settle the promise, or the passcode setup awaits forever. */
      modalCancel = () => finish('');
      input.focus();
    });
  }

  /* ------------------------------------------------------------------ */
  /* notification tones and vibration                                    */
  /* ------------------------------------------------------------------ */
  /* Per-device, because a phone on vibrate and a laptop on speakers want different answers.
     The tone itself is synthesised, so there is no audio file to ship and nothing to cache. */
  const NOTIFY_KEY = 'nest_notify';

  function notifyPrefs() {
    const raw = readSetting(NOTIFY_KEY, '');
    let parsed = null;
    if (raw) { try { parsed = JSON.parse(raw); } catch (e) { parsed = null; } }
    return Object.assign({ sound: true, vibrate: true, calls: true }, parsed || {});
  }
  function setNotifyPrefs(next) {
    writeSetting(NOTIFY_KEY, JSON.stringify(Object.assign(notifyPrefs(), next)));
  }

  function openNotificationSettings() {
    const prefs = notifyPrefs();
    const card = document.createElement('div');
    card.innerHTML = '<h2>Notifications</h2><p class="muted">These settings apply to this device.</p>';
    const rows = [
      ['sound', 'Message sound'],
      ['vibrate', 'Vibration'],
      ['calls', 'Ring for incoming calls'],
    ];
    for (const [key, label] of rows) {
      const row = document.createElement('label');
      row.className = 'check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!prefs[key];
      cb.addEventListener('change', () => {
        const next = {};
        next[key] = cb.checked;
        setNotifyPrefs(next);
        if (key === 'sound' && cb.checked) sfx('msg');
        if (key === 'vibrate' && cb.checked && navigator.vibrate) {
          try { navigator.vibrate(30); } catch (e) { /* ignore */ }
        }
      });
      row.appendChild(cb);
      row.appendChild(document.createTextNode(' ' + label));
      card.appendChild(row);
    }
    const test = button('Play a test tone', 'ghost small', () => sfx('msg'));
    test.style.marginTop = '10px';
    card.appendChild(test);
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* storage usage                                                       */
  /* ------------------------------------------------------------------ */
  const STORAGE_COLORS = {
    image: '#3390ec', video: '#8b7cf6', voice: '#4fce7a', audio: '#f0a341',
    file: '#7f91a3', sticker: '#ef5da8', video_note: '#5ac8d8',
  };
  const STORAGE_LABELS = {
    image: 'Photos', video: 'Videos', voice: 'Voice', audio: 'Audio',
    file: 'Files', sticker: 'Stickers', video_note: 'Video messages',
  };

  async function openStorage() {
    let data;
    try { data = await api('/api/storage'); }
    catch (err) { return toast(err.message); }
    const card = document.createElement('div');
    card.innerHTML = '<h2>Storage</h2>';
    const total = Math.max(1, data.total);
    const bar = document.createElement('div');
    bar.className = 'storage-bar';
    const legend = document.createElement('div');
    legend.className = 'storage-legend';
    for (const [kind, info] of Object.entries(data.byKind)) {
      const pct = (info.bytes / total) * 100;
      if (pct < 0.4) continue;
      const seg = document.createElement('i');
      seg.style.width = pct.toFixed(2) + '%';
      seg.style.background = STORAGE_COLORS[kind] || '#7f91a3';
      bar.appendChild(seg);
      const item = document.createElement('span');
      const dot = document.createElement('b');
      dot.style.background = STORAGE_COLORS[kind] || '#7f91a3';
      item.appendChild(dot);
      item.appendChild(document.createTextNode(
        tr(STORAGE_LABELS[kind] || kind) + ' · ' + tr(fmtSize(info.bytes)) + ' (' + info.count + ')'
      ));
      legend.appendChild(item);
    }
    card.appendChild(bar);
    card.appendChild(legend);
    const sum = document.createElement('p');
    sum.className = 'muted';
    sum.textContent = fmtSize(data.total) + ' of media, plus ' + fmtSize(data.dbBytes) + ' of database.';
    card.appendChild(sum);

    /* Auto-download rules. They decide what a conversation loads by itself, which is what keeps
       this app usable on a phone data plan; the placeholder is one tap away from the file. */
    const autoHead = document.createElement('div');
    autoHead.className = 'muted';
    autoHead.style.margin = '18px 0 6px';
    autoHead.textContent = 'Auto-download';
    card.appendChild(autoHead);
    const rules = autoRules();
    const autoRows = [
      ['photos', 'Photos'],
      ['voiceWifi', 'Voice on Wi-Fi'],
      ['voiceMobile', 'Voice on mobile data'],
      ['videoWifi', 'Video on Wi-Fi'],
      ['videoMobile', 'Video on mobile data'],
      ['filesWifi', 'Files on Wi-Fi'],
      ['filesMobile', 'Files on mobile data'],
    ];
    for (const [key, label] of autoRows) {
      const row = document.createElement('label');
      row.className = 'check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!rules[key];
      cb.addEventListener('change', () => {
        const next = {};
        next[key] = cb.checked;
        setAutoRules(next);
        repaintHistory();
      });
      row.appendChild(cb);
      row.appendChild(document.createTextNode(' ' + label));
      card.appendChild(row);
    }
    const limitRow = document.createElement('div');
    limitRow.className = 'row';
    limitRow.style.marginTop = '8px';
    const limitLabel = document.createElement('span');
    limitLabel.className = 'muted';
    limitLabel.textContent = 'Up to';
    const limit = document.createElement('input');
    limit.type = 'number';
    limit.min = '1';
    limit.max = '2048';
    limit.value = String(rules.limitMb);
    limit.style.width = '90px';
    limit.addEventListener('change', () => {
      const mb = Math.min(2048, Math.max(1, Number(limit.value) || AUTO_DEFAULTS.limitMb));
      limit.value = String(mb);
      setAutoRules({ limitMb: mb });
      repaintHistory();
    });
    const limitUnit = document.createElement('span');
    limitUnit.className = 'muted';
    limitUnit.textContent = 'MB for video and files';
    limitRow.appendChild(limitLabel);
    limitRow.appendChild(limit);
    limitRow.appendChild(limitUnit);
    card.appendChild(limitRow);

    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Clear cache', 'danger', async () => {
      try {
        const res = await api('/api/storage/clear-cache', { method: 'POST', body: '{}' });
        toast('Freed ' + fmtSize(res.freed));
        closeModal();
        openStorage();
      } catch (err) { toast(err.message); }
    }));
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* Saved Messages tags                                                 */
  /* ------------------------------------------------------------------ */
  async function openTagFilter(chatId) {
    let data;
    try { data = await api('/api/me/tags'); }
    catch (err) { return toast(err.message); }
    const card = document.createElement('div');
    card.innerHTML = '<h2>Tags</h2>';
    if (!data.tags.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'Tag a message in Saved Messages to find it here.';
      card.appendChild(empty);
    }
    const list = document.createElement('div');
    list.className = 'topic-list';
    for (const t of data.tags) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'topic-row';
      const title = document.createElement('span');
      title.className = 'topic-title';
      title.setAttribute('data-no-i18n', '');
      title.textContent = '#' + t.tag;
      const count = document.createElement('span');
      count.className = 'topic-count';
      count.textContent = String(t.count);
      row.appendChild(title);
      row.appendChild(count);
      row.addEventListener('click', async () => {
        try {
          const res = await api('/api/chats/' + chatId + '/tags/' + encodeURIComponent(t.tag));
          closeModal();
          openChat(chatId).then(() => {
            S.messages.set(chatId, res.messages);
            renderMessages(false, true);
            toast(res.messages.length + ' tagged messages');
          });
        } catch (err) { toast(err.message); }
      });
      list.appendChild(row);
    }
    card.appendChild(list);
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  function openTagEditor(m) {
    const card = document.createElement('div');
    card.innerHTML = '<h2>Tags</h2><p class="muted">Separate tags with a space or a comma.</p>';
    const input = document.createElement('input');
    input.value = (m.tags || []).map((t) => t.tag).join(' ');
    input.placeholder = 'travel ideas';
    card.appendChild(input);
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Save', 'primary', async () => {
      const tags = input.value.split(/[\s,]+/).map((t) => t.replace(/^#/, '')).filter(Boolean);
      try {
        const res = await api('/api/messages/' + m.id + '/tags', {
          method: 'PUT',
          body: JSON.stringify({ tags }),
        });
        m.tags = res.tags.map((tag) => ({ tag }));
        closeModal();
        toast('Tags saved');
        replaceNode(m);
      } catch (err) { toast(err.message); }
    }));
    actions.appendChild(button('Cancel', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* voice / video note transcription (on-device only)                   */
  /* ------------------------------------------------------------------ */
  /* `SpeechRecognition` runs in the browser's own speech service. No audio is uploaded and no
     server-side model is involved, which is the only kind of transcription this project allows.
     Where the API is missing (Firefox, some Android WebViews) the button is not offered at all
     rather than pretending.

     `start()` has three shapes across engines, and the difference decides whether a finished
     note can be transcribed at all:

       start()        — live microphone
       start(track)   — a MediaStreamTrack (the spec, Chrome 138+, Edge)
       start(url)     — a Blob URL of an audio file (never standardised)

     The previous implementation called `start()` and tried to hear the note through the
     loudspeaker, with the media element marked `crossOrigin = 'anonymous'`. That flag sends no
     credentials, `/media/:id` authenticates by cookie, so the GET answered 401, playback
     errored, recognition heard silence and reported `network`. It also would have played the
     recording out loud on a phone.

     The fix routes the note's own audio into recognition as a live track:

       <audio src=/media/x> → decodeAudio → AudioBufferSourceNode → MediaStreamTrack

     Nothing is played through the speakers, nothing is uploaded, and the same path works for
     received notes and for your own. The note being recorded right now is cheaper still: the
     recorder's stream already carries a live audio track, so it needs no decoding at all. */
  function speechSupported() {
    return !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  /* Whether this engine accepts a supplied MediaStreamTrack. Probing with a silent track is the
     exact call the real path makes, so the answer cannot be wrong in either direction. */
  let speechTrackSupport = null;
  function speechTrackSupported() {
    if (speechTrackSupport !== null) return speechTrackSupport;
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) return (speechTrackSupport = false);
    let ctx;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      ctx = new AC();
      const track = ctx.createMediaStreamDestination().stream.getAudioTracks()[0];
      const probe = new Ctor();
      probe.continuous = false;
      probe.interimResults = false;
      probe.addEventListener('error', () => {});
      probe.addEventListener('end', () => {});
      probe.start(track);
      try { probe.abort(); } catch (e) { /* already aborted */ }
      speechTrackSupport = true;
    } catch (err) {
      speechTrackSupport = false;
    } finally {
      try { if (ctx) ctx.close(); } catch (e) { /* already closed */ }
    }
    return speechTrackSupport;
  }

  /* Decode a compressed upload (opus/webm, AAC/mp4, …) into an AudioBuffer using the browser's
     own decoder — no bundled codec, no server work. Null means the format is undecodable,
     which is a real answer the caller can show. */
  async function decodeAudio(arrayBuffer) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    const ctx = new AC();
    try {
      return await new Promise((resolve, reject) => {
        /* Both signatures exist in the wild: the callback form (older Safari) and the promise
           form. Supporting both keeps this one code path everywhere. */
        let settled = false;
        const ok = (b) => { if (!settled) { settled = true; resolve(b); } };
        const bad = (e) => { if (!settled) { settled = true; reject(e); } };
        try {
          const p = ctx.decodeAudioData(arrayBuffer.slice(0), ok, bad);
          if (p && typeof p.then === 'function') p.then(ok, bad);
        } catch (err) { bad(err); }
      });
    } catch (err) {
      return null;
    } finally {
      try { ctx.close(); } catch (e) { /* already closed */ }
    }
  }

  /* Decoded audio → a MediaStreamTrack, so recognition hears the note itself rather than the
     loudspeaker. The returned `stop()` releases the source and the context. */
  function trackFromBuffer(decoded) {
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    const dest = ctx.createMediaStreamDestination();
    const src = ctx.createBufferSource();
    src.buffer = decoded;
    src.connect(dest);
    src.start(0);
    return {
      track: dest.stream.getAudioTracks()[0],
      stop() {
        try { src.stop(); } catch (e) { /* already ended */ }
        try { ctx.close(); } catch (e) { /* already closed */ }
      },
    };
  }

  /* Live capture while recording. A note recognised as it is spoken needs no decode, no fetch
     and no playback, and the transcript is ready the moment the note is sent — the only path
     that works on engines which cannot recognise a finished file. */
  function startLiveTranscription(stream) {
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) return null;
    const track = stream && stream.getAudioTracks ? stream.getAudioTracks()[0] : null;
    if (!track) return null;
    const session = { text: '', error: null, rec: null };
    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = false;
      rec.lang = navigator.language || 'en-US';
      rec.addEventListener('result', (event) => {
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          if (event.results[i].isFinal) session.text += event.results[i][0].transcript + ' ';
        }
      });
      rec.addEventListener('error', (event) => {
        /* Silence while recording is normal — the user may not have spoken yet. Only a hard
           failure is remembered, so a sent note can explain why it has no transcript. */
        const code = event.error || '';
        if (code && code !== 'no-speech' && code !== 'aborted') session.error = code;
      });
      rec.start(track);
      session.rec = rec;
      return session;
    } catch (err) {
      return null;
    }
  }

  function stopLiveTranscription(session) {
    if (!session) return '';
    try { if (session.rec) session.rec.stop(); } catch (e) { /* already stopped */ }
    return String(session.text || '').trim();
  }

  /* Recognise a track, resolving with the transcript. One async function with a single
     settlor: the previous chain had three, which is how a plain 401 on the media request came
     out as "network" from the speech service. */
  function recogniseTrack(makeTrack, seconds) {
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    return new Promise((resolve, reject) => {
      let handle = null;
      try { handle = makeTrack(); } catch (err) { return reject(new Error('Could not prepare the audio')); }
      const rec = new Ctor();
      let settled = false;
      let text = '';
      const done = (err) => {
        if (settled) return;
        settled = true;
        try { rec.stop(); } catch (e) { /* already stopped */ }
        try { handle.stop(); } catch (e) { /* already stopped */ }
        if (err) reject(err);
        else resolve(text.trim());
      };
      rec.continuous = true;
      rec.interimResults = false;
      rec.lang = navigator.language || 'en-US';
      rec.addEventListener('result', (event) => {
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          if (event.results[i].isFinal) text += event.results[i][0].transcript + ' ';
        }
      });
      rec.addEventListener('error', (event) => {
        const code = event.error || '';
        /* Silence and a deliberate stop are not failures. */
        if (code === 'no-speech' || code === 'aborted') return done(null);
        if (code === 'not-allowed') return done(new Error('Microphone access was blocked'));
        if (code === 'audio-capture') return done(new Error('Microphone unavailable'));
        if (code === 'language-not-supported') {
          return done(new Error('This language is not supported for transcription'));
        }
        if (code === 'network') {
          return done(new Error('The speech service is unreachable. It needs a connection, but your audio never leaves the device.'));
        }
        done(new Error('Transcription failed: ' + code));
      });
      rec.addEventListener('end', () => done(null));
      try {
        rec.start(handle.track);
      } catch (err) {
        return done(new Error('This browser cannot transcribe a finished recording'));
      }
      /* Nothing in the API reports progress, and a note that ends in silence never fires
         `result`. Bound the wait by the audio's own length so the button cannot hang. */
      setTimeout(() => done(null), (Math.max(5, Math.ceil(seconds || 5)) + 4) * 1000);
    });
  }

  /* Transcribe an already-sent note. Voice notes and video messages are treated identically:
     both carry one audio track and the video track is simply ignored, so there is no `kind`
     parameter to get wrong. */
  async function transcribeAudio(url) {
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) throw new Error('This browser cannot transcribe on-device');
    if (!speechTrackSupported()) {
      throw new Error('This browser can only transcribe while you record, not a finished note.');
    }
    /* `credentials: 'include'` is the whole point: /media authenticates with an HttpOnly cookie,
       so an anonymous request is a 401, which the old code reported as "network". */
    let res;
    try {
      res = await fetch(url, { credentials: 'include' });
    } catch (err) {
      throw new Error('Could not load the recording — check the connection');
    }
    if (!res.ok) {
      throw new Error(res.status === 401 || res.status === 403
        ? 'Sign in again to transcribe'
        : 'Could not load the recording (' + res.status + ')');
    }
    if (!(window.AudioContext || window.webkitAudioContext)) {
      throw new Error('This browser cannot decode audio');
    }
    const decoded = await decodeAudio(await res.arrayBuffer());
    if (!decoded || !decoded.length) throw new Error('This browser cannot decode this recording');
    return recogniseTrack(() => trackFromBuffer(decoded), decoded.duration);
  }

  function addTranscribeButton(playerWrap, url, existing) {
    const row = document.createElement('div');
    row.className = 'transcribe-row';
    const out = document.createElement('div');
    out.className = 'transcribe-out';
    out.hidden = true;
    /* A note recorded on a microphone-capable device already has its transcript stored on the
       media row, so it appears immediately and identically for every member — including one on
       Firefox, which has no SpeechRecognition at all. The button then becomes "show" rather
       than "transcribe", and re-running is offered only where it can work. */
    if (existing) {
      out.hidden = false;
      out.textContent = existing;
      playerWrap.appendChild(out);
      /* An empty control row would still cost its padding, so the row is only added when there
         is something to put in it. On Firefox — no recogniser at all — the stored transcript
         simply appears and the note has no controls. */
      if (!speechTrackSupported()) return;
      const again = document.createElement('button');
      again.type = 'button';
      again.className = 'transcribe-btn';
      again.innerHTML = icon('text') + '<span>' + esc(tr('Transcribe again')) + '</span>';
      again.title = tr('Runs recognition on this device. Nothing is uploaded.');
      again.addEventListener('click', async (e) => {
        e.stopPropagation();
        again.disabled = true;
        again.querySelector('span').textContent = tr('Listening…');
        try {
          const text = await transcribeAudio(url);
          out.textContent = text || existing;
        } catch (err) {
          toast(err.message);
        } finally {
          again.querySelector('span').textContent = tr('Transcribe again');
          again.disabled = false;
        }
      });
      row.appendChild(again);
      playerWrap.appendChild(row);
      return;
    }
    /* No stored transcript and no engine that can read a finished file: say so instead of
       showing a button that is guaranteed to fail. Everything recorded in this browser on this
       device from now on carries its own transcript, so the state is not permanent. */
    if (!speechSupported() || !speechTrackSupported()) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'transcribe-btn';
    b.innerHTML = icon('text') + '<span>' + esc(tr('Transcribe')) + '</span>';
    b.title = tr('Transcribes with the browser\'s own speech service. Nothing is uploaded.');
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      b.disabled = true;
      b.querySelector('span').textContent = tr('Listening…');
      try {
        /* The note's audio is routed into recognition as a media track, not played aloud:
           see transcribeAudio. Playback would be audible on a phone and would make the
           transcript depend on the speaker and the room. */
        const text = await transcribeAudio(url);
        out.hidden = false;
        out.textContent = text || tr('Nothing recognizable was heard.');
        b.querySelector('span').textContent = tr('Transcribe again');
      } catch (err) {
        out.hidden = false;
        out.textContent = tr(err.message);
        b.querySelector('span').textContent = tr('Transcribe');
      } finally {
        b.disabled = false;
      }
    });
    row.appendChild(b);
    playerWrap.appendChild(row);
    playerWrap.appendChild(out);
  }

  /* ------------------------------------------------------------------ */
  /* chunked resumable upload                                            */
  /* ------------------------------------------------------------------ */
  /* Anything over the single-shot ceiling goes through 4 MB slices. The slice lives in memory
     only while it is being sent; a resume asks the server how many bytes it already has and
     continues from there, so a tunnel drop at 1.9 GB does not restart the upload. */
  const CHUNK_SIZE = 4 * 1024 * 1024;
  const UPLOAD_CHUNK_RETRIES = 6;

  async function uploadChunked(blob, kind, name, extra, chatId) {
    const total = blob.size;
    /* Small files are cheaper in one request: a session create + N puts is more round trips
       than one POST, and the whole point of chunking is the large case. The single-shot route
       lives under a chat, though; a story or profile photo can be uploaded with no chat open,
       and /api/uploads accepts a null chatId. Falling through in that case keeps a small
       photo from failing while a large video already worked. */
    const targetChat = chatId === undefined ? S.activeId : chatId;
    if (total <= CHUNK_SIZE && targetChat) {
      return uploadMedia(blob, kind, name, extra, targetChat);
    }
    const mime = blob.type || 'application/octet-stream';
    const init = await api('/api/uploads', {
      method: 'POST',
      body: JSON.stringify({
        total,
        kind,
        mime,
        name,
        chatId: chatId || null,
        duration: extra && extra.duration,
        width: extra && extra.width,
        height: extra && extra.height,
        waveform: extra && extra.waveform,
        transcript: extra && extra.transcript,
      }),
    });
    const id = init.upload.id;
    let offset = init.upload.received || 0;
    const onProgress = extra && extra.onProgress;
    /* A tunnel or a mobile radio can drop the request itself, which rejects `fetch` instead
       of producing a response. The old loop only handled HTTP 5xx, so a dropped connection
       ended the upload even though the server had a resumable session waiting. Six attempts
       with exponential backoff cover a transient handover; the cursor is re-read after every
       failure, so bytes that did arrive are never sent twice. */
    let attempts = 0;
    while (offset < total) {
      const slice = blob.slice(offset, Math.min(offset + CHUNK_SIZE, total));
      let res = null;
      let networkError = null;
      try {
        res = await fetch('/api/uploads/' + id, {
          method: 'PUT',
          headers: { Authorization: 'Bearer ' + S.token, 'Content-Type': 'application/octet-stream' },
          body: slice,
        });
      } catch (err) {
        networkError = err;
      }
      if (res && res.ok) {
        const data = await res.json();
        offset = data.upload.received;
        attempts = 0;
        if (onProgress) onProgress(offset / total);
        continue;
      }
      /* 408/429 are retriable; every other 4xx on the chunk itself is a real refusal. */
      const retriable = networkError || (res && (res.status >= 500 || res.status === 408 || res.status === 429));
      if (!retriable) throw new Error('Upload failed at ' + fmtSize(offset));
      attempts += 1;
      if (attempts > UPLOAD_CHUNK_RETRIES) {
        throw new Error('Upload failed at ' + fmtSize(offset) + ' — check the connection');
      }
      const state = await api('/api/uploads/' + id).catch(() => null);
      if (state && state.upload && state.upload.received > offset) {
        /* Some of the failed slice reached the server. Start the next attempt at the new
           cursor and give it a fresh budget: progress is what proves the link is alive. */
        offset = state.upload.received;
        attempts = 0;
      } else {
        await new Promise((resolve) => setTimeout(resolve, Math.min(8000, 400 * 2 ** (attempts - 1))));
      }
    }
    if (onProgress) onProgress(1);
    const done = await api('/api/uploads/' + id + '/finish', { method: 'POST', body: '{}' });
    return done.media;
  }

  /* ------------------------------------------------------------------ */
  /* A–Z directory with global jump                                      */
  /* ------------------------------------------------------------------ */
  async function openDirectory() {
    let data;
    try { data = await api('/api/users/directory'); }
    catch (err) { return toast(err.message); }
    const card = document.createElement('div');
    card.innerHTML = '<h2>People</h2>';
    const search = document.createElement('input');
    search.placeholder = 'Filter by name or @username';
    card.appendChild(search);
    const body = document.createElement('div');
    body.className = 'dir-body';
    const box = document.createElement('div');
    box.className = 'dir-list';
    /* The rail is a column of letters on the right edge that scrolls the list to that letter.
       It is rebuilt with the list, because a filter can remove a whole letter. */
    const rail = document.createElement('div');
    rail.className = 'dir-rail';
    body.appendChild(box);
    body.appendChild(rail);
    card.appendChild(body);
    const paint = (filter) => {
      box.innerHTML = '';
      rail.innerHTML = '';
      const headings = new Map();
      const q = String(filter || '').trim().toLowerCase();
      const users = (data.users || []).filter((u) => !q ||
        u.displayName.toLowerCase().includes(q) || u.username.toLowerCase().includes(q));
      let letter = '';
      for (const u of users) {
        const first = (u.displayName || '#').charAt(0).toUpperCase();
        if (first !== letter) {
          letter = first;
          const head = document.createElement('div');
          head.className = 'dir-letter';
          head.textContent = letter;
          head.dataset.letter = letter;
          headings.set(letter, head);
          box.appendChild(head);
        }
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'list-item';
        const av = document.createElement('div');
        av.className = 'avatar';
        paintAvatar(av, u);
        row.appendChild(av);
        const meta = document.createElement('div');
        meta.className = 'li-meta';
        const name = document.createElement('div');
        name.className = 'li-title';
        name.textContent = u.displayName;
        const sub = document.createElement('div');
        sub.className = 'li-sub';
        sub.textContent = '@' + u.username;
        meta.appendChild(name);
        meta.appendChild(sub);
        row.appendChild(meta);
        row.addEventListener('click', () => { closeModal(); openProfileSheet(u.id); });
        box.appendChild(row);
      }
      if (!users.length) {
        const empty = document.createElement('p');
        empty.className = 'muted';
        empty.textContent = 'Nobody matches.';
        box.appendChild(empty);
      }
      /* Scroll the list rather than the page: the modal body is the scroll container, so
         `scrollIntoView` would move the dialog under the pointer. */
      for (const [ch, head] of headings) {
        const jump = document.createElement('button');
        jump.type = 'button';
        jump.className = 'dir-jump';
        jump.textContent = ch;
        jump.setAttribute('aria-label', 'Jump to ' + ch);
        jump.addEventListener('click', () => {
          /* `.dir-list` is the offset parent, so offsetTop is already the distance from the top
             of the scrolling box. */
          box.scrollTop = Math.max(0, head.offsetTop - 2);
        });
        rail.appendChild(jump);
      }
    };
    search.addEventListener('input', () => paint(search.value));
    paint('');
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* custom emoji picker                                                 */
  /* ------------------------------------------------------------------ */
  async function openCustomEmoji() {
    let data;
    try { data = await api('/api/emoji/packs'); }
    catch (err) { return toast(err.message); }
    const card = document.createElement('div');
    card.innerHTML = '<h2>Animated emoji</h2><p class="muted">A shortcode inserts the animated image into your message.</p>';
    if (!data.packs.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'No packs yet. Create one and upload animated WebP or short videos.';
      card.appendChild(empty);
    }
    for (const pack of data.packs) {
      const head = document.createElement('div');
      head.className = 'muted';
      head.style.margin = '12px 0 6px';
      head.setAttribute('data-no-i18n', '');
      head.textContent = pack.title;
      card.appendChild(head);
      const grid = document.createElement('div');
      grid.className = 'sticker-grid';
      for (const e of pack.emoji) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'sticker-cell';
        b.setAttribute('data-no-i18n', '');
        b.title = ':' + e.shortcode + ':';
        const img = document.createElement('img');
        img.src = e.url;
        img.alt = e.shortcode;
        b.appendChild(img);
        b.addEventListener('click', () => {
          insertAtCursor(':' + e.shortcode + ':');
          closeModal();
        });
        grid.appendChild(b);
      }
      card.appendChild(grid);
    }
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('New pack', 'primary', async () => {
      const title = await promptDialog('New emoji pack', 'Pack name');
      if (!title) return;
      try {
        await api('/api/emoji/packs', { method: 'POST', body: JSON.stringify({ title }) });
        closeModal();
        openCustomEmoji();
      } catch (err) { toast(err.message); }
    }));
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* custom animated emoji, inline                                       */
  /* ------------------------------------------------------------------ */
  /* Shortcodes written as `:party:` are resolved server-side and become `emoji` entities
     pointing at the uploaded media. The text keeps the shortcode so a client that has not
     loaded the packs still reads something sensible, and the server caps the count. */
  const EMOJI_CODE = /(^|[\s(]):([a-z0-9_]{2,24}):(?=$|[\s).,!?])/gi;
  let emojiCache = new Map();

  async function resolveCustomEmoji(text) {
    if (!text || text.indexOf(':') < 0) return [];
    const codes = [];
    let m;
    EMOJI_CODE.lastIndex = 0;
    while ((m = EMOJI_CODE.exec(text))) {
      const code = m[2].toLowerCase();
      if (codes.indexOf(code) < 0) codes.push(code);
      if (codes.length >= 20) break;
    }
    if (!codes.length) return [];
    const unknown = codes.filter((c) => !emojiCache.has(c));
    if (unknown.length) {
      try {
        const data = await api('/api/emoji/resolve?codes=' + encodeURIComponent(unknown.join(',')));
        for (const code of unknown) emojiCache.set(code, null);
        for (const hit of data.emoji || []) emojiCache.set(hit.shortcode, hit.mediaId);
      } catch (err) {
        /* An unreachable emoji endpoint must not block sending text. */
        return [];
      }
    }
    const entities = [];
    EMOJI_CODE.lastIndex = 0;
    while ((m = EMOJI_CODE.exec(text))) {
      const code = m[2].toLowerCase();
      const mediaId = emojiCache.get(code);
      if (!mediaId) continue;
      /* Offset inside the text: skip the leading boundary character when one matched. */
      const start = m.index + (m[1] ? m[1].length : 0);
      entities.push({ type: 'emoji', offset: start, length: m[0].length - (m[1] ? m[1].length : 0), emojiId: mediaId });
    }
    return entities;
  }

  /* Gives the composer live feedback: a resolved `:code:` gets a subtle highlight once the
     endpoint confirms the pack exists. Purely visual; sending works either way. */
  function watchEmojiShortcodes() {
    const input = $('input');
    if (!input || input._emojiWatched) return;
    input._emojiWatched = true;
    input.addEventListener('blur', async () => {
      const text = input.value;
      if (text.indexOf(':') < 0) return;
      const ents = await resolveCustomEmoji(text).catch(() => []);
      input.classList.toggle('has-emoji', ents.length > 0);
    });
  }

  async function loadPhotoGallery(container, userId, editable) {
    let data;
    try { data = await api('/api/users/' + userId + '/photos'); }
    catch (err) { return; }
    container.innerHTML = '';
    if (data.hidden) {
      const note = document.createElement('p');
      note.className = 'muted';
      note.textContent = 'This person keeps their photos private.';
      container.appendChild(note);
      return;
    }
    const grid = document.createElement('div');
    grid.className = 'photo-grid';
    /* The newest photo is first. A synthesised entry (`isAvatar`) has id 0: it is the current
       avatar as the server reports it, and deleting it clears the avatar instead of 404ing. */
    for (const p of data.photos) {
      const cell = document.createElement('div');
      cell.className = 'photo-cell';
      const img = document.createElement('img');
      img.src = p.url;
      img.alt = 'Profile photo';
      img.loading = 'lazy';
      img.addEventListener('click', () => openLightbox(p.url));
      cell.appendChild(img);
      if (editable) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'photo-del';
        del.innerHTML = icon('x');
        del.addEventListener('click', async (e) => {
          e.stopPropagation();
          try {
            const res = await api('/api/me/photos/' + p.id, { method: 'DELETE' });
            S.me = res.user;
            paintAvatar($('profileBtn'), S.me);
            loadPhotoGallery(container, userId, editable);
          } catch (err) { toast(err.message); }
        });
        cell.appendChild(del);
      }
      grid.appendChild(cell);
    }
    container.appendChild(grid);
    if (editable) {
      const add = button('Add photo', 'ghost small', () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/png,image/jpeg,image/webp';
        input.addEventListener('change', async () => {
          const file = input.files && input.files[0];
          if (!file) return;
          try {
            const prepared = await openAvatarEditor(file);
            if (!prepared) return;
            const form = new FormData();
            /* The photos endpoint takes a media id, so the file is uploaded first through the
               avatar route (which already returns a media id) and then linked. */
            const media = await uploadChunked(prepared, 'image', 'photo.png', {}, null);
            await api('/api/me/photos', { method: 'POST', body: JSON.stringify({ mediaId: media.id }) });
            const me = await api('/api/me');
            S.me = me.user;
            paintAvatar($('profileBtn'), S.me);
            loadPhotoGallery(container, userId, editable);
          } catch (err) { toast(err.message); }
        });
        input.click();
      });
      add.style.marginTop = '8px';
      container.appendChild(add);
    }
  }

  /* ------------------------------------------------------------------ */
  /* shared media tabs                                                   */
  /* ------------------------------------------------------------------ */
  async function openSharedMedia(userId) {
    const card = document.createElement('div');
    card.innerHTML = '<h2>Shared media</h2>';
    const tabs = document.createElement('div');
    tabs.className = 'seg';
    card.appendChild(tabs);
    const body = document.createElement('div');
    body.className = 'shared-body';
    card.appendChild(body);
    let data;
    try { data = await api('/api/users/' + userId); }
    catch (err) { return toast(err.message); }
    const panes = {
      Photos: (data.media && data.media.photo) || [],
      Videos: (data.media && data.media.video) || [],
      Voice: (data.media && data.media.voice) || [],
      Files: (data.media && data.media.file) || [],
    };
    const paint = (name) => {
      tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
      body.innerHTML = '';
      const items = panes[name] || [];
      if (!items.length) {
        const empty = document.createElement('p');
        empty.className = 'muted';
        empty.textContent = 'Nothing here yet.';
        body.appendChild(empty);
        return;
      }
      if (name === 'Photos' || name === 'Videos') {
        const grid = document.createElement('div');
        grid.className = 'photo-grid';
        for (const it of items) {
          const cell = document.createElement('div');
          cell.className = 'photo-cell';
          const img = document.createElement('img');
          img.src = it.url;
          img.alt = it.name || name;
          img.loading = 'lazy';
          cell.appendChild(img);
          grid.appendChild(cell);
        }
        body.appendChild(grid);
      } else {
        for (const it of items) {
          const row = document.createElement('div');
          row.className = 'list-item';
          const meta = document.createElement('div');
          meta.className = 'li-meta';
          const title = document.createElement('div');
          title.className = 'li-title';
          title.textContent = it.name || tr(name);
          meta.appendChild(title);
          row.appendChild(meta);
          body.appendChild(row);
        }
      }
    };
    for (const name of Object.keys(panes)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.tab = name;
      b.textContent = tr(name);
      b.addEventListener('click', () => paint(name));
      tabs.appendChild(b);
    }
    paint('Photos');
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* wiring                                                              */
  /* ------------------------------------------------------------------ */
  function cancelPending() {
    S.pending.forEach((p) => { if (p.url) URL.revokeObjectURL(p.url); });
    S.pending = [];
    S.pendingCaption = '';
  }

  /* The real visible rectangle, not `100vh`. Three different things move it:
     Android's URL bar, the on-screen keyboard, and iOS Safari panning the visual viewport
     upwards to reveal a focused field. `visualViewport` reports all of them; CSS pins the
     app and every full-screen layer to `--vv-top` + `--vv-height`, so the composer stays
     directly above the keyboard instead of jumping to the top of the screen. */
  function bindViewport() {
    const root = document.documentElement;
    let frame = 0;
    const apply = () => {
      frame = 0;
      const vv = window.visualViewport;
      const height = vv ? vv.height : window.innerHeight;
      const keyboard = !!(vv && window.innerHeight - vv.height > 120);
      /* iOS pans the layout viewport when a field near the bottom receives focus. The app is
         fixed to the layout viewport, so it must follow that pan or the whole screen appears
         to scroll upwards. A pinch-zoom also changes offsetTop, so only follow it while the
         keyboard is open. */
      const top = keyboard && vv && vv.offsetTop > 0 ? vv.offsetTop : 0;
      const messages = $('messages');
      /* Read the scroll position *before* the height changes: a reader who is looking at old
         messages must stay there, while someone typing at the bottom should follow the new
         bottom edge. */
      const stick = !!(messages && messages.scrollHeight - messages.scrollTop - messages.clientHeight < 160);
      if (height > 0) {
        root.style.setProperty('--app-height', Math.round(height) + 'px');
        root.style.setProperty('--vv-height', Math.round(height) + 'px');
      }
      root.style.setProperty('--vv-top', Math.round(top) + 'px');
      document.body.classList.toggle('keyboard-open', keyboard);
      if (keyboard && stick && document.activeElement === $('input') && messages) {
        requestAnimationFrame(() => { messages.scrollTop = messages.scrollHeight; });
      }
    };
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(apply);
    };
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', schedule);
      window.visualViewport.addEventListener('scroll', schedule);
    }
    window.addEventListener('resize', schedule);
    window.addEventListener('orientationchange', () => setTimeout(schedule, 140));
    /* Belt and braces: iOS can still try to scroll the document itself. Only inner panes
       scroll in this app, so any document scroll is an artefact of the keyboard and must be
       undone before it moves the fixed layout. */
    window.addEventListener('scroll', () => {
      if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
    }, { passive: true });
    apply();
  }

  function init() {
    bindViewport();
    $('authForm').addEventListener('submit', submitAuth);
    /* The gear on the login card opens Server connection before there is a session, which is
       the only way a freshly installed APK can learn where the server is. */
    if ($('authGear')) $('authGear').addEventListener('click', openServerConnection);
    document.querySelectorAll('#authTabs button').forEach((b) => {
      b.addEventListener('click', () => setAuthMode(b.dataset.mode));
    });

    $('newChatBtn').addEventListener('click', openNewChat);
    $('globalSearchBtn').addEventListener('click', () => openGlobalSearch(S.search || ''));
    $('emptyNewBtn').addEventListener('click', openNewChat);
    $('profileBtn').addEventListener('click', openProfile);    $('backBtn').addEventListener('click', closeChat);
    $('chatMenuBtn').addEventListener('click', openChatMenu);
    $('chatAvatar').addEventListener('click', openChatProfile);
    $('callBtn').addEventListener('click', () => startCall('audio'));
    $('videoCallBtn').addEventListener('click', () => startCall('video'));
    $('notifyBanner').addEventListener('click', requestNotifications);
    $('installBanner').addEventListener('click', showIosInstallHelp);
    $('updateBanner').addEventListener('click', applyUpdate);

    $('searchInput').addEventListener('input', (e) => {
      S.search = e.target.value;
      renderChatList(true);
    });
    /* Enter in the chat filter opens the global message search instead of doing nothing. */
    $('searchInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        openGlobalSearch(e.target.value);
      }
    });

    $('folderTabs').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-folder]');
      if (b) setFolder(b.dataset.folder);
    });
    /* Right-click (desktop) or long-press (phone) a custom tab to edit it. contextmenu covers
       the desktop and Android's own long-press; iOS Safari never fires it, so the pointer
       timer below is what makes the gesture work there. */
    let tabPress = 0;
    const clearTabPress = () => clearTimeout(tabPress);
    $('folderTabs').addEventListener('pointerdown', (e) => {
      const b = e.target.closest('button[data-folder^="custom:"]');
      if (!b) return;
      clearTimeout(tabPress);
      tabPress = setTimeout(() => {
        const id = Number(b.dataset.folder.slice(7));
        const folder = S.folders.find((f) => f.id === id);
        if (folder) openFolderEditor(folder);
      }, 550);
    });
    $('folderTabs').addEventListener('pointerup', clearTabPress);
    $('folderTabs').addEventListener('pointercancel', clearTabPress);
    $('folderTabs').addEventListener('pointerleave', clearTabPress);
    $('folderTabs').addEventListener('contextmenu', (e) => {
      const b = e.target.closest('button[data-folder^="custom:"]');
      if (!b) return;
      e.preventDefault();
      clearTabPress();
      const id = Number(b.dataset.folder.slice(7));
      const folder = S.folders.find((f) => f.id === id);
      if (folder) openFolderEditor(folder);
    });

    $('miniPlay').addEventListener('click', toggleMiniPlay);
    $('miniClose').addEventListener('click', stopTrack);
    const ma = miniAudio();
    ma.addEventListener('timeupdate', refreshMiniBar);
    ma.addEventListener('play', () => { S.miniPlaying = true; updateMiniPlayer(); });
    ma.addEventListener('pause', () => { S.miniPlaying = false; updateMiniPlayer(); });
    ma.addEventListener('ended', () => { S.miniPlaying = false; updateMiniPlayer(); });

    $('pipCall').addEventListener('click', (e) => {
      if (e.target.closest('#pipEnd')) return;
      if (!S.call) return hidePip();
      $('call').hidden = false;
      hidePip();
      renderCall();
    });
    $('pipEnd').addEventListener('click', (e) => {
      e.stopPropagation();
      endCall(true, false);
    });
    $('outputWrap').addEventListener('click', (e) => {
      if (e.target === $('outputWrap')) closeOutputSheet();
    });
    watchAudioDevices();

    $('messages').addEventListener('scroll', () => {
      if ($('messages').scrollTop < 90) loadOlder();
      updateJumpPill();
    }, { passive: true });
    $('jumpDown').addEventListener('click', () => scrollBottom(true));
    attachEdgeSwipeBack();

    $('composer').addEventListener('submit', (e) => {
      e.preventDefault();
      sendText();
    });
    $('input').addEventListener('input', () => {
      autosize();
      if (S.activeId) saveDraft(S.activeId, $('input').value);
      if (!S.socket || !S.connected || !S.activeId) return;
      const t = Date.now();
      if (t - S.typingSentAt > 1500) {
        S.typingSentAt = t;
        S.socket.emit('typing', { chatId: S.activeId });
      }
    });
    $('input').addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const map = { b: 'bold', i: 'italic', u: 'underline', s: 'strike' };
        const kind = map[e.key.toLowerCase()];
        if (kind) { e.preventDefault(); wrapSelection(kind); return; }
        if (e.key.toLowerCase() === 'k') { e.preventDefault(); wrapSelection('link'); return; }
      }
      if (e.key === 'Enter' && !e.shiftKey && !isMobile()) {
        e.preventDefault();
        sendText();
      }
    });
    /* iOS opens the keyboard in the same gesture and then moves the visual viewport. If the
       reader was at the bottom, keep the newest bubble above the composer while that happens;
       bindViewport repeats the correction on every resize frame. */
    $('input').addEventListener('focus', () => {
      autosize();
      const messages = $('messages');
      if (messages && messages.scrollHeight - messages.scrollTop - messages.clientHeight < 160) {
        requestAnimationFrame(() => { messages.scrollTop = messages.scrollHeight; });
      }
    });
    $('fmtToggle').addEventListener('click', () => {
      $('fmtBar').hidden = !$('fmtBar').hidden;
    });
    document.querySelectorAll('#fmtBar [data-fmt]').forEach((b) => {
      b.addEventListener('click', () => wrapSelection(b.dataset.fmt));
    });
    wireSendButton();
    $('input').addEventListener('paste', (e) => {
      const files = clipboardFiles(e);
      if (files.length) {
        e.preventDefault();
        handleFiles(files);
      }
    });

    $('attachBtn').addEventListener('click', openAttachSheet);
    $('recCancel').addEventListener('click', () => finishRecord(false));
    $('recSend').addEventListener('click', () => finishRecord(true));
    /* The full-screen video recorder owns its own controls: release-to-send is the gesture,
       but a locked or attach-sheet recording is finished from these buttons. */
    $('vnRecCancel').addEventListener('click', () => finishRecord(false));
    $('vnRecClose').addEventListener('click', () => finishRecord(false));
    $('vnRecSend').addEventListener('click', () => finishRecord(true));
    $('vnRecFlip').addEventListener('click', flipRecCamera);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && S.rec && S.rec.active) finishRecord(false);
    });
    wireRecordButton();
    wirePicker();
    $('replyCancel').addEventListener('click', () => {
      const wasEditing = !!S.editing;
      S.reply = null;
      S.replyQuote = null;
      S.editing = null;
      if (wasEditing) {
        $('input').value = '';
        autosize();
      }
      clearComposerContext();
    });

    $('photoInput').addEventListener('change', (e) => {
      const files = e.target.files;
      e.target.value = '';
      handleFiles(files);
    });
    $('cameraInput').addEventListener('change', (e) => {
      const files = e.target.files;
      e.target.value = '';
      handleFiles(files, 'image');
    });
    $('fileInput').addEventListener('change', (e) => {
      const files = e.target.files;
      e.target.value = '';
      handleFiles(files);
    });
    $('videoNoteInput').addEventListener('change', (e) => {
      const files = e.target.files;
      e.target.value = '';
      if (files && files.length) addPendingFiles(files, 'video_note');
    });

    document.querySelectorAll('#attachSheet [data-attach]').forEach((b) => {
      b.addEventListener('click', () => {
        const act = b.dataset.attach;
        closeAttachSheet();
        if (act === 'media') $('photoInput').click();
        else if (act === 'camera') $('cameraInput').click();
        else if (act === 'file') $('fileInput').click();
        else if (act === 'videonote') {
          S.recMode = 'video';
          setRecMode('video');
          beginRecord('video');
        } else if (act === 'poll') {
          openPollComposer($('input').value.trim());
        } else if (act === 'schedule') {
          openSchedulePicker();
        } else if (act === 'silent') {
          COMPOSER.silent = !COMPOSER.silent;
          $('sendBtn').classList.toggle('silent', COMPOSER.silent);
          $('sendBtn').title = tr(COMPOSER.silent ? 'Silent send — no sound' : 'Send (hold to pick an effect)');
          toast(COMPOSER.silent ? 'Silent send on' : 'Silent send off');
        }
      });
    });

    $('sheet').addEventListener('click', (e) => {
      if (e.target === $('sheet')) closeSheet();
    });
    $('sheetBody').addEventListener('click', (e) => {
      const act = e.target && e.target.dataset ? e.target.dataset.act : null;
      if (act) doSheetAction(act);
    });
    $('attachSheet').addEventListener('click', (e) => {
      if (e.target === $('attachSheet')) closeAttachSheet();
    });

    $('modal').addEventListener('click', (e) => {
      if (e.target === $('modal')) {
        /* A locked app is not dismissible: the passcode screen is the only way in. */
        if (S.locked) return;
        if (S.pending.length) cancelPending();
        dismissModal();
      }
    });

    /* Escape closes whatever is on top: the chat menu, the lightbox, then the modal. The video
       review owns its own Escape (it has a blob URL to revoke), so it is left alone here. */
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      /* A passcode screen swallows Escape: closing it would be a way past the lock. */
      if (S.locked) { e.preventDefault(); return; }
      if (chatMenuEl) return closeChatMenu();
      if (!$('lightbox').hidden) {
        $('lightbox').hidden = true;
        $('lightboxImg').src = '';
        return;
      }
      if ($('modal').hidden) return;
      if ($('modalCard').querySelector('.vn-review')) return;
      if (S.pending.length) cancelPending();
      dismissModal();
      const back = $('chatMenuBtn');
      if (back) back.focus({ preventScroll: true });
    });

    $('lightbox').addEventListener('click', () => {
      $('lightbox').hidden = true;
      $('lightboxImg').src = '';
    });

    $('callDecline').addEventListener('click', declineCall);
    $('callAccept').addEventListener('click', acceptCall);

    /* ---- stories: overlay controls ---- */
    $('ttlSheet').addEventListener('click', (e) => {
      if (e.target === $('ttlSheet') || (e.target.closest && e.target.closest('[data-ttl-cancel]'))) {
        $('ttlSheet').hidden = true;
      }
    });
    $('svClose').addEventListener('click', closeStoryViewer);
    $('svPrev').addEventListener('click', prevStory);
    $('svNext').addEventListener('click', nextStory);
    $('storyViewer').addEventListener('pointerdown', (e) => {
      if (e.target.closest('#svPrev, #svNext, #svFooter, #svClose, #svPoll')) return;
      pauseStory();
    });
    $('storyViewer').addEventListener('pointerup', resumeStory);
    $('storyViewer').addEventListener('pointercancel', resumeStory);
    document.addEventListener('keydown', (e) => {
      if ($('storyViewer').hidden) return;
      if (e.key === 'Escape') closeStoryViewer();
      else if (e.key === 'ArrowRight') nextStory();
      else if (e.key === 'ArrowLeft') prevStory();
    });
    /* Ctrl/⌘+K opens global search from anywhere; the one shortcut a desktop messenger is
       expected to have. */
    document.addEventListener('keydown', (e) => {
      if (!S.me) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openGlobalSearch('');
      }
    });

    const inner = $('messagesInner');
    let pressTimer = null;
    let pressPoint = null;
    let longPressed = false;

    inner.addEventListener('pointerdown', (e) => {
      const msgEl = e.target.closest('.msg');
      if (!msgEl) return;
      if (e.target.closest('a, audio, video, button, img, input')) return;
      pressPoint = { x: e.clientX, y: e.clientY, id: msgEl.dataset.id };
      clearTimeout(pressTimer);
      pressTimer = setTimeout(() => {
        longPressed = true;
        const m = (S.messages.get(S.activeId) || []).find((x) => String(x.id) === pressPoint.id);
        if (m) openSheet(m);
      }, 460);
    });
    inner.addEventListener('pointermove', (e) => {
      if (!pressPoint) return;
      if (Math.abs(e.clientX - pressPoint.x) > 10 || Math.abs(e.clientY - pressPoint.y) > 10) {
        clearTimeout(pressTimer);
        pressPoint = null;
      }
    });
    inner.addEventListener('pointerup', () => {
      clearTimeout(pressTimer);
      pressPoint = null;
      setTimeout(() => { longPressed = false; }, 60);
    });
    inner.addEventListener('click', (e) => {
      if (longPressed) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);

    document.addEventListener('paste', (e) => {
      const files = clipboardFiles(e);
      if (files.length) {
        e.preventDefault();
        handleFiles(files);
      }
    });

    window.addEventListener('dragenter', (e) => {
      if (!S.me || !e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
      S.dragDepth += 1;
      $('dropHint').hidden = false;
    });
    window.addEventListener('dragover', (e) => {
      if (!S.me || !e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
      $('dropHint').hidden = false;
    });
    window.addEventListener('dragleave', () => {
      S.dragDepth = Math.max(0, S.dragDepth - 1);
      if (!S.dragDepth) $('dropHint').hidden = true;
    });
    window.addEventListener('drop', (e) => {
      if (!S.me) return;
      e.preventDefault();
      S.dragDepth = 0;
      $('dropHint').hidden = true;
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        handleFiles(e.dataTransfer.files);
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && S.activeId) markRead();
      updateNotifyBanner();
    });

    document.addEventListener('click', () => audioCtx(), { once: true });
    bindLockWatchers();
    bindDesktopBridge();
    window.addEventListener('beforeunload', () => {
      if (S.call && S.socket) S.socket.emit('call:end', { callId: S.call.call.id });
    });

    boot();
  }

  /* Render the shell the moment the DOM exists; everything expensive (session check,
     socket, service worker, media permissions) runs afterwards and never blocks paint. */
  function whenReady(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once: true });
    else fn();
  }
  whenReady(() => {
    try {
      init();
    } catch (err) {
      console.error('[init]', err);
    }
  });
})();
