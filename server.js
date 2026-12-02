'use strict';

const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');
const os = require('os');
const express = require('express');
const { Server } = require('socket.io');

process.on('uncaughtException', (err) => console.error('[uncaughtException]', err));
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));

let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (err) {
  console.error('node:sqlite is unavailable. Update Node.js (pkg install nodejs, Node >= 23.4).');
  process.exit(1);
}

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const MAX_TEXT = 4000;
/* Per-kind ceilings. Photos are compressed client-side before upload, so a generous
   number only ever helps the fallback path; voice/video notes need real room. */
const LIMITS = {
  image: 25 * 1024 * 1024,
  video: 50 * 1024 * 1024,
  video_note: 50 * 1024 * 1024,
  voice: 25 * 1024 * 1024,
  audio: 25 * 1024 * 1024,
  file: 50 * 1024 * 1024,
  sticker: 8 * 1024 * 1024,
};
const MAX_FILE = LIMITS.file;
const MAX_MEDIA = LIMITS.video;

/* Accepted MIME types per upload kind. Anything outside the list is refused with 415 so a
   mislabelled container cannot be stored and later fail to play. */
const MIME_ALLOW = {
  image: /^image\/(png|jpeg|jpg|webp|gif|apng|avif)$/,
  video: /^video\/(webm|mp4|quicktime|x-matroska|ogg)$/,
  video_note: /^video\/(webm|mp4|quicktime)$/,
  voice: /^audio\/(webm|ogg|mp4|mpeg|m4a|x-m4a|aac|wav)$/,
  audio: /^audio\/(webm|ogg|mp4|mpeg|m4a|x-m4a|aac|wav)$/,
  file: /^./,
  sticker: /^(image|video)\/(png|jpeg|jpg|webp|gif|apng|avif|webm|mp4)$/,
};
const ANIMATED_MIME = /^image\/(gif|apng)$/;

function mimeAllowed(kind, mime) {
  const re = MIME_ALLOW[kind] || MIME_ALLOW.file;
  return re.test(String(mime || ''));
}
const INVITE_CODE = String(process.env.INVITE_CODE || '').trim();
const COOKIE_NAME = 'nest_session';
const SESSION_TTL = 90 * 24 * 60 * 60 * 1000;
const PUBLIC_URL = String(process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const EXTRA_ORIGINS = String(process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const TURN_URLS = String(process.env.TURN_URLS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const TURN_SECRET = String(process.env.TURN_SECRET || '').trim();
const TURN_USER = String(process.env.TURN_USERNAME || '').trim();
const TURN_PASS = String(process.env.TURN_CREDENTIAL || '').trim();
const TURN_TTL = 12 * 60 * 60;

/* Web Push (VAPID). Generated once and persisted so restarts keep subscriptions valid.
   DATA_DIR is created first: on a fresh install the key write would otherwise fail and
   every restart would mint new keys, silently invalidating all push subscriptions. */
fs.mkdirSync(DATA_DIR, { recursive: true });
const VAPID_FILE = path.join(DATA_DIR, 'vapid.json');
let webpush = null;
let vapidPublicKey = '';
try {
  webpush = require('web-push');
  let keys = null;
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    keys = { publicKey: process.env.VAPID_PUBLIC_KEY.trim(), privateKey: process.env.VAPID_PRIVATE_KEY.trim() };
  } else if (fs.existsSync(VAPID_FILE)) {
    try { keys = JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8')); } catch (err) { keys = null; }
  }
  if (!keys || !keys.publicKey || !keys.privateKey) {
    keys = webpush.generateVAPIDKeys();
    fs.writeFileSync(VAPID_FILE, JSON.stringify(keys), { mode: 0o600 });
  }
  vapidPublicKey = keys.publicKey;
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'mailto:admin@example.com',
    keys.publicKey,
    keys.privateKey
  );
  console.log('[push] ready');
} catch (err) {
  console.warn('[push] disabled:', err.message);
  webpush = null;
}

fs.mkdirSync(MEDIA_DIR, { recursive: true });

/* Uploads live under media/<kind>/<id> so a filesystem backup or a look inside the data
   directory is readable. Older installs kept everything flat in media/<id>; mediaPath()
   checks both, so no migration step can break existing chats. */
const MEDIA_KINDS = ['image', 'video', 'video_note', 'voice', 'audio', 'file', 'sticker', 'gif'];
for (const kind of MEDIA_KINDS) fs.mkdirSync(path.join(MEDIA_DIR, kind), { recursive: true });

function mediaPath(media) {
  if (!media) return null;
  const id = String(media.id || '');
  if (!/^[a-z0-9]+$/i.test(id)) return null;
  if (media.kind && MEDIA_KINDS.includes(media.kind)) {
    const nested = path.join(MEDIA_DIR, media.kind, id);
    if (fs.existsSync(nested)) return nested;
  }
  const flat = path.join(MEDIA_DIR, id);
  return fs.existsSync(flat) ? flat : null;
}

function storeMedia(id, kind, buf) {
  const dir = MEDIA_KINDS.includes(kind) ? path.join(MEDIA_DIR, kind) : MEDIA_DIR;
  fs.writeFileSync(path.join(dir, id), buf);
}

function readMediaBytes(media) {
  try {
    const file = mediaPath(media);
    if (!file) return null;
    return fs.readFileSync(file);
  } catch (err) {
    return null;
  }
}

/* Animation detection without an image library: read the container markers directly.
   - GIF: several image descriptors / a NETSCAPE loop block means more than one frame.
   - PNG/APNG: an `acTL` chunk declares the frame count.
   - WebP: a `VP8X` header with the animation flag, or an `ANIM` chunk.
   This decides whether the UI renders a video-like looping element and whether the editor
   is allowed to flatten the file (it must not flatten an animation). */
function isAnimatedImage(buf, mime) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return false;
  const type = String(mime || '').toLowerCase();
  if (type === 'image/gif') {
    let frames = 0;
    for (let i = 0; i + 3 < buf.length; i += 1) {
      if (buf[i] === 0x21 && buf[i + 1] === 0xf9 && buf[i + 2] === 0x04) frames += 1;
      if (frames > 1) return true;
    }
    return false;
  }
  if (type === 'image/png' || type === 'image/apng') {
    return buf.includes(Buffer.from('acTL', 'ascii'));
  }
  if (type === 'image/webp') {
    if (buf.slice(0, 4).toString('ascii') !== 'RIFF') return false;
    if (buf.includes(Buffer.from('ANIM', 'ascii'))) return true;
    /* VP8X: animation flag is bit 1 of the feature byte at offset 20. */
    if (buf.slice(12, 16).toString('ascii') === 'VP8X' && buf.length > 20) {
      return (buf[20] & 0x02) !== 0;
    }
    return false;
  }
  return false;
}

const db = new DatabaseSync(path.join(DATA_DIR, 'nest.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
/* A phone-hosted server writes in small bursts. WAL frames are checkpointed every ~200
   pages instead of the 1000-page default, which keeps the -wal file small (less flash wear
   and less to recover on an unclean shutdown) at no measurable cost for this workload. */
PRAGMA wal_autocheckpoint = 200;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  color         TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  last_seen     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  remember   INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS chats (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  type       TEXT NOT NULL CHECK(type IN ('dm','group','channel')),
  title      TEXT,
  owner_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  last_seq   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS chat_members (
  chat_id            INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role               TEXT NOT NULL DEFAULT 'member',
  joined_at          INTEGER NOT NULL,
  last_read_seq      INTEGER NOT NULL DEFAULT 0,
  last_delivered_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (chat_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_members_user ON chat_members(user_id);

CREATE TABLE IF NOT EXISTS messages (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id        INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  seq            INTEGER NOT NULL,
  sender_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  type           TEXT NOT NULL,
  text           TEXT,
  media_id       TEXT,
  reply_to       INTEGER,
  forwarded_from INTEGER,
  client_id      TEXT,
  created_at     INTEGER NOT NULL,
  edited_at      INTEGER,
  deleted_at     INTEGER,
  UNIQUE(chat_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, seq DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client ON messages(sender_id, client_id) WHERE client_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS reactions (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id, emoji)
);

CREATE TABLE IF NOT EXISTS pins (
  chat_id    INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  pinned_by  INTEGER NOT NULL,
  pinned_at  INTEGER NOT NULL,
  PRIMARY KEY (chat_id, message_id)
);

CREATE TABLE IF NOT EXISTS media (
  id         TEXT PRIMARY KEY,
  owner_id   INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  name       TEXT,
  duration   INTEGER,
  width      INTEGER,
  height     INTEGER,
  waveform   TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hidden_messages (
  user_id    INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  PRIMARY KEY (user_id, message_id)
);

CREATE TABLE IF NOT EXISTS calls (
  id         TEXT PRIMARY KEY,
  chat_id    INTEGER,
  caller_id  INTEGER NOT NULL,
  callee_id  INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  status     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_calls_active ON calls(status);

/* One row per person in a call. 1:1 calls create one row for the caller and one for the
   callee, so the same code path drives a mesh group call: every participant asks this table
   who else is on the line instead of assuming "the other one". */
CREATE TABLE IF NOT EXISTS call_participants (
  call_id   TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state     TEXT NOT NULL DEFAULT 'invited',
  joined_at INTEGER,
  left_at   INTEGER,
  PRIMARY KEY (call_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_call_participants_user ON call_participants(user_id);

CREATE TABLE IF NOT EXISTS polls (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  chat_id    INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  question   TEXT NOT NULL,
  multiple   INTEGER NOT NULL DEFAULT 0,
  anonymous  INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS poll_options (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  text       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_poll_options ON poll_options(message_id, position);

CREATE TABLE IF NOT EXISTS poll_votes (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  option_id  INTEGER NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, option_id, user_id)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   TEXT NOT NULL UNIQUE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  user_agent TEXT,
  created_at INTEGER NOT NULL,
  last_used  INTEGER
);

CREATE TABLE IF NOT EXISTS sticker_packs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id   INTEGER REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  icon       TEXT NOT NULL,
  builtin    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS stickers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  pack_id    INTEGER NOT NULL REFERENCES sticker_packs(id) ON DELETE CASCADE,
  emoji      TEXT NOT NULL,
  media_id   TEXT REFERENCES media(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);
`);

/* migrations for databases created by older Nest versions */
try { db.exec('ALTER TABLE media ADD COLUMN waveform TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE sessions ADD COLUMN remember INTEGER NOT NULL DEFAULT 1'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE users ADD COLUMN bio TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE users ADD COLUMN avatar_media_id TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE chat_members ADD COLUMN muted_until INTEGER'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE sticker_packs ADD COLUMN creator_id INTEGER'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE sticker_packs ADD COLUMN title TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE sticker_packs ADD COLUMN slug TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE sticker_packs ADD COLUMN cover_url TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE sticker_packs ADD COLUMN is_animated INTEGER NOT NULL DEFAULT 0'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE stickers ADD COLUMN file_url TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE stickers ADD COLUMN mime_type TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE stickers ADD COLUMN is_animated INTEGER NOT NULL DEFAULT 0'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE stickers ADD COLUMN order_index INTEGER NOT NULL DEFAULT 0'); } catch (err) { /* already present */ }
/* v4.2: per-user chat state. Archived chats live on the membership row, not on the chat, so
   one person archiving a family group does not hide it for everybody. */
try { db.exec('ALTER TABLE chat_members ADD COLUMN archived INTEGER NOT NULL DEFAULT 0'); } catch (err) { /* already present */ }
/* v4.2: a track pinned to a profile, like Telegram's profile music. */
try { db.exec('ALTER TABLE users ADD COLUMN pinned_track_media_id TEXT'); } catch (err) { /* already present */ }
/* v5: a photo for a group or channel. DMs take theirs from the other person. */
try { db.exec('ALTER TABLE chats ADD COLUMN avatar_media_id TEXT'); } catch (err) { /* already present */ }
/* v4.2: a call can now have more than two sides; callee_id keeps its old meaning (the peer of
   a 1:1 call) and becomes 0 for a group call. */
try { db.exec("ALTER TABLE calls ADD COLUMN group_mode INTEGER NOT NULL DEFAULT 0"); } catch (err) { /* already present */ }

/* v6 messaging mechanics. Every column is nullable or defaults to the behaviour of an older
   row, so a phone that upgrades mid-conversation keeps reading its history. */
try { db.exec('ALTER TABLE messages ADD COLUMN quote_text TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE messages ADD COLUMN silent INTEGER NOT NULL DEFAULT 0'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE messages ADD COLUMN effect TEXT'); } catch (err) { /* already present */ }
/* Formatting is stored as a JSON span list rather than as HTML: the server never has to
   parse markup, and a client that does not know a tag simply shows the plain text. */
try { db.exec('ALTER TABLE messages ADD COLUMN entities TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE messages ADD COLUMN album_id TEXT'); } catch (err) { /* already present */ }
/* A forward can hide the original author or strip the caption, like Telegram's two switches. */
try { db.exec('ALTER TABLE messages ADD COLUMN hidden_sender INTEGER NOT NULL DEFAULT 0'); } catch (err) { /* already present */ }
/* View-once media: the flag lives on the media row, the consumption is per viewer. */
try { db.exec('ALTER TABLE media ADD COLUMN view_once INTEGER NOT NULL DEFAULT 0'); } catch (err) { /* already present */ }

db.exec(`
CREATE TABLE IF NOT EXISTS media_views (
  media_id  TEXT NOT NULL,
  user_id   INTEGER NOT NULL,
  viewed_at INTEGER NOT NULL,
  PRIMARY KEY (media_id, user_id)
);

/* Cloud drafts: one row per (user, chat). Typing on the phone and opening the desktop build
   must show the same half-written sentence, which localStorage cannot do. */
CREATE TABLE IF NOT EXISTS drafts (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id    INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  text       TEXT NOT NULL DEFAULT '',
  reply_to   INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, chat_id)
);

CREATE TABLE IF NOT EXISTS scheduled_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id    INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  sender_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT NOT NULL DEFAULT 'text',
  text       TEXT,
  media_id   TEXT,
  reply_to   INTEGER,
  client_id  TEXT,
  silent     INTEGER NOT NULL DEFAULT 0,
  effect     TEXT,
  entities   TEXT,
  quote_text TEXT,
  send_at    INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scheduled_due ON scheduled_messages(send_at);

/* Custom folders. filter_json is the rule set the client evaluates against the chat list:
   {types:[], unread:bool, muted:bool, excludeMuted:bool, chatIds:[], excludeIds:[]}. Keeping
   it as JSON means adding a filter does not need a migration. */
CREATE TABLE IF NOT EXISTS chat_folders (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  icon        TEXT,
  filter_json TEXT NOT NULL DEFAULT '{}',
  position    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_folders_user ON chat_folders(user_id, position);
`);

/* An intermediate v6 build created scheduled_messages without the two formatting columns.
   Adding them outside the template keeps a database from that build from failing the INSERT. */
try { db.exec('ALTER TABLE scheduled_messages ADD COLUMN entities TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE scheduled_messages ADD COLUMN quote_text TEXT'); } catch (err) { /* already present */ }

/* A user keeps their own list/order of installed packs. The builtin pack is installed for
   everybody on first boot, and existing owners are backfilled so nothing disappears. */
db.exec(`
CREATE TABLE IF NOT EXISTS user_sticker_packs (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pack_id    INTEGER NOT NULL REFERENCES sticker_packs(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, pack_id)
);
CREATE INDEX IF NOT EXISTS idx_usp_user ON user_sticker_packs(user_id, position);
`);

/* Keep the old columns working as the single source of truth for new writes is the new
   schema; these helpers mirror the two representations so either can be read. */
/* One-time backfill for packs created by v3, which only had owner_id/name/icon. Without
   this the new columns stay NULL and the drawer shows blank titles after an upgrade. */
try {
  db.exec("UPDATE sticker_packs SET title = name WHERE title IS NULL AND name IS NOT NULL");
  db.exec('UPDATE sticker_packs SET creator_id = owner_id WHERE creator_id IS NULL AND owner_id IS NOT NULL');
  db.exec("UPDATE sticker_packs SET slug = 'pack-' || id WHERE slug IS NULL AND builtin = 0");
  db.exec('UPDATE stickers SET mime_type = (SELECT mime FROM media WHERE media.id = stickers.media_id) WHERE mime_type IS NULL AND media_id IS NOT NULL');
  db.exec('UPDATE stickers SET file_url = \'/media/\' || media_id WHERE file_url IS NULL AND media_id IS NOT NULL');
  /* order_index defaults to 0 for every legacy row; number them so the pack keeps the order
     it was created in instead of an arbitrary tie-break. */
  const legacy = db.prepare('SELECT id FROM sticker_packs').all();
  for (const pack of legacy) {
    const rows = db.prepare('SELECT id FROM stickers WHERE pack_id = ? ORDER BY id ASC').all(pack.id);
    rows.forEach((row, index) => {
      db.prepare('UPDATE stickers SET order_index = ? WHERE id = ? AND order_index = 0').run(index, row.id);
    });
  }
} catch (err) {
  console.warn('[migrate stickers]', err.message);
}

function packCreatorId(row) {
  return row.creator_id != null ? row.creator_id : row.owner_id;
}
function packTitle(row) {
  return row.title != null ? row.title : row.name;
}
function ensurePackInstalled(userId, packId, position) {
  const existing = db.prepare('SELECT 1 FROM user_sticker_packs WHERE user_id = ? AND pack_id = ?').get(userId, packId);
  if (existing) return;
  const max = db.prepare('SELECT COALESCE(MAX(position), -1) AS m FROM user_sticker_packs WHERE user_id = ?').get(userId).m;
  /* Always append at the end. A caller-supplied position is ignored on purpose: explicit
     positions used to collide with the ones already stored. */
  db.prepare('INSERT INTO user_sticker_packs(user_id,pack_id,position,created_at) VALUES(?,?,?,?)')
    .run(userId, packId, max + 1, now());
}
function installBuiltinForAll() {
  const builtin = db.prepare('SELECT id FROM sticker_packs WHERE builtin = 1').all();
  const users = db.prepare('SELECT id FROM users').all();
  for (const user of users) {
    for (const pack of builtin) installPackSafely(user.id, pack.id);
  }
}
function installPackSafely(userId, packId) {
  try { ensurePackInstalled(userId, packId); } catch (err) { /* duplicate */ }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */
const now = () => Date.now();

/* A starter sticker pack so the picker is never empty; image stickers are added per user. */
function ensureStarterPack() {
  try {
    const existing = db.prepare('SELECT id, name, title FROM sticker_packs WHERE builtin = 1').get();
    if (existing) {
      /* Backfill the new columns on installs created before they existed. */
      if (!existing.title) db.prepare("UPDATE sticker_packs SET title = ?, slug = 'nest-basics' WHERE id = ?").run(existing.name || 'Nest Basics', existing.id);
      return;
    }
    const info = db
      .prepare("INSERT INTO sticker_packs(owner_id,creator_id,name,title,slug,icon,builtin,is_animated,created_at) VALUES(NULL,NULL,'Nest Basics','Nest Basics','nest-basics','🙂',1,0,?)")
      .run(now());
    const packId = Number(info.lastInsertRowid);
    const faces = ['🙂', '😄', '😎', '🤔', '😴', '😭', '🤯', '🥳', '👍', '🙏', '🔥', '💯'];
    let order = 0;
    for (const f of faces) {
      db.prepare('INSERT INTO stickers(pack_id,emoji,media_id,order_index,created_at) VALUES(?,?,NULL,?,?)').run(packId, f, order, now());
      order += 1;
    }
  } catch (err) {
    console.warn('[stickers]', err.message);
  }
}
ensureStarterPack();
installBuiltinForAll();
const USERNAME_RE = /^[a-z0-9_]{3,24}$/;

function cleanText(value, max) {
  return String(value == null ? '' : value)
    .replace(/\u0000/g, '')
    .trim()
    .slice(0, max);
}

function colorFor(seed) {
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) h = (h * 31 + seed.charCodeAt(i)) % 360;
  return 'hsl(' + h + ', 55%, 52%)';
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return 's1$' + salt.toString('hex') + '$' + hash.toString('hex');
}

function verifyPassword(password, stored) {
  try {
    const parts = String(stored).split('$');
    if (parts.length !== 3 || parts[0] !== 's1') return false;
    const salt = Buffer.from(parts[1], 'hex');
    const expected = Buffer.from(parts[2], 'hex');
    const actual = crypto.scryptSync(password, salt, expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch (err) {
    return false;
  }
}

const tokenHash = (token) => crypto.createHash('sha256').update(token).digest('hex');

function createSession(userId, remember) {
  const token = crypto.randomBytes(32).toString('hex');
  const t = now();
  db.prepare('INSERT INTO sessions(token_hash,user_id,created_at,last_seen,remember) VALUES(?,?,?,?,?)').run(
    tokenHash(token), userId, t, t, remember === false ? 0 : 1
  );
  return token;
}

function userByToken(token) {
  if (!token) return null;
  const hash = tokenHash(token);
  const row = db
    .prepare('SELECT u.*, s.remember AS session_remember FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?')
    .get(hash);
  if (row) {
    const t = now();
    db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ? AND last_seen < ?').run(
      t, hash, t - 5 * 60 * 1000
    );
  }
  return row || null;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch (err) {
      out[key] = part.slice(idx + 1).trim();
    }
  }
  return out;
}

function tokenFromRequest(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7);
  return parseCookies(req.headers.cookie)[COOKIE_NAME] || '';
}

function setSessionCookie(req, res, token, remember) {
  const secure = req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  const parts = [
    COOKIE_NAME + '=' + encodeURIComponent(token),
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (remember !== false) parts.push('Max-Age=' + Math.floor(SESSION_TTL / 1000));
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', COOKIE_NAME + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
}


function pinnedTrackFor(row) {
  if (!row || !row.pinned_track_media_id) return null;
  const m = db.prepare('SELECT * FROM media WHERE id = ?').get(row.pinned_track_media_id);
  if (!m) return null;
  return {
    id: m.id,
    url: '/media/' + m.id,
    name: m.name || 'Pinned track',
    mime: m.mime,
    duration: m.duration,
  };
}

function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    color: row.color,
    bio: row.bio || '',
    avatarUrl: row.avatar_media_id ? '/media/' + row.avatar_media_id : null,
    lastSeen: row.last_seen,
    online: isOnline(row.id),
    pinnedTrack: pinnedTrackFor(row),
  };
}

function userById(id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
}

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (e) { /* ignore */ }
    throw err;
  }
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/* ------------------------------------------------------------------ */
/* online presence                                                     */
/* ------------------------------------------------------------------ */
const online = new Map();

function isOnline(userId) {
  const set = online.get(userId);
  return !!(set && set.size);
}

function setOnline(userId, socketId, on) {
  let set = online.get(userId);
  if (!set) {
    set = new Set();
    online.set(userId, set);
  }
  if (on) set.add(socketId);
  else set.delete(socketId);
  if (!set.size) online.delete(userId);
}

/* ------------------------------------------------------------------ */
/* Web Push                                                            */
/* ------------------------------------------------------------------ */
function pushSubscriptionsFor(userId) {
  return db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?').all(userId);
}

function savePushSubscription(userId, sub, userAgent) {
  const endpoint = String((sub && sub.endpoint) || '').trim();
  const keys = (sub && sub.keys) || {};
  if (!/^https:\/\//.test(endpoint) || !keys.p256dh || !keys.auth) return null;
  db.prepare(
    `INSERT INTO push_subscriptions(user_id,endpoint,p256dh,auth,user_agent,created_at,last_used)
     VALUES(?,?,?,?,?,?,?)
     ON CONFLICT(endpoint) DO UPDATE SET
       user_id = excluded.user_id,
       p256dh  = excluded.p256dh,
       auth    = excluded.auth,
       user_agent = excluded.user_agent`
  ).run(userId, endpoint, String(keys.p256dh), String(keys.auth), cleanText(userAgent, 200) || null, now(), null);
  /* Keep the newest few devices per user so a reinstall or a dozen stale browsers cannot
     grow the table without bound, and drop entries that have been silent for 90 days. */
  const cutoff = now() - 90 * 24 * 60 * 60 * 1000;
  db.prepare(
    `DELETE FROM push_subscriptions
      WHERE user_id = ? AND COALESCE(last_used, created_at) < ?`
  ).run(userId, cutoff);
  db.prepare(
    `DELETE FROM push_subscriptions
      WHERE user_id = ? AND id NOT IN (
        SELECT id FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 8
      )`
  ).run(userId, userId);
  return db.prepare('SELECT * FROM push_subscriptions WHERE endpoint = ?').get(endpoint);
}

function deletePushSubscription(endpoint) {
  if (!endpoint) return;
  db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(String(endpoint));
}

/* Push bodies go to the lock screen, where `**bold**` and `||spoiler||` read as garbage. The
   server does not parse markup for rendering, but stripping the markers for a one-line
   preview is cheap and has no effect on the stored message. */
function previewText(value, max) {
  const src = String(value || '')
    .replace(/```[a-z0-9+#-]*\n?/gi, '')
    .replace(/\[([^\]]{1,400})\]\(https?:\/\/[^\s)]+\)/g, '$1')
    .replace(/\*\*|__|~~|\+\+|\|\||`/g, '')
    .replace(/^>\s?/gm, '');
  return src.slice(0, max);
}

function pushBodyFor(message, chat) {
  const type = message.type;
  let preview = '';
  if (type === 'image') preview = '\u{1F4F7} Photo';
  else if (type === 'video') preview = '\u{1F3AC} Video';
  else if (type === 'video_note') preview = '\u{1F4F9} Video message';
  else if (type === 'voice') preview = '\u{1F3A4} Voice message';
  else if (type === 'audio') preview = '\u{1F3B5} Audio';
  else if (type === 'file') preview = '\u{1F4C4} ' + ((message.media && message.media.name) || 'File');
  else if (type === 'sticker') preview = '\u{1F642} Sticker';
  else preview = previewText(message.text, 140);
  const isGroup = chat && chat.type !== 'dm';
  const senderName = message.sender ? message.sender.displayName : 'Nest';
  return {
    title: isGroup ? (chat.title || 'Nest') : senderName,
    body: isGroup ? senderName + ': ' + preview : preview || 'New message',
  };
}

async function sendPushToUser(userId, payload) {
  if (!webpush) return 0;
  const subs = pushSubscriptionsFor(userId);
  if (!subs.length) return 0;
  const json = JSON.stringify(payload);
  let delivered = 0;
  await Promise.all(
    subs.map(async (row) => {
      try {
        await webpush.sendNotification(
          { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
          json,
          { TTL: 600, urgency: payload.urgency || 'normal' }
        );
        db.prepare('UPDATE push_subscriptions SET last_used = ? WHERE id = ?').run(now(), row.id);
        delivered += 1;
      } catch (err) {
        const code = err && (err.statusCode || err.status);
        if (code === 404 || code === 410 || code === 403) {
          deletePushSubscription(row.endpoint);
        } else {
          console.warn('[push] delivery failed', code || err.message);
        }
      }
    })
  );
  return delivered;
}

/* Push only reaches users who are not currently connected through a live socket. */
function pushNewMessage(chatId, message) {
  if (!webpush || !message || message.type === 'system') return;
  /* A silent message still lands in the chat and still bumps the unread badge; it just must
     not wake the phone. Checking here is what makes the "send without sound" switch true. */
  if (message.silent) return;
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  if (!chat) return;
  const { title, body } = pushBodyFor(message, chat);
  const payload = {
    title,
    body,
    tag: 'nest-chat-' + chatId,
    chatId,
    messageId: message.id,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    renotify: true,
  };
  for (const member of chatMembers(chatId)) {
    if (message.sender && member.id === message.sender.id) continue;
    if (isOnline(member.id)) continue;
    const mem = membership(chatId, member.id);
    if (mem && message.seq <= (mem.last_read_seq || 0)) continue;
    /* Mute silences the push but nothing else: the unread counter still grows, so the chat
       badge stays truthful when the user comes back. */
    if (mem && mem.muted_until && mem.muted_until > now()) continue;
    sendPushToUser(member.id, payload).catch((err) => console.warn('[push]', err.message));
  }
}

/* ------------------------------------------------------------------ */
/* chat / message serialization                                        */
/* ------------------------------------------------------------------ */
function chatMembers(chatId) {
  return db
    .prepare(
      `SELECT cm.*, u.username, u.display_name, u.color, u.last_seen, u.avatar_media_id
       FROM chat_members cm JOIN users u ON u.id = cm.user_id
       WHERE cm.chat_id = ?`
    )
    .all(chatId)
    .map((m) => ({
      id: m.user_id,
      username: m.username,
      displayName: m.display_name,
      color: m.color,
      avatarUrl: m.avatar_media_id ? '/media/' + m.avatar_media_id : null,
      role: m.role,
      lastReadSeq: m.last_read_seq,
      lastDeliveredSeq: m.last_delivered_seq,
      lastSeen: m.last_seen,
      online: isOnline(m.user_id),
    }));
}

function chatPayload(chatId, viewerId) {
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  if (!chat) return null;
  const mem = db
    .prepare('SELECT * FROM chat_members WHERE chat_id = ? AND user_id = ?')
    .get(chatId, viewerId);
  if (!mem) return null;

  const members = chatMembers(chatId);
  const other = chat.type === 'dm' ? members.find((m) => m.id !== viewerId) || null : null;
  /* A DM with only yourself is Saved Messages: Telegram's personal cloud chat. */
  const self = chat.type === 'dm' && !other;
  const last = db
    .prepare('SELECT * FROM messages WHERE chat_id = ? AND deleted_at IS NULL ORDER BY seq DESC LIMIT 1')
    .get(chatId);
  const unread = db
    .prepare(
      'SELECT COUNT(*) AS c FROM messages WHERE chat_id = ? AND seq > ? AND sender_id <> ? AND deleted_at IS NULL'
    )
    .get(chatId, mem.last_read_seq, viewerId).c;

  return {
    id: chat.id,
    type: chat.type,
    title: chat.type === 'dm' ? (other ? other.displayName : 'Saved Messages') : chat.title,
    isSelf: self,
    ownerId: chat.owner_id,
    createdAt: chat.created_at,
    lastSeq: chat.last_seq,
    role: mem.role,
    lastReadSeq: mem.last_read_seq,
    archived: !!mem.archived,
    members,
    other,
    unread,
    mutedUntil: mem.muted_until || null,
    muted: !!(mem.muted_until && mem.muted_until > now()),
    avatarUrl: chat.avatar_media_id ? '/media/' + chat.avatar_media_id : (other ? (other.avatarUrl || null) : null),
    lastMessage: last ? serializeMessage(last, viewerId) : null,
    pinnedCount: db.prepare('SELECT COUNT(*) AS c FROM pins WHERE chat_id = ?').get(chatId).c,
    color: self ? '#7f91a3' : other ? other.color : chat.type === 'channel' ? '#6c8ebf' : '#5aa9e6',
  };
}

function serializeMessage(row, viewerId) {
  if (!row) return null;
  const sender = row.sender_id ? userById(row.sender_id) : null;
  const media = row.media_id ? db.prepare('SELECT * FROM media WHERE id = ?').get(row.media_id) : null;
  let waveform = null;
  if (media && media.waveform) {
    try { waveform = JSON.parse(media.waveform); } catch (err) { waveform = null; }
  }
  const reactionRows = db.prepare('SELECT emoji, user_id FROM reactions WHERE message_id = ?').all(row.id);
  const grouped = new Map();
  for (const r of reactionRows) {
    if (!grouped.has(r.emoji)) grouped.set(r.emoji, []);
    grouped.get(r.emoji).push(r.user_id);
  }
  let reply = null;
  if (row.reply_to) {
    const r = db
      .prepare(
        `SELECT m.id, m.seq, m.text, m.type, m.deleted_at, u.display_name
         FROM messages m LEFT JOIN users u ON u.id = m.sender_id WHERE m.id = ?`
      )
      .get(row.reply_to);
    if (r) {
      reply = {
        id: r.id,
        seq: r.seq,
        text: r.deleted_at ? 'Deleted message' : r.text,
        type: r.deleted_at ? 'text' : r.type,
        sender: r.display_name || 'Deleted',
      };
    }
  }
  let forwardedFrom = null;
  if (row.forwarded_from) {
    const f = userById(row.forwarded_from);
    forwardedFrom = f ? f.display_name : 'Deleted';
  }
  /* A hidden forward keeps the payload honest: the name is blanked on the wire, not merely
     hidden in the UI, so an old client cannot reveal it by accident. */
  if (row.hidden_sender) forwardedFrom = null;
  /* Entities are opaque to the server: stored as JSON, shipped as JSON, rendered by the
     client. A malformed list is dropped rather than breaking the whole message. */
  let entities = null;
  if (row.entities) {
    try { entities = JSON.parse(row.entities); } catch (err) { entities = null; }
  }
  const mediaRow = media;
  let viewOnce = false;
  if (mediaRow && mediaRow.view_once) {
    viewOnce = true;
    if (viewerId) {
      const seen = db
        .prepare('SELECT 1 FROM media_views WHERE media_id = ? AND user_id = ?')
        .get(mediaRow.id, viewerId);
      if (seen) viewOnce = 'consumed';
    }
  }
  let poll = null;
  if (row.type === 'poll') {
    const p = db.prepare('SELECT * FROM polls WHERE message_id = ?').get(row.id);
    if (p) {
      const options = db
        .prepare('SELECT id, position, text FROM poll_options WHERE message_id = ? ORDER BY position')
        .all(row.id);
      const votes = db
        .prepare('SELECT option_id, user_id FROM poll_votes WHERE message_id = ?')
        .all(row.id);
      const byOption = new Map();
      for (const v of votes) {
        if (!byOption.has(v.option_id)) byOption.set(v.option_id, []);
        byOption.get(v.option_id).push(v.user_id);
      }
      poll = {
        question: p.question,
        multiple: !!p.multiple,
        anonymous: !!p.anonymous,
        totalVoters: new Set(votes.map((v) => v.user_id)).size,
        options: options.map((o) => {
          const voters = byOption.get(o.id) || [];
          return {
            id: o.id,
            text: o.text,
            votes: voters.length,
            /* An anonymous poll must not tell every member who picked what. The full list goes
               only to the viewer's own copy of the message, which is why this cannot be one
               broadcast payload; a named poll ships the real names to everyone. */
            voters: p.anonymous ? voters.filter((id) => id === viewerId) : voters,
            mine: viewerId ? voters.includes(viewerId) : false,
          };
        }),
      };
    }
  }
  return {
    id: row.id,
    chatId: row.chat_id,
    seq: row.seq,
    sender: sender
      ? {
          id: sender.id,
          username: sender.username,
          displayName: sender.display_name,
          color: sender.color,
          avatarUrl: sender.avatar_media_id ? '/media/' + sender.avatar_media_id : null,
        }
      : { id: 0, username: 'deleted', displayName: 'Deleted', color: '#555' },
    type: row.type,
    text: row.text,
    media: media
      ? {
          id: media.id,
          kind: media.kind,
          mime: media.mime,
          size: media.size,
          name: media.name,
          duration: media.duration,
          width: media.width,
          height: media.height,
          waveform,
        }
      : null,
    reply,
    forwardedFrom,
    hiddenSender: !!row.hidden_sender,
    quoteText: row.quote_text || null,
    entities,
    effect: row.effect || null,
    silent: !!row.silent,
    albumId: row.album_id || null,
    poll,
    reactions: Array.from(grouped, ([emoji, users]) => ({ emoji, users })),
    pinned: !!db.prepare('SELECT 1 FROM pins WHERE message_id = ?').get(row.id),
    createdAt: row.created_at,
    editedAt: row.edited_at,
    deleted: !!row.deleted_at,
    clientId: row.client_id,
    viewOnce,
  };
}

function membership(chatId, userId) {
  return db
    .prepare('SELECT * FROM chat_members WHERE chat_id = ? AND user_id = ?')
    .get(chatId, userId) || null;
}

/* Telegram's "Saved Messages": a DM whose only member is you, used as personal cloud storage.
   Created once per account and reused; chatPayload exposes it under the Saved Messages name. */
function ensureSelfChat(userId) {
  const existing = db
    .prepare(
      `SELECT c.id FROM chats c
         JOIN chat_members cm ON cm.chat_id = c.id
        WHERE c.type = 'dm' AND cm.user_id = ?
          AND (SELECT COUNT(*) FROM chat_members WHERE chat_id = c.id) = 1
        LIMIT 1`
    )
    .get(userId);
  if (existing) return existing.id;
  const t = now();
  let chatId;
  tx(() => {
    const info = db
      .prepare("INSERT INTO chats(type,title,owner_id,created_at,last_seq) VALUES('dm',NULL,?,?,0)")
      .run(userId, t);
    chatId = Number(info.lastInsertRowid);
    db.prepare("INSERT INTO chat_members(chat_id,user_id,role,joined_at) VALUES(?,?,'owner',?)")
      .run(chatId, userId, t);
  });
  return chatId;
}

function canModerate(chat, mem) {
  return mem && (mem.role === 'owner' || mem.role === 'admin');
}

function canPost(chat, mem) {
  if (!mem) return false;
  if (chat.type === 'channel') return mem.role === 'owner' || mem.role === 'admin';
  return true;
}

/* The six effects the composer offers. Kept server-side so an unknown name in a request is
   silently dropped instead of reaching a client that has no animation for it. */
const EFFECTS = new Set(['confetti', 'hearts', 'fire', 'fireworks', 'thumbs', 'party']);

/* Span list: [{type, offset, length, url?, lang?}]. Offsets are code-unit indexes into the
   message text, which is what String.prototype.slice uses in the renderer. Anything outside
   the text, non-integer, or of an unknown type is discarded. Caps keep one message from
   becoming a rendering bomb: 64 spans, 64 KB serialized. */
function normaliseEntities(list, textLength) {
  if (!Array.isArray(list)) return null;
  const allowed = new Set(['bold', 'italic', 'underline', 'strike', 'code', 'pre', 'spoiler', 'quote', 'link', 'text_link', 'emoji']);
  const out = [];
  for (const raw of list.slice(0, 64)) {
    if (!raw || typeof raw !== 'object') continue;
    const type = String(raw.type || '');
    if (!allowed.has(type)) continue;
    const offset = Math.max(0, Math.floor(Number(raw.offset) || 0));
    const length = Math.max(0, Math.floor(Number(raw.length) || 0));
    if (!length || offset >= textLength) continue;
    const span = { type, offset, length: Math.min(length, textLength - offset) };
    if (type === 'link' || type === 'text_link') {
      const url = cleanText(raw.url, 2048);
      if (!/^https?:\/\//i.test(url)) continue;
      span.url = url;
    }
    if (type === 'code' || type === 'pre') {
      const lang = cleanText(raw.lang, 24).replace(/[^a-z0-9+#-]/gi, '');
      if (lang) span.lang = lang;
    }
    if (type === 'emoji') {
      const id = cleanText(raw.emojiId, 64);
      if (!id) continue;
      span.emojiId = id;
    }
    out.push(span);
    if (JSON.stringify(out).length > 65536) break;
  }
  return out.length ? out : null;
}

function serializeScheduled(id) {
  const row = db.prepare('SELECT * FROM scheduled_messages WHERE id = ?').get(id);
  if (!row) return null;
  /* A row written by an older server (or a hand-edited DB) must not throw here, so a bad
     span list degrades to plain text instead of a 500 on the whole outbox. */
  let entities = null;
  if (row.entities) {
    try { entities = JSON.parse(row.entities); } catch (err) { entities = null; }
  }
  return {
    id: row.id,
    chatId: row.chat_id,
    type: row.type,
    text: row.text,
    mediaId: row.media_id,
    replyTo: row.reply_to,
    clientId: row.client_id,
    silent: !!row.silent,
    effect: row.effect,
    entities,
    quoteText: row.quote_text || null,
    sendAt: row.send_at,
    createdAt: row.created_at,
  };
}

/* ------------------------------------------------------------------ */
/* message creation                                                    */
/* ------------------------------------------------------------------ */
function createMessage(opts) {
  const chatId = Number(opts.chatId);
  const user = opts.user;
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  if (!chat) throw httpError(404, 'Chat not found');
  const mem = membership(chatId, user.id);
  if (!mem) throw httpError(403, 'Not a member of this chat');
  if (!canPost(chat, mem)) throw httpError(403, 'Only admins can post here');

  const type = ['text', 'image', 'video', 'video_note', 'voice', 'audio', 'file', 'sticker', 'poll'].includes(opts.type)
    ? opts.type
    : 'text';
  const text = cleanText(opts.text, MAX_TEXT);
  if (type === 'text' && !text) throw httpError(400, 'Message is empty');
  if (type !== 'text' && type !== 'poll' && !opts.mediaId) throw httpError(400, 'Media required');
  if (type === 'poll' && (!text || !Array.isArray(opts.pollOptions) || opts.pollOptions.length < 2)) {
    throw httpError(400, 'A poll needs a question and two options');
  }

  if (opts.mediaId && !db.prepare('SELECT 1 FROM media WHERE id = ?').get(opts.mediaId)) {
    throw httpError(400, 'Unknown media');
  }
  /* View-once is a property of the attachment, so it is stamped on the media row at send
     time. Marking it later would let the sender flip a delivered photo to one-time. */
  if (opts.mediaId && opts.viewOnce) {
    db.prepare('UPDATE media SET view_once = 1 WHERE id = ? AND owner_id = ?').run(opts.mediaId, user.id);
  }
  if (opts.clientId) {
    const dup = db
      .prepare('SELECT * FROM messages WHERE sender_id = ? AND client_id = ?')
      .get(user.id, opts.clientId);
    if (dup) return { message: serializeMessage(dup, user.id), seq: dup.seq };
  }

  let replyTo = opts.replyTo ? Number(opts.replyTo) : null;
  if (replyTo) {
    const r = db
      .prepare('SELECT id FROM messages WHERE id = ? AND chat_id = ? AND deleted_at IS NULL')
      .get(replyTo, chatId);
    if (!r) replyTo = null;
  }

  /* Formatting arrives as a span list from the client. It is re-validated here so a hostile
     client cannot hand every reader a megabyte of spans or a negative offset that would
     throw inside the renderer. */
  const entities = normaliseEntities(opts.entities, text.length);
  const effect = EFFECTS.has(String(opts.effect || '')) ? opts.effect : null;
  const silent = !!opts.silent;
  const hiddenSender = !!opts.hiddenSender;
  const quoteText = opts.quoteText ? cleanText(opts.quoteText, 400) : null;
  const albumId = opts.albumId ? cleanText(opts.albumId, 40) : null;
  const scheduledAt = opts.scheduledAt ? Math.max(now() + 5000, Number(opts.scheduledAt)) : null;
  /* Scheduled sends are parked in their own table and never enter the room: the ticker calls
     createMessage again without `scheduledAt` when the time comes. */
  if (scheduledAt) {
    const info = db
      .prepare(
        `INSERT INTO scheduled_messages
         (chat_id,sender_id,type,text,media_id,reply_to,client_id,silent,effect,entities,quote_text,send_at,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(chatId, user.id, type, text || null, opts.mediaId || null, replyTo,
        opts.clientId || null, silent ? 1 : 0, effect,
        entities ? JSON.stringify(entities) : null, quoteText, scheduledAt, now());
    return { scheduled: serializeScheduled(Number(info.lastInsertRowid)), seq: 0 };
  }

  const t = now();
  let row;
  let seq;
  tx(() => {
    seq = chat.last_seq + 1;
    db.prepare('UPDATE chats SET last_seq = ? WHERE id = ?').run(seq, chatId);
    const info = db
      .prepare(
        `INSERT INTO messages
         (chat_id,seq,sender_id,type,text,media_id,reply_to,forwarded_from,client_id,created_at,
          entities,effect,silent,hidden_sender,quote_text,album_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        chatId,
        seq,
        user.id,
        type,
        text || null,
        opts.mediaId || null,
        replyTo,
        opts.forwardedFrom || null,
        opts.clientId || null,
        t,
        entities ? JSON.stringify(entities) : null,
        effect,
        silent ? 1 : 0,
        hiddenSender ? 1 : 0,
        quoteText,
        albumId
      );
    db.prepare(
      'UPDATE chat_members SET last_read_seq = MAX(last_read_seq, ?), last_delivered_seq = MAX(last_delivered_seq, ?) WHERE chat_id = ? AND user_id = ?'
    ).run(seq, seq, chatId, user.id);
    row = db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(info.lastInsertRowid));
    if (type === 'poll') {
      db.prepare('INSERT INTO polls(message_id,chat_id,question,multiple,anonymous) VALUES(?,?,?,?,?)')
        .run(row.id, chatId, text, opts.pollMultiple ? 1 : 0, opts.pollAnonymous === false ? 0 : 1);
      const ins = db.prepare('INSERT INTO poll_options(message_id,position,text) VALUES(?,?,?)');
      opts.pollOptions.slice(0, 10).forEach((label, i) => {
        const clean = cleanText(label, 100);
        if (clean) ins.run(row.id, i, clean);
      });
    }
  });

  const message = serializeMessage(row, user.id);
  emitMessage(chatId, 'message:new', row);
  /* A silent message is stored and delivered normally, it just does not ring or push. */
  if (silent) return { message, seq, silent: true };

  for (const m of chatMembers(chatId)) {
    if (m.id === user.id) continue;
    if (isOnline(m.id)) {
      db.prepare(
        'UPDATE chat_members SET last_delivered_seq = MAX(last_delivered_seq, ?) WHERE chat_id = ? AND user_id = ?'
      ).run(seq, chatId, m.id);
      io.to('chat:' + chatId).emit('delivered', { chatId, userId: m.id, seq });
    }
  }
  pushNewMessage(chatId, message);
  return { message, seq };
}

function systemMessage(chatId, text) {
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  if (!chat) return;
  let row;
  let seq;
  tx(() => {
    seq = chat.last_seq + 1;
    db.prepare('UPDATE chats SET last_seq = ? WHERE id = ?').run(seq, chatId);
    const info = db
      .prepare(
        'INSERT INTO messages(chat_id,seq,sender_id,type,text,created_at) VALUES(?,?,NULL,?,?,?)'
      )
      .run(chatId, seq, 'system', cleanText(text, 300), now());
    row = db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(info.lastInsertRowid));
  });
  emitMessage(chatId, 'message:new', row);
}

function attachSocketsToChat(chatId, userIds) {
  for (const uid of userIds) {
    io.in('user:' + uid).socketsJoin('chat:' + chatId);
  }
}

function emitChatUpdated(chatId) {
  for (const m of chatMembers(chatId)) {
    io.to('user:' + m.id).emit('chat:updated', chatPayload(chatId, m.id));
  }
}

/* Who voted for what is the one part of a message that differs per reader: an anonymous poll
   marks your own choice but must not name anyone else. Such a message is emitted per member;
   everything else is identical for the whole room and goes out once. */
function emitMessage(chatId, event, row) {
  if (!row || row.type !== 'poll') {
    io.to('chat:' + chatId).emit(event, { chatId, message: serializeMessage(row) });
    return;
  }
  for (const m of chatMembers(chatId)) {
    io.to('user:' + m.id).emit(event, { chatId, message: serializeMessage(row, m.id) });
  }
}

function emitPins(chatId) {
  for (const m of chatMembers(chatId)) {
    const pins = db
      .prepare('SELECT message_id FROM pins WHERE chat_id = ? ORDER BY pinned_at DESC LIMIT 10')
      .all(chatId)
      .map((p) => db.prepare('SELECT * FROM messages WHERE id = ?').get(p.message_id))
      .filter(Boolean)
      .map((row) => serializeMessage(row, m.id));
    io.to('user:' + m.id).emit('pins:updated', { chatId, pins });
  }
}

function emitChatRemoved(chatId, userId) {
  io.to('user:' + userId).emit('chat:removed', { chatId });
  io.in('user:' + userId).socketsLeave('chat:' + chatId);
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

/* Tunnels terminate TLS and forward the public host; rebuild the origin from it so
   cookies, CSP and CORS stay correct no matter which tunnel domain is in use. */
function requestOrigin(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (!host) return '';
  return proto + '://' + host;
}

function originAllowed(req) {
  if (!EXTRA_ORIGINS.length) return true;
  const origin = requestOrigin(req);
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return (
    EXTRA_ORIGINS.includes(origin) ||
    EXTRA_ORIGINS.includes(host) ||
    EXTRA_ORIGINS.includes('*')
  );
}

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && (originAllowed(req) || EXTRA_ORIGINS.includes('*'))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Requested-With');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  const origin = requestOrigin(req);
  const wsOrigin = origin ? origin.replace(/^http/, 'ws') : '';
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; " +
      "style-src 'self' 'unsafe-inline'; script-src 'self'; " +
      "connect-src 'self' ws: wss: " + (origin ? origin + ' ' + wsOrigin : '') + '; ' +
      "object-src 'none'; base-uri 'none'; frame-ancestors 'self'"
  );
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});

app.get('/healthz', (_req, res) => {
  res.json({
    ok: true,
    uptime: Math.round(process.uptime()),
    users: db.prepare('SELECT COUNT(*) AS c FROM users').get().c,
    push: !!webpush,
    turn: !!TURN_URLS.length,
  });
});

/* What the client compares its own build against. The build id is the app.js content hash,
   so it changes exactly when the frontend does — a server-only deploy does not nag every
   phone to reload. Served `no-store` because the whole point is to notice a change. */
function currentBuild() {
  let version = '0';
  try { version = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version || '0'; } catch (err) { /* ignore */ }
  let hash = '';
  try { hash = hashFor(path.join(PUBLIC_DIR, 'app.js')); } catch (err) { /* first run before public/ exists */ }
  return { build: hash || 'dev', version };
}

app.get('/api/version', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(currentBuild());
});

/* Public runtime config: never exposes secrets, only what the browser needs.
   It changes only on restart, so it is cacheable for a minute at the edge: a phone pays for
   this round trip once instead of on every visit, and a changed limit reaches it within a
   minute anyway. */
app.get('/api/config', (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=60');
  res.json({
    push: !!webpush,
    vapidPublicKey,
    turn: !!TURN_URLS.length,
    /* Per-kind limits are the single source of truth; the client mirrors them so a file the
       server would accept is never refused by the browser first. */
    limits: LIMITS,
    maxMedia: MAX_MEDIA,
    maxFile: MAX_FILE,
    callRingSeconds: 35,
    /* The GIF picker talks only to this origin: the backend proxies and caches Tenor
       thumbnails, so the client never needs an external host in img-src/connect-src. */
    gifs: true,
  });
});

/* ---- GIF picker catalog ------------------------------------------------------------
   A curated hotlink list is proxied through this server. Benefits over hotlinking from
   the browser: the page CSP stays `img-src 'self'`, the phone fetches each thumbnail once
   (disk cache below), and the chat itself stores its own copy when a GIF is sent. */
const GIF_CATALOG = [
  { id: 'hello', tags: 'hello hi wave hey', url: 'https://media.tenor.com/EhvJ4_y_C-sAAAAM/hello-hi.gif' },
  { id: 'thumbs', tags: 'thumbs up ok nice good like', url: 'https://media.tenor.com/sfm6jC4FqX8AAAAM/thumbs-up-like.gif' },
  { id: 'laugh', tags: 'laugh lol haha funny', url: 'https://media.tenor.com/rL4hulhuEIYAAAAM/funny-laughing.gif' },
  { id: 'party', tags: 'party celebrate yay hooray', url: 'https://media.tenor.com/EchjwzxeTxIAAAAM/party-cat.gif' },
  { id: 'no', tags: 'no nope stop', url: 'https://media.tenor.com/q8fk2YxZqhQAAAAM/nope-no.gif' },
  { id: 'yes', tags: 'yes sure ok agreed', url: 'https://media.tenor.com/ZR6rGhrbKGMAAAAM/no-actually-yes-red.gif' },
  { id: 'love', tags: 'love heart hearts', url: 'https://media.tenor.com/8lTNroMNfQcAAAAM/heart-heartbeat-sparkles-hearts-throbbing-romantic-love-beautiful-red-heart.gif' },
  { id: 'sad', tags: 'sad cry crying tears', url: 'https://media.tenor.com/0EiWetuFrLIAAAAM/sad-and-crying.gif' },
  { id: 'dance', tags: 'dance dancing happy', url: 'https://media.tenor.com/yzBV3-2bMyUAAAAM/dancing-happy-dance.gif' },
  { id: 'wow', tags: 'wow omg surprise shock', url: 'https://media.tenor.com/CNI1fSM1XSoAAAAM/shocked-surprised.gif' },
  { id: 'thanks', tags: 'thank thanks please', url: 'https://media.tenor.com/_4a_txHQfkQAAAAM/thank-you-thanks.gif' },
  { id: 'sleep', tags: 'sleep tired night zzz', url: 'https://media.tenor.com/eH2WxSyjJXUAAAAM/sleep-tired.gif' },
  { id: 'cat', tags: 'cat cute kitten', url: 'https://media.tenor.com/PQJeTeX547oAAAAM/cute-cat-tiny-cat.gif' },
  { id: 'dog', tags: 'dog puppy happy', url: 'https://media.tenor.com/f-paU3H3PAMAAAAM/dog-happy.gif' },
  { id: 'clap', tags: 'clap applause bravo', url: 'https://media.tenor.com/ldtenI69xG8AAAAM/bravo-clapping.gif' },
  { id: 'facepalm', tags: 'facepalm fail oops', url: 'https://media.tenor.com/ZFc20z8DItkAAAAM/facepalm-really.gif' },
  { id: 'coffee', tags: 'coffee morning sleepy', url: 'https://media.tenor.com/yvPktveG_7MAAAAM/sleepy-cat-morning-coffee.gif' },
  { id: 'fire', tags: 'fire burn cool wow', url: 'https://media.tenor.com/-B7Hy36aJwcAAAAM/fire-elmo-whahahah.gif' },
  { id: 'unicorn', tags: 'rainbow unicorn magic', url: 'https://media.tenor.com/nmVn3OvAevUAAAAM/unicorn-magic-horse.gif' },
  { id: 'shrug', tags: 'shrug whatever idk', url: 'https://media.tenor.com/Zc-ZTPzlEHoAAAAM/i-don%27t-know-idk.gif' },
];
const GIF_DIR = path.join(DATA_DIR, 'gifs');
const GIF_TTL = 30 * 24 * 60 * 60 * 1000;
fs.mkdirSync(GIF_DIR, { recursive: true });
const gifCache = new Map();

app.get('/api/gifs', requireAuth, (_req, res) => {
  res.json({
    gifs: GIF_CATALOG.map((g) => ({ id: g.id, tags: g.tags, thumb: '/api/gifs/' + g.id })),
  });
});

app.get('/api/gifs/:id', requireAuth, async (req, res) => {
  const entry = GIF_CATALOG.find((g) => g.id === req.params.id);
  if (!entry) return res.status(404).send('Not found');
  const file = path.join(GIF_DIR, entry.id + '.gif');
  try {
    const stat = fs.statSync(file);
    if (Date.now() - stat.mtimeMs < GIF_TTL) {
      res.setHeader('Content-Type', 'image/gif');
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
      return fs.createReadStream(file).pipe(res);
    }
  } catch (err) { /* not cached yet */ }
  if (gifCache.has(entry.id)) return res.redirect(302, gifCache.get(entry.id));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const upstream = await fetch(entry.url, { signal: controller.signal, headers: { 'User-Agent': 'Nest/3' } });
    if (!upstream.ok) throw new Error('upstream ' + upstream.status);
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.length > 8 * 1024 * 1024) throw new Error('too large');
    fs.writeFileSync(file, buf);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/gif');
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    return res.send(buf);
  } catch (err) {
    return res.status(502).send('GIF unavailable');
  } finally {
    clearTimeout(timer);
  }
});

function requireAuth(req, res, next) {
  const token = tokenFromRequest(req);
  const user = userByToken(token);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  req.user = user;
  req.token = token;
  if (!parseCookies(req.headers.cookie)[COOKIE_NAME]) setSessionCookie(req, res, token, !!user.session_remember);
  return next();
}

/* media download */
app.get('/media/:id', (req, res) => {
  const user = userByToken(tokenFromRequest(req));
  if (!user) return res.status(401).send('Unauthorized');
  const media = db.prepare('SELECT * FROM media WHERE id = ?').get(req.params.id);
  if (!media) return res.status(404).send('Not found');
  /* Sticker images are shared by design: a pack installed from another account (or a
     sticker someone sent) has to render for the recipient, and the same file backs every
     copy of it. IDs are 128-bit random, so this is not a listing surface.

     An avatar is neither an attachment nor owned by the viewer, so it needs its own rule:
     you may see a photo if it belongs to a chat you are in, or to a person you share a chat
     with. Without this every avatar except your own answered 403 and the app fell back to
     initials — which is exactly how "my photo does not show up" looked. */
  const allowed =
    media.owner_id === user.id ||
    media.kind === 'sticker' ||
    !!db
      .prepare(
        `SELECT 1 FROM messages m
         JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = ?
         WHERE m.media_id = ? AND m.deleted_at IS NULL LIMIT 1`
      )
      .get(user.id, media.id) ||
    !!db
      .prepare('SELECT 1 FROM chats WHERE avatar_media_id = ? AND id IN (SELECT chat_id FROM chat_members WHERE user_id = ?) LIMIT 1')
      .get(media.id, user.id) ||
    !!db
      .prepare(
        `SELECT 1 FROM users u
          WHERE u.avatar_media_id = ?
            AND (u.id = ? OR EXISTS (
              SELECT 1 FROM chat_members mine
                JOIN chat_members theirs ON theirs.chat_id = mine.chat_id
               WHERE mine.user_id = ? AND theirs.user_id = u.id
            ))
          LIMIT 1`
      )
      .get(media.id, user.id, user.id);
  if (!allowed) return res.status(403).send('Forbidden');
  /* View-once is enforced here too, not just in the bubble: the URL is stable, so a reader who
     opened it once and kept the address would otherwise be able to fetch it forever. The
     client marks the view when the viewer is *closed*, so seeking a video still works (one
     continuous fetch) and the burn happens once, at the end. A two-minute grace lets the open
     that triggered the burn finish downloading before the URL starts answering 410. */
  if (media.view_once && media.owner_id !== user.id) {
    const seen = db
      .prepare('SELECT viewed_at FROM media_views WHERE media_id = ? AND user_id = ?')
      .get(media.id, user.id);
    if (seen && now() - seen.viewed_at > 120e3) return res.status(410).send('This message was opened once');
  }
  const file = mediaPath(media);
  if (!file) return res.status(404).send('Not found');
  const inline = /^(image|video|audio)\//.test(media.mime);
  const safeName = String(media.name || media.id).replace(/["\r\n]/g, '_');
  res.setHeader('Content-Type', media.mime);
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader(
    'Content-Disposition',
    (inline ? 'inline' : 'attachment') +
      '; filename="' + safeName.replace(/[^\x20-\x7e]/g, '_') + '"; filename*=UTF-8\'\'' + encodeURIComponent(safeName)
  );
  /* sendFile handles Range/206/416 itself once Accept-Ranges is advertised, which is what
     makes seeking in audio and video notes work in Safari and Android Chrome.

     The callback must forward the real status: an unsatisfiable range is a 416 and a
     permission/system error is a 500. Collapsing everything to 404 made a truncated seek
     look like a deleted file, and the player gave up instead of clamping the range. */
  res.sendFile(mediaPath(media), (err) => {
    if (!err || res.headersSent) return;
    const status = err.status || err.statusCode || 500;
    if (status === 404) return res.status(404).end();
    if (status === 416) return res.status(416).set('Content-Range', 'bytes */' + media.size).end();
    if (status === 412) return res.status(412).end();
    res.status(status >= 400 && status < 600 ? status : 500).end();
  });
});

/* Per-user upload budget. A phone stuck in a retry loop (or a stolen token) can otherwise
   fill the disk with silent 16000-byte aborts. The bucket is deliberately generous —
   120 uploads / 10 minutes per user — because a normal chat never comes close, and it is
   in-memory so a restart clears it. */
const UPLOAD_BUDGET = { max: 120, windowMs: 10 * 60 * 1000 };
const uploadBuckets = new Map();

function uploadAllowed(userId) {
  const nowMs = now();
  const state = uploadBuckets.get(userId);
  if (!state || nowMs - state.start > UPLOAD_BUDGET.windowMs) {
    uploadBuckets.set(userId, { start: nowMs, count: 1 });
    return { ok: true, retryAfter: 0 };
  }
  state.count += 1;
  if (state.count > UPLOAD_BUDGET.max) {
    return { ok: false, retryAfter: Math.ceil((state.start + UPLOAD_BUDGET.windowMs - nowMs) / 1000) };
  }
  return { ok: true, retryAfter: 0 };
}

/* Stale buckets would leak one entry per user forever; a periodic sweep is cheaper than
   wiring a timer per entry. */
setInterval(() => {
  const cutoff = now() - UPLOAD_BUDGET.windowMs;
  for (const [userId, state] of uploadBuckets) {
    if (state.start < cutoff) uploadBuckets.delete(userId);
  }
}, 5 * 60 * 1000).unref();

function uploadGate(req, res) {
  const verdict = uploadAllowed(req.user.id);
  if (verdict.ok) return true;
  res.set('Retry-After', String(verdict.retryAfter));
  res.status(429).json({ error: 'Too many uploads. Try again in ' + Math.ceil(verdict.retryAfter / 60) + ' min.' });
  return false;
}

/* raw upload (must be before express.json) */
app.post(
  '/api/chats/:id/upload',
  requireAuth,
  express.raw({ type: () => true, limit: '52mb' }),
  (req, res) => {
    if (!uploadGate(req, res)) return;
    try {
      const chatId = Number(req.params.id);
      if (!membership(chatId, req.user.id)) return res.status(403).json({ error: 'Not a member' });
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || !buf.length) return res.status(400).json({ error: 'Empty upload' });

      let kind = String(req.query.kind || 'file');
      if (!['image', 'video', 'video_note', 'voice', 'audio', 'file', 'sticker'].includes(kind)) kind = 'file';
      const mime = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].trim().toLowerCase();
      const name = cleanText(req.query.name, 120).replace(/[\/\\]/g, '_') || 'file';
      const duration = Math.max(0, Math.min(3600, Number(req.query.duration) || 0));
      const width = Math.max(0, Math.min(20000, Number(req.query.width) || 0));
      const height = Math.max(0, Math.min(20000, Number(req.query.height) || 0));
      const rawWaveform = String(req.query.waveform || '').trim();
      const waveform = rawWaveform
        ? rawWaveform
          .split(',')
          .slice(0, 160)
          .map((v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0))))
        : [];
      const waveformJson = waveform.length ? JSON.stringify(waveform) : null;

      if (!mime || mime === 'application/octet-stream') {
        return res.status(415).json({ error: 'Missing content type' });
      }
      /* A recorder that produced no data still sends a valid Content-Type; a truncated
         upload must not be stored as a playable-looking file that fails in the player. */
      if (buf.length < 32) return res.status(400).json({ error: 'Upload too small' });
      if (!mimeAllowed(kind, mime)) {
        return res.status(415).json({ error: 'Unsupported ' + kind + ' type: ' + mime });
      }
      const limit = LIMITS[kind] || LIMITS.file;
      if (buf.length > limit) {
        return res.status(413).json({ error: 'File too large (max ' + Math.round(limit / 1048576) + ' MB)' });
      }

      const id = crypto.randomBytes(16).toString('hex');
      storeMedia(id, kind, buf);
      db.prepare(
        'INSERT INTO media(id,owner_id,kind,mime,size,name,duration,width,height,waveform,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)'
      ).run(id, req.user.id, kind, mime, buf.length, name, duration || null, width || null, height || null, waveformJson, now());

      return res.json({
        media: {
          id,
          kind,
          mime,
          size: buf.length,
          name,
          duration: duration || null,
          width: width || null,
          height: height || null,
          waveform: waveform.length ? waveform : null,
        },
      });
    } catch (err) {
      console.error('[upload]', err);
      return res.status(500).json({ error: 'Upload failed' });
    }
  }
);

app.use(express.json({ limit: '2mb' }));

/* Standalone sticker upload: stickers belong to a personal pack, not to a chat, so they
   cannot go through /api/chats/:id/upload. */
app.post(
  '/api/stickers/upload',
  requireAuth,
  express.raw({ type: () => true, limit: '9mb' }),
  (req, res) => {
    if (!uploadGate(req, res)) return;
    try {
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || !buf.length) return res.status(400).json({ error: 'Empty upload' });
      const mime = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].trim().toLowerCase();
      if (!mimeAllowed('sticker', mime)) {
        return res.status(415).json({ error: 'Stickers must be PNG, WebP, JPEG, GIF, APNG or a short video' });
      }
      if (buf.length > LIMITS.sticker) {
        return res.status(413).json({ error: 'Sticker too large (max ' + Math.round(LIMITS.sticker / 1048576) + ' MB)' });
      }
      const name = cleanText(req.query.name, 120).replace(/[\/\\]/g, '_') || 'sticker';
      const id = crypto.randomBytes(16).toString('hex');
      storeMedia(id, 'sticker', buf);
      const animated = isAnimatedImage(buf, mime);
      db.prepare(
        'INSERT INTO media(id,owner_id,kind,mime,size,name,created_at) VALUES(?,?,?,?,?,?,?)'
      ).run(id, req.user.id, 'sticker', mime, buf.length, name, now());
      res.json({ media: { id, kind: 'sticker', mime, size: buf.length, name, animated } });
    } catch (err) {
      console.error('[sticker upload]', err);
      res.status(500).json({ error: 'Upload failed' });
    }
  }
);

/* ---------------- auth ---------------- */
const attempts = new Map();

function limited(key, max, windowMs) {
  const t = now();
  const arr = (attempts.get(key) || []).filter((x) => t - x < windowMs);
  if (arr.length >= max) {
    attempts.set(key, arr);
    return true;
  }
  arr.push(t);
  attempts.set(key, arr);
  if (attempts.size > 5000) attempts.clear();
  return false;
}

function authLimited(key) {
  return limited(key, 12, 10 * 60 * 1000);
}

app.post('/api/register', (req, res) => {
  try {
    if (limited('reg|' + (req.ip || ''), 10, 60 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many accounts from this network, try later' });
    }
    if (INVITE_CODE && String(req.body.inviteCode || '').trim() !== INVITE_CODE) {
      return res.status(403).json({ error: 'Invite code is required' });
    }
    const username = cleanText(req.body.username, 24).toLowerCase();
    const displayName = cleanText(req.body.displayName, 40) || username;
    const password = String(req.body.password || '');
    if (!USERNAME_RE.test(username)) {
      return res.status(400).json({ error: 'Username: 3–24 chars, a–z, 0–9, _' });
    }
    if (password.length < 6 || password.length > 200) {
      return res.status(400).json({ error: 'Password must be 6–200 characters' });
    }
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
      return res.status(409).json({ error: 'Username already taken' });
    }
    const t = now();
    const info = db
      .prepare(
        'INSERT INTO users(username,display_name,password_hash,color,created_at,last_seen) VALUES(?,?,?,?,?,?)'
      )
      .run(username, displayName, hashPassword(password), colorFor(username), t, t);
    const user = userById(Number(info.lastInsertRowid));
    /* Every account gets its Saved Messages chat immediately, so it is there on first open. */
    try { ensureSelfChat(user.id); } catch (err) { console.error('[self-chat]', err.message); }
    const remember = req.body.remember !== false;
    const token = createSession(user.id, remember);
    setSessionCookie(req, res, token, remember);
    return res.json({ token, user: publicUser(user) });
  } catch (err) {
    console.error('[register]', err);
    return res.status(500).json({ error: 'Registration failed' });
  }
});

app.post('/api/login', (req, res) => {
  try {
    const username = cleanText(req.body.username, 24).toLowerCase();
    const password = String(req.body.password || '');
    if (authLimited((req.ip || '') + '|' + username)) {
      return res.status(429).json({ error: 'Too many attempts, wait 10 minutes' });
    }
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: 'Wrong username or password' });
    }
    db.prepare('DELETE FROM sessions WHERE last_seen < ?').run(now() - SESSION_TTL);
    const remember = req.body.remember !== false;
    const token = createSession(user.id, remember);
    setSessionCookie(req, res, token, remember);
    return res.json({ token, user: publicUser(user) });
  } catch (err) {
    console.error('[login]', err);
    return res.status(500).json({ error: 'Login failed' });
  }
});

app.post('/api/logout', requireAuth, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(req.token));
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

/* ---------------- Web Push ---------------- */
app.post('/api/push/subscribe', requireAuth, (req, res) => {
  if (!webpush) return res.status(503).json({ error: 'Push is not configured' });
  const row = savePushSubscription(req.user.id, req.body && req.body.subscription, req.headers['user-agent']);
  if (!row) return res.status(400).json({ error: 'Invalid subscription' });
  res.json({ ok: true });
});

app.post('/api/push/unsubscribe', requireAuth, (req, res) => {
  const endpoint = req.body && req.body.endpoint;
  if (endpoint) {
    db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(String(endpoint), req.user.id);
  }
  res.json({ ok: true });
});

app.post('/api/push/test', requireAuth, (req, res) => {
  if (!webpush) return res.status(503).json({ error: 'Push is not configured' });
  sendPushToUser(req.user.id, {
    title: 'Nest',
    body: 'Push notifications are working on this device.',
    tag: 'nest-test',
    icon: '/icon-192.png',
    chatId: 0,
  })
    .then((n) => res.json({ ok: true, delivered: n }))
    .catch((err) => res.status(500).json({ error: err.message }));
});

/* Short-lived TURN credentials, generated with the coturn REST API secret. */
app.get('/api/turn', requireAuth, (req, res) => {
  if (!TURN_URLS.length) return res.json({ iceServers: [] });
  const servers = [{ urls: TURN_URLS }];
  if (TURN_SECRET) {
    const username = Math.floor(now() / 1000) + TURN_TTL + ':' + req.user.id;
    const credential = crypto.createHmac('sha1', TURN_SECRET).update(username).digest('base64');
    servers[0].username = username;
    servers[0].credential = credential;
  } else if (TURN_USER && TURN_PASS) {
    servers[0].username = TURN_USER;
    servers[0].credential = TURN_PASS;
  }
  res.json({ iceServers: servers, ttl: TURN_TTL });
});

app.patch('/api/me', requireAuth, (req, res) => {
  const displayName = cleanText(req.body.displayName, 40);
  if (displayName) {
    db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(displayName, req.user.id);
  }
  /* Bio is free text: keep the line breaks, cap the length, and allow clearing it. */
  if (typeof req.body.bio === 'string') {
    const bio = cleanText(req.body.bio, 300);
    db.prepare('UPDATE users SET bio = ? WHERE id = ?').run(bio || null, req.user.id);
  }
  /* Avatar is an uploaded image id owned by this user; passing null clears it. */
  if (req.body.avatarMediaId !== undefined) {
    const mediaId = req.body.avatarMediaId ? cleanText(req.body.avatarMediaId, 64) : null;
    if (mediaId) {
      const media = db.prepare('SELECT * FROM media WHERE id = ?').get(mediaId);
      if (!media || media.owner_id !== req.user.id || !/^image\//.test(media.mime)) {
        return res.status(400).json({ error: 'Avatar must be an image you uploaded' });
      }
    }
    db.prepare('UPDATE users SET avatar_media_id = ? WHERE id = ?').run(mediaId, req.user.id);
  }
  const updated = publicUser(userById(req.user.id));
  io.emit('user:updated', updated);
  res.json({ user: updated });
});

/* Avatar upload. Deliberately not routed through /api/chats/:id/upload: a profile photo is
   not attached to any chat, and requiring an open chat to change it was a real dead end. */
app.post(
  '/api/me/avatar',
  requireAuth,
  express.raw({ type: () => true, limit: '10mb' }),
  (req, res) => {
    if (!uploadGate(req, res)) return;
    try {
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || buf.length < 32) return res.status(400).json({ error: 'Empty upload' });
      const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!/^image\/(png|jpeg|webp)$/.test(mime)) {
        return res.status(415).json({ error: 'Avatar must be PNG, JPEG or WebP' });
      }
      if (buf.length > LIMITS.image) return res.status(413).json({ error: 'Avatar too large' });
      const id = crypto.randomBytes(16).toString('hex');
      storeMedia(id, 'image', buf);
      db.prepare(
        'INSERT INTO media(id,owner_id,kind,mime,size,name,created_at) VALUES(?,?,?,?,?,?,?)'
      ).run(id, req.user.id, 'image', mime, buf.length, 'avatar', now());
      db.prepare('UPDATE users SET avatar_media_id = ? WHERE id = ?').run(id, req.user.id);
      const updated = publicUser(userById(req.user.id));
      io.emit('user:updated', updated);
      res.json({ user: updated });
    } catch (err) {
      console.error('[avatar]', err);
      res.status(500).json({ error: 'Upload failed' });
    }
  }
);

/* Upload a track for the profile without attaching it to a chat. The avatar route above
   exists for the same reason: a profile field should not require an open chat. */
app.post(
  '/api/me/track',
  requireAuth,
  express.raw({ type: () => true, limit: '20mb' }),
  (req, res) => {
    if (!uploadGate(req, res)) return;
    try {
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || buf.length < 32) return res.status(400).json({ error: 'Empty upload' });
      const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!/^audio\/(mpeg|mp4|ogg|wav|x-wav|aac|flac|webm|oga)$/.test(mime)) {
        return res.status(415).json({ error: 'Use MP3, M4A, OGG or WAV' });
      }
      if (buf.length > LIMITS.audio) return res.status(413).json({ error: 'Track too large' });
      const name = cleanText(req.query.name, 120).replace(/[\/\\]/g, '_') || 'Pinned track';
      const id = crypto.randomBytes(16).toString('hex');
      storeMedia(id, 'audio', buf);
      db.prepare(
        'INSERT INTO media(id,owner_id,kind,mime,size,name,created_at) VALUES(?,?,?,?,?,?,?)'
      ).run(id, req.user.id, 'audio', mime, buf.length, name, now());
      res.json({ media: { id, kind: 'audio', mime, size: buf.length, name } });
    } catch (err) {
      console.error('[track]', err);
      res.status(500).json({ error: 'Upload failed' });
    }
  }
);

app.post('/api/me/password', requireAuth, (req, res) => {
  try {
    const current = String(req.body.currentPassword || '');
    const next = String(req.body.newPassword || '');
    if (!verifyPassword(current, req.user.password_hash)) {
      return res.status(403).json({ error: 'Current password is wrong' });
    }
    if (next.length < 6 || next.length > 200) {
      return res.status(400).json({ error: 'New password must be 6–200 characters' });
    }
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
      hashPassword(next), req.user.id
    );
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(
      req.user.id, tokenHash(req.token)
    );
    return res.json({ ok: true });
  } catch (err) {
    console.error('[password]', err);
    return res.status(500).json({ error: 'Could not change password' });
  }
});

/* A song pinned to the profile, like Telegram's profile music. The track must be an audio
   file the user already uploaded, so it is covered by the same size/MIME checks as every
   other upload and cannot point at someone else's file. */
app.put('/api/me/pinned-track', requireAuth, (req, res) => {
  const raw = req.body && req.body.mediaId;
  const mediaId = raw ? cleanText(raw, 64) : null;
  if (mediaId) {
    const media = db.prepare('SELECT * FROM media WHERE id = ?').get(mediaId);
    if (!media || media.owner_id !== req.user.id) {
      return res.status(400).json({ error: 'Pick a track you uploaded' });
    }
    if (!/^audio\//.test(media.mime)) {
      return res.status(415).json({ error: 'Only audio files can be pinned' });
    }
  }
  db.prepare('UPDATE users SET pinned_track_media_id = ? WHERE id = ?').run(mediaId, req.user.id);
  const updated = publicUser(userById(req.user.id));
  io.emit('user:updated', updated);
  res.json({ user: updated });
});

app.get('/api/users', requireAuth, (req, res) => {
  const q = cleanText(req.query.q, 24).toLowerCase().replace(/^@/, '');
  if (q.length < 2) return res.json({ users: [] });
  const rows = db
    .prepare(
      'SELECT * FROM users WHERE username LIKE ? OR display_name LIKE ? ORDER BY username LIMIT 10'
    )
    .all(q + '%', '%' + q + '%');
  res.json({ users: rows.map(publicUser) });
});

/* ---------------- chats ---------------- */
app.get('/api/chats', requireAuth, (req, res) => {
  const ids = db
    .prepare('SELECT chat_id FROM chat_members WHERE user_id = ?')
    .all(req.user.id)
    .map((r) => r.chat_id);
  const chats = ids
    .map((id) => chatPayload(id, req.user.id))
    .filter(Boolean)
    .sort((a, b) => {
      const at = a.lastMessage ? a.lastMessage.createdAt : a.createdAt;
      const bt = b.lastMessage ? b.lastMessage.createdAt : b.createdAt;
      return bt - at;
    });
  res.json({ chats });
});

app.post('/api/chats', requireAuth, (req, res) => {
  try {
    const type = String(req.body.type || '');
    const me = req.user;

    if (type === 'dm') {
      /* `self: true` is Saved Messages. It is created once and returned on every later call. */
      if (req.body.self) {
        const chatId = ensureSelfChat(me.id);
        return res.json({ chat: chatPayload(chatId, me.id) });
      }
      const username = cleanText(req.body.username, 24).toLowerCase().replace(/^@/, '');
      const other = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
      if (!other) return res.status(404).json({ error: 'User not found' });
      if (other.id === me.id) return res.status(400).json({ error: 'Cannot chat with yourself' });

      const existing = db
        .prepare(
          `SELECT c.id FROM chats c
           JOIN chat_members a ON a.chat_id = c.id AND a.user_id = ?
           JOIN chat_members b ON b.chat_id = c.id AND b.user_id = ?
           WHERE c.type = 'dm' LIMIT 1`
        )
        .get(me.id, other.id);
      if (existing) return res.json({ chat: chatPayload(existing.id, me.id) });

      const t = now();
      let chatId;
      tx(() => {
        const info = db
          .prepare("INSERT INTO chats(type,title,owner_id,created_at,last_seq) VALUES('dm',NULL,?,?,0)")
          .run(me.id, t);
        chatId = Number(info.lastInsertRowid);
        db.prepare(
          "INSERT INTO chat_members(chat_id,user_id,role,joined_at) VALUES(?,?,'member',?)"
        ).run(chatId, me.id, t);
        db.prepare(
          "INSERT INTO chat_members(chat_id,user_id,role,joined_at) VALUES(?,?,'member',?)"
        ).run(chatId, other.id, t);
      });
      attachSocketsToChat(chatId, [me.id, other.id]);
      io.to('user:' + me.id).emit('chat:new', chatPayload(chatId, me.id));
      io.to('user:' + other.id).emit('chat:new', chatPayload(chatId, other.id));
      return res.json({ chat: chatPayload(chatId, me.id) });
    }

    if (type !== 'group' && type !== 'channel') {
      return res.status(400).json({ error: 'Invalid chat type' });
    }
    const title = cleanText(req.body.title, 64);
    if (!title) return res.status(400).json({ error: 'Title is required' });

    const usernames = Array.isArray(req.body.usernames) ? req.body.usernames.slice(0, 100) : [];
    const memberIds = new Set([me.id]);
    for (const raw of usernames) {
      const username = cleanText(raw, 24).toLowerCase().replace(/^@/, '');
      if (!username) continue;
      const u = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
      if (u) memberIds.add(u.id);
    }

    const t = now();
    let chatId;
    tx(() => {
      const info = db
        .prepare('INSERT INTO chats(type,title,owner_id,created_at,last_seq) VALUES(?,?,?,?,0)')
        .run(type, title, me.id, t);
      chatId = Number(info.lastInsertRowid);
      db.prepare(
        "INSERT INTO chat_members(chat_id,user_id,role,joined_at) VALUES(?,?,'owner',?)"
      ).run(chatId, me.id, t);
      const addMember = db.prepare(
        "INSERT INTO chat_members(chat_id,user_id,role,joined_at) VALUES(?,?,'member',?)"
      );
      for (const uid of memberIds) if (uid !== me.id) addMember.run(chatId, uid, t);
    });

    attachSocketsToChat(chatId, Array.from(memberIds));
    for (const uid of memberIds) {
      io.to('user:' + uid).emit('chat:new', chatPayload(chatId, uid));
    }
    systemMessage(chatId, me.display_name + ' created the ' + (type === 'channel' ? 'channel' : 'group'));
    return res.json({ chat: chatPayload(chatId, me.id) });
  } catch (err) {
    console.error('[create chat]', err);
    return res.status(500).json({ error: 'Could not create chat' });
  }
});

app.get('/api/chats/:id', requireAuth, (req, res) => {
  const chat = chatPayload(Number(req.params.id), req.user.id);
  if (!chat) return res.status(404).json({ error: 'Chat not found' });
  const pins = db
    .prepare('SELECT message_id FROM pins WHERE chat_id = ? ORDER BY pinned_at DESC LIMIT 10')
    .all(chat.id)
    .map((p) => db.prepare('SELECT * FROM messages WHERE id = ?').get(p.message_id))
    .filter(Boolean)
    .map((row) => serializeMessage(row, req.user.id));
  res.json({ chat, pins });
});

app.patch('/api/chats/:id', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  if (!canModerate(chat, mem)) return res.status(403).json({ error: 'Admins only' });
  /* Title and photo are independent: sending one must not blank the other. */
  if (req.body.title !== undefined) {
    const title = cleanText(req.body.title, 64);
    if (!title) return res.status(400).json({ error: 'Title is required' });
    db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(title, chatId);
  }
  if (req.body.avatarMediaId !== undefined) {
    const mediaId = req.body.avatarMediaId ? cleanText(req.body.avatarMediaId, 64) : null;
    if (mediaId) {
      const media = db.prepare('SELECT * FROM media WHERE id = ?').get(mediaId);
      if (!media || media.owner_id !== req.user.id || !/^image\//.test(media.mime)) {
        return res.status(400).json({ error: 'Photo must be an image you uploaded' });
      }
    }
    db.prepare('UPDATE chats SET avatar_media_id = ? WHERE id = ?').run(mediaId, chatId);
  }
  emitChatUpdated(chatId);
  res.json({ chat: chatPayload(chatId, req.user.id) });
});

/* A group or channel photo. Same shape as the personal avatar route and same reason: a
   group picture is not attached to any message. */
app.post('/api/chats/:id/avatar', requireAuth, express.raw({ type: () => true, limit: '10mb' }), (req, res) => {
  const chatId = Number(req.params.id);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  if (chat.type === 'dm') return res.status(400).json({ error: 'A direct chat takes the person\'s photo' });
  if (!canModerate(chat, mem)) return res.status(403).json({ error: 'Admins only' });
  if (!uploadGate(req, res)) return;
  try {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.length < 32) return res.status(400).json({ error: 'Empty upload' });
    const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!/^image\/(png|jpeg|webp)$/.test(mime)) return res.status(415).json({ error: 'Photo must be PNG, JPEG or WebP' });
    if (buf.length > LIMITS.image) return res.status(413).json({ error: 'Photo too large' });
    const id = crypto.randomBytes(16).toString('hex');
    storeMedia(id, 'image', buf);
    db.prepare(
      'INSERT INTO media(id,owner_id,kind,mime,size,name,created_at) VALUES(?,?,?,?,?,?,?)'
    ).run(id, req.user.id, 'image', mime, buf.length, 'group-avatar', now());
    db.prepare('UPDATE chats SET avatar_media_id = ? WHERE id = ?').run(id, chatId);
    emitChatUpdated(chatId);
    res.json({ chat: chatPayload(chatId, req.user.id) });
  } catch (err) {
    console.error('[chat avatar]', err);
    res.status(500).json({ error: 'Upload failed' });
  }
});

app.delete('/api/chats/:id', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  const members = chatMembers(chatId);

  if (chat.type === 'dm' || mem.role === 'owner') {
    for (const m of members) emitChatRemoved(chatId, m.id);
    db.prepare('DELETE FROM chats WHERE id = ?').run(chatId);
    return res.json({ ok: true });
  }

  db.prepare('DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?').run(chatId, req.user.id);
  emitChatRemoved(chatId, req.user.id);
  systemMessage(chatId, req.user.display_name + ' left');
  emitChatUpdated(chatId);
  return res.json({ ok: true });
});

app.post('/api/chats/:id/members', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  if (chat.type === 'dm') return res.status(400).json({ error: 'DM has two members' });
  if (!canModerate(chat, mem)) return res.status(403).json({ error: 'Admins only' });

  const username = cleanText(req.body.username, 24).toLowerCase().replace(/^@/, '');
  const target = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (membership(chatId, target.id)) return res.status(409).json({ error: 'Already a member' });

  db.prepare(
    "INSERT INTO chat_members(chat_id,user_id,role,joined_at) VALUES(?,?,'member',?)"
  ).run(chatId, target.id, now());
  attachSocketsToChat(chatId, [target.id]);
  io.to('user:' + target.id).emit('chat:new', chatPayload(chatId, target.id));
  systemMessage(chatId, req.user.display_name + ' added ' + target.display_name);
  emitChatUpdated(chatId);
  res.json({ ok: true });
});

app.patch('/api/chats/:id/members/:uid', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const targetId = Number(req.params.uid);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  if (mem.role !== 'owner') return res.status(403).json({ error: 'Owner only' });
  if (targetId === req.user.id) return res.status(400).json({ error: 'Cannot change own role' });
  const target = membership(chatId, targetId);
  if (!target) return res.status(404).json({ error: 'Not a member' });
  const role = req.body.role === 'admin' ? 'admin' : 'member';
  db.prepare('UPDATE chat_members SET role = ? WHERE chat_id = ? AND user_id = ?').run(role, chatId, targetId);
  emitChatUpdated(chatId);
  res.json({ ok: true });
});

app.delete('/api/chats/:id/members/:uid', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const targetId = Number(req.params.uid);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  if (chat.type === 'dm') return res.status(400).json({ error: 'Cannot remove DM member' });
  if (targetId !== req.user.id && !canModerate(chat, mem)) {
    return res.status(403).json({ error: 'Admins only' });
  }
  const target = membership(chatId, targetId);
  if (!target) return res.status(404).json({ error: 'Not a member' });
  if (target.role === 'owner') return res.status(400).json({ error: 'Owner cannot be removed' });

  db.prepare('DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?').run(chatId, targetId);
  emitChatRemoved(chatId, targetId);
  const targetUser = userById(targetId);
  systemMessage(chatId, (targetUser ? targetUser.display_name : 'Member') + ' left');
  emitChatUpdated(chatId);
  res.json({ ok: true });
});

/* ---------------- messages ---------------- */
app.get('/api/chats/:id/messages', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  if (!membership(chatId, req.user.id)) return res.status(403).json({ error: 'Not a member' });
  const limit = Math.min(Math.max(Number(req.query.limit) || 40, 1), 100);
  const before = Number(req.query.before) || 0;
  const params = [chatId, req.user.id];
  let sql =
    `SELECT * FROM messages WHERE chat_id = ? AND deleted_at IS NULL
     AND id NOT IN (SELECT message_id FROM hidden_messages WHERE user_id = ?)`;
  if (before > 0) {
    sql += ' AND seq < ?';
    params.push(before);
  }
  sql += ' ORDER BY seq DESC LIMIT ?';
  params.push(limit);
  const rows = db.prepare(sql).all(...params).reverse();
  res.json({
    messages: rows.map((row) => serializeMessage(row, req.user.id)),
    hasMore: rows.length === limit,
  });
});

app.post('/api/chats/:id/messages', requireAuth, (req, res) => {
  try {
    const result = createMessage({
      chatId: Number(req.params.id),
      user: req.user,
      type: req.body.type || 'text',
      text: req.body.text,
      mediaId: req.body.mediaId,
      replyTo: req.body.replyTo,
      clientId: cleanText(req.body.clientId, 64) || null,
      pollOptions: req.body.pollOptions,
      pollMultiple: req.body.multiple,
      pollAnonymous: req.body.anonymous,
      entities: req.body.entities,
      effect: req.body.effect,
      silent: req.body.silent,
      hiddenSender: req.body.hiddenSender,
      quoteText: req.body.quoteText,
      albumId: req.body.albumId,
      viewOnce: req.body.viewOnce,
      scheduledAt: req.body.scheduledAt,
    });
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Send failed' });
  }
});

/* Cast or retract a vote. `optionId` is required; `multiple` polls accept several options. */
app.post('/api/messages/:id/vote', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!msg || msg.deleted_at || msg.type !== 'poll') {
    return res.status(404).json({ error: 'Poll not found' });
  }
  if (!membership(msg.chat_id, req.user.id)) return res.status(403).json({ error: 'Not a member' });
  const poll = db.prepare('SELECT * FROM polls WHERE message_id = ?').get(id);
  const option = db
    .prepare('SELECT * FROM poll_options WHERE id = ? AND message_id = ?')
    .get(Number(req.body.optionId), id);
  if (!poll || !option) return res.status(400).json({ error: 'Unknown option' });

  tx(() => {
    const mine = db
      .prepare('SELECT 1 FROM poll_votes WHERE message_id = ? AND option_id = ? AND user_id = ?')
      .get(id, option.id, req.user.id);
    /* Tapping the option you already picked withdraws the vote; tapping another option in a
       single-choice poll replaces it. The order matters: check first, then clear. */
    if (mine) {
      db.prepare('DELETE FROM poll_votes WHERE message_id = ? AND option_id = ? AND user_id = ?')
        .run(id, option.id, req.user.id);
    } else {
      if (!poll.multiple) {
        db.prepare('DELETE FROM poll_votes WHERE message_id = ? AND user_id = ?').run(id, req.user.id);
      }
      db.prepare('INSERT INTO poll_votes(message_id,option_id,user_id,created_at) VALUES(?,?,?,?)')
        .run(id, option.id, req.user.id, now());
    }
  });
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  emitMessage(msg.chat_id, 'message:updated', row);
  res.json({ message: serializeMessage(row, req.user.id) });
});

/* View-once media is consumed on the first open, per viewer. The bytes stay on disk until
   the message is deleted, but no client is served them again, and the sender's own copy is
   never burned by their own upload. */
app.post('/api/messages/:id/viewed', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!msg || msg.deleted_at) return res.status(404).json({ error: 'Message not found' });
  if (!membership(msg.chat_id, req.user.id)) return res.status(403).json({ error: 'Not a member' });
  const media = msg.media_id ? db.prepare('SELECT * FROM media WHERE id = ?').get(msg.media_id) : null;
  if (!media || !media.view_once) return res.json({ ok: true, viewOnce: false });
  if (media.owner_id === req.user.id) return res.json({ ok: true, viewOnce: true, own: true });
  db.prepare('INSERT OR IGNORE INTO media_views(media_id,user_id,viewed_at) VALUES(?,?,?)')
    .run(media.id, req.user.id, now());
  res.json({ ok: true, viewOnce: 'consumed' });
});

/* ---------------- cloud drafts ---------------- */
const DRAFT_MAX = 4000;
app.get('/api/drafts', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT * FROM drafts WHERE user_id = ?').all(req.user.id);
  res.json({
    drafts: rows.map((d) => ({ chatId: d.chat_id, text: d.text, replyTo: d.reply_to, updatedAt: d.updated_at })),
  });
});
app.put('/api/chats/:id/draft', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  if (!membership(chatId, req.user.id)) return res.status(404).json({ error: 'Chat not found' });
  const text = String((req.body && req.body.text) || '').slice(0, DRAFT_MAX);
  const replyTo = req.body && req.body.replyTo ? Number(req.body.replyTo) : null;
  if (!text.trim() && !replyTo) {
    db.prepare('DELETE FROM drafts WHERE user_id = ? AND chat_id = ?').run(req.user.id, chatId);
    return res.json({ ok: true, cleared: true });
  }
  db.prepare(
    `INSERT INTO drafts(user_id,chat_id,text,reply_to,updated_at) VALUES(?,?,?,?,?)
     ON CONFLICT(user_id,chat_id) DO UPDATE SET text=excluded.text, reply_to=excluded.reply_to, updated_at=excluded.updated_at`
  ).run(req.user.id, chatId, text, replyTo, now());
  res.json({ ok: true });
});

/* ---------------- scheduled messages ---------------- */
app.get('/api/scheduled', requireAuth, (req, res) => {
  const rows = db
    .prepare('SELECT * FROM scheduled_messages WHERE sender_id = ? ORDER BY send_at ASC')
    .all(req.user.id);
  res.json({ scheduled: rows.map((r) => serializeScheduled(r.id)) });
});
app.delete('/api/scheduled/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM scheduled_messages WHERE id = ?').get(id);
  if (!row || row.sender_id !== req.user.id) return res.status(404).json({ error: 'Not found' });
  db.prepare('DELETE FROM scheduled_messages WHERE id = ?').run(id);
  res.json({ ok: true });
});

/* ---------------- chat folders ---------------- */
function folderRow(row) {
  let filter = {};
  try { filter = JSON.parse(row.filter_json) || {}; } catch (err) { filter = {}; }
  return {
    id: row.id,
    title: row.title,
    icon: row.icon || null,
    filter,
    position: row.position,
    createdAt: row.created_at,
  };
}
app.get('/api/folders', requireAuth, (req, res) => {
  const rows = db
    .prepare('SELECT * FROM chat_folders WHERE user_id = ? ORDER BY position ASC, id ASC')
    .all(req.user.id);
  res.json({ folders: rows.map(folderRow) });
});
app.post('/api/folders', requireAuth, (req, res) => {
  const count = db.prepare('SELECT COUNT(*) AS c FROM chat_folders WHERE user_id = ?').get(req.user.id).c;
  if (count >= 20) return res.status(400).json({ error: 'Maximum 20 folders' });
  const title = cleanText(req.body && req.body.title, 32);
  if (!title) return res.status(400).json({ error: 'Title is required' });
  const filter = sanitiseFolderFilter(req.body && req.body.filter);
  const info = db
    .prepare('INSERT INTO chat_folders(user_id,title,icon,filter_json,position,created_at) VALUES(?,?,?,?,?,?)')
    .run(req.user.id, title, cleanText(req.body && req.body.icon, 8) || null, JSON.stringify(filter), count, now());
  const row = db.prepare('SELECT * FROM chat_folders WHERE id = ?').get(Number(info.lastInsertRowid));
  res.json({ folder: folderRow(row) });
});
app.patch('/api/folders/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM chat_folders WHERE id = ? AND user_id = ?').get(id, req.user.id);
  if (!row) return res.status(404).json({ error: 'Folder not found' });
  if (req.body && typeof req.body.title === 'string') {
    const title = cleanText(req.body.title, 32);
    if (!title) return res.status(400).json({ error: 'Title is required' });
    db.prepare('UPDATE chat_folders SET title = ? WHERE id = ?').run(title, id);
  }
  if (req.body && req.body.icon !== undefined) {
    db.prepare('UPDATE chat_folders SET icon = ? WHERE id = ?').run(cleanText(req.body.icon, 8) || null, id);
  }
  if (req.body && req.body.filter !== undefined) {
    db.prepare('UPDATE chat_folders SET filter_json = ? WHERE id = ?')
      .run(JSON.stringify(sanitiseFolderFilter(req.body.filter)), id);
  }
  if (req.body && Number.isFinite(Number(req.body.position))) {
    db.prepare('UPDATE chat_folders SET position = ? WHERE id = ?').run(Number(req.body.position), id);
  }
  const fresh = db.prepare('SELECT * FROM chat_folders WHERE id = ?').get(id);
  res.json({ folder: folderRow(fresh) });
});
app.delete('/api/folders/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM chat_folders WHERE id = ? AND user_id = ?').get(id, req.user.id);
  if (!row) return res.status(404).json({ error: 'Folder not found' });
  db.prepare('DELETE FROM chat_folders WHERE id = ?').run(id);
  res.json({ ok: true });
});

/* Only the keys the client understands survive; the chat list stays a fixed size because
   include/exclude lists are capped. */
function sanitiseFolderFilter(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  if (Array.isArray(src.types)) {
    out.types = src.types.map((t) => String(t)).filter((t) => ['dm', 'group', 'channel'].includes(t)).slice(0, 3);
  }
  for (const key of ['unread', 'muted', 'excludeMuted', 'excludeArchived']) {
    if (src[key] !== undefined) out[key] = !!src[key];
  }
  for (const key of ['chatIds', 'excludeIds']) {
    if (Array.isArray(src[key])) {
      out[key] = src[key].map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0).slice(0, 200);
    }
  }
  return out;
}

app.patch('/api/messages/:id', requireAuth, (req, res) => {  const id = Number(req.params.id);
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!msg || msg.deleted_at) return res.status(404).json({ error: 'Message not found' });
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(msg.chat_id);
  const mem = membership(msg.chat_id, req.user.id);
  if (!chat || !mem) return res.status(403).json({ error: 'Not a member' });
  if (msg.sender_id !== req.user.id && !canModerate(chat, mem)) {
    return res.status(403).json({ error: 'Cannot edit this message' });
  }
  if (!['text', 'image', 'video', 'file'].includes(msg.type)) {
    return res.status(400).json({ error: 'This message cannot be edited' });
  }
  const text = cleanText(req.body.text, MAX_TEXT);
  if (msg.type === 'text' && !text) return res.status(400).json({ error: 'Message is empty' });
  const entities = req.body && req.body.entities !== undefined
    ? normaliseEntities(req.body.entities, text.length)
    : null;
  db.prepare('UPDATE messages SET text = ?, edited_at = ?, entities = ? WHERE id = ?')
    .run(text || null, now(), entities ? JSON.stringify(entities) : null, id);
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  emitMessage(msg.chat_id, 'message:updated', row);
  res.json({ message: serializeMessage(row, req.user.id) });
});

app.delete('/api/messages/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!msg || msg.deleted_at) return res.status(404).json({ error: 'Message not found' });
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(msg.chat_id);
  const mem = membership(msg.chat_id, req.user.id);
  if (!chat || !mem) return res.status(403).json({ error: 'Not a member' });

  if (req.query.scope === 'me') {
    db.prepare('INSERT OR IGNORE INTO hidden_messages(user_id,message_id) VALUES(?,?)').run(req.user.id, id);
    return res.json({ ok: true, scope: 'me' });
  }
  if (msg.sender_id !== req.user.id && !canModerate(chat, mem)) {
    return res.status(403).json({ error: 'Cannot delete this message' });
  }
  db.prepare('UPDATE messages SET deleted_at = ?, text = NULL, media_id = NULL WHERE id = ?').run(now(), id);
  db.prepare('DELETE FROM reactions WHERE message_id = ?').run(id);
  db.prepare('DELETE FROM pins WHERE message_id = ?').run(id);
  io.to('chat:' + msg.chat_id).emit('message:deleted', { chatId: msg.chat_id, messageId: id });
  res.json({ ok: true, scope: 'all' });
});

app.post('/api/messages/:id/react', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!msg || msg.deleted_at) return res.status(404).json({ error: 'Message not found' });
  if (!membership(msg.chat_id, req.user.id)) return res.status(403).json({ error: 'Not a member' });

  /* Reactions accept any emoji, or a sticker reference ("sticker:<id>") plus optional custom
     image URL, so the same table powers both. Length is capped to keep rows small. */
  const raw = typeof (req.body && req.body.emoji) === 'string' ? req.body.emoji : '';
  const emoji = raw.trim().slice(0, 64);
  if (!emoji) return res.status(400).json({ error: 'Emoji required' });
  const exists = db
    .prepare('SELECT 1 FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?')
    .get(id, req.user.id, emoji);
  if (exists) {
    db.prepare('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').run(id, req.user.id, emoji);
  } else {
    /* Telegram Premium allows three simultaneous reactions; the same limit applies free here.
       A fourth tap replaces the oldest one instead of silently doing nothing, which reads as
       a broken button on a phone. */
    const mine = db
      .prepare('SELECT emoji, created_at FROM reactions WHERE message_id = ? AND user_id = ? ORDER BY created_at ASC')
      .all(id, req.user.id);
    if (mine.length >= 3) {
      db.prepare('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?')
        .run(id, req.user.id, mine[0].emoji);
    }
    db.prepare('INSERT INTO reactions(message_id,user_id,emoji,created_at) VALUES(?,?,?,?)').run(id, req.user.id, emoji, now());
  }
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  emitMessage(msg.chat_id, 'message:updated', row);
  res.json({ message: serializeMessage(row, req.user.id) });
});

app.post('/api/messages/:id/pin', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!msg || msg.deleted_at) return res.status(404).json({ error: 'Message not found' });
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(msg.chat_id);
  const mem = membership(msg.chat_id, req.user.id);
  if (!chat || !mem) return res.status(403).json({ error: 'Not a member' });
  if (chat.type !== 'dm' && !canModerate(chat, mem)) {
    return res.status(403).json({ error: 'Admins only' });
  }
  const pinned = db.prepare('SELECT 1 FROM pins WHERE message_id = ?').get(id);
  if (pinned) {
    db.prepare('DELETE FROM pins WHERE message_id = ?').run(id);
  } else {
    /* Ten pins per chat, the same limit Telegram Premium gives. The oldest one is evicted
       rather than blocking the new pin, because a full board that refuses to accept anything
       reads as a broken button. */
    const count = db.prepare('SELECT COUNT(*) AS c FROM pins WHERE chat_id = ?').get(msg.chat_id).c;
    if (count >= 10) {
      const oldest = db
        .prepare('SELECT message_id FROM pins WHERE chat_id = ? ORDER BY pinned_at ASC, message_id ASC LIMIT 1')
        .get(msg.chat_id);
      if (oldest) db.prepare('DELETE FROM pins WHERE message_id = ?').run(oldest.message_id);
    }
    db.prepare('INSERT INTO pins(chat_id,message_id,pinned_by,pinned_at) VALUES(?,?,?,?)').run(msg.chat_id, id, req.user.id, now());
  }

  emitPins(msg.chat_id);
  res.json({
    pins: db
      .prepare('SELECT message_id FROM pins WHERE chat_id = ? ORDER BY pinned_at DESC LIMIT 10')
      .all(msg.chat_id)
      .map((p) => db.prepare('SELECT * FROM messages WHERE id = ?').get(p.message_id))
      .filter(Boolean)
      .map((row) => serializeMessage(row, req.user.id)),
  });
});

app.post('/api/messages/:id/forward', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!msg || msg.deleted_at) return res.status(404).json({ error: 'Message not found' });
  if (!membership(msg.chat_id, req.user.id)) return res.status(403).json({ error: 'Not a member' });
  const body = req.body || {};
  const hideSender = !!body.hideSender;
  /* "Strip caption" keeps the photo but drops the words. Media-only forwards keep their
     original text only when the forwarder asks to; otherwise a meme re-sent without comment
     still carries the joke, which is what people expect. */
  const stripCaption = !!body.stripCaption;
  try {
    const result = createMessage({
      chatId: Number(body.chatId),
      user: req.user,
      type: msg.type === 'system' ? 'text' : msg.type,
      text: stripCaption ? '' : msg.text,
      entities: stripCaption ? null : (() => {
        try { return msg.entities ? JSON.parse(msg.entities) : null; } catch (err) { return null; }
      })(),
      mediaId: msg.media_id,
      replyTo: null,
      forwardedFrom: hideSender ? null : msg.sender_id,
      hiddenSender: hideSender,
      clientId: crypto.randomUUID(),
    });
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Forward failed' });
  }
});

/* ---------------- profiles & directory ---------------- */

/* The New Chat screen wants everybody, alphabetically, with presence. Paging is not
   needed for a friends-and-family server, but the cap keeps a runaway insert out. */
app.get('/api/users/directory', requireAuth, (req, res) => {
  const rows = db
    .prepare('SELECT * FROM users ORDER BY display_name COLLATE NOCASE ASC, username ASC LIMIT 2000')
    .all();
  const users = rows
    .filter((u) => u.id !== req.user.id)
    .map((u) => ({
      ...publicUser(u),
      directChatId: db
        .prepare(
          `SELECT c.id FROM chats c
             JOIN chat_members a ON a.chat_id = c.id AND a.user_id = ?
             JOIN chat_members b ON b.chat_id = c.id AND b.user_id = ?
            WHERE c.type = 'dm' LIMIT 1`
        )
        .get(req.user.id, u.id)?.id || null,
    }));
  res.json({ users });
});

app.get('/api/users/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const user = userById(id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  /* Shared chats, so a profile can offer Message / Call immediately. */
  const shared = db
    .prepare(
      `SELECT c.id, c.type FROM chats c
         JOIN chat_members me ON me.chat_id = c.id AND me.user_id = ?
         JOIN chat_members them ON them.chat_id = c.id AND them.user_id = ?
        ORDER BY c.id DESC`
    )
    .all(req.user.id, id);
  const dm = shared.find((c) => c.type === 'dm') || null;

  /* Shared media across the chats both people belong to, grouped for the profile tabs. */
  const mediaRows = db
    .prepare(
      `SELECT m.kind, m.id, m.mime, m.name, m.duration, msg.created_at
         FROM messages msg
         JOIN media m ON m.id = msg.media_id
         JOIN chat_members cm ON cm.chat_id = msg.chat_id AND cm.user_id = ?
        WHERE msg.sender_id = ? AND msg.deleted_at IS NULL
        ORDER BY msg.created_at DESC LIMIT 120`
    )
    .all(req.user.id, id);
  const bucket = { photo: [], video: [], voice: [], file: [] };
  for (const row of mediaRows) {
    const key = row.kind === 'image' || row.kind === 'sticker' ? 'photo'
      : row.kind === 'video' || row.kind === 'video_note' ? 'video'
        : row.kind === 'voice' || row.kind === 'audio' ? 'voice' : 'file';
    if (bucket[key].length < 48) {
      bucket[key].push({ id: row.id, url: '/media/' + row.id, kind: row.kind, mime: row.mime, name: row.name, duration: row.duration, createdAt: row.created_at });
    }
  }
  res.json({
    user: publicUser(user),
    directChatId: dm ? dm.id : null,
    sharedChats: shared,
    media: bucket,
  });
});

/* ---------------- chat actions from the header menu ---------------- */

app.post('/api/chats/:id/mute', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  if (!membership(chatId, req.user.id)) return res.status(404).json({ error: 'Chat not found' });
  const hours = Number(req.body && req.body.hours);
  /* 0 or negative unmutes; anything else is a duration in hours. */
  const until = hours > 0 ? now() + Math.min(hours, 24 * 365) * 3600 * 1000 : null;
  db.prepare('UPDATE chat_members SET muted_until = ? WHERE chat_id = ? AND user_id = ?').run(until, chatId, req.user.id);
  res.json({ ok: true, mutedUntil: until });
});

/* Archive hides a chat from the main list for this user only; nothing is deleted and the
   other members never learn about it. One endpoint, because the client toggles. */
app.post('/api/chats/:id/archive', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const mem = membership(chatId, req.user.id);
  if (!mem) return res.status(404).json({ error: 'Chat not found' });
  const archived = req.body && req.body.archived !== undefined
    ? !!req.body.archived
    : !mem.archived;
  db.prepare('UPDATE chat_members SET archived = ? WHERE chat_id = ? AND user_id = ?')
    .run(archived ? 1 : 0, chatId, req.user.id);
  const chat = chatPayload(chatId, req.user.id);
  io.to('user:' + req.user.id).emit('chat:updated', chat);
  res.json({ ok: true, archived, chat });
});

/* Clear history. Two scopes, because they are different actions with different risk:

   - `scope=me` (default) hides the messages from my list only, which is what the old
     endpoint did and what a member can always do for themselves.
   - `scope=all` deletes for every member. In a DM either participant may do it; in a group
     or channel it takes an admin, since erasing the history other people wrote is not
     something a random member should be able to do.

   The delete is soft (`deleted_at`), so a sequence number is never reused and a client that
   was offline can still reconcile. Everyone gets `chat:cleared` so a second device does not
   keep showing messages the server no longer has. */
app.delete('/api/chats/:id/messages', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  const scope = req.query.scope === 'all' ? 'all' : 'me';

  if (scope === 'me') {
    const rows = db.prepare('SELECT id FROM messages WHERE chat_id = ? AND deleted_at IS NULL').all(chatId);
    const stmt = db.prepare('INSERT OR IGNORE INTO hidden_messages(user_id, message_id) VALUES(?,?)');
    tx(() => { for (const row of rows) stmt.run(req.user.id, row.id); });
    return res.json({ ok: true, scope, hidden: rows.length });
  }

  if (chat.type !== 'dm' && !canModerate(chat, mem)) {
    return res.status(403).json({ error: 'Only admins can clear history for everyone' });
  }
  const rows = db.prepare(
    'SELECT id FROM messages WHERE chat_id = ? AND deleted_at IS NULL'
  ).all(chatId);
  if (rows.length) {
    const t = now();
    const stmt = db.prepare('UPDATE messages SET deleted_at = ?, text = NULL WHERE id = ?');
    tx(() => { for (const row of rows) stmt.run(t, row.id); });
  }
  /* Clear the per-user hide list too: otherwise a member who had hidden the chat would keep
     an empty list forever, which is fine, but the counts stay consistent this way. */
  db.prepare(
    'DELETE FROM hidden_messages WHERE message_id IN (SELECT id FROM messages WHERE chat_id = ?)'
  ).run(chatId);
  for (const m of chatMembers(chatId)) {
    io.to('user:' + m.id).emit('chat:cleared', { chatId });
  }
  systemMessage(chatId, (userById(req.user.id).display_name || 'Someone') + ' cleared the history');
  emitChatUpdated(chatId);
  return res.json({ ok: true, scope, cleared: rows.length });
});

/* Search inside one chat. Results carry the sequence so the client can scroll to them. */
app.get('/api/chats/:id/search', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  if (!membership(chatId, req.user.id)) return res.status(403).json({ error: 'Not a member' });
  const q = cleanText(req.query.q, 80);
  if (q.length < 2) return res.json({ messages: [] });
  const rows = db
    .prepare(
      `SELECT * FROM messages
        WHERE chat_id = ? AND deleted_at IS NULL AND text LIKE ?
          AND id NOT IN (SELECT message_id FROM hidden_messages WHERE user_id = ?)
        ORDER BY seq DESC LIMIT 50`
    )
    .all(chatId, '%' + q.replace(/[%_]/g, (c) => '\\' + c) + '%', req.user.id);
  res.json({ messages: rows.map((row) => serializeMessage(row, req.user.id)) });
});

/* ------------------------------------------------------------------ */
/* ---------------- stickers ---------------- */
function serializePack(row) {
  if (!row) return null;
  const stickers = db
    .prepare(
      `SELECT s.id, s.emoji, s.media_id, s.is_animated, s.order_index, m.mime, m.size
       FROM stickers s LEFT JOIN media m ON m.id = s.media_id
       WHERE s.pack_id = ? ORDER BY s.order_index ASC, s.id ASC`
    )
    .all(row.id)
    .map((s) => ({
      id: s.id,
      emoji: s.emoji,
      mediaId: s.media_id,
      mime: s.mime || '',
      animated: !!(s.is_animated || ANIMATED_MIME.test(s.mime || '')),
      url: s.media_id ? '/media/' + s.media_id : null,
    }));
  const animated = stickers.some((s) => s.animated);
  return {
    id: row.id,
    name: packTitle(row),
    title: packTitle(row),
    slug: row.slug || null,
    icon: row.icon,
    coverUrl: row.cover_url || (stickers[0] && stickers[0].url) || null,
    isAnimated: !!(row.is_animated || animated),
    builtin: !!row.builtin,
    ownerId: packCreatorId(row),
    creatorId: packCreatorId(row),
    stickers,
  };
}

app.get('/api/stickers', requireAuth, (req, res) => {
  /* Installed packs in the user's own order; the owner's packs are auto-installed so a
     freshly created pack never has to be "added" manually. */
  const own = db.prepare('SELECT id FROM sticker_packs WHERE builtin = 0 AND (creator_id = ? OR owner_id = ?)').all(req.user.id, req.user.id);
  for (const row of own) installPackSafely(req.user.id, row.id);
  for (const row of db.prepare('SELECT id FROM sticker_packs WHERE builtin = 1').all()) installPackSafely(req.user.id, row.id);

  const packs = db
    .prepare(
      `SELECT p.* FROM user_sticker_packs usp
       JOIN sticker_packs p ON p.id = usp.pack_id
       WHERE usp.user_id = ?
       ORDER BY p.builtin DESC, usp.position ASC, usp.created_at ASC`
    )
    .all(req.user.id)
    .map(serializePack);
  res.json({ packs });
});

app.post('/api/stickers/packs', requireAuth, (req, res) => {
  const name = cleanText((req.body && (req.body.title || req.body.name)), 40);
  const icon = cleanText(req.body && req.body.icon, 16) || '⭐';
  if (!name) return res.status(400).json({ error: 'Pack name required' });
  const info = db
    .prepare('INSERT INTO sticker_packs(owner_id,creator_id,name,title,icon,builtin,is_animated,created_at) VALUES(?,?,?,?,?,0,0,?)')
    .run(req.user.id, req.user.id, name, name, icon, now());
  const id = Number(info.lastInsertRowid);
  installPackSafely(req.user.id, id);
  res.json({ pack: serializePack(db.prepare('SELECT * FROM sticker_packs WHERE id = ?').get(id)) });
});

app.patch('/api/stickers/packs/:id', requireAuth, (req, res) => {
  const pack = db.prepare('SELECT * FROM sticker_packs WHERE id = ?').get(Number(req.params.id));
  if (!pack || pack.builtin || packCreatorId(pack) !== req.user.id) {
    return res.status(404).json({ error: 'Pack not found' });
  }
  const title = cleanText(req.body && req.body.title, 40);
  const icon = cleanText(req.body && req.body.icon, 16);
  if (title) db.prepare('UPDATE sticker_packs SET title = ?, name = ? WHERE id = ?').run(title, title, pack.id);
  if (icon) db.prepare('UPDATE sticker_packs SET icon = ? WHERE id = ?').run(icon, pack.id);
  res.json({ pack: serializePack(db.prepare('SELECT * FROM sticker_packs WHERE id = ?').get(pack.id)) });
});

app.delete('/api/stickers/packs/:id', requireAuth, (req, res) => {
  const pack = db.prepare('SELECT * FROM sticker_packs WHERE id = ?').get(Number(req.params.id));
  if (!pack || pack.builtin || packCreatorId(pack) !== req.user.id) {
    return res.status(404).json({ error: 'Pack not found' });
  }
  db.prepare('DELETE FROM sticker_packs WHERE id = ?').run(pack.id);
  res.json({ ok: true });
});

/* Install / uninstall someone else's pack: the junction table is per user, so an uninstall
   only hides it for that account. */
app.post('/api/stickers/packs/:id/install', requireAuth, (req, res) => {
  const pack = db.prepare('SELECT * FROM sticker_packs WHERE id = ?').get(Number(req.params.id));
  if (!pack) return res.status(404).json({ error: 'Pack not found' });
  if (pack.builtin === 0 && packCreatorId(pack) !== req.user.id && pack.private) {
    return res.status(403).json({ error: 'This pack is private' });
  }
  ensurePackInstalled(req.user.id, pack.id);
  res.json({ ok: true, pack: serializePack(pack) });
});

app.delete('/api/stickers/packs/:id/install', requireAuth, (req, res) => {
  const pack = db.prepare('SELECT * FROM sticker_packs WHERE id = ?').get(Number(req.params.id));
  if (!pack) return res.status(404).json({ error: 'Pack not found' });
  if (pack.builtin) return res.status(400).json({ error: 'The built-in pack cannot be removed' });
  db.prepare('DELETE FROM user_sticker_packs WHERE user_id = ? AND pack_id = ?').run(req.user.id, pack.id);
  res.json({ ok: true });
});

/* Persist the drawer order from a drag or a "move up" action. */
app.patch('/api/stickers/order', requireAuth, (req, res) => {
  const ids = Array.isArray(req.body && req.body.packIds) ? req.body.packIds.map(Number).filter(Number.isFinite) : [];
  if (!ids.length) return res.status(400).json({ error: 'packIds required' });
  /* The client sends only the packs it can see. Everything it did not mention is appended
     in its previous order, so the result is a total order with no duplicate positions —
     duplicates made the drawer shuffle between reloads. */
  const rest = db
    .prepare(
      `SELECT pack_id FROM user_sticker_packs
        WHERE user_id = ? AND pack_id NOT IN (${ids.map(() => '?').join(',')})
        ORDER BY position ASC, created_at ASC`
    )
    .all(req.user.id, ...ids)
    .map((r) => r.pack_id);
  const finalOrder = ids.concat(rest);
  tx(() => {
    finalOrder.forEach((packId, index) => {
      db.prepare('UPDATE user_sticker_packs SET position = ? WHERE user_id = ? AND pack_id = ?')
        .run(index, req.user.id, packId);
    });
  });
  res.json({ ok: true, order: finalOrder });
});

app.post('/api/stickers/packs/:id/stickers', requireAuth, (req, res) => {
  const pack = db.prepare('SELECT * FROM sticker_packs WHERE id = ?').get(Number(req.params.id));
  if (!pack || pack.builtin || packCreatorId(pack) !== req.user.id) {
    return res.status(404).json({ error: 'Pack not found' });
  }
  const mediaId = cleanText(req.body && req.body.mediaId, 64);
  const emoji = cleanText(req.body && req.body.emoji, 16) || '🙂';
  const media = mediaId ? db.prepare('SELECT * FROM media WHERE id = ?').get(mediaId) : null;
  if (!media) return res.status(400).json({ error: 'Sticker media required' });
  if (media.owner_id !== req.user.id) return res.status(403).json({ error: 'Not your media' });
  /* A video sticker (Telegram's .webm format) is animated by definition; the byte sniffing
     only knows the still-image containers. */
  const animated = /^video\//.test(media.mime) || isAnimatedImage(readMediaBytes(media), media.mime);
  const max = db.prepare('SELECT COALESCE(MAX(order_index), -1) AS m FROM stickers WHERE pack_id = ?').get(pack.id).m;
  const info = db
    .prepare('INSERT INTO stickers(pack_id,emoji,media_id,file_url,mime_type,is_animated,order_index,created_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(pack.id, emoji, mediaId, '/media/' + mediaId, media.mime, animated ? 1 : 0, max + 1, now());
  if (animated) db.prepare('UPDATE sticker_packs SET is_animated = 1 WHERE id = ?').run(pack.id);
  res.json({
    sticker: {
      id: Number(info.lastInsertRowid),
      emoji,
      mediaId,
      mime: media.mime,
      animated,
      url: '/media/' + mediaId,
    },
  });
});

app.delete('/api/stickers/:id', requireAuth, (req, res) => {
  const sticker = db
    .prepare(
      `SELECT s.*, p.owner_id, p.creator_id, p.builtin FROM stickers s
       JOIN sticker_packs p ON p.id = s.pack_id WHERE s.id = ?`
    )
    .get(Number(req.params.id));
  if (!sticker || sticker.builtin || packCreatorId(sticker) !== req.user.id) {
    return res.status(404).json({ error: 'Sticker not found' });
  }
  db.prepare('DELETE FROM stickers WHERE id = ?').run(sticker.id);
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* Socket.IO                                                           */
/* ------------------------------------------------------------------ */
const server = http.createServer(app);
const io = new Server(server, {
  transports: ['websocket', 'polling'],
  maxHttpBufferSize: 2 * 1024 * 1024,
  pingInterval: 20000,
  pingTimeout: 30000,
  /* A tunnel forwards its own public host, so the default host check would reject the
     upgrade. Origins stay restricted to the same public origin when ALLOWED_ORIGINS is
     set, which keeps the socket inaccessible to other sites. */
  allowRequest: (req, callback) => {
    if (!EXTRA_ORIGINS.length) return callback(null, true);
    const origin = req.headers.origin;
    if (!origin) return callback(null, true);
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const allowed = EXTRA_ORIGINS.includes('*') ||
      EXTRA_ORIGINS.includes(origin) ||
      EXTRA_ORIGINS.includes(host);
    callback(null, allowed);
  },
});

io.use((socket, next) => {
  try {
    const token = socket.handshake.auth && socket.handshake.auth.token;
    const user = userByToken(token);
    if (!user) return next(new Error('unauthorized'));
    socket.data.user = user;
    return next();
  } catch (err) {
    return next(new Error('unauthorized'));
  }
});

const callTimers = new Map();

/* Caps for a mesh call. A mesh of n people is n(n−1)/2 peer connections and every phone
   uploads its stream n−1 times, so on home Wi-Fi and mobile data the honest ceiling is low.
   Enforced here as well as in the UI, because a client can always send the event itself. */
const CALL_LIMITS = { audio: 6, video: 4 };

function callParticipants(id) {
  return db
    .prepare(
      `SELECT cp.user_id, cp.state, cp.joined_at, cp.left_at
         FROM call_participants cp WHERE cp.call_id = ? ORDER BY cp.joined_at`
    )
    .all(id)
    .map((p) => {
      const u = publicUser(userById(p.user_id));
      return {
        id: p.user_id,
        state: p.state,
        joinedAt: p.joined_at,
        leftAt: p.left_at,
        displayName: u ? u.displayName : 'Deleted',
        color: u ? u.color : '#555',
        online: isOnline(p.user_id),
      };
    });
}

/* Everyone who should hear about this call: every invited participant, whether or not they
   have joined yet. A 1:1 call is just a two-row case of the same table. */
function callAudience(id) {
  return db
    .prepare('SELECT user_id FROM call_participants WHERE call_id = ?')
    .all(id)
    .map((r) => r.user_id);
}

function callPayload(id) {
  const call = db.prepare('SELECT * FROM calls WHERE id = ?').get(id);
  if (!call) return null;
  const participants = callParticipants(id);
  const live = participants.filter((p) => p.state === 'joined');
  return {
    id: call.id,
    chatId: call.chat_id,
    kind: call.kind,
    status: call.status,
    group: !!call.group_mode,
    caller: publicUser(userById(call.caller_id)),
    callee: call.callee_id ? publicUser(userById(call.callee_id)) : null,
    participants,
    joinedCount: live.length,
    createdAt: call.created_at,
    startedAt: call.started_at,
  };
}

function emitCall(id, event, extra) {
  const call = callPayload(id);
  if (!call) return;
  for (const uid of callAudience(id)) {
    io.to('user:' + uid).emit(event, Object.assign({ call }, extra || {}));
  }
}

function fmtCallDuration(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
}

function setParticipantState(callId, userId, state) {
  const t = now();
  if (state === 'joined') {
    db.prepare(
      `INSERT INTO call_participants(call_id,user_id,state,joined_at) VALUES(?,?,'joined',?)
       ON CONFLICT(call_id,user_id) DO UPDATE SET state='joined', joined_at=COALESCE(call_participants.joined_at, excluded.joined_at), left_at=NULL`
    ).run(callId, userId, t);
  } else {
    db.prepare(
      'UPDATE call_participants SET state = ?, left_at = ? WHERE call_id = ? AND user_id = ?'
    ).run(state, state === 'left' || state === 'declined' ? t : null, callId, userId);
  }
}

function endCall(id, reason, status) {
  const call = db.prepare('SELECT * FROM calls WHERE id = ?').get(id);
  if (!call) return;
  if (call.status === 'ended' || call.status === 'declined' || call.status === 'missed') return;
  const endedAt = now();
  db.prepare('UPDATE calls SET status = ?, ended_at = ? WHERE id = ?').run(
    status || 'ended', endedAt, id
  );
  const timer = callTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    callTimers.delete(id);
  }
  emitCall(id, 'call:ended', { reason });

  if (call.chat_id) {
    const label = call.kind === 'video' ? 'Video call' : 'Audio call';
    const joiner = db
      .prepare("SELECT COUNT(*) AS c FROM call_participants WHERE call_id = ? AND state = 'joined'")
      .get(id).c;
    let text;
    if (status === 'declined') text = 'Declined ' + label.toLowerCase();
    else if (status === 'missed') text = 'Missed ' + label.toLowerCase();
    else if (call.started_at) {
      const dur = fmtCallDuration(endedAt - call.started_at);
      text = call.group_mode
        ? label + ' · ' + Math.max(1, joiner) + ' people · ' + dur
        : label + ' · ' + dur;
    } else text = 'Cancelled ' + label.toLowerCase();
    systemMessage(call.chat_id, text);
  }
}

io.on('connection', (socket) => {
  const user = socket.data.user;
  const uid = user.id;

  setOnline(uid, socket.id, true);
  socket.join('user:' + uid);
  const chatIds = db
    .prepare('SELECT chat_id FROM chat_members WHERE user_id = ?')
    .all(uid)
    .map((r) => r.chat_id);
  for (const chatId of chatIds) socket.join('chat:' + chatId);

  db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').run(now(), uid);
  for (const chatId of chatIds) {
    socket.to('chat:' + chatId).emit('presence', { userId: uid, online: true, lastSeen: now() });
  }

  /* A callee who was offline when the call started never saw `call:incoming`: it was
     emitted once, to no socket. Replaying still-ringing calls here makes tapping the push
     notification actually ring instead of dropping the user into an empty chat. */
  try {
    const ringing = db
      .prepare(
        `SELECT c.id, c.caller_id FROM calls c
           JOIN call_participants cp ON cp.call_id = c.id
          WHERE cp.user_id = ? AND cp.state = 'invited' AND c.status = 'ringing'`
      )
      .all(uid);
    for (const row of ringing) {
      const call = callPayload(row.id);
      if (!call) continue;
      if (row.caller_id === uid) socket.emit('call:ringing', { call });
      else socket.emit('call:incoming', { call });
    }
    /* Rejoining a call that is already running: a phone that reloaded the page mid-call. */
    const active = db
      .prepare(
        `SELECT c.id FROM calls c
           JOIN call_participants cp ON cp.call_id = c.id
          WHERE cp.user_id = ? AND cp.state = 'joined' AND c.status = 'active'`
      )
      .all(uid);
    for (const row of active) socket.emit('call:resumed', { call: callPayload(row.id) });
  } catch (err) {
    console.warn('[call] replay', err.message);
  }

  socket.on('chat:subscribe', (payload) => {
    const chatId = Number(payload && payload.chatId);
    if (membership(chatId, uid)) socket.join('chat:' + chatId);
  });

  socket.on('message:send', (payload, ack) => {
    try {
      const result = createMessage({
        chatId: Number(payload && payload.chatId),
        user,
        type: (payload && payload.type) || 'text',
        text: payload && payload.text,
        mediaId: payload && payload.mediaId,
        replyTo: payload && payload.replyTo,
        clientId: cleanText(payload && payload.clientId, 64) || null,
        pollOptions: payload && payload.pollOptions,
        pollMultiple: payload && payload.multiple,
        pollAnonymous: payload && payload.anonymous,
        entities: payload && payload.entities,
        effect: payload && payload.effect,
        silent: payload && payload.silent,
        hiddenSender: payload && payload.hiddenSender,
        quoteText: payload && payload.quoteText,
        albumId: payload && payload.albumId,
        viewOnce: payload && payload.viewOnce,
        scheduledAt: payload && payload.scheduledAt,
      });
      if (typeof ack === 'function') ack({ ok: true, message: result.message });
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: err.message || 'Send failed' });
    }
  });

  socket.on('typing', (payload) => {
    const chatId = Number(payload && payload.chatId);
    if (!membership(chatId, uid)) return;
    socket.to('chat:' + chatId).emit('typing', {
      chatId,
      user: { id: uid, displayName: user.display_name, color: user.color },
      expiresAt: now() + 4000,
    });
  });

  socket.on('read', (payload) => {
    const chatId = Number(payload && payload.chatId);
    const mem = membership(chatId, uid);
    if (!mem) return;
    const chat = db.prepare('SELECT last_seq FROM chats WHERE id = ?').get(chatId);
    if (!chat) return;
    const seq = Math.min(Number(payload && payload.seq) || 0, chat.last_seq);
    if (seq <= mem.last_read_seq) return;
    db.prepare(
      'UPDATE chat_members SET last_read_seq = ?, last_delivered_seq = MAX(last_delivered_seq, ?) WHERE chat_id = ? AND user_id = ?'
    ).run(seq, seq, chatId, uid);
    io.to('chat:' + chatId).emit('read', { chatId, userId: uid, seq });
  });

  /* ---------------- calls ----------------
     One code path for 1:1 and group. `call_participants` is the roster; a 1:1 call simply
     has two rows. Everyone joins the same socket room, so a new participant's offer reaches
     the whole mesh and the mesh speakers ignore offers that are not addressed to them. */
  socket.on('call:start', (payload, ack) => {
    const fail = (msg) => { if (typeof ack === 'function') ack({ ok: false, error: msg }); };
    try {
      const chatId = Number(payload && payload.chatId);
      const kind = payload && payload.kind === 'video' ? 'video' : 'audio';
      const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
      if (!chat || (chat.type !== 'dm' && chat.type !== 'group')) {
        return fail('Calls are available in direct and group chats');
      }
      if (!membership(chatId, uid)) return fail('Not a member');

      const others = db
        .prepare('SELECT user_id FROM chat_members WHERE chat_id = ? AND user_id <> ?')
        .all(chatId, uid)
        .map((r) => r.user_id);
      if (!others.length) return fail('No one to call');
      if (others.length + 1 > CALL_LIMITS[kind]) {
        return fail(kind === 'video'
          ? 'A group video call is limited to ' + CALL_LIMITS.video + ' people on this server'
          : 'A group call is limited to ' + CALL_LIMITS.audio + ' people on this server');
      }
      /* Busy is checked against the roster, so somebody already on a call anywhere cannot be
         rung by a second caller. */
      const roster = others.concat(uid);
      const busy = db
        .prepare(
          `SELECT DISTINCT cp.user_id FROM call_participants cp
             JOIN calls c ON c.id = cp.call_id
            WHERE c.status IN ('ringing','active') AND cp.user_id IN (${roster.map(() => '?').join(',')})`
        )
        .all(...roster);
      if (busy.length) {
        return fail(busy.some((b) => b.user_id === uid) ? 'You are already in a call' : 'Someone is already in a call');
      }
      /* An offline peer is fine if a push subscription can wake it; otherwise the call rings
         into the void for 35 s. For a group, one reachable device is enough to start. */
      const reachable = others.some((id) => isOnline(id) || pushSubscriptionsFor(id).length);
      if (!reachable) return fail('Everyone is offline');

      const id = crypto.randomUUID();
      const t = now();
      const group = chat.type === 'group' ? 1 : 0;
      const calleeId = group ? 0 : others[0];
      tx(() => {
        db.prepare(
          'INSERT INTO calls(id,chat_id,caller_id,callee_id,kind,status,created_at,group_mode) VALUES(?,?,?,?,?,\'ringing\',?,?)'
        ).run(id, chatId, uid, calleeId, kind, t, group);
        const ins = db.prepare(
          "INSERT INTO call_participants(call_id,user_id,state) VALUES(?,?,'invited')"
        );
        ins.run(id, uid);
        for (const other of others) ins.run(id, other);
        setParticipantState(id, uid, 'joined');
      });

      /* The caller and everyone who is already on the line see "ringing"; the invited see the
         incoming screen. The caller joins immediately so the mesh can form around it. */
      const call = callPayload(id);
      io.to('user:' + uid).emit('call:ringing', { call });
      for (const other of others) {
        io.to('user:' + other).emit('call:incoming', { call });
        sendPushToUser(other, {
          title: kind === 'video' ? 'Incoming video call' : 'Incoming call',
          body: (user.display_name || 'Nest') + ' is calling' +
            (chat.type === 'group' ? ' · ' + (chat.title || 'Group') : ''),
          tag: 'nest-call-' + id,
          chatId,
          callId: id,
          kind,
          icon: '/icon-192.png',
          urgency: 'high',
        }).catch(() => {});
      }

      const timer = setTimeout(() => {
        callTimers.delete(id);
        const cur = db.prepare('SELECT status FROM calls WHERE id = ?').get(id);
        if (!cur || cur.status !== 'ringing') return;
        /* A 1:1 call that nobody answered is missed; a group call where nobody joined is
           just cancelled, and a group with at least the caller keeps going. */
        const joined = db
          .prepare("SELECT COUNT(*) AS c FROM call_participants WHERE call_id = ? AND state = 'joined'")
          .get(id).c;
        if (group && joined > 1) {
          db.prepare("UPDATE calls SET status = 'active', started_at = COALESCE(started_at, ?) WHERE id = ?")
            .run(now(), id);
          return;
        }
        endCall(id, group ? 'cancelled' : 'missed', group ? 'ended' : 'missed');
      }, 35000);
      callTimers.set(id, timer);
      if (typeof ack === 'function') ack({ ok: true, call });
    } catch (err) {
      console.error('[call:start]', err);
      fail('Call failed');
    }
  });

  const isParticipant = (call, userId) => !!(call && db
    .prepare('SELECT 1 FROM call_participants WHERE call_id = ? AND user_id = ?')
    .get(call.id, userId));

  socket.on('call:accept', (payload, ack) => {
    const id = payload && payload.callId;
    const call = db.prepare('SELECT * FROM calls WHERE id = ?').get(id);
    if (!call || !['ringing', 'active'].includes(call.status) || !isParticipant(call, uid)) {
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }
    const joined = db
      .prepare("SELECT COUNT(*) AS c FROM call_participants WHERE call_id = ? AND state = 'joined'")
      .get(id).c;
    if (joined >= CALL_LIMITS[call.kind]) {
      if (typeof ack === 'function') ack({ ok: false, error: 'This call is full' });
      return;
    }
    db.prepare(
      `UPDATE calls SET status = 'active', started_at = COALESCE(started_at, ?) WHERE id = ?`
    ).run(now(), id);
    setParticipantState(id, uid, 'joined');
    const timer = callTimers.get(id);
    /* A 1:1 call stops ringing the moment it is answered. A group keeps the ring open so
       late joiners still get an invite, and the timer above handles "nobody joined". */
    if (timer && !call.group_mode) { clearTimeout(timer); callTimers.delete(id); }
    emitCall(id, 'call:accepted', { joinedUserId: uid });
    emitCall(id, 'call:roster');
    if (typeof ack === 'function') ack({ ok: true, call: callPayload(id) });
  });

  socket.on('call:decline', (payload) => {
    const id = payload && payload.callId;
    const call = db.prepare('SELECT * FROM calls WHERE id = ?').get(id);
    if (!call || !['ringing', 'active'].includes(call.status) || !isParticipant(call, uid)) return;
    setParticipantState(id, uid, 'declined');
    emitCall(id, 'call:roster');
    const left = db
      .prepare("SELECT COUNT(*) AS c FROM call_participants WHERE call_id = ? AND state IN ('invited','joined')")
      .get(id).c;
    /* A 1:1 decline ends the call. In a group the call lives on for everyone else. */
    if (!call.group_mode) endCall(id, 'declined', 'declined');
    else if (left === 0) endCall(id, 'ended', 'ended');
  });

  /* Leaving is not ending: a group call continues for the rest. A 1:1 'leave' means hang up.
     A group call without the person who started it has nobody to keep the roster together,
     so the starter leaving ends it for everybody. */
  socket.on('call:leave', (payload) => {
    const id = payload && payload.callId;
    const call = db.prepare('SELECT * FROM calls WHERE id = ?').get(id);
    if (!call || !isParticipant(call, uid)) return;
    if (!call.group_mode) return endCall(id, 'ended', 'ended');
    if (call.caller_id === uid) return endCall(id, 'ended', 'ended');
    setParticipantState(id, uid, 'left');
    emitCall(id, 'call:roster');
    const joined = db
      .prepare("SELECT COUNT(*) AS c FROM call_participants WHERE call_id = ? AND state = 'joined'")
      .get(id).c;
    if (joined === 0) endCall(id, 'ended', 'ended');
  });

  socket.on('call:end', (payload) => {
    const id = payload && payload.callId;
    const call = db.prepare('SELECT * FROM calls WHERE id = ?').get(id);
    if (!call || !isParticipant(call, uid)) return;
    /* Only the person who started a group call (or anyone in a 1:1) can end it for all. */
    if (call.group_mode && call.caller_id !== uid) return;
    endCall(id, 'ended', 'ended');
  });

  socket.on('rtc:signal', (payload) => {
    const callId = payload && payload.callId;
    const call = db.prepare('SELECT * FROM calls WHERE id = ?').get(callId);
    if (!call || !['ringing', 'active'].includes(call.status)) return;
    if (!isParticipant(call, uid)) return;
    /* An offer is addressed to one peer in a mesh; everything else goes to the whole roster. */
    const to = Number(payload.toUserId) || 0;
    if (to) {
      if (!isParticipant(call, to)) return;
      io.to('user:' + to).emit('rtc:signal', { callId, fromUserId: uid, data: payload.data });
      return;
    }
    for (const target of callAudience(callId)) {
      if (target === uid) continue;
      io.to('user:' + target).emit('rtc:signal', { callId, fromUserId: uid, data: payload.data });
    }
  });

  socket.on('disconnect', () => {
    setOnline(uid, socket.id, false);
    if (!isOnline(uid)) {
      const t = now();
      db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').run(t, uid);
      for (const chatId of chatIds) {
        io.to('chat:' + chatId).emit('presence', { userId: uid, online: false, lastSeen: t });
      }
      /* A dropped socket is a hang-up, the same as pressing Leave. In a group the others stay. */
      const active = db
        .prepare(
          `SELECT c.id, c.group_mode FROM calls c
             JOIN call_participants cp ON cp.call_id = c.id
            WHERE cp.user_id = ? AND c.status IN ('ringing','active') AND cp.state IN ('invited','joined')`
        )
        .all(uid);
      for (const call of active) {
        setParticipantState(call.id, uid, 'left');
        if (!call.group_mode) {
          endCall(call.id, 'disconnected', 'ended');
        } else {
          emitCall(call.id, 'call:roster');
          const joined = db
            .prepare("SELECT COUNT(*) AS c FROM call_participants WHERE call_id = ? AND state IN ('invited','joined')")
            .get(call.id).c;
          if (joined === 0) endCall(call.id, 'ended', 'ended');
        }
      }
    }
  });
});

/* The emoji keyword index is content-addressed by its own bytes: long cache is safe and
   saves a 42 KB request every time the picker opens on mobile data. */
app.get('/emoji-index.json', (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
  res.type('application/json');
  res.sendFile(path.join(__dirname, 'public', 'emoji-index.json'));
});

/* Static frontend, served through a gzip cache.

   app.js is ~230 KB of plain JavaScript and the HTML shell ~80 KB. On a phone over mobile
   data that is seconds of blocking transfer, which is the real cause of "refresh is
   extremely slow". Compression is done with node:zlib rather than the `compression`
   package so the server keeps its three dependencies and works offline on Termux.

   The gzip buffer is cached in memory keyed by path+mtime+size, so a deploy invalidates it
   automatically and no stale bytes are ever served. */
const PUBLIC_DIR = path.join(__dirname, 'public');
/* Tested against the file that will actually be sent, not against `req.path`: the app shell
   is `/`, which has no extension, and that is the one 82 KB file that matters most. */
const COMPRESSIBLE = /\.(js|css|html?|json|svg|webmanifest|txt|map)$/i;
const gzipCache = new Map();

/* A content hash of a public file, memoised by mtime+size. It is what lets the shell ask for
   `/app.js?v=<hash>`: that URL changes exactly when the bytes change, so it can be cached for
   a year instead of costing a revalidation round-trip through the tunnel on every visit. */
const hashCache = new Map();
function hashFor(filePath) {
  const stat = fs.statSync(filePath);
  const key = filePath + ':' + stat.mtimeMs + ':' + stat.size;
  const hit = hashCache.get(key);
  if (hit) return hit;
  const digest = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').slice(0, 12);
  hashCache.set(key, digest);
  if (hashCache.size > 64) {
    for (const k of hashCache.keys()) {
      hashCache.delete(k);
      if (hashCache.size <= 48) break;
    }
  }
  return digest;
}

function gzipFor(filePath) {
  const stat = fs.statSync(filePath);
  const key = filePath + ':' + stat.mtimeMs + ':' + stat.size;
  const hit = gzipCache.get(key);
  if (hit) return hit;
  const raw = fs.readFileSync(filePath);
  const buf = zlib.gzipSync(raw, { level: 6 });
  gzipCache.set(key, buf);
  /* Bound the cache: a handful of assets, but never let a pathological deploy grow it. */
  if (gzipCache.size > 64) {
    for (const k of gzipCache.keys()) {
      gzipCache.delete(k);
      if (gzipCache.size <= 48) break;
    }
  }
  return buf;
}

/* index.html is static on disk so it can be edited by hand and read by the editor; the
   `?v=` suffixes are added on the way out. Nothing else about the file changes. */
const shellCache = new Map();
function shellWithHashes(filePath, stat) {
  /* The key includes app.js, not just the shell: the `?v=` on /app.js must always equal what
     /api/version reports, or every open tab insists a new version is waiting. app.js changing
     without index.html changing is the normal case for a deploy. */
  const appPath = path.join(PUBLIC_DIR, 'app.js');
  let appStat = { mtimeMs: 0, size: 0 };
  try { appStat = fs.statSync(appPath); } catch (err) { /* first run */ }
  const key = filePath + ':' + stat.mtimeMs + ':' + stat.size + ':' + appStat.mtimeMs + ':' + appStat.size;
  const hit = shellCache.get(key);
  if (hit) return hit;
  let html = fs.readFileSync(filePath, 'utf8');
  try {
    const v = hashFor(appPath);
    html = html
      .replace(/(<script[^>]+src="\/app\.js)(")/, '$1?v=' + v + '$2')
      .replace(/(<link[^>]+href="\/manifest\.webmanifest)(")/, '$1?v=' + hashFor(path.join(PUBLIC_DIR, 'manifest.webmanifest')) + '$2')
      .replace(/(<link[^>]+href="\/icon\.svg)(")/, '$1?v=' + hashFor(path.join(PUBLIC_DIR, 'icon.svg')) + '$2');
  } catch (err) { /* a missing asset: serve the shell as-is */ }
  /* Write the rendered copy to a temp file and reuse gzipFor, so there is one gzip path. */
  const tmp = path.join(os.tmpdir(), 'nest-shell-' + process.pid + '.html');
  fs.writeFileSync(tmp, html);
  shellCache.set(key, tmp);
  if (shellCache.size > 8) {
    for (const [k, v] of shellCache) {
      if (k === key) continue;
      shellCache.delete(k);
      try { fs.unlinkSync(v); } catch (e) { /* gone */ }
      if (shellCache.size <= 4) break;
    }
  }
  return tmp;
}

app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const rel = decodeURIComponent(req.path).replace(/^\/+/, '') || 'index.html';
  const filePath = path.resolve(PUBLIC_DIR, rel);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) return next();
  let stat;
  try { stat = fs.statSync(filePath); } catch (err) { return next(); }
  if (!stat.isFile()) return next();
  /* `/` and `/anything` resolve to files without a useful extension, so the test uses the
     resolved name. Anything that is not text is left to express.static. */
  if (!COMPRESSIBLE.test(filePath)) return next();

  const etag = 'W/"' + stat.size.toString(16) + '-' + Math.floor(stat.mtimeMs).toString(16) + '"';
  /* index.html and app.js are the two files a slow phone waits on. The shell must revalidate
     (it is how a deploy reaches an installed copy), but app.js carries the same hash-free
     name forever, so a long max-age would pin old code — keep it short and revalidated. */
  const isShell = /index\.html$/i.test(filePath);
  /* A `?v=<hash>` URL is unique per content, so it can never go stale: cache it for a year.
     A plain URL keeps the short revalidating lifetime. app.js has no hash in its name, so
     without the hash it must stay revalidated — otherwise a deploy would pin old code. */
  const versioned = typeof req.query.v === 'string' && /^[a-f0-9]{8,16}$/.test(req.query.v);
  const cacheControl = isShell
    ? 'no-cache'
    : versioned
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=300, must-revalidate';
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('ETag', etag);
  res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('Last-Modified', stat.mtime.toUTCString());
  if (req.headers['if-none-match'] === etag) return res.status(304).end();

  const type = express.static.mime.lookup(filePath);
  if (type) res.setHeader('Content-Type', type);
  /* The shell is the only file whose contents depend on another file (the versioned app.js
     URL), so it is rendered once and served from the rendered copy for both gzip and plain
     clients. */
  let sendPath = filePath;
  let sendSize = stat.size;
  if (isShell) {
    try {
      sendPath = shellWithHashes(filePath, stat);
      sendSize = fs.statSync(sendPath).size;
    } catch (err) { sendPath = filePath; sendSize = stat.size; }
  }

  const accepts = String(req.headers['accept-encoding'] || '');
  if (!/\bgzip\b/.test(accepts)) {
    res.setHeader('Content-Length', sendSize);
    return res.sendFile(sendPath);
  }
  let buf;
  try { buf = gzipFor(sendPath); } catch (err) { return next(); }
  res.setHeader('Content-Encoding', 'gzip');
  res.setHeader('Content-Length', buf.length);
  res.end(req.method === 'HEAD' ? undefined : buf);
});

app.use(express.static(PUBLIC_DIR, { index: 'index.html', maxAge: 0 }));

/* Installers, so they can be downloaded from the same address as the app instead of copying
   200 MB through adb. `release/` only exists on the machine where the builds were made; on
   the phone it is absent and these routes simply 404, which is why they are marked for
   removal rather than guarded by a check at startup. */
const RELEASE_DIR = path.join(__dirname, 'release');
/* The landing page uses relative links (`Nest-….apk`, `shots/…`), which only resolve under a
   trailing slash — so `/apps` has to become `/apps/` before the page is served. */
app.get('/apps', (req, res, next) => {
  /* Express matches `/apps/` against this route too when strict routing is off; only the
     slash-less form is redirected, otherwise `/apps/` would loop into itself. */
  if (req.path !== '/apps') return next();
  res.redirect(301, '/apps/');
});
app.get('/apps/', (_req, res) => res.sendFile(path.join(RELEASE_DIR, 'index.html'), (err) => {
  /* On the phone the folder does not exist; that is a plain "not here", not a server fault. */
  if (err && !res.headersSent) res.status(404).send('No builds here');
}));
app.use('/apps', express.static(RELEASE_DIR, { index: 'index.html', maxAge: 0, dotfiles: 'deny' }));

app.use((err, _req, res, _next) => {
  /* A phone on mobile data drops the connection halfway through an upload all the time:
     the browser goes to the background, the tunnel reconnects, the radio sleeps. The body
     parser then sees a truncated request. That is a client-side abort, not a server fault,
     so it must not print a stack trace — it used to fill the log with scary tracebacks. */
  const aborted = err && (err.code === 'ECONNABORTED' || err.type === 'request.aborted' || err.message === 'request aborted');
  if (aborted) {
    if (!res.headersSent && !res.writableEnded) res.status(499).end();
    return;
  }
  /* A body-parser 413 is a normal client mistake (a 60 MB file), not a server fault: answer
     with a useful message and do not dump a stack trace for it. */
  if (err && (err.status === 413 || err.type === 'entity.too.large')) {
    if (!res.headersSent && !res.writableEnded) {
      res.status(413).json({ error: 'Upload exceeds the ' + Math.round(MAX_FILE / 1048576) + ' MB ceiling' });
    }
    return;
  }
  console.error('[http]', err);
  if (res.headersSent) return;
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
});

server.on('error', (err) => {
  console.error('[server]', err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log('[nest] listening on http://' + HOST + ':' + PORT);
  console.log('[nest] data: ' + DATA_DIR);
  const origin = PUBLIC_URL || ('http://' + HOST + ':' + PORT);
  console.log('[nest] origin: ' + origin + (PUBLIC_URL ? ' (PUBLIC_URL)' : ' (derived from request host)'));
  if (EXTRA_ORIGINS.length) console.log('[nest] extra origins: ' + EXTRA_ORIGINS.join(', '));

  /* Startup housekeeping. Runs once, off the request path: every existing account gets its
     Saved Messages chat if it was created before this version, expired sessions and calls
     from last week are dropped, and the query planner is given fresh statistics so the
     chat-list queries stay fast after months of messages. */
  try {
    const users = db.prepare('SELECT id FROM users').all();
    for (const u of users) ensureSelfChat(u.id);
  } catch (err) { console.warn('[boot] self-chats', err.message); }
  try {
    db.prepare('DELETE FROM sessions WHERE last_seen < ?').run(now() - 180 * 24 * 3600 * 1000);
    db.prepare("DELETE FROM calls WHERE ended_at IS NOT NULL AND ended_at < ?").run(now() - 7 * 24 * 3600 * 1000);
  } catch (err) { console.warn('[boot] prune', err.message); }
  try { db.exec('PRAGMA optimize'); } catch (err) { /* older sqlite */ }
  /* Cheap and idempotent; keeps the planner honest on a database that only grows. */
  const optimizeTimer = setInterval(() => {
    try { db.exec('PRAGMA optimize'); } catch (err) { /* ignore */ }
  }, 30 * 60 * 1000);
  optimizeTimer.unref();

  /* Scheduled messages. One timer for the whole process: the row is the source of truth, so a
     restart does not lose a message that was due during the outage, it sends it on boot. */
  flushScheduled();
  const scheduledTimer = setInterval(flushScheduled, 20 * 1000);
  scheduledTimer.unref();
});

/* Deliver everything whose time has come. Each row is re-checked against its chat before the
   send, because the chat can be gone or the author removed while it waited. */
function flushScheduled() {
  let due;
  try {
    due = db.prepare('SELECT * FROM scheduled_messages WHERE send_at <= ? ORDER BY send_at ASC LIMIT 50').all(now());
  } catch (err) {
    return;
  }
  for (const row of due) {
    try {
      const user = userById(row.sender_id);
      const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(row.chat_id);
      if (!user || !chat) throw new Error('gone');
      /* The author can be removed, or the channel closed to them, during the wait. Dropping
         the row is the only honest answer: re-creating it would loop forever. */
      const mem = membership(row.chat_id, row.sender_id);
      if (!mem || !canPost(chat, mem)) throw new Error('author can no longer post');
      db.prepare('DELETE FROM scheduled_messages WHERE id = ?').run(row.id);
      let entities = null;
      if (row.entities) {
        try { entities = JSON.parse(row.entities); } catch (err) { entities = null; }
      }
      createMessage({
        chatId: row.chat_id,
        user,
        type: row.type,
        text: row.text,
        mediaId: row.media_id,
        replyTo: row.reply_to,
        clientId: row.client_id,
        silent: !!row.silent,
        effect: row.effect,
        entities,
        quoteText: row.quote_text,
        scheduledAt: null,
      });
    } catch (err) {
      db.prepare('DELETE FROM scheduled_messages WHERE id = ?').run(row.id);
      console.warn('[scheduled] dropped', row.id, err.message);
    }
  }
}
