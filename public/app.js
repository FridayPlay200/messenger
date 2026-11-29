(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🔥', '🎉', '👀'];

  const S = {
    token: localStorage.getItem('nest_token') || '',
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
    call: null,
    pc: null,
    localStream: null,
    pendingIce: [],
    callTimer: null,
    ringTimer: null,
    audioCtx: null,
    recorder: null,
    recStream: null,
    recChunks: [],
    recStart: 0,
    recTimer: null,
    recording: false,
    search: '',
  };

  /* ------------------------------------------------------------------ */
  /* utils                                                               */
  /* ------------------------------------------------------------------ */
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }
  function uid() {
    return crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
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
    toast._t = setTimeout(() => el.classList.remove('show'), 2600);
  }
  function summary(m) {
    if (!m) return '';
    if (m.type === 'system') return m.text || '';
    if (m.type === 'image') return '📷 Photo';
    if (m.type === 'video') return '🎬 Video';
    if (m.type === 'voice') return '🎤 Voice';
    if (m.type === 'file') return '📎 ' + (m.media ? m.media.name : 'File');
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
    gain.gain.linearRampToValueAtTime(vol || 0.04, t0 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }
  function sfx(kind) {
    try {
      if (kind === 'msg') tone(880, 0, 0.06, 0.02);
      else if (kind === 'join') { tone(523, 0, 0.1); tone(784, 0.08, 0.12); }
      else if (kind === 'call') { tone(660, 0, 0.12); tone(880, 0.14, 0.12); }
    } catch (e) { /* ignore */ }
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
    if (!username || !password) return;
    $('authSubmit').disabled = true;
    $('authError').textContent = '';
    try {
      const body = S.authMode === 'register'
        ? { username, password, displayName: displayName || username, inviteCode }
        : { username, password };
      const data = await api('/api/' + S.authMode, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      S.token = data.token;
      S.me = data.user;
      localStorage.setItem('nest_token', data.token);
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
    connectSocket();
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
      S.token = '';
      S.me = null;
      S.chats.clear();
      S.messages.clear();
      S.hasMore.clear();
      S.activeId = null;
      S.pinned = [];
      localStorage.removeItem('nest_token');
      $('chatList').innerHTML = '';
      $('chat').hidden = true;
      $('empty').hidden = false;
      showAuth();
    } finally {
      S.loggingOut = false;
    }
  }

  async function boot() {
    if (!S.token) return showAuth();
    try {
      const data = await api('/api/me');
      S.me = data.user;
      enterApp();
    } catch (err) {
      S.token = '';
      localStorage.removeItem('nest_token');
      showAuth();
    }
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
      S.call = { call: payload.call, role: 'caller', phase: 'ringing' };
      showCall();
    });
    socket.on('call:incoming', (payload) => {
      if (S.call) {
        socket.emit('call:decline', { callId: payload.call.id });
        return;
      }
      S.call = { call: payload.call, role: 'callee', phase: 'incoming' };
      showCall();
      sfx('call');
      startRingtone();
    });
    socket.on('call:accepted', () => {
      if (!S.call) return;
      S.call.phase = 'connecting';
      stopRingtone();
      renderCall();
      if (S.call.role === 'caller') beginCaller();
    });
    socket.on('call:ended', (payload) => {
      if (!S.call || payload.call.id !== S.call.call.id) return;
      const reason = payload.reason;
      cleanupCall(false);
      toast(reason === 'declined' ? 'Call declined' : reason === 'missed' ? 'Missed call' : 'Call ended');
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
    bar.innerHTML = '<b>📌</b><span>' + esc(summary(latest)) + '</span>';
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
      if (m.media.kind === 'image') {
        const img = document.createElement('img');
        img.src = '/media/' + m.media.id;
        img.alt = m.media.name || 'image';
        img.loading = 'lazy';
        img.addEventListener('click', (e) => {
          e.stopPropagation();
          openLightbox('/media/' + m.media.id);
        });
        img.addEventListener('load', () => { if (isNearBottom()) scrollBottom(false); });
        wrap.appendChild(img);
      } else if (m.media.kind === 'video') {
        const video = document.createElement('video');
        video.src = '/media/' + m.media.id;
        video.controls = true;
        video.preload = 'metadata';
        video.playsInline = true;
        wrap.appendChild(video);
      } else if (m.media.kind === 'voice') {
        const voice = document.createElement('div');
        voice.className = 'voice';
        const audio = document.createElement('audio');
        audio.src = '/media/' + m.media.id;
        audio.controls = true;
        audio.preload = 'none';
        voice.appendChild(audio);
        wrap.appendChild(voice);
      } else {
        const a = document.createElement('a');
        a.className = 'file-card';
        a.href = '/media/' + m.media.id;
        a.target = '_blank';
        a.rel = 'noopener';
        a.download = m.media.name || 'file';
        const icon = document.createElement('div');
        icon.className = 'file-icon';
        icon.textContent = '📄';
        const meta = document.createElement('div');
        meta.className = 'file-meta';
        const name = document.createElement('div');
        name.className = 'file-name';
        name.textContent = m.media.name || 'File';
        const size = document.createElement('div');
        size.className = 'file-size';
        size.textContent = fmtSize(m.media.size);
        meta.appendChild(name);
        meta.appendChild(size);
        a.appendChild(icon);
        a.appendChild(meta);
        wrap.appendChild(a);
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
        chip.textContent = r.emoji + ' ' + r.users.length;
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
      pin.textContent = '📌';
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
      ticks.textContent = m.pending ? '🕓' : '✓';
      meta.appendChild(ticks);
    }
    bubble.appendChild(meta);

    row.appendChild(bubble);

    const menu = document.createElement('button');
    menu.type = 'button';
    menu.className = 'msg-menu';
    menu.textContent = '⋯';
    menu.addEventListener('click', (e) => {
      e.stopPropagation();
      openSheet(m);
    });
    row.appendChild(menu);

    return row;
  }

  function renderMessages() {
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
      if (m.pending) { ticks.textContent = '🕓'; ticks.classList.remove('read'); return; }
      const state = tickState(m, chat);
      ticks.textContent = state === 'sent' ? '✓' : '✓✓';
      ticks.classList.toggle('read', state === 'read');
    });
  }

  function scrollToMessage(id) {
    const nodes = $('messagesInner').querySelectorAll('.msg');
    for (const node of nodes) {
      if (node.dataset.id === String(id)) {
        node.scrollIntoView({ block: 'center', behavior: 'smooth' });
        node.style.transition = 'box-shadow .3s';
        node.style.boxShadow = '0 0 0 2px rgba(90,169,230,.7)';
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
  /* composer                                                            */
  /* ------------------------------------------------------------------ */
  function autosize() {
    const ta = $('input');
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 132) + 'px';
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
      chatId,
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
        let q = 0.85;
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

  async function uploadBlob(blob, kind, name, extra) {
    if (!S.activeId) return;
    const chatId = S.activeId;
    const text = kind === 'voice' ? '' : $('input').value.trim();
    if (text) { $('input').value = ''; autosize(); }
    S.uploading += 1;
    toast('Uploading ' + (name || 'file') + '…');
    try {
      const params = new URLSearchParams({ kind, name: name || 'file' });
      if (extra) {
        if (extra.duration) params.set('duration', String(extra.duration));
        if (extra.width) params.set('width', String(extra.width));
        if (extra.height) params.set('height', String(extra.height));
      }
      const res = await fetch('/api/chats/' + chatId + '/upload?' + params.toString(), {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + S.token,
          'Content-Type': blob.type || 'application/octet-stream',
        },
        body: blob,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Upload failed');

      const payload = {
        chatId,
        type: kind,
        text: text || null,
        mediaId: data.media.id,
        replyTo: S.reply ? S.reply.id : null,
        clientId: uid(),
      };
      clearComposerContext();

      if (S.socket && S.socket.connected) {
        S.socket.emit('message:send', payload, (ack) => {
          if (!ack || !ack.ok) toast((ack && ack.error) || 'Send failed');
        });
      } else {
        await api('/api/chats/' + chatId + '/messages', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
    } catch (err) {
      toast(err.message || 'Upload failed');
    } finally {
      S.uploading -= 1;
    }
  }

  async function handleFiles(files) {
    const list = Array.from(files || []).slice(0, 6);
    for (const file of list) {
      try {
        if (file.type.indexOf('image/') === 0) {
          if (file.type === 'image/gif' && file.size < 8 * 1024 * 1024) {
            await uploadBlob(file, 'image', file.name);
            continue;
          }
          const out = await compressImage(file);
          await uploadBlob(out.blob, 'image', file.name.replace(/\.[^.]+$/, '') + '.jpg', {
            width: out.width,
            height: out.height,
          });
        } else if (file.type.indexOf('video/') === 0) {
          await uploadBlob(file, 'video', file.name);
        } else {
          await uploadBlob(file, 'file', file.name);
        }
      } catch (err) {
        toast(err.message || 'Upload failed');
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* voice recording                                                     */
  /* ------------------------------------------------------------------ */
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

  async function toggleRecording() {
    if (S.recording) { stopRecording(true); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return toast('Microphone needs HTTPS');
    }
    if (!window.MediaRecorder) return toast('Recording is not supported here');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = pickAudioMime();
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      S.recorder = rec;
      S.recStream = stream;
      S.recChunks = [];
      S.recStart = Date.now();
      S.recording = true;
      rec.ondataavailable = (e) => { if (e.data && e.data.size) S.recChunks.push(e.data); };
      rec.start(250);
      $('recordBar').hidden = false;
      $('recTime').textContent = '0:00';
      S.recTimer = setInterval(() => {
        const sec = Math.floor((Date.now() - S.recStart) / 1000);
        $('recTime').textContent = fmtDur(sec);
        if (sec >= 300) stopRecording(true);
      }, 500);
    } catch (err) {
      toast('Microphone blocked');
    }
  }

  function stopRecording(send) {
    if (!S.recording) return;
    const rec = S.recorder;
    const stream = S.recStream;
    const dur = Math.round((Date.now() - S.recStart) / 1000);
    S.recording = false;
    clearInterval(S.recTimer);
    $('recordBar').hidden = true;

    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      if (!send) return;
      const blob = new Blob(S.recChunks, { type: rec.mimeType || 'audio/webm' });
      if (blob.size < 1200) return toast('Recording too short');
      const ext = blob.type.indexOf('ogg') >= 0 ? 'ogg' : blob.type.indexOf('mp4') >= 0 ? 'm4a' : 'webm';
      await uploadBlob(blob, 'voice', 'voice.' + ext, { duration: dur });
    };
    rec.stop();
  }

  /* ------------------------------------------------------------------ */
  /* message actions                                                     */
  /* ------------------------------------------------------------------ */
  function openSheet(m) {
    S.sheetMsg = m;
    const own = m.sender.id === S.me.id;
    const chat = S.chats.get(m.chatId || S.activeId);
    const admin = chat && (chat.role === 'owner' || chat.role === 'admin');
    const sheet = $('sheetBody');
    sheet.querySelector('[data-act="edit"]').hidden = !(own && ['text', 'image', 'video', 'file'].includes(m.type));
    sheet.querySelector('[data-act="delete"]').hidden = !(own || admin);
    sheet.querySelector('[data-act="pin"]').hidden = !(chat && (chat.type === 'dm' || admin));
    sheet.querySelector('[data-act="copy"]').hidden = !m.text;

    const row = $('sheetEmojis');
    row.innerHTML = '';
    for (const emoji of EMOJIS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = emoji;
      b.addEventListener('click', () => {
        toggleReaction(m, emoji);
        closeSheet();
      });
      row.appendChild(b);
    }
    $('sheet').hidden = false;
  }

  function closeSheet() {
    $('sheet').hidden = true;
    S.sheetMsg = null;
  }

  async function toggleReaction(m, emoji) {
    try {
      await api('/api/messages/' + m.id + '/react', {
        method: 'POST',
        body: JSON.stringify({ emoji }),
      });
    } catch (err) { toast(err.message); }
  }

  function openDeleteConfirm(m) {
    const chat = S.chats.get(m.chatId || S.activeId);
    const admin = chat && (chat.role === 'owner' || chat.role === 'admin');
    const card = document.createElement('div');
    card.innerHTML = '<h2>Delete message</h2><p class="muted">Choose how to delete it.</p>';
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.style.flexWrap = 'wrap';

    const me = document.createElement('button');
    me.className = 'btn ghost';
    me.textContent = 'Delete for me';
    me.onclick = async () => {
      try {
        await api('/api/messages/' + m.id + '?scope=me', { method: 'DELETE' });
        removeFromLocal(m.id);
        closeModal();
      } catch (err) { toast(err.message); }
    };
    actions.appendChild(me);

    if (m.sender.id === S.me.id || admin) {
      const all = document.createElement('button');
      all.className = 'btn danger';
      all.textContent = 'Delete for everyone';
      all.onclick = async () => {
        try {
          await api('/api/messages/' + m.id, { method: 'DELETE' });
          closeModal();
        } catch (err) { toast(err.message); }
      };
      actions.appendChild(all);
    }
    const cancel = document.createElement('button');
    cancel.className = 'btn';
    cancel.textContent = 'Cancel';
    cancel.onclick = closeModal;
    actions.appendChild(cancel);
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
  function openModal(node) {
    const card = $('modalCard');
    card.innerHTML = '';
    if (typeof node === 'string') card.innerHTML = node;
    else card.appendChild(node);
    $('modal').hidden = false;
  }
  function closeModal() {
    $('modal').hidden = true;
    $('modalCard').innerHTML = '';
  }

  function button(text, cls, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn ' + (cls || '');
    b.textContent = text;
    if (onClick) b.addEventListener('click', onClick);
    return b;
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
      '<div class="muted">' + (chat.type === 'dm' ? '@' + esc(chat.other ? chat.other.username : '') : chat.type) + '</div>';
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
      const save = button('Save', 'small', async () => {
        try {
          await api('/api/chats/' + chat.id, { method: 'PATCH', body: JSON.stringify({ title: input.value.trim() }) });
          toast('Saved');
          openChatInfo();
        } catch (err) { toast(err.message); }
      });
      rename.appendChild(input);
      rename.appendChild(save);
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
          '<div class="muted">@' + esc(m.username) + ' · ' + m.role + '</div>';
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
        const add = button('Add', 'small', async () => {
          try {
            await api('/api/chats/' + chat.id + '/members', {
              method: 'POST',
              body: JSON.stringify({ username: input.value.trim() }),
            });
            toast('Member added');
            openChatInfo();
          } catch (err) { toast(err.message); }
        });
        addRow.appendChild(input);
        addRow.appendChild(add);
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
    const chats = Array.from(S.chats.values());
    for (const c of chats) {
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
    actions.appendChild(button('Log out', 'danger', logout));
    actions.appendChild(button('Close', '', closeModal));
    card.appendChild(actions);
    openModal(card);
  }

  /* ------------------------------------------------------------------ */
  /* calls                                                               */
  /* ------------------------------------------------------------------ */
  function ensureMic() {
    if (S.localStream && S.localStream.getAudioTracks().some((t) => t.readyState === 'live')) {
      return Promise.resolve(S.localStream);
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return Promise.reject(new Error('Microphone needs HTTPS'));
    }
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    }).then((stream) => {
      S.localStream = stream;
      return stream;
    });
  }

  function startCall() {
    const chat = S.chats.get(S.activeId);
    if (!chat || chat.type !== 'dm') return;
    if (S.call) return toast('Already in a call');
    if (!S.socket || !S.socket.connected) return toast('Not connected');
    S.socket.emit('call:start', { chatId: chat.id, kind: 'audio' }, (ack) => {
      if (!ack || !ack.ok) toast((ack && ack.error) || 'Call failed');
    });
  }

  function showCall() {
    $('call').hidden = false;
    renderCall();
  }

  function renderCall() {
    if (!S.call) return;
    const call = S.call;
    const other = call.role === 'caller' ? call.call.callee : call.call.caller;
    applyAvatar($('callAvatar'), other.displayName, other.color);
    $('callName').textContent = other.displayName;
    let status = '';
    if (call.phase === 'incoming') status = 'Incoming call';
    else if (call.phase === 'ringing') status = 'Calling…';
    else if (call.phase === 'connecting') status = 'Connecting…';
    else if (call.phase === 'active') status = fmtDur((Date.now() - (call.startedAt || Date.now())) / 1000);
    $('callStatus').textContent = status;

    const actions = $('callActions');
    actions.innerHTML = '';
    const mk = (cls, icon, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'call-btn ' + cls;
      b.textContent = icon;
      b.addEventListener('click', fn);
      actions.appendChild(b);
      return b;
    };

    if (call.phase === 'incoming') {
      mk('accept', '📞', acceptCall);
      mk('decline', '✕', () => declineCall());
    } else if (call.phase === 'active' || call.phase === 'connecting') {
      const mute = mk('', '🎙', toggleMute);
      if (S.localStream && S.localStream.getAudioTracks().some((t) => !t.enabled)) mute.classList.add('muted');
      mk('decline', '✕', () => endCall(true));
    } else {
      mk('decline', '✕', () => endCall(true));
    }
  }

  async function acceptCall() {
    if (!S.call || S.call.phase !== 'incoming') return;
    stopRingtone();
    S.socket.emit('call:accept', { callId: S.call.call.id });
    S.call.phase = 'connecting';
    renderCall();
    try { await ensureMic(); }
    catch (err) { toast(err.message); endCall(true); }
  }

  function declineCall() {
    if (!S.call) return;
    S.socket.emit('call:decline', { callId: S.call.call.id });
    cleanupCall(false);
  }

  async function beginCaller() {
    try {
      await ensureMic();
      await setupPeer(true);
    } catch (err) {
      toast(err.message);
      endCall(true);
    }
  }

  async function setupPeer(caller) {
    if (S.pc) return S.pc;
    const pc = new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun.cloudflare.com:3478' },
      ],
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
      const audio = $('remoteAudio');
      audio.srcObject = e.streams[0];
      audio.play().catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      if (!S.call) return;
      if (pc.connectionState === 'connected') {
        S.call.phase = 'active';
        S.call.startedAt = Date.now();
        startCallTimer();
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
        await ensureMic();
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
    if (!S.localStream) return;
    const enabled = S.localStream.getAudioTracks().some((t) => t.enabled);
    S.localStream.getAudioTracks().forEach((t) => { t.enabled = !enabled; });
    renderCall();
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
      tone(660, 0, 0.18, 0.05);
      tone(880, 0.22, 0.18, 0.05);
    }, 1800);
    tone(660, 0, 0.18, 0.05);
    tone(880, 0.22, 0.18, 0.05);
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

  function cleanupCall(stopTracks) {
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
    if (stopTracks && S.localStream) {
      S.localStream.getTracks().forEach((t) => t.stop());
    }
    if (S.localStream) {
      S.localStream.getTracks().forEach((t) => t.stop());
      S.localStream = null;
    }
    S.pendingIce = [];
    S.call = null;
    $('remoteAudio').srcObject = null;
    $('call').hidden = true;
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
      if (chatId === S.activeId) {
        chat.unread = 0;
        if (document.visibilityState === 'visible') markRead();
      } else if (isNew && message.sender.id !== S.me.id && message.type !== 'system') {
        chat.unread = (chat.unread || 0) + 1;
        sfx('msg');
      }
    }

    if (chatId === S.activeId) {
      if (isNew) appendMessage(message);
      else replaceNode(message);
      if (isNew && (isNearBottom() || message.sender.id === S.me.id)) scrollBottom(false);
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
    $('callBtn').addEventListener('click', startCall);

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
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendText();
      }
    });
    $('input').addEventListener('paste', (e) => {
      const items = (e.clipboardData && e.clipboardData.items) || [];
      for (const item of items) {
        if (item.type && item.type.indexOf('image/') === 0) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            handleFiles([file]);
            return;
          }
        }
      }
    });
    $('attachBtn').addEventListener('click', () => $('fileInput').click());
    $('fileInput').addEventListener('change', (e) => {
      const files = e.target.files;
      e.target.value = '';
      handleFiles(files);
    });
    $('voiceBtn').addEventListener('click', toggleRecording);
    $('recCancel').addEventListener('click', () => stopRecording(false));
    $('recSend').addEventListener('click', () => stopRecording(true));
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

    $('sheet').addEventListener('click', (e) => {
      if (e.target === $('sheet')) closeSheet();
    });
    $('sheetBody').addEventListener('click', (e) => {
      const act = e.target && e.target.dataset ? e.target.dataset.act : null;
      if (act) doSheetAction(act);
    });

    $('modal').addEventListener('click', (e) => {
      if (e.target === $('modal')) closeModal();
    });

    $('lightbox').addEventListener('click', () => {
      $('lightbox').hidden = true;
      $('lightboxImg').src = '';
    });

    const inner = $('messagesInner');
    let pressTimer = null;
    let pressPoint = null;
    let longPressed = false;

    inner.addEventListener('pointerdown', (e) => {
      const msgEl = e.target.closest('.msg');
      if (!msgEl) return;
      if (e.target.closest('a, audio, video, button, img')) return;
      pressPoint = { x: e.clientX, y: e.clientY, id: msgEl.dataset.id };
      clearTimeout(pressTimer);
      pressTimer = setTimeout(() => {
        longPressed = true;
        const m = (S.messages.get(S.activeId) || []).find((x) => String(x.id) === pressPoint.id);
        if (m) openSheet(m);
      }, 480);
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

    document.addEventListener('click', () => audioCtx(), { once: true });
    window.addEventListener('beforeunload', () => {
      if (S.call && S.socket) S.socket.emit('call:end', { callId: S.call.call.id });
    });

    boot();
  }

  document.addEventListener('DOMContentLoaded', init);
  if (document.readyState !== 'loading') init();
})();
