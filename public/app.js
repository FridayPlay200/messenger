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
    previewReturn: false,
    call: null,
    localStream: null,
    remoteStream: null,
    callTimer: null,
    ringTimer: null,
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
      img.src = url;
      img.alt = '';
      img.draggable = false;
      /* A photo that fails to load must fall back to initials, not leave a blank circle. */
      img.addEventListener('error', () => {
        el._avatarUrl = null;
        el.textContent = initials(name);
      }, { once: true });
      el.appendChild(img);
      return;
    }
    el.textContent = initials(name);
  }

  /* Kept for the places that only have name + colour. */
  function applyAvatar(el, name, color) {
    paintAvatar(el, { displayName: name, color });
  }

  function fmtTime(ts) {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  function fmtListTime(ts) {
    const d = new Date(ts);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return fmtTime(ts);
    return d.toLocaleDateString([], { day: '2-digit', month: '2-digit' });
  }
  function dayKey(ts) { return new Date(ts).toDateString(); }
  function dayLabel(ts) {
    const d = new Date(ts);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return 'Today';
    const y = new Date(now);
    y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return 'Yesterday';
    return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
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
  function timeAgo(ts) {
    if (!ts) return 'offline';
    const diff = Date.now() - ts;
    if (diff < 60000) return 'last seen just now';
    if (diff < 3600000) return 'last seen ' + Math.floor(diff / 60000) + ' min ago';
    if (diff < 86400000) return 'last seen ' + Math.floor(diff / 3600000) + ' h ago';
    return 'last seen ' + new Date(ts).toLocaleDateString();
  }
  function isMobile() { return window.matchMedia('(max-width: 860px)').matches; }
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
    if (m.type === 'system') return m.text || '';
    if (m.type === 'image') return 'Photo';
    if (m.type === 'video') return 'Video';
    if (m.type === 'video_note') return 'Video message';
    if (m.type === 'sticker') return 'Sticker';
    if (m.type === 'voice') return 'Voice message';
    if (m.type === 'audio') return m.media && m.media.name ? m.media.name : 'Audio';
    if (m.type === 'file') return m.media ? m.media.name : 'File';
    if (m.type === 'poll') return 'Poll: ' + plainText(m.poll ? m.poll.question : m.text || '');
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
    try {
      if (kind === 'msg') { tone(1046, 0, 0.09, 0.34); tone(1318, 0.08, 0.12, 0.28); }
      else if (kind === 'join') { tone(523, 0, 0.12, 0.3); tone(784, 0.09, 0.14, 0.26); }
      else if (kind === 'call') { tone(660, 0, 0.18, 0.32); tone(880, 0.2, 0.18, 0.32); }
    } catch (e) { /* ignore */ }
  }

  function notifySupported() {
    return typeof window.Notification !== 'undefined' && window.isSecureContext !== false;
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

  function ownBuild() {
    const script = document.querySelector('script[src*="/app.js"]');
    if (!script) return null;
    const m = /[?&]v=([a-z0-9]+)/i.exec(script.getAttribute('src') || '');
    return m ? m[1] : null;
  }

  function showUpdateBar(version) {
    const el = $('updateBanner');
    if (!el) return;
    el.hidden = false;
    const span = el.querySelector('span');
    if (span) span.textContent = version ? 'New version ' + version + ' — reload' : 'New version — reload';
  }

  async function checkForUpdate() {
    if (!S.me || document.visibilityState !== 'visible') return;
    const mine = ownBuild();
    if (!mine) return;
    try {
      const res = await fetch('/api/version', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || !data.build) return;
      if (data.build !== mine) {
        updateBuild = data;
        showUpdateBar(data.version && data.version !== '0' ? data.version : '');
      }
    } catch (err) { /* offline: nothing to announce */ }
  }

  /* Reloading is not enough on its own: the service worker would serve the shell it cached
     a moment ago. Ask it to skip waiting, then reload once it has handed over. */
  async function applyUpdate() {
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

  function startUpdateWatch() {
    clearInterval(updateTimer);
    updateTimer = setInterval(checkForUpdate, 60000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkForUpdate();
    });
    /* A first check shortly after load catches a tab that was left open across a deploy. */
    setTimeout(checkForUpdate, 8000);
  }

  function updateNotifyBanner() {
    const el = $('notifyBanner');
    if (!el) return;
    el.hidden = !notifySupported() || Notification.permission !== 'default' || !S.me;
  }
  async function subscribeIfPossible() {
    const res = await enablePush();
    if (res.ok) return 'Notifications enabled — you will get them even when Nest is closed';
    if (res.reason === 'disabled') return 'Notifications enabled for this tab only';
    if (res.reason === 'unsupported') return 'Notifications enabled, background push is unsupported here';
    if (res.reason === 'denied') return 'Permission granted, but the browser refused a push subscription';
    return 'Notifications enabled, but background push failed';
  }

  async function requestNotifications() {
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
  async function notifyMessage(chat, message) {
    if (!chat || !message || !message.sender || message.sender.id === S.me.id) return;
    /* The sender chose "send without sound", so the receiver gets the bubble, the badge and
       no banner. The chat-list unread count is bumped by the caller, independent of this. */
    if (message.silent) return;
    if (!notifySupported() || Notification.permission !== 'granted') return;
    const title = chat.title || 'Nest';
    const prefix = chat.type !== 'dm' && message.sender ? message.sender.displayName + ': ' : '';
    const body = (prefix + (summary(message) || 'New message')).slice(0, 180);
    const options = {
      body,
      tag: 'nest-chat-' + chat.id,
      icon: '/icon.svg',
      badge: '/icon.svg',
      data: { chatId: chat.id },
      silent: false,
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
    if (!call || !notifySupported() || Notification.permission !== 'granted') return;
    try {
      S.callNote = new Notification(call.kind === 'video' ? 'Incoming video call' : 'Incoming call', {
        body: call.caller ? call.caller.displayName : 'Nest',
        tag: 'nest-call-' + call.id,
        icon: '/icon.svg',
        silent: true,
      });
    } catch (e) { /* ignore */ }
  }

  function closeCallNote() {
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
    try {
      const chats = Array.from(S.chats.values()).slice(0, 60);
      const messages = {};
      for (const [id, list] of S.messages) messages[id] = list.slice(-40);
      localStorage.setItem(CACHE_KEY, JSON.stringify({
        at: Date.now(),
        me: S.me,
        chats,
        messages,
      }));
    } catch (e) { /* quota or private mode */ }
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
      throw new Error((data && data.error) || 'HTTP ' + res.status);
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
      const data = await api('/api/' + S.authMode, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      saveToken(data.token, remember);
      S.me = data.user;
      $('authPassword').value = '';
      enterApp();
    } catch (err) {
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
    startUpdateWatch();
    connectSocket();
    loadFolders();
    /* Service worker + push + stickers are all non-critical. Deferring them keeps the
       first desktop paint independent of SW installs, VAPID keys and media permissions. */
    scheduleIdle(() => {
      registerServiceWorker();
      if (notifySupported() && Notification.permission === 'granted') enablePush().catch(() => {});
      loadStickerPacks().catch(() => {});
    }, 1200);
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

  let bootRetries = 0;
  let reconnectBootTimer = 0;
  let offlineMode = false;

  async function boot() {
    /* The theme has to be on <body> before anything paints, otherwise a returning user on the
       light theme sees a single dark frame. This is synchronous and reads localStorage only. */
    applyTheme();
    S.token = getStoredToken();
    const params = new URLSearchParams(location.search);
    const wantedChat = Number(params.get('chat'));
    const wantedCall = Number(params.get('call'));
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
      if (wantedChat || wantedCall) {
        history.replaceState(null, '', location.pathname);
        if (wantedChat) setTimeout(() => openChat(wantedChat), 60);
        /* The server replays any call that is still ringing as soon as the socket joins,
           so a notification tap lands in the ring screen without extra client work. */
        if (wantedCall) setTimeout(() => {
          if (S.call) return;
          toast('That call has already ended');
          /* A push tap must not leave the user on the chat list: show the conversation
             the call belonged to so the history entry is visible. */
          if (!S.activeId && wantedChat) openChat(wantedChat);
        }, 2500);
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
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').then((reg) => {
      S.swReg = reg;
      if (reg.waiting) reg.waiting.postMessage({ type: 'skip-waiting' });
    }).catch(() => { /* ignore */ });
    if (!registerServiceWorker.bound) {
      registerServiceWorker.bound = true;
      navigator.serviceWorker.addEventListener('message', (event) => {
        const data = event.data || {};
        if (data.type === 'open-chat' && data.chatId && S.me) openChat(Number(data.chatId));
        if (data.type === 'push-resubscribed' && data.subscription) sendPushSubscription(data.subscription);
      });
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
      return { ok: false, reason: 'unsupported' };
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
      el.src = '/socket.io/socket.io.js';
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
    const socket = io({
      auth: { token: S.token },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 800,
      reconnectionDelayMax: 6000,
      timeout: 20000,
    });
    S.socket = socket;

    socket.on('connect', () => {
      S.connected = true;
      $('connBar').hidden = true;
      $('connBar').textContent = 'Reconnecting…';
      offlineMode = false;
      loadChats();
      if (S.activeId) reloadActive();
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

    socket.on('call:ringing', (payload) => {
      if (S.call) return;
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
    if (!m) return c.type === 'channel' ? 'Channel' : 'No messages yet';
    if (m.type === 'system') return m.text || '';
    const prefix = c.type !== 'dm' && m.sender && m.sender.id !== S.me.id
      ? m.sender.displayName + ': '
      : (m.sender && m.sender.id === S.me.id && c.type !== 'dm' ? 'You: ' : '');
    return prefix + summary(m);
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
      if (chat.isSelf) return 'your cloud';
      if (!chat.other) return '';
      return chat.other.online ? 'online' : timeAgo(chat.other.lastSeen);
    }
    if (chat.type === 'channel') return chat.members.length + ' subscribers';
    return chat.members.length + ' members';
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

    if (p.title.textContent !== (c.title || '')) p.title.textContent = c.title || '';

    if (opts.archive) {
      const n = S.archivedChats.length;
      p.time.textContent = String(n);
      p.time.classList.add('count');
      p.prev.hidden = true;
      return;
    }
    p.time.classList.remove('count');

    if (p.time.textContent !== fmtListTime(chatStamp(c))) p.time.textContent = fmtListTime(chatStamp(c));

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
    updateFolderTabs();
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
    wrap.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.folder === S.folder);
      const n = counts[b.dataset.folder] || 0;
      const label = b.dataset.label || b.textContent;
      b.dataset.label = label;
      b.textContent = label + (b.dataset.folder !== 'all' && n ? ' ' + n : '');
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
      b.dataset.label = (f.icon ? f.icon + ' ' : '') + f.title;
      const n = all.filter((c) => folderMatches(f, c)).length;
      b.textContent = b.dataset.label + (n ? ' ' + n : '');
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
      actions.appendChild(button('Delete', 'danger', async () => {
        if (!confirm('Delete this folder?')) return;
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

  function setFolder(folder) {
    S.folder = folder;
    S.search = '';
    const search = $('searchInput');
    if (search) search.value = '';
    renderChatList(true);
  }


  function renderChatHeader() {
    const chat = S.chats.get(S.activeId);
    if (!chat) return;
    paintAvatar($('chatAvatar'), chat);
    $('chatTitle').textContent = chat.title;
    $('chatSub').textContent = chatSubtitle(chat);
    /* Group calls were built on the server and then hidden here: `!== 'dm'` meant the button
       was display:none in every group, so no user could start one. */
    const callable = chat.type === 'dm' || chat.type === 'group';
    $('callBtn').hidden = !callable;
    $('videoCallBtn').hidden = !callable;
    updateComposerState();
  }

  function updateComposerState() {
    const chat = S.chats.get(S.activeId);
    const readOnly = !!chat && chat.type === 'channel' && chat.role !== 'owner' && chat.role !== 'admin';
    $('composer').hidden = readOnly;
    if (readOnly) {
      $('typing').hidden = true;
      $('replyBar').hidden = true;
    }
  }

  function renderPinned() {
    const bar = $('pinnedBar');
    if (!S.pinned.length) { bar.hidden = true; bar.innerHTML = ''; return; }
    const latest = S.pinned[0];
    bar.hidden = false;
    bar.innerHTML = '';
    bar.appendChild(iconEl('pin'));
    const span = document.createElement('span');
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
    const previous = S.activeId;
    S.activeId = id;
    S.reply = null;
    S.replyQuote = null;
    S.editing = null;
    S.loadingOlder = false;
    clearComposerContext();
    $('input').value = '';
    autosize();
    if (previous && previous !== id) S.draftCache.delete(previous);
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
      copy.textContent = 'Copy';
      copy.addEventListener('click', (e) => {
        e.stopPropagation();
        const raw = code.textContent || '';
        (navigator.clipboard ? navigator.clipboard.writeText(raw) : Promise.reject())
          .then(() => { copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1400); })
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
        name.textContent = m.sender.displayName;
        bubble.appendChild(name);
      }
    }

    if (m.forwardedFrom) {
      const fw = document.createElement('div');
      fw.className = 'fw';
      fw.textContent = 'Forwarded from ' + m.forwardedFrom;
      bubble.appendChild(fw);
    }

    if (m.reply) {
      const quote = document.createElement('div');
      quote.className = 'reply-quote';
      const who = document.createElement('b');
      who.textContent = m.reply.sender;
      const txt = document.createElement('span');
      txt.textContent = m.reply.type === 'text' ? plainText(m.reply.text) : summary(m.reply);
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
      const url = '/media/' + m.media.id;
      if (m.viewOnce === 'consumed') {
        /* The bytes are still on disk but this reader has already opened them once. Say so
           instead of drawing a broken image or, worse, serving it again. */
        const box = document.createElement('div');
        box.className = 'view-once spent';
        box.innerHTML = icon('clock') + '<span>Opened</span>';
        wrap.appendChild(box);
      } else if (m.viewOnce === 'opened') {
        /* Mid-open: the POST is in flight, so no second tap and no flash of the burned tile. */
        const box = document.createElement('div');
        box.className = 'view-once spent';
        box.innerHTML = '<span class="spin"></span><span>Opening…</span>';
        wrap.appendChild(box);
      } else if (m.viewOnce) {
        wrap.appendChild(buildViewOnce(m, url));
      } else if (m.media.kind === 'image') {
        const img = document.createElement('img');
        img.src = url;
        img.alt = m.media.name || 'image';
        img.loading = 'lazy';
        img.addEventListener('click', (e) => {
          e.stopPropagation();
          openLightbox(url);
        });
        img.addEventListener('load', () => { if (isNearBottom()) scrollBottom(false); });
        wrap.appendChild(img);
      } else if (m.media.kind === 'video') {
        wrap.appendChild(buildVideoPlayer(url, m.media));
      } else if (m.media.kind === 'video_note') {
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
          st.alt = 'sticker';
          st.loading = 'lazy';
        }
        wrap.classList.add('sticker-wrap');
        wrap.appendChild(st);
      } else if (m.media.kind === 'voice') {
        wrap.appendChild(buildAudioPlayer(url, m.media, {
          voice: true,
          title: m.sender ? 'Voice message · ' + m.sender.displayName : 'Voice message',
          artist: (S.chats.get(m.chatId) || {}).title || 'Nest',
        }));
      } else if (m.media.kind === 'audio' || /^audio\//.test(m.media.mime || '')) {
        const title = document.createElement('div');
        title.className = 'audio-title';
        title.textContent = m.media.name || 'Audio';
        wrap.appendChild(title);
        wrap.appendChild(buildAudioPlayer(url, m.media, {
          audio: true,
          title: m.media.name || 'Audio',
          artist: m.sender ? m.sender.displayName : 'Nest',
        }));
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
          img.alt = 'sticker';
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
        chip.setAttribute('aria-label', 'Reaction ' + (r.emoji.indexOf('sticker:') === 0 ? 'sticker' : r.emoji) + ', ' + r.users.length);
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
    if (m.editedAt) {
      const ed = document.createElement('span');
      ed.textContent = 'edited';
      meta.appendChild(ed);
    }
    const time = document.createElement('span');
    time.textContent = fmtTime(m.createdAt);
    meta.appendChild(time);
    if (out) {
      const ticks = document.createElement('span');
      ticks.className = 'ticks' + (m.failed ? ' failed' : '');
      ticks.innerHTML = icon(m.failed ? 'refresh' : m.pending ? 'clock' : 'check');
      if (!m.pending && !m.failed) ticks.classList.add('read');
      if (m.failed) {
        ticks.title = 'Not sent — tap to retry';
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
    menu.title = 'Message actions';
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
    box.innerHTML = icon('clock') + '<span>' + (own ? 'View once · sent' : 'View once') + '</span>';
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

    const top = Math.max(1, ...poll.options.map((o) => o.votes));
    for (const opt of poll.options) {
      /* The server sends `mine` per reader, so an anonymous poll still marks your own choice
         without telling the client who else voted. Older servers only sent `voters`. */
      const mine = typeof opt.mine === 'boolean'
        ? opt.mine
        : (!!opt.voters && opt.voters.indexOf(S.me.id) >= 0);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'poll-opt' + (mine ? ' mine' : '');
      const fill = document.createElement('i');
      fill.style.width = poll.options.length ? Math.round((opt.votes / top) * 100) + '%' : '0%';
      const label = document.createElement('span');
      label.className = 'poll-label';
      label.textContent = opt.text;
      const count = document.createElement('span');
      count.className = 'poll-count';
      count.textContent = String(opt.votes);
      row.appendChild(fill);
      row.appendChild(label);
      row.appendChild(count);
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
        } catch (err) {
          toast(err.message);
          row.disabled = false;
        }
      });
      box.appendChild(row);
    }

    const foot = document.createElement('div');
    foot.className = 'poll-foot';
    const bits = [];
    bits.push(poll.totalVoters + (poll.totalVoters === 1 ? ' vote' : ' votes'));
    if (poll.multiple) bits.push('multiple choice');
    if (poll.anonymous) bits.push('anonymous');
    foot.textContent = bits.join(' · ');
    box.appendChild(foot);
    return box;
  }

  /* Composer for a new poll: question plus 2–10 options. */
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
      });
      inputs.push(input);
      row.appendChild(input);
      row.appendChild(del);
      opts.appendChild(row);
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

    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(button('Cancel', 'ghost', closeModal));
    actions.appendChild(button('Create poll', 'primary', async () => {
      const question = q.value.trim();
      const labels = inputs.map((i) => i.value.trim()).filter(Boolean);
      if (!question) return toast('Add a question');
      if (labels.length < 2) return toast('Add at least two options');
      closeModal();
      const chatId = S.activeId;
      try {
        const res = await api('/api/chats/' + chatId + '/messages', {
          method: 'POST',
          body: JSON.stringify({
            type: 'poll',
            text: question,
            pollOptions: labels,
            multiple: multiInput.checked,
            anonymous: anonInput.checked,
          }),
        });
        if (res.message) onMessageNew({ chatId, message: res.message });
        toast('Poll created');
      } catch (err) { toast(err.message); }
    }));
    card.appendChild(actions);
    openModal(card);
    setTimeout(() => q.focus(), 30);
  }

  /* ------------------------------------------------------------------ */
  /* theme, accent and wallpaper                                         */
  /* ------------------------------------------------------------------ */
  /* Settings live in localStorage, not the database: they are per-device and applying them
     must not wait for the network on a cold start. */
  const THEME_KEY = 'nest_theme';
  const WALL_KEY = 'nest_wallpaper';
  const ACCENT_KEY = 'nest_accent';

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
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#f4f6f9' : '#0b1118');
    const scheme = document.querySelector('meta[name="color-scheme"]');
    if (scheme) scheme.setAttribute('content', theme === 'light' ? 'light' : 'dark');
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
    [['dark', 'Dark'], ['light', 'Light']].forEach(([id, label]) => {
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
      b.title = a.name;
      b.setAttribute('aria-label', a.name);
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
      b.title = w.name;
      b.setAttribute('aria-label', w.name);
      b.style.backgroundImage = w.css === 'none' ? 'none' : w.css;
      if (w.id === 'none') b.textContent = 'None';
      b.addEventListener('click', () => {
        writeSetting(WALL_KEY, w.id);
        applyTheme();
        walls.querySelectorAll('.wall').forEach((x) => x.classList.toggle('active', x === b));
      });
      walls.appendChild(b);
    }
    card.appendChild(walls);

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
    const list = S.messages.get(S.activeId) || [];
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
      inner.appendChild(buildMessage(m, isGrouped(prev, m), tailAt(list, i)));
      prev = m;
    }
    updateTicks();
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

  function replaceNode(m) {
    const old = findNode(m);
    const arr = S.messages.get(S.activeId) || [];
    const idx = arr.findIndex((x) => String(x.id) === String(m.id) ||
      (m.clientId && x.clientId === m.clientId));
    const prev = idx > 0 ? arr[idx - 1] : null;
    if (old) old.replaceWith(buildMessage(m, isGrouped(prev, m), tailAt(arr, idx)));
    else appendMessage(m);
    updateTicks();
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
        ticks.title = 'Not sent — tap to retry';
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
    btn.title = 'Play';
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
    speed.title = 'Playback speed';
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
      btn.title = 'Pause';
      setMediaSession(audio, {
        title: opts.title || 'Voice message',
        artist: opts.artist || 'Nest',
        artwork: opts.artwork || [],
        onSeek: (t) => { try { audio.currentTime = t; } catch (e) { /* ignore */ } },
      });
    });
    audio.addEventListener('pause', () => {
      btn.innerHTML = icon('play');
      btn.title = 'Play';
      if ('mediaSession' in navigator && navigator.mediaSession.playbackState === 'playing') {
        navigator.mediaSession.playbackState = 'paused';
      }
    });
    audio.addEventListener('ended', () => {
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'none';
    });
    audio.addEventListener('error', () => {
      btn.innerHTML = icon('play');
      time.textContent = 'error';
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

    return wrap;
  }

  function buildVideoPlayer(url, media) {
    const wrap = document.createElement('div');
    wrap.className = 'video-player';
    wrap.addEventListener('pointerdown', (e) => e.stopPropagation());

    const video = document.createElement('video');
    video.src = url;
    video.playsInline = true;
    video.preload = 'metadata';
    if (media && media.width && media.height) {
      video.style.aspectRatio = media.width + ' / ' + media.height;
    }

    const overlay = document.createElement('div');
    overlay.className = 'vp-overlay';
    const big = document.createElement('button');
    big.type = 'button';
    big.className = 'vp-big';
    big.title = 'Play';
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
    play.title = 'Play video message';
    const badge = document.createElement('span');
    badge.className = 'vn-badge';
    badge.innerHTML = icon('play');
    badge.querySelector('svg').classList.add('fill');
    play.appendChild(badge);

    const mute = document.createElement('button');
    mute.type = 'button';
    mute.className = 'vn-mute';
    mute.title = 'Mute';
    mute.innerHTML = icon('volume');

    const time = document.createElement('span');
    time.className = 'vn-time';
    time.textContent = fmtClock(media && media.duration ? media.duration : 0);

    /* Tap the circle to expand (unmute + play); tap again or the corner button to collapse. */
    const collapse = document.createElement('button');
    collapse.type = 'button';
    collapse.className = 'vn-collapse';
    collapse.title = 'Collapse';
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
        mute.title = 'Mute';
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
        mute.title = 'Unmute';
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
      mute.title = video.muted ? 'Unmute' : 'Mute';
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
    card.title = 'Open preview';

    const ic = document.createElement('div');
    ic.className = 'file-icon';
    ic.innerHTML = icon(fileIconFor(media));
    ic.querySelector('svg').classList.remove('ic');
    ic.querySelector('svg').classList.add('ic');

    const meta = document.createElement('div');
    meta.className = 'file-meta';
    const name = document.createElement('div');
    name.className = 'file-name';
    name.textContent = media.name || 'File';
    const size = document.createElement('div');
    size.className = 'file-size';
    size.textContent = fmtSize(media.size);
    meta.appendChild(name);
    meta.appendChild(size);

    const dl = document.createElement('button');
    dl.type = 'button';
    dl.className = 'icon-btn';
    dl.title = 'Download';
    dl.innerHTML = icon('download');
    dl.addEventListener('click', (e) => {
      e.stopPropagation();
      const a = document.createElement('a');
      a.href = '/media/' + media.id;
      a.download = media.name || 'file';
      document.body.appendChild(a);
      a.click();
      a.remove();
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
    title.textContent = media.name || 'File';
    card.appendChild(title);
    const subtitle = document.createElement('p');
    subtitle.className = 'muted';
    subtitle.style.marginTop = '-6px';
    subtitle.textContent = fmtSize(media.size) + (media.mime ? ' · ' + media.mime : '');
    card.appendChild(subtitle);

    if (media.kind === 'image') {
      const img = document.createElement('img');
      img.src = url;
      img.alt = media.name || 'image';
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
      pre.textContent = 'Loading…';
      card.appendChild(pre);
      try {
        const res = await fetch(url, {
          headers: S.token ? { Authorization: 'Bearer ' + S.token } : {},
        });
        if (!res.ok) throw new Error('Preview failed');
        const text = await res.text();
        pre.textContent = text.slice(0, 250000) + (text.length > 250000 ? '\n\n… preview truncated' : '');
      } catch (err) {
        pre.textContent = 'Could not load text preview. Download the file instead.';
      }
    } else {
      const box = document.createElement('div');
      box.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:10px;padding:24px 10px;color:var(--muted)';
      box.innerHTML = icon(fileIconFor(media));
      box.querySelector('svg').style.cssText = 'width:54px;height:54px';
      const p = document.createElement('p');
      p.textContent = 'Preview is not available for this type.';
      box.appendChild(p);
      card.appendChild(box);
    }

    const actions = document.createElement('div');
    actions.className = 'actions';
    const dl = document.createElement('a');
    dl.className = 'btn ghost';
    dl.href = url;
    dl.download = media.name || 'file';
    dl.innerHTML = icon('download') + ' Download';
    dl.style.textDecoration = 'none';
    actions.appendChild(dl);
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card, true);
  }

  function downloadMedia(url, name) {
    const a = document.createElement('a');
    a.href = url;
    a.download = name || 'file';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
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
        toast((file.name || 'File') + ' is too large (max ' + fmtSize(limit) + ')');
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
    if (!S.pending.length) return;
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
      name.textContent = item.name || 'File';
      const size = document.createElement('div');
      size.className = 'preview-size';
      size.textContent = fmtSize(item.size) + (item.duration ? ' · ' + fmtDuration(item.duration) : '');
      info.appendChild(name);
      info.appendChild(size);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'preview-remove';
      remove.title = 'Remove';
      remove.innerHTML = icon('x');
      remove.addEventListener('click', () => {
        S.pending = S.pending.filter((p) => p.id !== item.id);
        if (item.url) URL.revokeObjectURL(item.url);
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
    if (previous) caption.value = previous.value;
    card.appendChild(caption);

    /* View-once applies to the attachment, so it belongs on the preview card, not in the
       attach sheet. Turning it on for text-only messages is meaningless and is refused
       server-side anyway. */
    const onceOnly = S.pending.every((p) => p.kind === 'image' || p.kind === 'video');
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

    const actions = document.createElement('div');
    actions.className = 'preview-actions';
    const more = button('Add more', 'ghost', () => $('fileInput').click());
    const spacer = document.createElement('span');
    spacer.className = 'spacer';
    const cancel = button('Cancel', '', () => {
      closeModal();
      S.pending.forEach((p) => { if (p.url) URL.revokeObjectURL(p.url); });
      S.pending = [];
    });
    const send = button('Send', 'primary', sendPending);
    actions.appendChild(more);
    actions.appendChild(spacer);
    actions.appendChild(cancel);
    actions.appendChild(send);
    card.appendChild(actions);

    openModal(card);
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
    };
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
    const pendingRow = showOutgoingPlaceholder(label);
    S.uploading += 1;
    try {
      const media = await uploadMedia(blob, kind, name, extra);
      await sendMediaMessage(media, kind === 'voice' ? 'voice' : kind === 'video_note' ? 'video_note' : kind, '', null, chatId, opts || null);
    } catch (err) {
      toast(label + ': ' + (err.message || 'upload failed'));
    } finally {
      S.uploading -= 1;
      removeOutgoingPlaceholder(pendingRow);
    }
  }

  /* A tiny "Uploading…" bubble so a slow 3G upload is visibly in progress instead of looking
     like the message vanished. It is removed as soon as the real message arrives. */
  function showOutgoingPlaceholder(label) {
    const inner = $('messagesInner');
    if (!inner) return null;
    const row = document.createElement('div');
    row.className = 'msg out pending-upload';
    row.innerHTML = '<div class="bubble"><span class="spin"></span> Uploading ' +
      esc(label.toLowerCase()) + '…</div>';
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
    /* Captured before the loop clears composer state: every attachment in one batch keeps
       the flags that were on the preview card when Send was tapped. */
    const flags = takeComposerFlags();
    S.pending = [];
    closeModal();
    clearComposerContext();
    const chatId = S.activeId;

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
        const media = await uploadMedia(blob, kind, name, extra);
        await sendMediaMessage(media, type, i === 0 ? caption : '', i === 0 && reply ? reply.id : null, chatId, flags);
      } catch (err) {
        toast((item.name || 'File') + ': ' + (err.message || 'Upload failed'));
      } finally {
        if (item.url) URL.revokeObjectURL(item.url);
        S.uploading -= 1;
      }
    }
    toast(items.length === 1 ? 'Sent' : 'Sent ' + items.length + ' attachments');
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
      $('replyTitle').textContent = 'Reply to ' + S.reply.sender.displayName;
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
  const COMPOSER = { effect: null, silent: false, scheduleAt: null, viewOnce: false };

  /* Read the per-send switches and clear them in one place. A batch of attachments keeps the
     flags it was composed with; the next message starts neutral. */
  function takeComposerFlags() {
    const flags = { silent: COMPOSER.silent, effect: COMPOSER.effect, viewOnce: COMPOSER.viewOnce };
    COMPOSER.silent = false;
    COMPOSER.effect = null;
    COMPOSER.viewOnce = false;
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
     round trip each time. The cache is only ever filled from the server. */
  async function applyDraft(chatId) {
    try {
      let draft = S.draftCache.get(chatId);
      if (draft === undefined) {
        const data = await api('/api/drafts');
        for (const d of data.drafts || []) S.draftCache.set(d.chatId, d);
        draft = S.draftCache.get(chatId) || null;
        if (S.activeId !== chatId) return;
      }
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
      const url = prompt('Link address', 'https://');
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
  async function applyDraft(chatId) {
    try {
      const data = await api('/api/drafts');
      if (S.activeId !== chatId) return;
      const draft = (data.drafts || []).find((d) => d.chatId === chatId);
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
      b.innerHTML = '<span class="fx-emoji">' + emoji + '</span><span>' + label + '</span>';
      b.addEventListener('click', () => {
        COMPOSER.effect = id;
        $('sendBtn').classList.add('effect');
        $('sendBtn').title = label + ' effect — send now';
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
      /* Arm nothing when there is nothing to send: leaving scheduleAt set would silently park
         the user's next message instead of sending it. */
      if (!$('input').value.trim()) return toast('Type the message first');
      COMPOSER.scheduleAt = at;
      closeModal();
      sendText();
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
      if (item.effect) marks.push('<span>' + esc(EFFECT_LABEL[item.effect] || item.effect) + '</span>');
      if (item.quoteText) marks.push('<span>quoting “' + esc(item.quoteText.slice(0, 40)) + '”</span>');
      const body = document.createElement('div');
      body.className = 'grow';
      body.innerHTML = '<div>' + esc(item.text ? plainText(item.text) : 'Media') + '</div>' +
        (marks.length ? '<div class="sched-marks">' + marks.join(' ') + '</div>' : '') +
        '<div class="muted">' + esc(chat ? chat.title : 'Chat') + ' · ' +
        new Date(item.sendAt).toLocaleString() + '</div>';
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

    if (S.editing) {
      const target = S.editing;
      try {
        await api('/api/messages/' + target.id, {
          method: 'PATCH',
          body: JSON.stringify({ text, entities: parsed.entities }),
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
      entities: parsed.entities,
      silent,
      effect,
      reply: reply ? {
        id: reply.id,
        seq: reply.seq,
        text: reply.text,
        type: reply.type,
        sender: reply.sender.displayName,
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
            entities: parsed.entities,
            replyTo: reply ? reply.id : null,
            clientId,
            silent,
            effect,
            quoteText: temp.quoteText,
            scheduledAt,
          }),
        });
        removeFromLocal(temp.id);
        toast('Scheduled for ' + new Date(scheduledAt).toLocaleString());
      } catch (err) {
        removeFromLocal(temp.id);
        toast(err.message);
      }
      return;
    }

    const payload = {
      type: 'text', text, entities: parsed.entities,
      replyTo: reply ? reply.id : null, clientId, silent, effect,
      quoteText: temp.quoteText,
    };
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
    btn.title = S.recMode === 'video'
      ? 'Hold to record a video message; tap to switch to voice'
      : 'Hold to record a voice message; tap to switch to video';
    const hint = $('recHint');
    if (hint) hint.textContent = S.recMode === 'video' ? 'Hold for video' : 'Hold for voice';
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
    paintRecProgress(rec, elapsed, max);
    if (elapsed >= max) {
      if (rec.mode === 'video') autoStopVideoNote();
      else finishRecord(true);
    }
  }

  /* The ring is drawn with stroke-dashoffset so it animates on the compositor instead of
     repainting the canvas every frame. */
  function paintRecProgress(rec, elapsed, max) {
    const ring = $('recRing');
    if (!ring) return;
    const circle = ring.querySelector('circle.progress');
    if (!circle) return;
    const ratio = Math.max(0, Math.min(1, elapsed / max));
    const circumference = 2 * Math.PI * 26;
    circle.style.strokeDasharray = String(circumference);
    circle.style.strokeDashoffset = String(circumference * (1 - ratio));
    /* Three stages, not two: green while there is time, amber as a warning, red when the
       clip is about to close itself. */
    ring.classList.toggle('warn', rec.mode === 'video' && ratio > 0.62);
    ring.classList.toggle('danger', rec.mode === 'video' && ratio > 0.86);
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
    $('recordBar').hidden = false;
    $('composer').classList.add('recording');
    $('recPreview').hidden = mode !== 'video';
    $('recWave').hidden = mode === 'video';
    $('recFlip').hidden = mode !== 'video' || !isMobile();
    $('recLock').hidden = true;
    $('recTime').textContent = mode === 'video' ? fmtDur(REC_MAX_VIDEO) : '0:00';
    $('recTime').classList.remove('warn');
    $('recCancel').hidden = false;
    $('recSend').hidden = false;
    const ring = $('recRing');
    if (ring) {
      ring.classList.remove('warn');
      const circle = ring.querySelector('circle.progress');
      if (circle) circle.style.strokeDashoffset = '163.4';
    }
  }

  function hideRecBar() {
    $('recordBar').hidden = true;
    $('composer').classList.remove('recording');
    $('recPreview').hidden = true;
    $('recWave').hidden = false;
    $('recPreviewVideo').srcObject = null;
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
    attachRecAnalyser(stream);
    watchRecLevels();
    if (rec.mode === 'video') {
      const preview = $('recPreviewVideo');
      /* Show the real camera feed in the bar preview; the canvas owns the recording. */
      if (preview) preview.srcObject = stream;
    }
    rec.timer = setInterval(paintRecTimer, 400);
    paintRecTimer();
    if (rec.mode === 'video') $('recFlip').hidden = !isMobile();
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
        openVideoReview(blob, {
          duration: dur,
          width: side || settings.width || 480,
          height: side || settings.height || 480,
          ext,
        });
      } else {
        if (blob.size < 1200) return toast('Recording too short');
        const ext = type.indexOf('ogg') >= 0 ? 'ogg' : type.indexOf('mp4') >= 0 ? 'm4a' : 'webm';
        const waveform = resample(S.recWaveform, 48).map((v) => Math.max(4, Math.min(100, Math.round(v))));
        /* Voice sends immediately: there is nothing to review that the waveform in the chat
           does not already show. Only the video note gets a review screen, because its
           framing is worth one look before it is permanent. */
        sendRecordedBlob(blob, 'voice', 'voice.' + ext, { duration: dur, waveform });
      }
    };
    try { recorder.stop(); } catch (e) { /* already stopped */ }
  }

  function openVideoReview(blob, meta) {
    const url = URL.createObjectURL(blob);
    const card = document.createElement('div');
    card.className = 'vn-review';

    const stage = document.createElement('div');
    stage.className = 'vn-review-stage';
    const video = document.createElement('video');
    video.src = url;
    video.className = 'vn-review-video';
    video.playsInline = true;
    video.loop = true;
    video.autoplay = true;
    video.muted = false;
    stage.appendChild(video);

    const bar = document.createElement('div');
    bar.className = 'vn-review-bar';
    const timer = document.createElement('span');
    timer.className = 'vn-review-time';
    timer.textContent = fmtDur(meta.duration);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn danger';
    del.textContent = 'Delete';
    const send = document.createElement('button');
    send.type = 'button';
    send.className = 'btn primary';
    send.textContent = 'Send';
    bar.appendChild(timer);
    bar.appendChild(del);
    bar.appendChild(send);

    card.appendChild(stage);
    card.appendChild(bar);
    openModal(card, true);

    let done = false;
    const finish = (sendIt) => {
      if (done) return;
      done = true;
      try { video.pause(); } catch (e) { /* ignore */ }
      closeModal();
      URL.revokeObjectURL(url);
      if (!sendIt) return toast('Video message deleted');
      sendRecordedBlob(blob, 'video_note', 'video-message.' + (meta.ext || 'webm'), {
        duration: meta.duration,
        width: meta.width,
        height: meta.height,
      });
    };
    del.addEventListener('click', () => finish(false));
    send.addEventListener('click', () => finish(true));
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') finish(false);
      if (e.key === 'Enter') finish(true);
    });
    setTimeout(() => send.focus(), 60);
  }

  function setRecLocked(on) {
    if (!S.rec) return;
    S.rec.locked = !!on;
    $('recordBar').classList.toggle('locked', !!on);
    $('recLock').hidden = !on;
    $('recBtn').classList.toggle('locked', !!on);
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
      const preview = $('recPreviewVideo');
      if (preview) preview.srcObject = camera;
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
    if (window.matchMedia('(max-width: 860px)').matches) {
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
      if (!window.matchMedia('(min-width: 861px)').matches) return;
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
    more.title = 'Any emoji or sticker';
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
    }
  }

  /* ------------------------------------------------------------------ */
  /* modals                                                              */
  /* ------------------------------------------------------------------ */
  function openModal(node, wide) {
    const card = $('modalCard');
    card.innerHTML = '';
    card.classList.toggle('wide', !!wide);
    if (typeof node === 'string') card.innerHTML = node;
    else card.appendChild(node);
    $('modal').hidden = false;
  }
  function closeModal() {
    $('modal').hidden = true;
    $('modalCard').innerHTML = '';
    $('modalCard').classList.remove('wide');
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
          txt.innerHTML = '<div>' + esc(u.displayName) + '</div><div class="muted">@' +
            esc(u.username) + (u.online ? ' · online' : '') + '</div>';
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
    menu.appendChild(document.createElement('hr'));
    menu.appendChild(item('trash', 'Clear for me', {}, () => clearChatHistory('me')));
    /* Only offer "for everyone" where the server would allow it: a DM participant, or an
       admin of a group. Offering it and then failing with 403 is worse than not showing it. */
    if (chat.type === 'dm' || chat.role === 'owner' || chat.role === 'admin') {
      menu.appendChild(item('eraser', 'Clear for everyone', { danger: true }, () => clearChatHistory('all')));
    }
    menu.appendChild(item('x', chat.type === 'dm' || chat.role === 'owner' ? 'Delete chat' : 'Leave chat', { danger: true }, () => {
      const label = chat.type === 'dm' || chat.role === 'owner' ? 'Delete this chat for everyone?' : 'Leave this chat?';
      if (!confirm(label)) return;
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
    if (window.matchMedia('(max-width: 860px)').matches) return; /* CSS pins it as a sheet */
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
    if (!confirm(question)) return;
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

  /* In-chat search: a small sheet listing matches; tapping one jumps to that message. */
  function openChatSearch() {
    const card = document.createElement('div');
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
    const av = document.createElement('div');
    av.className = 'avatar xl';
    paintAvatar(av, user);
    const meta = document.createElement('div');
    meta.className = 'profile-meta';
    meta.innerHTML = '<div class="profile-name">' + esc(user.displayName) + '</div>' +
      '<div class="muted">@' + esc(user.username) + '</div>' +
      '<div class="profile-status ' + (user.online ? 'on' : '') + '">' +
      (user.online ? 'online' : timeAgo(user.lastSeen)) + '</div>';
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
    card.appendChild(actions);

    /* Shared media tabs. Empty tabs stay visible with a count so the layout never jumps. */
    const tabs = document.createElement('div');
    tabs.className = 'profile-tabs';
    const panes = document.createElement('div');
    panes.className = 'profile-media';
    const groups = [
      ['photo', 'Photos'],
      ['video', 'Videos'],
      ['voice', 'Voice'],
      ['file', 'Files'],
    ];
    let active = 'photo';
    const renderPane = () => {
      tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.k === active));
      panes.innerHTML = '';
      const items = (data.media && data.media[active]) || [];
      if (!items.length) {
        const p = document.createElement('p');
        p.className = 'muted';
        p.textContent = 'Nothing shared yet';
        panes.appendChild(p);
        return;
      }
      const grid = document.createElement('div');
      grid.className = 'media-grid';
      for (const item of items) {
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'media-cell';
        if (active === 'photo') {
          const img = document.createElement('img');
          img.src = item.url;
          img.loading = 'lazy';
          img.alt = '';
          cell.appendChild(img);
          cell.addEventListener('click', () => openLightbox(item.url));
        } else {
          cell.innerHTML = '<svg class="ic"><use href="#i-' +
            (active === 'video' ? 'video' : active === 'voice' ? 'mic' : 'file') + '"></use></svg>' +
            '<span>' + esc(item.name || (active === 'voice' ? 'Voice message' : 'File')) + '</span>';
          cell.addEventListener('click', () => {
            if (active === 'voice' || active === 'video') window.open(item.url, '_blank');
            else downloadMedia(item.url, item.name);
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
      const count = ((data.media && data.media[key]) || []).length;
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
    info.innerHTML = '<div style="font-weight:650">' + esc(chat.title) + '</div>' +
      '<div class="muted">' + (chat.type === 'dm' ? '@' + esc(chat.other ? chat.other.username : '') : esc(chat.type)) + '</div>';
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
        name.innerHTML = '<div>' + esc(m.displayName) + (m.id === S.me.id ? ' (you)' : '') + '</div>' +
          '<div class="muted">@' + esc(m.username) + ' · ' + esc(m.role) + '</div>';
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
        if (!confirm('Delete this chat for everyone?')) return;
        api('/api/chats/' + chat.id, { method: 'DELETE' }).then(() => {
          closeModal();
          if (S.activeId === chat.id) closeChat();
        }).catch((err) => toast(err.message));
      }));
    } else {
      actions.appendChild(button('Leave chat', 'danger', () => {
        if (!confirm('Leave this chat?')) return;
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
      const txt = document.createElement('div');
      txt.className = 'grow';
      txt.innerHTML = '<div class="muted">' + esc(m.sender.displayName) + '</div><div>' + esc(summary(m)) + '</div>';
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
      img.onload = () => buildAvatarEditor(img, url, (result) => {
        URL.revokeObjectURL(url);
        resolve(result);
        if (onDone) onDone(result);
      }, () => {
        URL.revokeObjectURL(url);
        resolve(null);
      });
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
    handle.textContent = '@' + S.me.username;
    card.appendChild(handle);

    const nameInput = document.createElement('input');
    nameInput.value = S.me.displayName;
    nameInput.maxLength = 40;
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
    actions.appendChild(button('Scheduled messages', '', openScheduledList));
    actions.appendChild(button('Log out', 'danger', logout));
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* profile music + global mini-player                                  */
  /* ------------------------------------------------------------------ */
  /* One <audio> element for the whole app, so navigating between chats and profiles never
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
    if (title && title.textContent !== track.name) title.textContent = track.name || 'Pinned track';
    const who = track.displayName ? track.displayName + "'s profile" : 'Profile track';
    const label = track.duration ? who + ' · ' + fmtTrackTime(track.duration) : who;
    if (sub && sub.textContent !== label) sub.textContent = label;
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

  /* The small player inside a profile: title, artist line and a play/pause button. */
  function buildTrackBar(track, owner) {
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
    t.textContent = track.name || 'Pinned track';
    const sub = document.createElement('div');
    sub.className = 'pt-sub';
    sub.textContent = owner ? owner + ' · profile music' : 'Profile music';
    meta.appendChild(t);
    meta.appendChild(sub);
    play.addEventListener('click', () => {
      const same = S.miniTrack && S.miniTrack.id === track.id;
      if (same) toggleMiniPlay();
      else playTrack(Object.assign({}, track, { displayName: owner }));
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
    if (current) wrap.appendChild(buildTrackBar(current, 'You'));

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
    const box = $('pipCall');
    if (!box || box.hidden) return;
    const s = S.call;
    let status;
    if (s.phase === 'ringing') status = 'Ringing…';
    else if (s.phase === 'incoming') status = 'Incoming…';
    else if (s.phase === 'connecting') status = 'Connecting…';
    else status = fmtDur((Date.now() - (s.startedAt || Date.now())) / 1000);
    if (s.call.group) status = s.call.joinedCount + ' on the call · ' + status;
    const el = $('pipStatus');
    if (el && el.textContent !== status) el.textContent = status;
  }

  /* Who the call is "about": the peer in a 1:1, the group in a group call. */
  function callPeerName(session) {
    const call = session.call;
    if (call.group) {
      const chat = S.chats.get(call.chatId);
      return { name: (chat && chat.title) || 'Group call', color: (chat && chat.color) || '#3a6f9e' };
    }
    const other = (session.role === 'caller' ? call.callee : call.caller) || call.caller;
    return { name: other ? other.displayName : 'Call', color: other ? other.color : '#3a6f9e' };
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
      status = (isVideo ? 'Incoming video call' : 'Incoming call') + '…';
      if (group) status = peer.name + ' · ' + status;
    } else if (session.phase === 'ringing') {
      status = group ? 'Calling ' + ((call.participants || []).length - 1) + ' people…' : 'Ringing…';
    } else if (session.phase === 'connecting') {
      status = 'Connecting…';
    } else if (session.phase === 'active') {
      status = fmtDur((Date.now() - (session.startedAt || Date.now())) / 1000);
      if (group) status = call.joinedCount + ' on the call · ' + status;
    } else if (session.phase === 'failed') {
      status = 'Call failed';
    }
    const statusEl = $('callStatus');
    if (statusEl.textContent !== status) statusEl.textContent = status;
    statusEl.classList.toggle('warn', session.phase === 'failed');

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
      /* One button that opens a device picker, instead of a blind earpiece/speaker toggle. */
      if (audioOutputSupported()) {
        add('volume', 'Audio', {}, openOutputSheet);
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
      if (parts.name.textContent !== (mine ? 'You' : p.displayName)) {
        parts.name.textContent = mine ? 'You' : p.displayName;
      }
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
     call: the remote mix, each per-peer <audio>, and an incoming ringtone. */
  async function applyOutput(deviceId) {
    S.outputDeviceId = deviceId || null;
    const jobs = [applySinkTo($('remoteAudio'), deviceId)];
    for (const [, el] of S.peerAudio) jobs.push(applySinkTo(el, deviceId));
    await Promise.all(jobs);
    if (S.outputSheetOpen) renderOutputSheet();
  }

  /* Pick the best device automatically: a wired/Bluetooth headset when one is plugged in,
     otherwise the speaker. Called on call start and whenever the device list changes, so
     plugging in earbuds mid-call moves the audio without the user pressing anything.
     An explicit choice the user made earlier wins while that device is still connected —
     otherwise the app would undo it on every call. */
  async function autoRoute(kind) {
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
    if (d.label) return d.label;
    if (!d.deviceId || d.deviceId === 'default') return 'System default';
    return 'Audio device';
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
    if (!audioOutputSupported()) return toast('Use your phone volume buttons');
    S.audioOutputs = await listAudioOutputs();
    S.outputSheetOpen = true;
    renderOutputSheet();
    $('outputWrap').hidden = false;
  }

  function closeOutputSheet() {
    S.outputSheetOpen = false;
    $('outputWrap').hidden = true;
  }

  function startCallTimer() {
    clearInterval(S.callTimer);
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
      paintAvatar($('profileBtn'), S.me);
      if (!S.miniTrack && S.me.pinnedTrack) { /* do not autoplay; just keep the field fresh */ }
    }
    for (const chat of S.chats.values()) {
      const m = chat.members.find((x) => x.id === user.id);
      if (m) {
        m.displayName = user.displayName;
        m.color = user.color;
        m.avatarUrl = user.avatarUrl || null;
      }
      if (chat.other && chat.other.id === user.id) {
        chat.other.displayName = user.displayName;
        chat.other.color = user.color;
        chat.other.avatarUrl = user.avatarUrl || null;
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
  /* wiring                                                              */
  /* ------------------------------------------------------------------ */
  function cancelPending() {
    S.pending.forEach((p) => { if (p.url) URL.revokeObjectURL(p.url); });
    S.pending = [];
  }

  function init() {
    $('authForm').addEventListener('submit', submitAuth);
    document.querySelectorAll('#authTabs button').forEach((b) => {
      b.addEventListener('click', () => setAuthMode(b.dataset.mode));
    });

    $('newChatBtn').addEventListener('click', openNewChat);
    $('emptyNewBtn').addEventListener('click', openNewChat);
    $('profileBtn').addEventListener('click', openProfile);
    $('backBtn').addEventListener('click', closeChat);
    $('chatMenuBtn').addEventListener('click', openChatMenu);
    $('chatAvatar').addEventListener('click', openChatProfile);
    $('callBtn').addEventListener('click', () => startCall('audio'));
    $('videoCallBtn').addEventListener('click', () => startCall('video'));
    $('notifyBanner').addEventListener('click', requestNotifications);
    $('updateBanner').addEventListener('click', applyUpdate);

    $('searchInput').addEventListener('input', (e) => {
      S.search = e.target.value;
      renderChatList(true);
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
    $('recFlip').addEventListener('click', flipRecCamera);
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
          $('sendBtn').title = COMPOSER.silent ? 'Silent send — no sound' : 'Send (hold to pick an effect)';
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
        if (S.pending.length) cancelPending();
        closeModal();
      }
    });

    /* Escape closes whatever is on top: the chat menu, the lightbox, then the modal. The video
       review owns its own Escape (it has a blob URL to revoke), so it is left alone here. */
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (chatMenuEl) return closeChatMenu();
      if (!$('lightbox').hidden) {
        $('lightbox').hidden = true;
        $('lightboxImg').src = '';
        return;
      }
      if ($('modal').hidden) return;
      if ($('modalCard').querySelector('.vn-review')) return;
      if (S.pending.length) cancelPending();
      closeModal();
      const back = $('chatMenuBtn');
      if (back) back.focus({ preventScroll: true });
    });

    $('lightbox').addEventListener('click', () => {
      $('lightbox').hidden = true;
      $('lightboxImg').src = '';
    });

    $('callDecline').addEventListener('click', declineCall);
    $('callAccept').addEventListener('click', acceptCall);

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
