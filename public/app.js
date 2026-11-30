(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🔥', '🎉', '👀'];
  const IMAGE_LIMIT = 10 * 1024 * 1024;
  const FILE_LIMIT = 25 * 1024 * 1024;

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
    editing: null,
    sheetMsg: null,
    lastDay: null,
    typingUntil: 0,
    typingTimer: null,
    typingSentAt: 0,
    authMode: 'login',
    uploading: 0,
    pending: [],
    previewReturn: false,
    call: null,
    pc: null,
    localStream: null,
    remoteStream: null,
    pendingIce: [],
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
  function applyAvatar(el, name, color) {
    if (!el) return;
    el.textContent = initials(name);
    el.style.background = color || 'hsl(210, 40%, 45%)';
    el.style.color = '#fff';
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
    return m.text || '';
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
    applyAvatar($('profileBtn'), S.me.displayName, S.me.color);
    renderChatList();
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* api                                                                 */
  /* ------------------------------------------------------------------ */
  async function api(path, opts) {
    opts = opts || {};
    const hadToken = !!S.token;
    const headers = Object.assign({}, opts.headers || {});
    if (S.token) headers.Authorization = 'Bearer ' + S.token;
    if (opts.body && !(opts.body instanceof Blob) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(path, Object.assign({}, opts, { headers }));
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
      $('authError').textContent = err.message || 'Failed';
    } finally {
      $('authSubmit').disabled = false;
    }
  }

  function enterApp() {
    $('auth').hidden = true;
    $('app').hidden = false;
    applyAvatar($('profileBtn'), S.me.displayName, S.me.color);
    updateNotifyBanner();
    connectSocket();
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
      S.config = Object.assign(S.config || {}, await res.json());
    } catch (e) { /* offline or old server */ }
  }

  async function boot() {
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
    hydrateFromCache();
    try {
      const res = await fetchWithTimeout('/api/me', {
        headers: { Authorization: 'Bearer ' + S.token },
      }, 6000);
      if (!res.ok) throw new Error('unauthorized');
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
      if (err && err.name === 'AbortError') {
        /* slow network: keep the cached shell, retry quietly in the background */
        toast('Slow connection — retrying');
        setTimeout(boot, 2500);
        return;
      }
      clearStoredToken();
      showAuth();
    }
    loadRuntimeConfig();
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
  function connectSocket() {
    if (S.socket) S.socket.disconnect();
    if (typeof io !== 'function') { toast('socket.io failed to load'); return; }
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
    socket.on('chat:removed', onChatRemoved);
    socket.on('user:updated', onUserUpdated);
    socket.on('pins:updated', onPinsUpdated);

    socket.on('call:ringing', (payload) => {
      if (S.call) return;
      S.call = { call: payload.call, role: 'caller', phase: 'ringing', kind: payload.call.kind || 'audio' };
      showCall();
    });
    socket.on('call:incoming', (payload) => {
      if (S.call) {
        socket.emit('call:decline', { callId: payload.call.id });
        return;
      }
      S.call = { call: payload.call, role: 'callee', phase: 'incoming', kind: payload.call.kind || 'audio' };
      showCall();
      sfx('call');
      startRingtone();
      notifyIncomingCall(payload.call);
    });
    socket.on('call:accepted', () => {
      if (!S.call) return;
      S.call.phase = 'connecting';
      stopRingtone();
      closeCallNote();
      renderCall();
      if (S.call.role === 'caller') beginCaller();
    });
    socket.on('call:ended', (payload) => {
      if (!S.call || payload.call.id !== S.call.call.id) return;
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
      renderChatList();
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

  function renderChatList() {
    const list = $('chatList');
    const scroll = list.scrollTop;
    list.innerHTML = '';
    const q = S.search.trim().toLowerCase();
    const chats = Array.from(S.chats.values())
      .filter((c) => {
        if (!q) return true;
        return (c.title || '').toLowerCase().includes(q) ||
          (c.other && c.other.username.toLowerCase().includes(q));
      })
      .sort((a, b) => {
        const at = a.lastMessage ? a.lastMessage.createdAt : a.createdAt;
        const bt = b.lastMessage ? b.lastMessage.createdAt : b.createdAt;
        return bt - at;
      });

    if (!chats.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.style.padding = '24px 12px';
      empty.textContent = q ? 'No chats found' : 'No chats yet — tap + to start';
      list.appendChild(empty);
    }

    for (const c of chats) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'chat-item' + (c.id === S.activeId ? ' active' : '');
      item.dataset.chat = String(c.id);

      const av = document.createElement('div');
      av.className = 'avatar';
      applyAvatar(av, c.title, c.color);
      item.appendChild(av);

      const body = document.createElement('div');
      body.className = 'ci-body';
      const top = document.createElement('div');
      top.className = 'ci-top';
      const title = document.createElement('div');
      title.className = 'ci-title';
      title.textContent = c.title;
      const time = document.createElement('div');
      time.className = 'ci-time';
      const stamp = c.lastMessage ? c.lastMessage.createdAt : c.createdAt;
      time.textContent = fmtListTime(stamp);
      top.appendChild(title);
      top.appendChild(time);
      body.appendChild(top);

      const prev = document.createElement('div');
      prev.className = 'ci-preview';
      if (c.type === 'dm' && c.other && c.other.online) {
        const dot = document.createElement('span');
        dot.className = 'online-dot';
        prev.appendChild(dot);
      }
      const ic = c.lastMessage ? summaryIcon(c.lastMessage) : '';
      if (ic) prev.appendChild(iconEl(ic));
      const p = document.createElement('span');
      p.textContent = preview(c);
      prev.appendChild(p);
      if (c.unread > 0 && c.id !== S.activeId) {
        const b = document.createElement('span');
        b.className = 'badge';
        b.textContent = String(c.unread > 99 ? '99+' : c.unread);
        prev.appendChild(b);
      }
      body.appendChild(prev);
      item.appendChild(body);

      item.addEventListener('click', () => openChat(c.id));
      list.appendChild(item);
    }
    list.scrollTop = scroll;
    const total = Array.from(S.chats.values()).reduce(
      (n, c) => n + (c.id === S.activeId ? 0 : c.unread || 0), 0
    );
    document.title = (total ? '(' + (total > 99 ? '99+' : total) + ') ' : '') + 'Nest';
  }

  function chatSubtitle(chat) {
    if (!chat) return '';
    if (chat.type === 'dm') {
      if (!chat.other) return '';
      return chat.other.online ? 'online' : timeAgo(chat.other.lastSeen);
    }
    if (chat.type === 'channel') return chat.members.length + ' subscribers';
    return chat.members.length + ' members';
  }

  function renderChatHeader() {
    const chat = S.chats.get(S.activeId);
    if (!chat) return;
    applyAvatar($('chatAvatar'), chat.title, chat.color);
    $('chatTitle').textContent = chat.title;
    $('chatSub').textContent = chatSubtitle(chat);
    $('callBtn').hidden = chat.type !== 'dm';
    $('videoCallBtn').hidden = chat.type !== 'dm';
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

  async function openChat(id) {
    S.activeId = id;
    S.reply = null;
    S.editing = null;
    S.loadingOlder = false;
    clearComposerContext();
    document.body.classList.add('chat-open');
    $('empty').hidden = true;
    $('chat').hidden = false;
    $('typing').hidden = true;
    $('messages').scrollTop = 0;
    renderChatHeader();
    renderPinned();

    try {
      const data = await api('/api/chats/' + id);
      if (S.activeId !== id) return;
      S.chats.set(id, data.chat);
      S.pinned = data.pins || [];
      renderChatHeader();
      renderPinned();
      const hist = await api('/api/chats/' + id + '/messages?limit=50');
      if (S.activeId !== id) return;
      S.messages.set(id, hist.messages);
      S.hasMore.set(id, !!hist.hasMore);
      renderMessages();
      scrollBottom(false);
      const chat = S.chats.get(id);
      if (chat) chat.unread = 0;
      markRead();
      renderChatList();
    } catch (err) {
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
    const prevHeight = el.scrollHeight;
    const prevTop = el.scrollTop;
    try {
      const hist = await api('/api/chats/' + id + '/messages?limit=50&before=' + arr[0].seq);
      if (S.activeId !== id) return;
      const existing = new Set(arr.map((m) => String(m.id)));
      const older = hist.messages.filter((m) => !existing.has(String(m.id)));
      S.messages.set(id, older.concat(arr));
      S.hasMore.set(id, !!hist.hasMore);
      renderMessages();
      el.scrollTop = el.scrollHeight - prevHeight + prevTop;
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
      const data = await api('/api/chats/' + id);
      if (S.activeId !== id) return;
      S.chats.set(id, data.chat);
      S.pinned = data.pins || [];
      renderChatHeader();
      renderPinned();
      const hist = await api('/api/chats/' + id + '/messages?limit=50');
      if (S.activeId !== id) return;
      S.messages.set(id, hist.messages);
      S.hasMore.set(id, !!hist.hasMore);
      renderMessages();
      scrollBottom(false);
      markRead();
      renderChatList();
    } catch (e) { /* ignore */ }
  }

  function closeChat() {
    S.activeId = null;
    S.loadingOlder = false;
    document.body.classList.remove('chat-open');
    $('chat').hidden = true;
    $('empty').hidden = false;
    updateComposerState();
    renderChatList();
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

  function buildMessage(m, grouped) {
    const out = m.sender.id === S.me.id;
    const row = document.createElement('div');
    row.className = 'msg' + (out ? ' out' : '') + (grouped ? ' cont' : '');
    row.dataset.id = String(m.id);
    if (m.clientId) row.dataset.cid = m.clientId;
    if (m.pending) row.dataset.pending = '1';

    if (!out) {
      const av = document.createElement('div');
      av.className = 'avatar';
      applyAvatar(av, m.sender.displayName, m.sender.color);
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
      txt.textContent = m.reply.type === 'text' ? (m.reply.text || '') : summary(m.reply);
      quote.appendChild(who);
      quote.appendChild(txt);
      quote.addEventListener('click', () => scrollToMessage(m.reply.id));
      bubble.appendChild(quote);
    }

    if (m.text) {
      const txt = document.createElement('div');
      txt.className = 'msg-text';
      renderText(txt, m.text);
      bubble.appendChild(txt);
    }

    if (m.media) {
      const wrap = document.createElement('div');
      wrap.className = 'msg-media';
      const url = '/media/' + m.media.id;
      if (m.media.kind === 'image') {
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
        wrap.appendChild(buildAudioPlayer(url, m.media, { voice: true }));
      } else if (m.media.kind === 'audio' || /^audio\//.test(m.media.mime || '')) {
        const title = document.createElement('div');
        title.className = 'audio-title';
        title.textContent = m.media.name || 'Audio';
        wrap.appendChild(title);
        wrap.appendChild(buildAudioPlayer(url, m.media, { audio: true }));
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
      ticks.className = 'ticks';
      ticks.innerHTML = icon(m.pending ? 'clock' : 'check');
      if (!m.pending) ticks.classList.add('read');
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

    return row;
  }

  function renderMessages() {
    for (const player of activePlayers) {
      try { player.pause(); } catch (e) { /* ignore */ }
    }
    activePlayers.clear();
    const inner = $('messagesInner');
    inner.innerHTML = '';
    S.lastDay = null;
    const list = S.messages.get(S.activeId) || [];
    let prev = null;
    for (const m of list) {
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
      inner.appendChild(buildMessage(m, isGrouped(prev, m)));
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
    inner.appendChild(buildMessage(m, isGrouped(prev, m)));
    updateTicks();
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
    if (old) old.replaceWith(buildMessage(m, isGrouped(prev, m)));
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
      renderChatList();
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
    });
    audio.addEventListener('pause', () => {
      btn.innerHTML = icon('play');
      btn.title = 'Play';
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
      const limit = kind === 'file' ? FILE_LIMIT : IMAGE_LIMIT;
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

  async function uploadMedia(blob, kind, name, extra) {
    const params = new URLSearchParams({ kind, name: name || 'file' });
    if (extra) {
      if (extra.duration) params.set('duration', String(extra.duration));
      if (extra.width) params.set('width', String(extra.width));
      if (extra.height) params.set('height', String(extra.height));
      if (extra.waveform && extra.waveform.length) params.set('waveform', extra.waveform.join(','));
    }
    const res = await fetch('/api/chats/' + S.activeId + '/upload?' + params.toString(), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + S.token,
        'Content-Type': blob.type || 'application/octet-stream',
      },
      body: blob,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Upload failed');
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

  async function sendMediaMessage(media, type, text, replyTo) {
    const chatId = S.activeId;
    const payload = {
      chatId,
      type,
      text: text || null,
      mediaId: media.id,
      replyTo: replyTo || null,
      clientId: uid(),
    };
    if (S.socket && S.socket.connected) {
      return new Promise((resolve, reject) => {
        S.socket.emit('message:send', payload, (ack) => {
          if (ack && ack.ok) resolve(ack.message);
          else reject(new Error((ack && ack.error) || 'Send failed'));
        });
      });
    }
    const res = await api('/api/chats/' + chatId + '/messages', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.message;
  }

  async function sendPending() {
    const items = S.pending.slice();
    if (!items.length) return;
    const captionEl = $('previewCaption');
    const caption = captionEl ? captionEl.value.trim() : '';
    const reply = S.reply;
    S.pending = [];
    closeModal();
    clearComposerContext();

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
        await sendMediaMessage(media, type, i === 0 ? caption : '', i === 0 && reply ? reply.id : null);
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
      $('replyText').textContent = summary(S.reply);
      $('input').placeholder = 'Reply…';
    } else {
      bar.hidden = true;
      $('input').placeholder = 'Message';
    }
  }

  async function sendText() {
    const input = $('input');
    const text = input.value.trim();
    if (!text) return;

    if (S.editing) {
      const target = S.editing;
      try {
        await api('/api/messages/' + target.id, {
          method: 'PATCH',
          body: JSON.stringify({ text }),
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
    const temp = {
      id: 'tmp-' + clientId,
      clientId,
      chatId,
      seq: 1e15,
      sender: { id: S.me.id, username: S.me.username, displayName: S.me.displayName, color: S.me.color },
      type: 'text',
      text,
      reply: reply ? {
        id: reply.id,
        seq: reply.seq,
        text: reply.text,
        type: reply.type,
        sender: reply.sender.displayName,
      } : null,
      reactions: [],
      createdAt: Date.now(),
      pending: true,
    };

    const arr = S.messages.get(chatId) || [];
    arr.push(temp);
    S.messages.set(chatId, arr);
    appendMessage(temp);
    if (isNearBottom()) scrollBottom(false);

    input.value = '';
    autosize();
    clearComposerContext();

    if (!S.socket || !S.socket.connected) {
      try {
        const res = await api('/api/chats/' + chatId + '/messages', {
          method: 'POST',
          body: JSON.stringify({ type: 'text', text, replyTo: reply ? reply.id : null, clientId }),
        });
        onMessageNew({ chatId, message: res.message });
      } catch (err) {
        temp.pending = false;
        temp.failed = true;
        replaceNode(temp);
        toast(err.message);
      }
      return;
    }

    S.socket.emit('message:send', {
      chatId,
      type: 'text',
      text,
      replyTo: reply ? reply.id : null,
      clientId,
    }, (ack) => {
      if (!ack || !ack.ok) {
        temp.pending = false;
        temp.failed = true;
        replaceNode(temp);
        toast((ack && ack.error) || 'Send failed');
      }
    });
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

  function watchRecording() {
    const analyser = S.recAnalyser;
    if (!analyser) return;
    const data = new Uint8Array(analyser.fftSize);
    let lastSample = 0;
    const tick = () => {
      if (!S.recording) return;
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i += 1) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / data.length);
      const level = Math.max(3, Math.min(100, Math.round(rms * 280)));
      const nowTs = Date.now();
      if (nowTs - lastSample >= 90) {
        lastSample = nowTs;
        S.recWaveform.push(level);
        if (S.recWaveform.length > 1200) S.recWaveform.shift();
      }
      drawRecWave();
      S.recRAF = requestAnimationFrame(tick);
    };
    S.recRAF = requestAnimationFrame(tick);
  }

  /* ------------------------------------------------------------------ */
  /* unified record engine: voice or video note from one button          */
  /* ------------------------------------------------------------------ */
  const REC_MAX_VOICE = 300;
  const REC_MAX_VIDEO = 60;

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
    const sec = Math.floor((Date.now() - rec.start) / 1000);
    const el = $('recTime');
    if (el) el.textContent = fmtDur(sec);
    const max = rec.mode === 'video' ? REC_MAX_VIDEO : REC_MAX_VOICE;
    if (sec >= max) finishRecord(true);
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
    $('recTime').textContent = '0:00';
    $('recCancel').hidden = false;
    $('recSend').hidden = false;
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
        addPendingBlob(blob, 'video_note', 'video-message.' + ext, {
          duration: dur,
          width: side || settings.width || 480,
          height: side || settings.height || 480,
        });
      } else {
        if (blob.size < 1200) return toast('Recording too short');
        const ext = type.indexOf('ogg') >= 0 ? 'ogg' : type.indexOf('mp4') >= 0 ? 'm4a' : 'webm';
        const waveform = resample(S.recWaveform, 48).map((v) => Math.max(4, Math.min(100, Math.round(v))));
        addPendingBlob(blob, 'voice', 'voice.' + ext, { duration: dur, waveform });
      }
    };
    try { recorder.stop(); } catch (e) { /* already stopped */ }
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
    if (!sticker.mediaId) {
      insertAtCursor(sticker.emoji);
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
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/png,image/webp,image/gif,image/jpeg';
      input.addEventListener('change', async () => {
        const file = input.files && input.files[0];
        if (!file) return;
        try {
          const media = await uploadSticker(file);
          await api('/api/stickers/packs/' + pack.id + '/stickers', {
            method: 'POST',
            body: JSON.stringify({ mediaId: media.id, emoji: '🙂' }),
          });
          await loadStickerPacks(true);
          renderStickerGrid();
          toast('Sticker added');
        } catch (err) { toast(err.message); }
      });
      input.click();
    });

    loadEmojiRecent();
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

  async function doSheetAction(act) {
    const m = S.sheetMsg;
    if (!m) return;
    closeSheet();
    if (act === 'reply') {
      S.reply = m;
      S.editing = null;
      showComposerContext();
      $('input').focus();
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
        const input = document.createElement('input');
        input.placeholder = '@username';
        input.autocomplete = 'off';
        const results = document.createElement('div');
        results.style.marginTop = '8px';
        body.appendChild(input);
        body.appendChild(results);
        let timer = null;
        const search = async () => {
          const q = input.value.trim().replace(/^@/, '');
          results.innerHTML = '';
          if (q.length < 2) return;
          try {
            const data = await api('/api/users?q=' + encodeURIComponent(q));
            for (const u of data.users) {
              if (u.id === S.me.id) continue;
              const row = document.createElement('button');
              row.type = 'button';
              row.className = 'list-item';
              const av = document.createElement('div');
              av.className = 'avatar sm';
              applyAvatar(av, u.displayName, u.color);
              const txt = document.createElement('div');
              txt.className = 'grow';
              txt.innerHTML = '<div>' + esc(u.displayName) + '</div><div class="muted">@' + esc(u.username) + '</div>';
              row.appendChild(av);
              row.appendChild(txt);
              row.addEventListener('click', () => createDM(u.username));
              results.appendChild(row);
            }
            if (!data.users.length) {
              const p = document.createElement('p');
              p.className = 'muted';
              p.textContent = 'No users found';
              results.appendChild(p);
            }
          } catch (err) { toast(err.message); }
        };
        input.addEventListener('input', () => {
          clearTimeout(timer);
          timer = setTimeout(search, 250);
        });
        input.focus();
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
    applyAvatar(av, chat.title, chat.color);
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
        applyAvatar(a, m.displayName, m.color);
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
    const list = document.createElement('div');
    for (const c of S.chats.values()) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'list-item';
      const av = document.createElement('div');
      av.className = 'avatar sm';
      applyAvatar(av, c.title, c.color);
      const txt = document.createElement('div');
      txt.className = 'grow';
      txt.textContent = c.title;
      row.appendChild(av);
      row.appendChild(txt);
      row.addEventListener('click', async () => {
        try {
          await api('/api/messages/' + m.id + '/forward', {
            method: 'POST',
            body: JSON.stringify({ chatId: c.id }),
          });
          closeModal();
          toast('Forwarded');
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

  function openProfile() {
    const card = document.createElement('div');
    card.innerHTML = '<h2>Profile</h2>' +
      '<p class="muted">@' + esc(S.me.username) + '</p>';
    const input = document.createElement('input');
    input.value = S.me.displayName;
    input.maxLength = 40;
    const save = button('Save name', 'primary', async () => {
      try {
        const data = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ displayName: input.value.trim() }) });
        S.me = data.user;
        applyAvatar($('profileBtn'), S.me.displayName, S.me.color);
        toast('Saved');
      } catch (err) { toast(err.message); }
    });
    card.appendChild(input);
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
    actions.appendChild(button('Log out', 'danger', logout));
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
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
      const local = $('localVideo');
      local.srcObject = stream;
      local.play().catch(() => {});
      return stream;
    });
  }

  function startCall(kind) {
    kind = kind === 'video' ? 'video' : 'audio';
    const chat = S.chats.get(S.activeId);
    if (!chat || chat.type !== 'dm') return;
    if (S.call) return toast('Already in a call');
    if (!S.socket || !S.socket.connected) return toast('Not connected');
    S.socket.emit('call:start', { chatId: chat.id, kind }, (ack) => {
      if (!ack || !ack.ok) toast((ack && ack.error) || 'Call failed');
    });
  }

  function showCall() {
    pauseOtherPlayers(null);
    $('call').hidden = false;
    renderCall();
  }

  function renderCall() {
    if (!S.call) return;
    const session = S.call;
    const call = session.call;
    const other = session.role === 'caller' ? call.callee : call.caller;
    applyAvatar($('callAvatar'), other.displayName, other.color);
    $('callName').textContent = other.displayName;

    const isVideo = session.kind === 'video';
    const cameraOff = session.cameraOff && isVideo;
    $('call').classList.toggle('video', isVideo && session.phase !== 'incoming');
    $('call').classList.toggle('camera-off', !!cameraOff);

    let status = '';
    if (session.phase === 'incoming') {
      status = (isVideo ? 'Incoming video call' : 'Incoming call') + '…';
    } else if (session.phase === 'ringing') {
      status = 'Ringing…';
    } else if (session.phase === 'connecting') {
      status = 'Connecting…';
    } else if (session.phase === 'active') {
      status = fmtDur((Date.now() - (session.startedAt || Date.now())) / 1000);
    } else if (session.phase === 'failed') {
      status = 'Call failed';
    }
    const statusEl = $('callStatus');
    statusEl.textContent = status;
    statusEl.classList.toggle('warn', session.phase === 'failed');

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
      /* Only expose the output toggle where the browser can actually route audio. */
      if (audioOutputSupported()) {
        add(session.speaker ? 'speaker' : 'volume', session.speaker ? 'Speaker' : 'Earpiece', { on: session.speaker }, toggleSpeaker);
      }
      if (isVideo && session.phase !== 'ringing') {
        add(session.cameraOff ? 'video-off' : 'video', session.cameraOff ? 'Camera on' : 'Camera off', { off: session.cameraOff }, toggleCamera);
        add('camera-flip', 'Flip', {}, flipCamera);
      }
      add('phone-off', 'End', { end: true }, () => endCall(true));
    } else {
      add('phone-off', 'Close', { end: true }, () => endCall(true));
    }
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
    S.socket.emit('call:accept', { callId: S.call.call.id });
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
      await setupPeer(true);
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

  async function setupPeer(caller) {
    if (S.pc) return S.pc;
    const iceServers = await loadIceServers();
    const pc = new RTCPeerConnection({
      iceServers,
      iceTransportPolicy: 'all',
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
      iceCandidatePoolSize: 2,
    });
    S.pc = pc;
    if (S.localStream) {
      S.localStream.getTracks().forEach((t) => pc.addTrack(t, S.localStream));
    }
    pc.onicecandidate = (e) => {
      if (e.candidate && S.call) {
        S.socket.emit('rtc:signal', {
          callId: S.call.call.id,
          data: { type: 'candidate', candidate: e.candidate },
        });
      }
    };
    pc.ontrack = (e) => {
      const stream = e.streams[0];
      S.remoteStream = stream;
      const audio = $('remoteAudio');
      audio.srcObject = stream;
      audio.play().catch(() => {});
      if (S.call && S.call.kind === 'video') {
        const video = $('remoteVideo');
        video.srcObject = stream;
        video.muted = true;
        video.play().catch(() => {});
      }
    };
    pc.onconnectionstatechange = () => {
      if (!S.call) return;
      if (pc.connectionState === 'connected') {
        if (S.call.phase !== 'active') {
          S.call.phase = 'active';
          S.call.startedAt = Date.now();
          startCallTimer();
        }
        renderCall();
      } else if (pc.connectionState === 'failed') {
        toast('Connection lost');
        endCall(true);
      }
    };
    if (caller) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      S.socket.emit('rtc:signal', {
        callId: S.call.call.id,
        data: { type: 'offer', sdp: pc.localDescription },
      });
    }
    return pc;
  }

  async function flushIce() {
    if (!S.pc || !S.pc.remoteDescription) return;
    while (S.pendingIce.length) {
      const c = S.pendingIce.shift();
      try { await S.pc.addIceCandidate(c); } catch (e) { /* ignore */ }
    }
  }

  async function handleSignal(payload) {
    if (!S.call || !payload || payload.callId !== S.call.call.id || !payload.data) return;
    const data = payload.data;
    try {
      if (data.type === 'offer') {
        await ensureCallMedia(S.call.kind === 'video');
        const pc = await setupPeer(false);
        await pc.setRemoteDescription(data.sdp);
        await flushIce();
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        S.socket.emit('rtc:signal', {
          callId: S.call.call.id,
          data: { type: 'answer', sdp: pc.localDescription },
        });
      } else if (data.type === 'answer') {
        if (S.pc) {
          await S.pc.setRemoteDescription(data.sdp);
          await flushIce();
        }
      } else if (data.type === 'candidate') {
        if (S.pc && S.pc.remoteDescription) {
          await S.pc.addIceCandidate(data.candidate).catch(() => {});
        } else {
          S.pendingIce.push(data.candidate);
        }
      }
    } catch (err) {
      console.warn('[signal]', err);
    }
  }

  function toggleMute() {
    if (!S.call) return;
    S.call.muted = !S.call.muted;
    if (S.localStream) {
      S.localStream.getAudioTracks().forEach((t) => { t.enabled = !S.call.muted; });
    }
    renderCall();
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
  }

  async function flipCamera() {
    if (!S.call || S.call.kind !== 'video' || !S.pc) return;
    S.facingMode = S.facingMode === 'environment' ? 'user' : 'environment';
    const sender = S.pc.getSenders().find((s) => s.track && s.track.kind === 'video');
    try {
      const next = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: S.facingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      const track = next.getVideoTracks()[0];
      if (!track) throw new Error('No camera');
      const old = S.localStream ? S.localStream.getVideoTracks()[0] : null;
      if (sender) await sender.replaceTrack(track);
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

  async function applySink(deviceId) {
    const audio = $('remoteAudio');
    if (!audio || !audioOutputSupported()) return false;
    try {
      await audio.setSinkId(deviceId || '');
      return true;
    } catch (e) {
      return false;
    }
  }

  async function toggleSpeaker() {
    if (!S.call) return;
    if (!audioOutputSupported()) {
      toast('Use your phone volume buttons to switch output');
      return;
    }
    S.call.speaker = !S.call.speaker;
    const on = S.call.speaker;
    const outputs = await listAudioOutputs();
    let ok = false;
    if (on) {
      const pick = outputs.find((d) => /speaker/i.test(d.label)) ||
        outputs.find((d) => d.deviceId !== 'default' && d.deviceId !== 'communications') ||
        outputs[0];
      ok = pick ? await applySink(pick.deviceId) : false;
    } else {
      ok = await applySink('');
      if (!ok) {
        const pick = outputs.find((d) => /earpiece|receiver|headset|handset/i.test(d.label));
        if (pick) ok = await applySink(pick.deviceId);
      }
    }
    if (!ok) S.call.speaker = !on;
    renderCall();
    toast(!ok ? 'Use your phone volume buttons to switch output' : on ? 'Speaker on' : 'Earpiece');
  }

  function startCallTimer() {
    clearInterval(S.callTimer);
    S.callTimer = setInterval(() => {
      if (!S.call || S.call.phase !== 'active') return;
      $('callStatus').textContent = fmtDur((Date.now() - S.call.startedAt) / 1000);
    }, 1000);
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

  function endCall(send) {
    if (!S.call) return;
    if (send && S.socket) S.socket.emit('call:end', { callId: S.call.call.id });
    cleanupCall(false);
  }

  function cleanupCall() {
    closeCallNote();
    clearInterval(S.callTimer);
    S.callTimer = null;
    stopRingtone();
    if (S.pc) {
      try {
        S.pc.ontrack = null;
        S.pc.onicecandidate = null;
        S.pc.onconnectionstatechange = null;
        S.pc.close();
      } catch (e) { /* ignore */ }
      S.pc = null;
    }
    if (S.localStream) {
      S.localStream.getTracks().forEach((t) => t.stop());
      S.localStream = null;
    }
    S.remoteStream = null;
    S.pendingIce = [];
    S.call = null;
    const audio = $('remoteAudio');
    if (audio) { audio.pause(); audio.srcObject = null; }
    const rv = $('remoteVideo');
    if (rv) { rv.pause(); rv.srcObject = null; }
    const lv = $('localVideo');
    if (lv) { lv.pause(); lv.srcObject = null; }
    $('callControls').innerHTML = '';
    $('callIncoming').hidden = true;
    $('call').hidden = true;
    $('call').classList.remove('video', 'camera-off');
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
      if (chatId === S.activeId && !hidden) {
        chat.unread = 0;
        markRead();
      } else if (isNew && message.sender && message.sender.id !== S.me.id && message.type !== 'system') {
        chat.unread = (chat.unread || 0) + 1;
        sfx('msg');
        notifyMessage(chat, message);
      }
    }

    if (chatId === S.activeId) {
      if (isNew) appendMessage(message);
      else replaceNode(message);
      if (isNew && (isNearBottom() || (message.sender && message.sender.id === S.me.id))) scrollBottom(false);
    }
    renderChatList();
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
    renderChatList();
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
    renderChatList();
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
    renderChatList();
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
    renderChatList();
  }

  function onChatNew(chat) {
    S.chats.set(chat.id, chat);
    renderChatList();
    if (chat.id !== S.activeId) toast('New chat: ' + chat.title);
  }

  function onUserUpdated(user) {
    if (!user) return;
    if (S.me && user.id === S.me.id) {
      S.me.displayName = user.displayName;
      S.me.color = user.color;
      applyAvatar($('profileBtn'), S.me.displayName, S.me.color);
    }
    for (const chat of S.chats.values()) {
      const m = chat.members.find((x) => x.id === user.id);
      if (m) {
        m.displayName = user.displayName;
        m.color = user.color;
      }
      if (chat.other && chat.other.id === user.id) {
        chat.other.displayName = user.displayName;
        chat.other.color = user.color;
        if (chat.type === 'dm') chat.title = user.displayName;
        chat.color = user.color;
      }
    }
    if (S.activeId) renderChatHeader();
    renderChatList();
  }

  function onChatUpdated(chat) {
    S.chats.set(chat.id, chat);
    if (chat.id === S.activeId) {
      renderChatHeader();
      renderPinned();
    }
    renderChatList();
  }

  function onChatRemoved(payload) {
    S.chats.delete(payload.chatId);
    S.messages.delete(payload.chatId);
    S.hasMore.delete(payload.chatId);
    if (payload.chatId === S.activeId) closeChat();
    renderChatList();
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
    $('chatMenuBtn').addEventListener('click', openChatInfo);
    $('chatAvatar').addEventListener('click', openChatInfo);
    $('callBtn').addEventListener('click', () => startCall('audio'));
    $('videoCallBtn').addEventListener('click', () => startCall('video'));
    $('notifyBanner').addEventListener('click', requestNotifications);

    $('searchInput').addEventListener('input', (e) => {
      S.search = e.target.value;
      renderChatList();
    });

    $('messages').addEventListener('scroll', () => {
      if ($('messages').scrollTop < 90) loadOlder();
    });

    $('composer').addEventListener('submit', (e) => {
      e.preventDefault();
      sendText();
    });
    $('input').addEventListener('input', () => {
      autosize();
      if (!S.socket || !S.connected || !S.activeId) return;
      const t = Date.now();
      if (t - S.typingSentAt > 1500) {
        S.typingSentAt = t;
        S.socket.emit('typing', { chatId: S.activeId });
      }
    });
    $('input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !isMobile()) {
        e.preventDefault();
        sendText();
      }
    });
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
