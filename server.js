'use strict';

const http = require('http');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');

/* ------------------------------------------------------------------ *
 * Crash guards — a dropped socket or bad payload must never kill the
 * 24/7 process running on the phone.
 * ------------------------------------------------------------------ */
process.on('uncaughtException', (err) => console.error('[uncaughtException]', err));
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));

/* ------------------------------------------------------------------ *
 * Config
 * ------------------------------------------------------------------ */
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const ROOM_SECRET = process.env.ROOM_SECRET || 'QWBD1UjPwroA6f6rF4Fo';
const MAX_MESSAGES = 50;
const MAX_TEXT = 2000;
const MAX_IMAGE_BYTES = Math.floor(1.5 * 1024 * 1024);
const ROOM_TTL_MS = 6 * 60 * 60 * 1000;

/* ------------------------------------------------------------------ *
 * In-memory state (no DB)
 *   roomId -> { history: Message[], voice: Map<socketId, VoiceUser> }
 * ------------------------------------------------------------------ */
const rooms = new Map();

function getRoom(id) {
  let room = rooms.get(id);
  if (!room) {
    room = { history: [], voice: new Map(), timer: null };
    rooms.set(id, room);
  }
  if (room.timer) {
    clearTimeout(room.timer);
    room.timer = null;
  }
  return room;
}

function scheduleRoomCleanup(id) {
  const room = rooms.get(id);
  if (!room) return;
  const live = io.sockets.adapter.rooms.get(id);
  if (live && live.size > 0) return;
  if (room.timer) clearTimeout(room.timer);
  room.timer = setTimeout(() => {
    const r = rooms.get(id);
    if (!r) return;
    const still = io.sockets.adapter.rooms.get(id);
    if (still && still.size > 0) return;
    rooms.delete(id);
  }, ROOM_TTL_MS);
  if (room.timer.unref) room.timer.unref();
}

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */
function hashRoom(code) {
  return crypto.createHash('sha256').update('room:' + code).digest('hex').slice(0, 16);
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function colorFor(name) {
  let h = 0;
  for (let i = 0; i < name.length; i += 1) h = (h * 31 + name.charCodeAt(i)) % 360;
  return 'hsl(' + h + ', 55%, 52%)';
}

function imageBytes(dataUrl) {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return Infinity;
  const b64 = dataUrl.slice(comma + 1).replace(/=+$/, '');
  return Math.floor((b64.length * 3) / 4);
}

const IMAGE_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/;

const guard = (fn) => (...args) => {
  try {
    const out = fn(...args);
    if (out && typeof out.catch === 'function') {
      out.catch((err) => console.error('[handler]', err));
    }
  } catch (err) {
    console.error('[handler]', err);
  }
};

function broadcastVoice(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;
  io.to(roomId).emit('voice:list', Array.from(room.voice.values()));
}

function relaySignal(event, socket, payload) {
  if (!payload || typeof payload !== 'object') return;
  const to = payload.to;
  if (typeof to !== 'string' || to === socket.id) return;
  const room = rooms.get(socket.data.roomId);
  if (!room || !room.voice.has(to)) return;

  if (event === 'rtc:ice-candidate') {
    if (!payload.candidate || typeof payload.candidate !== 'object') return;
    io.to(to).emit(event, { from: socket.id, candidate: payload.candidate });
    return;
  }
  if (!payload.sdp || typeof payload.sdp !== 'object') return;
  io.to(to).emit(event, { from: socket.id, sdp: payload.sdp });
}

/* ------------------------------------------------------------------ *
 * HTTP
 * ------------------------------------------------------------------ */
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(
  express.static(path.join(__dirname, 'public'), {
    index: 'index.html',
    etag: true,
    maxAge: '1h',
    setHeaders(res, filePath) {
      if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  })
);

app.get('/healthz', (_req, res) => {
  res.json({ ok: true, uptime: Math.round(process.uptime()), rooms: rooms.size });
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  transports: ['websocket', 'polling'],
  maxHttpBufferSize: 4 * 1024 * 1024,
  pingInterval: 20000,
  pingTimeout: 30000,
  allowEIO3: true,
});

/* ------------------------------------------------------------------ *
 * Auth gate (handshake)
 * ------------------------------------------------------------------ */
io.use((socket, next) => {
  try {
    const auth = socket.handshake.auth || {};
    const nickname = String(auth.nickname || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 24);
    const code = String(auth.code || '');
    if (!nickname) return next(new Error('Nickname is required'));
    if (!safeEqual(code, ROOM_SECRET)) return next(new Error('Wrong room code'));
    socket.data.nickname = nickname;
    socket.data.color = colorFor(nickname);
    socket.data.roomId = hashRoom(code);
    socket.data.chatTimes = [];
    return next();
  } catch (err) {
    return next(new Error('Auth failed'));
  }
});

/* ------------------------------------------------------------------ *
 * Sockets
 * ------------------------------------------------------------------ */
io.on('connection', (socket) => {
  const { roomId, nickname, color } = socket.data;
  const room = getRoom(roomId);
  socket.join(roomId);

  socket.emit('chat:me', { id: socket.id, nickname, color });
  socket.emit('chat:history', room.history);
  socket.emit('voice:list', Array.from(room.voice.values()));
  socket.to(roomId).emit('chat:system', {
    text: nickname + ' joined',
    ts: Date.now(),
    kind: 'join',
  });

  /* ---------------- text chat ---------------- */
  socket.on(
    'chat:send',
    guard((payload, ack) => {
      const now = Date.now();
      socket.data.chatTimes = (socket.data.chatTimes || []).filter((t) => now - t < 10000);
      if (socket.data.chatTimes.length >= 15) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Too many messages, wait a moment' });
        return;
      }

      const r = getRoom(roomId);
      const type = payload && payload.type === 'image' ? 'image' : 'text';
      const msg = {
        id: crypto.randomUUID(),
        ts: now,
        from: { id: socket.id, nickname, color },
        type,
      };

      if (type === 'image') {
        const image = String((payload && payload.image) || '');
        if (!IMAGE_RE.test(image) || imageBytes(image) > MAX_IMAGE_BYTES) {
          if (typeof ack === 'function') ack({ ok: false, error: 'Image rejected (max 1.5MB)' });
          return;
        }
        msg.image = image;
      } else {
        const text = String((payload && payload.text) || '')
          .trim()
          .slice(0, MAX_TEXT);
        if (!text) {
          if (typeof ack === 'function') ack({ ok: false, error: 'Empty message' });
          return;
        }
        msg.text = text;
      }

      socket.data.chatTimes.push(now);
      r.history.push(msg);
      if (r.history.length > MAX_MESSAGES) {
        r.history.splice(0, r.history.length - MAX_MESSAGES);
      }
      io.to(roomId).emit('chat:message', msg);
      if (typeof ack === 'function') ack({ ok: true, id: msg.id });
    })
  );

  /* ---------------- voice membership ---------------- */
  socket.on(
    'voice:join',
    guard((payload, ack) => {
      const r = getRoom(roomId);
      const peers = Array.from(r.voice.values()).filter((p) => p.id !== socket.id);
      r.voice.set(socket.id, {
        id: socket.id,
        nickname,
        color,
        muted: !!(payload && payload.muted),
        deafened: !!(payload && payload.deafened),
      });
      broadcastVoice(roomId);
      if (typeof ack === 'function') ack({ ok: true, peers });
      socket.to(roomId).emit('chat:system', {
        text: nickname + ' joined voice',
        ts: Date.now(),
        kind: 'voice',
      });
    })
  );

  socket.on(
    'voice:leave',
    guard(() => {
      const r = getRoom(roomId);
      if (!r.voice.delete(socket.id)) return;
      broadcastVoice(roomId);
      socket.to(roomId).emit('chat:system', {
        text: nickname + ' left voice',
        ts: Date.now(),
        kind: 'voice',
      });
    })
  );

  socket.on(
    'voice:state',
    guard((payload) => {
      const r = rooms.get(roomId);
      const me = r && r.voice.get(socket.id);
      if (!me) return;
      me.muted = !!(payload && payload.muted);
      me.deafened = !!(payload && payload.deafened);
      broadcastVoice(roomId);
    })
  );

  /* ---------------- WebRTC signaling (mesh) ---------------- */
  socket.on('rtc:offer', guard((payload) => relaySignal('rtc:offer', socket, payload)));
  socket.on('rtc:answer', guard((payload) => relaySignal('rtc:answer', socket, payload)));
  socket.on('rtc:ice-candidate', guard((payload) => relaySignal('rtc:ice-candidate', socket, payload)));

  /* ---------------- cleanup ---------------- */
  socket.on(
    'disconnecting',
    guard(() => {
      const r = rooms.get(roomId);
      if (r && r.voice.delete(socket.id)) broadcastVoice(roomId);
      socket.to(roomId).emit('chat:system', {
        text: nickname + ' left',
        ts: Date.now(),
        kind: 'leave',
      });
    })
  );

  socket.on(
    'disconnect',
    guard(() => {
      scheduleRoomCleanup(roomId);
    })
  );
});

server.on('error', (err) => console.error('[server]', err));

server.listen(PORT, HOST, () => {
  console.log('[nest] listening on http://' + HOST + ':' + PORT);
  console.log('[nest] using built-in room code (override with ROOM_SECRET)');
});
