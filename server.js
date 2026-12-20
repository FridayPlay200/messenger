'use strict';

const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');
const os = require('os');
const express = require('express');
const { Server } = require('socket.io');
const { compute: computeAssetBuild, FILES: ASSET_FILES } = require('./tools/build-hash');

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

/* ------------------------------------------------------------------ */
/* thumbnails                                                          */
/* ------------------------------------------------------------------ */
/* A phone hosting this server should never hand a 12-megapixel JPEG to a chat list. The
   thumbnail is produced once, next to the original, and served from /media/:id?thumb=1.

   ffmpeg is optional: when it is missing, or when the format has no poster frame we can
   make, the request falls back to the original file. That keeps a minimal install working
   and never blocks an upload on a subprocess. */
const THUMB_MAX = 480;
/* How long a failed probe is trusted. ffmpeg is often installed *after* the server was
   started (`pkg install ffmpeg` next to a running process), and caching the first "no"
   for the life of the process meant every restart-less install stayed without thumbnails
   until the user happened to restart. A minute is short enough to notice and long enough
   that a phone never spawns a process per image. */
const FFMPEG_RETRY_MS = 60 * 1000;
let ffmpegReady = null;
let ffmpegCheckedAt = 0;
let ffmpegWarned = false;
/* The last failure, kept so `/api/version` can answer "why are there no thumbnails?" with
   something more useful than a boolean. Reset on success. */
let ffmpegError = null;

/* Distinguishes the three real cases. The old probe reported every exception as "not
   found", which is correct only for ENOENT: on Termux a binary that *is* installed can
   still fail to spawn (wrong architecture, no exec bit, a wrapper script without an
   interpreter), and a 4 s timeout can expire on a slow phone's first cold start. Blaming
   "not installed" for those sent the user off to `pkg install` a package they already had. */
function probeFFmpeg() {
  try {
    require('child_process')
      .execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 15000 });
    return { ok: true, error: null };
  } catch (err) {
    const code = String((err && err.code) || '');
    let reason;
    if (code === 'ENOENT') reason = 'not installed';
    else if (code === 'EACCES') reason = 'not executable';
    else if (code === 'ETIMEDOUT' || /timed? ?out/i.test(String(err && err.message))) reason = 'timed out';
    else if (code === 'ENOEXEC') reason = 'cannot execute (wrong architecture?)';
    else reason = 'failed: ' + String((err && err.message) || code || 'unknown').slice(0, 120);
    return { ok: false, error: reason };
  }
}

function ffmpegAvailable() {
  if (ffmpegReady === true) return true;
  const at = Date.now();
  if (ffmpegReady === false && at - ffmpegCheckedAt < FFMPEG_RETRY_MS) return false;
  ffmpegCheckedAt = at;
  const probe = probeFFmpeg();
  ffmpegReady = probe.ok;
  ffmpegError = probe.error;
  if (probe.ok) {
    /* Say it once when it starts working, so a log that said "not found" is not left
       contradicting the thumbnails the user can now see. */
    if (ffmpegWarned) {
      console.log('[thumbs] ffmpeg found; thumbnails enabled');
      ffmpegWarned = false;
    }
  } else if (!ffmpegWarned) {
    console.warn('[thumbs] ffmpeg ' + probe.error + '; serving originals (retrying every 60 s)');
    ffmpegWarned = true;
  }
  return ffmpegReady;
}

/* Status for diagnostics. It does probe lazily on the first ask, because otherwise the answer
   before the first thumbnail request is "unknown" — and "unknown" is exactly the useless
   answer someone checking `/api/version` from a phone is trying to resolve. The result is
   latched by ffmpegAvailable(), so this costs at most one process per server lifetime when
   ffmpeg works, and one per FFMPEG_RETRY_MS when it does not. */
function ffmpegStatus() {
  const available = ffmpegAvailable();
  return {
    available,
    reason: available ? null : ffmpegError,
    checkedAt: ffmpegCheckedAt || null,
  };
}

function thumbPath(media) {
  return path.join(MEDIA_DIR, 'thumbs', String(media.id) + '.jpg');
}

/* `-1` tells ffmpeg to keep the aspect ratio, and `-frames:v 1` guarantees a still for a
   video. The `scale` filter caps the long edge, which is what a chat bubble needs. */
function makeThumbnail(media) {
  if (!ffmpegAvailable()) return null;
  const src = mediaPath(media);
  if (!src) return null;
  const out = thumbPath(media);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (fs.existsSync(out)) return out;
  const args = ['-y', '-loglevel', 'error'];
  /* A video poster should come from a frame a little way in: frame zero is often black. */
  if (/^video\//.test(media.mime)) args.push('-ss', '1');
  args.push(
    '-i', src,
    '-frames:v', '1',
    '-vf', 'scale=' + THUMB_MAX + ':' + THUMB_MAX + ':force_original_aspect_ratio=decrease',
    '-q:v', '6',
    out
  );
  try {
    require('child_process').execFileSync('ffmpeg', args, { stdio: 'ignore', timeout: 20000 });
    if (!fs.existsSync(out)) return null;
    /* Recorded once so a second request is a column read instead of a subprocess probe, and so
       a client can tell a media row has a poster before asking for one. */
    try {
      db.prepare('UPDATE media SET thumb_path = ? WHERE id = ? AND (thumb_path IS NULL OR thumb_path <> ?)')
        .run(out, media.id, out);
    } catch (err) { /* the file still serves */ }
    return out;
  } catch (err) {
    return null;
  }
}

/* Only these kinds get a thumbnail. A PDF poster would be a blank rectangle, and a voice
   note already draws a waveform from its own data. */
function thumbable(media) {
  if (!media) return false;
  if (media.kind === 'image' || media.kind === 'sticker' || media.kind === 'gif') return true;
  return media.kind === 'video' || media.kind === 'video_note';
}

/* Made after the response, never before it: an upload must not wait on a subprocess, and a
   phone with a slow CPU would otherwise hold the send spinner for a video's whole encode.
   Failures are silent by design; the original is always a valid answer. */
function scheduleThumbnail(media) {
  if (!thumbable(media)) return;
  setImmediate(() => {
    try { makeThumbnail(media); } catch (err) { /* the original still serves */ }
  });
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
/* v6.1 sessions: enough metadata to tell "this phone" from "the desktop in the office" in the
   Active sessions list. Recorded at sign-in; old rows simply show as unknown. */
try { db.exec('ALTER TABLE sessions ADD COLUMN user_agent TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE sessions ADD COLUMN ip TEXT'); } catch (err) { /* already present */ }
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
/* v6.1 identity: an animated-ish status badge next to the name, with an expiry like Telegram's,
   plus the profile card (cover colour, pattern, birthday). All nullable so an old row reads as
   "no badge, default card" rather than needing a backfill. */
try { db.exec('ALTER TABLE users ADD COLUMN status_emoji TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE users ADD COLUMN status_emoji_until INTEGER'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE users ADD COLUMN profile_color TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE users ADD COLUMN profile_pattern TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE users ADD COLUMN birthday TEXT'); } catch (err) { /* already present */ }
/* The wallpaper chosen for one chat, visible to both sides (Telegram scopes this to the chat,
   not to the reader). Shape: {"id":"aurora"} or {"css":"linear-gradient(...)","dim":0.5}. */
try { db.exec('ALTER TABLE chats ADD COLUMN wallpaper TEXT'); } catch (err) { /* already present */ }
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

/* ------------------------------------------------------------------ */
/* v6.2 — stories, custom emoji, topics, privacy, secret chats          */
/* ------------------------------------------------------------------ */
db.exec(`
/* Stories. privacy plus audience_json is the whole visibility model: everyone, a chosen
   list, or everyone except a list. It is evaluated on read, so a person added to an exclusion
   list stops seeing an existing story immediately, which is what people expect. */
CREATE TABLE IF NOT EXISTS stories (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_id      TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  caption       TEXT,
  kind          TEXT NOT NULL DEFAULT 'photo',
  ttl_hours     INTEGER NOT NULL DEFAULT 24,
  privacy       TEXT NOT NULL DEFAULT 'everyone',
  audience_json TEXT,
  stealth       INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stories_user ON stories(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stories_expiry ON stories(expires_at);

/* One row per viewer. reaction is a single emoji shown in the owner's viewer list. */
CREATE TABLE IF NOT EXISTS story_views (
  story_id  INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewed_at INTEGER NOT NULL,
  reaction  TEXT,
  PRIMARY KEY (story_id, user_id)
);

/* A story poll is data, not a picture: the votes live in their own table so the owner can see
   the tally instead of a screenshot of it. Two options, the shape Telegram's story poll has. */
CREATE TABLE IF NOT EXISTS story_poll_votes (
  story_id  INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  choice    TEXT NOT NULL,
  voted_at  INTEGER NOT NULL,
  PRIMARY KEY (story_id, user_id)
);

CREATE TABLE IF NOT EXISTS story_highlights (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title          TEXT NOT NULL,
  cover_media_id TEXT,
  created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_highlights_user ON story_highlights(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS story_highlight_items (
  highlight_id INTEGER NOT NULL REFERENCES story_highlights(id) ON DELETE CASCADE,
  story_id     INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  position     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (highlight_id, story_id)
);

/* Custom emoji packs. A custom emoji is just a sticker-shaped media file plus a shortcode;
   rendering it inline needs no new bytes path, only the /media/:id route that already
   serves shared sticker media. */
CREATE TABLE IF NOT EXISTS emoji_packs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id   INTEGER REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  slug       TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS custom_emoji (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  pack_id    INTEGER NOT NULL REFERENCES emoji_packs(id) ON DELETE CASCADE,
  shortcode  TEXT NOT NULL,
  media_id   TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_custom_emoji_pack ON custom_emoji(pack_id);

/* Resumable uploads. The bytes of the partial file live on disk at uploads/<id>.part; this
   row is the cursor, so a phone that loses its radio resumes at received instead of
   restarting a 2 GB transfer. */
CREATE TABLE IF NOT EXISTS upload_sessions (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id    INTEGER,
  kind       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  name       TEXT,
  total      INTEGER NOT NULL,
  received   INTEGER NOT NULL DEFAULT 0,
  duration   INTEGER,
  width      INTEGER,
  height     INTEGER,
  waveform   TEXT,
  /* On-device transcript, captured while the note is recorded. Kept on the session so a note
     that is chunked across a reconnect still carries its text when it finishes. */
  transcript TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

/* Tags in Saved Messages. A message can carry several; the filter bar lists the distinct
   tags a person has used. Kept per (message, user, tag) so two people tagging a forwarded
   copy do not interfere. */
CREATE TABLE IF NOT EXISTS message_tags (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tag        TEXT NOT NULL,
  color      TEXT,
  PRIMARY KEY (message_id, user_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_message_tags_user ON message_tags(user_id, tag);

/* Invite links. requires_approval parks a join until an admin approves it, which is the
   only way a private family group can accept a link from outside without opening the door. */
CREATE TABLE IF NOT EXISTS invite_links (
  code              TEXT PRIMARY KEY,
  chat_id           INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  created_by        INTEGER NOT NULL,
  expires_at        INTEGER,
  max_uses          INTEGER,
  uses              INTEGER NOT NULL DEFAULT 0,
  requires_approval INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invites_chat ON invite_links(chat_id);

/* Pending joins for links that need approval. */
CREATE TABLE IF NOT EXISTS join_requests (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id    INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code       TEXT,
  state      TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  UNIQUE(chat_id, user_id)
);

/* Forum topics. A group with topics_enabled presents a topic list instead of one feed;
   messages.topic_id is null for the "General" topic, which keeps existing history valid. */
CREATE TABLE IF NOT EXISTS topics (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id    INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  icon       TEXT,
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  closed     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_topics_chat ON topics(chat_id, created_at);

/* A shareable folder link. Opening it offers the whole folder as a set of chats to add. */
CREATE TABLE IF NOT EXISTS folder_links (
  code      TEXT PRIMARY KEY,
  folder_id INTEGER NOT NULL REFERENCES chat_folders(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);

/* A profile gallery: more than one photo, the newest of which is the avatar. */
CREATE TABLE IF NOT EXISTS user_photos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_id   TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_photos ON user_photos(user_id, position);
`);

/* Columns that extend existing tables. Every one is nullable or defaulted so a database from
   the previous release opens and reads exactly as before until the first write. */
try { db.exec('ALTER TABLE users ADD COLUMN privacy TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE users ADD COLUMN twofa_hash TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE users ADD COLUMN passcode_hash TEXT'); } catch (err) { /* already present */ }
/* A story poll: the question and the two labels live on the story row; the votes are in
   story_poll_votes. Nulls mean the story has no poll, which is the default. */
try { db.exec('ALTER TABLE stories ADD COLUMN poll_question TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE stories ADD COLUMN poll_a TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE stories ADD COLUMN poll_b TEXT'); } catch (err) { /* already present */ }
/* Stealth mode is a *viewer* preference in Telegram: watch a story without appearing in its
   viewer list. Storing it on the user is what makes it apply to every story at once. */
try { db.exec('ALTER TABLE users ADD COLUMN story_stealth INTEGER NOT NULL DEFAULT 0'); } catch (err) { /* already present */ }
/* A family badge shown after the name: 'star', 'crown', 'heart', 'shield' or null. */
try { db.exec('ALTER TABLE users ADD COLUMN badge TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE users ADD COLUMN language TEXT'); } catch (err) { /* already present */ }
/* Secret chats: a TTL in seconds (1 second … 1 week) and a flag. The TTL is per chat, so
   both sides see the same timer; messages store their own expires_at so a sweep is cheap. */
try { db.exec('ALTER TABLE chats ADD COLUMN ttl_seconds INTEGER'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE chats ADD COLUMN is_secret INTEGER NOT NULL DEFAULT 0'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE chats ADD COLUMN slow_mode INTEGER NOT NULL DEFAULT 0'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE chats ADD COLUMN linked_chat_id INTEGER'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE chats ADD COLUMN topics_enabled INTEGER NOT NULL DEFAULT 0'); } catch (err) { /* already present */ }
/* A channel labelled live is a mesh call with the viewer cap; the flag only drives the label. */
try { db.exec('ALTER TABLE chats ADD COLUMN live INTEGER NOT NULL DEFAULT 0'); } catch (err) { /* already present */ }
/* Admin titles ("Mom", "Dad") and a restriction JSON. An empty object means unrestricted. */
try { db.exec('ALTER TABLE chat_members ADD COLUMN custom_title TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE chat_members ADD COLUMN restrictions TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE messages ADD COLUMN topic_id INTEGER'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE messages ADD COLUMN views INTEGER NOT NULL DEFAULT 0'); } catch (err) { /* already present */ }
/* Secret-chat self-destruct. NULL means "keep forever", which is every non-secret message. */
try { db.exec('ALTER TABLE messages ADD COLUMN expires_at INTEGER'); } catch (err) { /* already present */ }
/* A channel post is mirrored into its linked discussion group; this points the mirror back at
   the post so the group thread reads as comments under it. */
try { db.exec('ALTER TABLE messages ADD COLUMN discussion_of INTEGER'); } catch (err) { /* already present */ }
/* A poll can now be a quiz: one correct option, an explanation shown after answering, and a
   hard close time after which votes are refused. */
try { db.exec('ALTER TABLE polls ADD COLUMN quiz INTEGER NOT NULL DEFAULT 0'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE polls ADD COLUMN correct_option INTEGER'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE polls ADD COLUMN explanation TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE polls ADD COLUMN close_at INTEGER'); } catch (err) { /* already present */ }
/* Spoiler media: a photo that stays blurred until tapped, separate from a spoiler text span. */
try { db.exec('ALTER TABLE media ADD COLUMN spoiler INTEGER NOT NULL DEFAULT 0'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE media ADD COLUMN thumb_path TEXT'); } catch (err) { /* already present */ }
/* A transcript produced by the recorder's device (SpeechRecognition listens while the note is
   spoken). Stored on the media row so every member sees it without re-running recognition, and
   so a note sent from a phone shows its text on a desktop browser that cannot transcribe. */
try { db.exec('ALTER TABLE media ADD COLUMN transcript TEXT'); } catch (err) { /* already present */ }
/* A resumable upload records the same transcript so a chunked voice note keeps its text. */
try { db.exec('ALTER TABLE upload_sessions ADD COLUMN transcript TEXT'); } catch (err) { /* already present */ }
/* The album a scheduled message belongs to, so a batch keeps its grouping when it fires. */
try { db.exec('ALTER TABLE scheduled_messages ADD COLUMN album_id TEXT'); } catch (err) { /* already present */ }
try { db.exec('ALTER TABLE scheduled_messages ADD COLUMN view_once INTEGER NOT NULL DEFAULT 0'); } catch (err) { /* already present */ }
/* The forum topic a scheduled message belongs to: a message parked for the General thread
   would otherwise land in the wrong thread when it finally fires. */
try { db.exec('ALTER TABLE scheduled_messages ADD COLUMN topic_id INTEGER'); } catch (err) { /* already present */ }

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

/* A login carries the device that made it. Both values are client-supplied (the UA string is
   trivially spoofed), so they are shown as a hint, never as a security guarantee. */
function createSession(userId, remember, req) {
  const token = crypto.randomBytes(32).toString('hex');
  const t = now();
  const ua = req ? cleanText(req.headers && req.headers['user-agent'], 300) : null;
  const ip = req ? cleanText((req.headers && req.headers['x-forwarded-for']) || (req.socket && req.socket.remoteAddress) || '', 64) : null;
  db.prepare('INSERT INTO sessions(token_hash,user_id,created_at,last_seen,remember,user_agent,ip) VALUES(?,?,?,?,?,?,?)').run(
    tokenHash(token), userId, t, t, remember === false ? 0 : 1, ua || null, ip || null
  );
  return token;
}

/* Turn a UA string into something a person recognises: "Firefox on Android", "Chrome on
   Windows". Deliberately coarse; the raw string is still stored for support. */
function describeDevice(ua) {
  const s = String(ua || '');
  if (!s) return 'Unknown device';
  const browser = /Edg\//.test(s) ? 'Edge'
    : /OPR\/|Opera/.test(s) ? 'Opera'
      : /Firefox\//.test(s) ? 'Firefox'
        : /Chrome\//.test(s) ? 'Chrome'
          : /Safari\//.test(s) ? 'Safari'
            : /curl\//.test(s) ? 'curl'
              : 'Browser';
  const os = /Android/.test(s) ? 'Android'
    : /iPhone|iPad|iPod/.test(s) ? 'iOS'
      : /Windows/.test(s) ? 'Windows'
        : /Mac OS X|Macintosh/.test(s) ? 'macOS'
          : /CrOS/.test(s) ? 'ChromeOS'
            : /Linux/.test(s) ? 'Linux'
              : '';
  return os ? browser + ' on ' + os : browser;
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
  const cookie = parseCookies(req.headers.cookie)[COOKIE_NAME];
  if (cookie) return cookie;
  /* A native bundle serves the UI from app://nest (desktop) or https://localhost (Android),
     so an <img>/<video> pointed at /media cannot send an Authorization header and does not
     share the server's cookie jar. Those elements append the session token to the media URL
     instead; the scope is limited to the two read-only image endpoints (/media and
     /api/gifs) on GET, so no other endpoint accepts a token from the query string. */
  if ((req.method === 'GET' || req.method === 'HEAD') &&
      typeof req.path === 'string' &&
      (req.path.indexOf('/media/') === 0 || req.path.indexOf('/api/gifs/') === 0) &&
      req.query && typeof req.query.token === 'string') {
    return req.query.token;
  }
  return '';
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

/* Emoji status: an allow-listed emoji plus an expiry. Expiry is a free field so "1 hour",
   "8 hours", "2 days" and "forever" are the same code path; `until` null means forever. */
const STATUS_EMOJI = new Set([
  '😀','😎','🥳','🤩','😴','🤔','🧠','💪','🔥','⚡','💎','🎯','🎧','🎮','📚','☕',
  '🍀','🌙','☀️','🌊','🚀','🛸','🧊','🎨','🏆','❤️','💚','💙','💜','🖤','🤍','🩷',
]);
function statusFor(row) {
  if (!row || !row.status_emoji) return null;
  if (!STATUS_EMOJI.has(row.status_emoji)) return null;
  /* An expired badge is not returned at all: unlike a stale name it would be actively wrong,
     and the client has no way to know the clock on the server. */
  if (row.status_emoji_until && row.status_emoji_until <= now()) return null;
  return { emoji: row.status_emoji, until: row.status_emoji_until || null };
}

/* Profile cards are a small allow-list, not free CSS: whatever reaches here is concatenated
   into a style attribute by every client, so it must be a known id. */
const PROFILE_COLORS = new Set([
  'blue','violet','green','rose','amber','graphite','crimson','teal','plum','slate',
]);
const PROFILE_PATTERNS = new Set(['none','waves','dots','grid','rings','diagonal']);
function profileCard(row) {
  if (!row) return null;
  return {
    color: PROFILE_COLORS.has(row.profile_color) ? row.profile_color : null,
    pattern: PROFILE_PATTERNS.has(row.profile_pattern) ? row.profile_pattern : 'none',
    birthday: validBirthday(row.birthday) ? row.birthday : null,
  };
}

/* A birthday is stored as MM-DD (no year) unless the user explicitly gives one as YYYY-MM-DD.
   Validation is strict because it is rendered next to a name and a bad value would look broken. */
function validBirthday(value) {
  const s = String(value || '').trim();
  const m = /^(?:(\d{4})-)?(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  /* 31 April and friends: reject rather than silently rolling into May. */
  const probe = new Date(Date.UTC(2000, month - 1, day));
  return probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

/* ------------------------------------------------------------------ */
/* privacy                                                             */
/* ------------------------------------------------------------------ */
/* Telegram's visibility matrix, collapsed to what this server needs. Each key is
   independent; a value is "everybody", "contacts" or "nobody", plus an `exceptions` list of
   user ids that flips the result for those people. "Contacts" means "shares a chat with me",
   which is the only friends list a self-hosted family server has. */
const PRIVACY_KEYS = ['phone', 'lastSeen', 'photos', 'calls', 'forwards', 'birthday', 'stories'];
const PRIVACY_VALUES = new Set(['everybody', 'contacts', 'nobody']);

function defaultPrivacy() {
  const out = {};
  for (const key of PRIVACY_KEYS) out[key] = key === 'phone' ? 'contacts' : 'everybody';
  out.exceptions = {};
  return out;
}

/* Parse a stored JSON blob into a complete, allow-listed object. A missing or corrupt value
   falls back to the defaults rather than throwing while serialising a profile. */
function normalisePrivacy(raw) {
  const base = defaultPrivacy();
  let parsed = null;
  if (raw && typeof raw === 'object') parsed = raw;
  else if (typeof raw === 'string' && raw) {
    try { parsed = JSON.parse(raw); } catch (err) { parsed = null; }
  }
  if (!parsed || typeof parsed !== 'object') return base;
  for (const key of PRIVACY_KEYS) {
    if (PRIVACY_VALUES.has(parsed[key])) base[key] = parsed[key];
  }
  if (parsed.exceptions && typeof parsed.exceptions === 'object') {
    for (const key of PRIVACY_KEYS) {
      const list = parsed.exceptions[key];
      if (Array.isArray(list)) {
        base.exceptions[key] = list
          .map((v) => Number(v))
          .filter((v) => Number.isInteger(v) && v > 0)
          .slice(0, 500);
      }
    }
  }
  return base;
}

function privacyFor(row) {
  return normalisePrivacy(row && row.privacy);
}

/* Do two people share any chat? This is what "contacts" means here. */
function sharesChatWith(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  return !!db
    .prepare(
      `SELECT 1 FROM chat_members mine
         JOIN chat_members theirs ON theirs.chat_id = mine.chat_id
        WHERE mine.user_id = ? AND theirs.user_id = ? LIMIT 1`
    )
    .get(a, b);
}

/* Evaluate one privacy key for a viewer. `owner` is the user row; the viewer is an id.
   An exception list flips "nobody" to visible and "everybody" to hidden, which is exactly
   how Telegram's exception lists read. */
function canSee(owner, key, viewerId) {
  if (!owner) return false;
  if (viewerId && owner.id === viewerId) return true;
  const privacy = privacyFor(owner);
  const rule = privacy[key] || 'everybody';
  const exceptions = (privacy.exceptions && privacy.exceptions[key]) || [];
  const excepted = viewerId ? exceptions.includes(Number(viewerId)) : false;
  let visible;
  if (rule === 'nobody') visible = false;
  else if (rule === 'contacts') visible = sharesChatWith(owner.id, viewerId);
  else visible = true;
  return excepted ? !visible : visible;
}

/* A profile is filtered per viewer: a field the viewer may not see is dropped, not blanked,
   so the client can tell "hidden" from "empty" and render the right row. */
function publicUserFor(row, viewerId) {
  const base = publicUserForOthers(row);
  if (!base) return null;
  const owner = row;
  const visible = {
    lastSeen: canSee(owner, 'lastSeen', viewerId),
    birthday: canSee(owner, 'birthday', viewerId),
    phone: canSee(owner, 'phone', viewerId),
  };
  if (!visible.lastSeen) {
    base.online = false;
    base.lastSeen = null;
  }
  if (base.card && !visible.birthday) base.card = Object.assign({}, base.card, { birthday: null });
  if (!visible.phone) base.phone = null;
  /* A shared profile photo is gated too, but the chat list needs *an* avatar. The URL is kept
     and only the full gallery obeys the rule; hiding the small avatar would make every row
     anonymous, which is worse than the privacy leak it prevents. */
  return base;
}

/* ------------------------------------------------------------------ */
/* group restrictions                                                  */
/* ------------------------------------------------------------------ */
/* A restricted member may still read and send text. Each flag removes one attachment class.
   `null`/absent means unrestricted, which is every DM and every group that never set a rule. */
const RESTRICT_KEYS = ['media', 'stickers', 'gifs', 'links', 'polls', 'voice', 'files'];

function normaliseRestrictions(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch (err) { parsed = null; }
  }
  if (!parsed || typeof parsed !== 'object') return {};
  const out = {};
  for (const key of RESTRICT_KEYS) if (parsed[key]) out[key] = true;
  return out;
}

/* Which restriction (if any) blocks this message type for this member. */
function restrictionFor(type, restrictions) {
  if (!restrictions) return null;
  if ((type === 'image' || type === 'video' || type === 'video_note') && restrictions.media) return 'media';
  if (type === 'sticker' && restrictions.stickers) return 'stickers';
  if (type === 'voice' && restrictions.voice) return 'voice';
  if (type === 'file' && restrictions.files) return 'files';
  if (type === 'audio' && restrictions.files) return 'files';
  if (type === 'poll' && restrictions.polls) return 'polls';
  return null;
}

/* ------------------------------------------------------------------ */
/* validation helpers                                                  */
/* ------------------------------------------------------------------ */
const BADGE_IDS = new Set(['star', 'crown', 'heart', 'shield', 'spark', 'moon']);

function validTag(value) {
  const s = String(value || '').trim().replace(/^#/, '');
  return /^[\p{L}\p{N}_-]{1,24}$/u.test(s) ? s : null;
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
    status: statusFor(row),
    card: profileCard(row),
    badge: BADGE_IDS.has(row.badge) ? row.badge : null,
    /* Whether the account has a cloud password / passcode is public enough to drive a lock
       screen; the hashes themselves never leave the server. */
    twofa: !!row.twofa_hash,
    passcode: !!row.passcode_hash,
    /* A viewer preference, so it is published only to its owner. */
    storyStealth: !!row.story_stealth,
    language: row.language === 'ru' ? 'ru' : 'en',
  };
}

/* Everybody but the owner gets the profile without the private preferences on it. */
function publicUserForOthers(row) {
  const out = publicUser(row);
  if (out) {
    delete out.storyStealth;
    delete out.language;
  }
  return out;
}

/* Profile changes are broadcast so every open chat repaints the new name or photo. The same
   payload goes to every socket, so it must not contain fields the privacy matrix hides from
   most viewers (last seen, birthday) or the owner-only stealth preference. The owner gets the
   full profile in a private room so their second device can follow every field. */
function broadcastUserUpdate(userId) {
  const row = userById(userId);
  if (!row) return null;
  const full = publicUser(row);
  const safe = {
    id: full.id,
    username: full.username,
    displayName: full.displayName,
    color: full.color,
    bio: full.bio,
    avatarUrl: full.avatarUrl,
    pinnedTrack: full.pinnedTrack,
    status: full.status,
    badge: full.badge,
    twofa: full.twofa,
    passcode: full.passcode,
  };
  io.emit('user:updated', safe);
  io.to('user:' + userId).emit('user:updated', full);
  return full;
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
/* native background call watch                                       */
/* ------------------------------------------------------------------ */
/*
 * The Android shell keeps one long-lived HTTP request open while the app is in the
 * background (or closed). Without FCM there is no other way to wake a process that the
 * system has frozen, so the service opens this SSE stream, and the call that would have
 * arrived through Socket.IO is written to it in the same format. The stream is deliberately
 * tiny: one `call` event per incoming call and one `call-ended` event to clear the ring.
 */
const nativeWatchers = new Map();

function nativeWatcherCount(userId) {
  const set = nativeWatchers.get(userId);
  return set ? set.size : 0;
}

function nativeSend(userId, event, data) {
  const set = nativeWatchers.get(userId);
  if (!set || !set.size) return false;
  const frame = 'event: ' + event + '\ndata: ' + JSON.stringify(data || {}) + '\n\n';
  for (const res of set) {
    try { res.write(frame); } catch (err) { /* removed by its close handler */ }
  }
  return true;
}

function nativeCallEvent(call, userId, chat) {
  const ru = userLanguage(userId) === 'ru';
  const caller = call && call.caller ? call.caller.displayName : 'Nest';
  const group = chat && chat.type !== 'dm';
  return {
    callId: call.id,
    chatId: call.chatId,
    kind: call.kind,
    video: call.kind === 'video',
    title: call.kind === 'video'
      ? (ru ? 'Входящий видеозвонок' : 'Incoming video call')
      : (ru ? 'Входящий звонок' : 'Incoming call'),
    body: caller + (ru ? ' звонит' : ' is calling') +
      (group ? ' · ' + (chat.title || (ru ? 'Группа' : 'Group')) : ''),
    acceptLabel: ru ? 'Ответить' : 'Answer',
    declineLabel: ru ? 'Отклонить' : 'Decline',
  };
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

function pushBodyFor(message, chat, lang) {
  const ru = lang === 'ru';
  const type = message.type;
  let preview = '';
  if (type === 'image') preview = ru ? '\u{1F4F7} Фото' : '\u{1F4F7} Photo';
  else if (type === 'video') preview = ru ? '\u{1F3AC} Видео' : '\u{1F3AC} Video';
  else if (type === 'video_note') preview = ru ? '\u{1F4F9} Видеосообщение' : '\u{1F4F9} Video message';
  else if (type === 'voice') preview = ru ? '\u{1F3A4} Голосовое сообщение' : '\u{1F3A4} Voice message';
  else if (type === 'audio') preview = ru ? '\u{1F3B5} Аудио' : '\u{1F3B5} Audio';
  else if (type === 'file') {
    preview = '\u{1F4C4} ' + ((message.media && message.media.name) || (ru ? 'Файл' : 'File'));
  } else if (type === 'sticker') preview = ru ? '\u{1F642} Стикер' : '\u{1F642} Sticker';
  else preview = previewText(message.text, 140);
  const isGroup = chat && chat.type !== 'dm';
  const senderName = message.sender ? message.sender.displayName : 'Nest';
  return {
    title: isGroup ? (chat.title || 'Nest') : senderName,
    body: isGroup ? senderName + ': ' + preview : preview || (ru ? 'Новое сообщение' : 'New message'),
  };
}

/* The language a person chose for the interface. Push is rendered on the server, so it
   cannot be translated by the page after the fact; a closed phone still gets the right
   words. Unknown or unset falls back to English, the source language. */
function userLanguage(userId) {
  try {
    const row = db.prepare('SELECT language FROM users WHERE id = ?').get(userId);
    return row && row.language === 'ru' ? 'ru' : 'en';
  } catch (err) {
    return 'en';
  }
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
  for (const member of chatMembers(chatId)) {
    if (message.sender && member.id === message.sender.id) continue;
    if (isOnline(member.id)) continue;
    const mem = membership(chatId, member.id);
    if (mem && message.seq <= (mem.last_read_seq || 0)) continue;
    /* Mute silences the push but nothing else: the unread counter still grows, so the chat
       badge stays truthful when the user comes back. */
    if (mem && mem.muted_until && mem.muted_until > now()) continue;
    const lang = userLanguage(member.id);
    const { title, body } = pushBodyFor(message, chat, lang);
    const payload = {
      title,
      body,
      tag: 'nest-chat-' + chatId,
      chatId,
      messageId: message.id,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      renotify: true,
      lang,
      replyLabel: lang === 'ru' ? 'Ответить' : 'Reply',
      replyPlaceholder: lang === 'ru' ? 'Сообщение' : 'Message',
    };
    sendPushToUser(member.id, payload).catch((err) => console.warn('[push]', err.message));
  }
}

/* ------------------------------------------------------------------ */
/* chat / message serialization                                        */
/* ------------------------------------------------------------------ */
function chatMembers(chatId) {
  return db
    .prepare(
      `SELECT cm.*, u.username, u.display_name, u.color, u.last_seen, u.avatar_media_id,
              u.status_emoji, u.status_emoji_until, u.badge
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
      status: statusFor(m),
      badge: BADGE_IDS.has(m.badge) ? m.badge : null,
      role: m.role,
      customTitle: m.custom_title || null,
      restrictions: normaliseRestrictions(m.restrictions),
      lastReadSeq: m.last_read_seq,
      lastDeliveredSeq: m.last_delivered_seq,
      lastSeen: m.last_seen,
      mutedUntil: m.muted_until || null,
      archived: !!m.archived,
      online: isOnline(m.user_id),
      joinedAt: m.joined_at,
    }));
}

/* A chat wallpaper is stored as JSON and shipped as an object; a bad blob (or a row written
   by a client that got past the route) degrades to "no wallpaper" rather than throwing while
   serialising a whole chat list. */
function parseWallpaper(raw) {
  if (!raw) return null;
  let value;
  try { value = JSON.parse(raw); } catch (err) { return null; }
  if (!value || typeof value !== 'object') return null;
  if (value.id && /^[a-z0-9-]{1,24}$/.test(String(value.id))) return { id: String(value.id) };
  if (value.css && /^(linear|radial|conic)-gradient\(/i.test(String(value.css))) {
    return { css: String(value.css), dim: Number(value.dim) || 0 };
  }
  return null;
}

function chatPayload(chatId, viewerId) {
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  if (!chat) return null;
  const mem = db
    .prepare('SELECT * FROM chat_members WHERE chat_id = ? AND user_id = ?')
    .get(chatId, viewerId);
  if (!mem) return null;

  const members = chatMembers(chatId).map((m) => {
    /* The member list is a profile surface too. "Last seen & online: nobody" must hide the
       timestamp here as well as on /api/users, or the chat header and group member list were
       the one place the setting still leaked. */
    if (!canSee(userById(m.id), 'lastSeen', viewerId)) {
      return Object.assign({}, m, { lastSeen: null, online: false });
    }
    return m;
  });
  const other = chat.type === 'dm' ? members.find((m) => m.id !== viewerId) || null : null;
  /* A DM with only yourself is Saved Messages: Telegram's personal cloud chat. */
  const self = chat.type === 'dm' && !other;
  /* "Delete for me" hides a message from the history page only. The chat list preview and the
     unread badge read the table directly, so without the same filter the row a person just
     removed stayed visible as the last message and kept the chat counted as unread. */
  const hiddenForViewer = ' AND id NOT IN (SELECT message_id FROM hidden_messages WHERE user_id = ?)';
  /* The newest topic is what the chat list previews for a forum. A null topic_id is the
     General feed, which is every chat that never enabled topics. */
  const topicId = db
    .prepare('SELECT topic_id FROM messages WHERE chat_id = ? AND deleted_at IS NULL' + hiddenForViewer + ' ORDER BY seq DESC LIMIT 1')
    .get(chatId, viewerId);
  const last = db
    .prepare('SELECT * FROM messages WHERE chat_id = ? AND deleted_at IS NULL' + hiddenForViewer + ' ORDER BY seq DESC LIMIT 1')
    .get(chatId, viewerId);
  const unread = db
    .prepare(
      'SELECT COUNT(*) AS c FROM messages WHERE chat_id = ? AND seq > ? AND sender_id <> ? AND deleted_at IS NULL' +
        hiddenForViewer
    )
    .get(chatId, mem.last_read_seq, viewerId, viewerId).c;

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
    wallpaper: parseWallpaper(chat.wallpaper),
    /* Chat architecture flags. All default to the pre-v6.2 behaviour, so an old row reads as a
       plain group with no timer, no slow mode and one feed. */
    isSecret: !!chat.is_secret,
    ttlSeconds: chat.ttl_seconds || null,
    slowMode: chat.slow_mode || 0,
    topicsEnabled: !!chat.topics_enabled,
    linkedChatId: chat.linked_chat_id || null,
    live: !!chat.live,
    lastTopicId: topicId ? topicId.topic_id : null,
    lastMessage: last ? serializeMessage(last, viewerId) : null,
    pinnedCount: db
      .prepare(
        'SELECT COUNT(*) AS c FROM pins WHERE chat_id = ? AND message_id NOT IN (SELECT message_id FROM hidden_messages WHERE user_id = ?)'
      )
      .get(chatId, viewerId).c,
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
    /* A message the viewer deleted for themselves is gone from their history page, so its
       text must not come back through somebody else's reply preview either. The reply still
       exists as a relationship; it is rendered as "Deleted message", exactly like a real
       deletion. */
    const hiddenReply = viewerId
      ? db.prepare('SELECT 1 FROM hidden_messages WHERE user_id = ? AND message_id = ?').get(viewerId, row.reply_to)
      : null;
    const r = db
      .prepare(
        `SELECT m.id, m.seq, m.text, m.type, m.deleted_at, u.display_name
         FROM messages m LEFT JOIN users u ON u.id = m.sender_id WHERE m.id = ?`
      )
      .get(row.reply_to);
    if (r) {
      const gone = !!r.deleted_at || !!hiddenReply;
      reply = {
        id: r.id,
        seq: r.seq,
        text: gone ? 'Deleted message' : r.text,
        type: gone ? 'text' : r.type,
        sender: r.display_name || 'Deleted',
        deleted: gone,
        senderDeleted: !r.display_name,
      };
    }
  }
  let forwardedFrom = null;
  let forwardedDeleted = false;
  if (row.forwarded_from) {
    const f = userById(row.forwarded_from);
    forwardedFrom = f ? f.display_name : 'Deleted';
    forwardedDeleted = !f;
  }
  /* A hidden forward keeps the payload honest: the name is blanked on the wire, not merely
     hidden in the UI, so an old client cannot reveal it by accident. */
  if (row.hidden_sender) {
    forwardedFrom = null;
    forwardedDeleted = false;
  }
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
      const votedOption = viewerId
        ? (votes.find((v) => v.user_id === viewerId) || {}).option_id || null
        : null;
      poll = {
        question: p.question,
        multiple: !!p.multiple,
        anonymous: !!p.anonymous,
        quiz: !!p.quiz,
        explanation: p.explanation || null,
        closeAt: p.close_at || null,
        closed: !!(p.close_at && p.close_at <= now()),
        totalVoters: new Set(votes.map((v) => v.user_id)).size,
        /* A quiz reveals the right answer only after this reader has voted; before that it
           would be a spoiler, and revealing it to the sender is not useful either. */
        correctOption: p.quiz && votedOption ? p.correct_option : null,
        myVote: votedOption,
        options: options.map((o) => {
          const voters = byOption.get(o.id) || [];
          return {
            id: o.id,
            text: o.text,
            position: o.position,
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
  /* Tags are per-viewer: the same message in two Saved Messages can carry different ones. */
  let tags = [];
  if (viewerId) {
    tags = db
      .prepare('SELECT tag, color FROM message_tags WHERE message_id = ? AND user_id = ? ORDER BY tag')
      .all(row.id, viewerId)
      .map((t) => ({ tag: t.tag, color: t.color || null }));
  }
  /* Both directions of the channel <-> discussion-group link, resolved per row so the client
     never has to ask. A channel post finds the group it feeds, the mirror copy standing for it
     there, and how many comments hang off that copy. A comment finds the post it belongs to. */
  let discussChatId = null;
  let discussionMessageId = null;
  let comments = 0;
  if (row.discussion_of) {
    const parent = db.prepare('SELECT chat_id FROM messages WHERE id = ?').get(row.discussion_of);
    if (parent) discussChatId = parent.chat_id;
  } else {
    const origin = db.prepare('SELECT linked_chat_id FROM chats WHERE id = ?').get(row.chat_id);
    if (origin && origin.linked_chat_id) {
      discussChatId = origin.linked_chat_id;
      const mirror = db
        .prepare('SELECT id FROM messages WHERE discussion_of = ? AND chat_id = ? AND deleted_at IS NULL')
        .get(row.id, discussChatId);
      if (mirror) {
        discussionMessageId = mirror.id;
        /* Comments are the replies under the mirror. Telegram's comment thread is flat, so one
           level of replies is the whole count rather than a recursive walk. */
        comments = db
          .prepare('SELECT COUNT(*) AS c FROM messages WHERE reply_to = ? AND deleted_at IS NULL')
          .get(mirror.id).c;
      }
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
    senderDeleted: !sender,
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
          /* Recognised on the sending device while the note was recorded. Null means "not
             transcribed yet", which the client fills in when its own browser can do it. */
          transcript: media.transcript || null,
          /* A poster exists, so the client can paint the bubble before the full frame loads.
             Absent (null) means "ask the original", which is also what a missing ffmpeg gives. */
          thumbUrl: media.thumb_path ? '/media/' + media.id + '?thumb=1' : null,
        }
      : null,
    reply,
    forwardedFrom,
    forwardedDeleted,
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
    /* v6.2 */
    topicId: row.topic_id || null,
    /* A channel post with a linked group carries where its comments live and how many there
       are; a comment in that group carries what it comments on. Both directions are needed:
       the channel bubble renders the button, the group bubble renders the quote. */
    discussionOf: row.discussion_of || null,
    discussChatId,
    discussionMessageId,
    comments,
    views: row.views || 0,
    expiresAt: row.expires_at || null,
    spoiler: !!(media && media.spoiler),
    tags,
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
    albumId: row.album_id || null,
    viewOnce: !!row.view_once,
    topicId: row.topic_id || null,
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

  /* Group restrictions apply to members, never to an admin: the point of restricting somebody
     is that the person who set the rule can still post the thing they restricted. */
  if (!canModerate(chat, mem)) {
    const blocked = restrictionFor(type, normaliseRestrictions(mem.restrictions));
    if (blocked) {
      throw httpError(403, 'Sending ' + blocked + ' is restricted for you in this group');
    }
    /* A link restriction also covers a plain text message that only contains links. */
    const r = normaliseRestrictions(mem.restrictions);
    if (r.links && type === 'text' && /https?:\/\//i.test(text)) {
      throw httpError(403, 'Sending links is restricted for you in this group');
    }
  }

  /* Slow mode: an interval between messages, enforced per member. Mods are exempt. The last
     post time is read from the messages table, so it survives a restart with no extra state. */
  if (chat.slow_mode && !canModerate(chat, mem)) {
    const last = db
      .prepare('SELECT created_at FROM messages WHERE chat_id = ? AND sender_id = ? ORDER BY seq DESC LIMIT 1')
      .get(chatId, user.id);
    if (last) {
      const wait = chat.slow_mode * 1000 - (now() - last.created_at);
      if (wait > 0) {
        throw httpError(429, 'Slow mode: wait ' + Math.ceil(wait / 1000) + ' s before the next message');
      }
    }
  }

  /* A topic must belong to this chat, otherwise a client could file a message into another
     forum's thread id. General (no topic) is always valid. */
  let topicId = null;
  if (opts.topicId && chat.topics_enabled) {
    const topic = db
      .prepare('SELECT id FROM topics WHERE id = ? AND chat_id = ?')
      .get(Number(opts.topicId), chatId);
    if (topic) topicId = topic.id;
  }

  /* A message may only reference media the sender can actually see. Without this check any
     known media id (for example one a recipient just viewed in a private chat) could be
     attached to a new message in another chat, which made /media hand the bytes to people
     who were never meant to see them. Stickers are shared by design; a message the sender can
     reach in one of their chats is the normal forwarding case; view-once bytes stay with their
     owner because reposting the id would hand them to a second audience. */
  if (opts.mediaId) {
    const media = db.prepare('SELECT * FROM media WHERE id = ?').get(opts.mediaId);
    if (!media) throw httpError(400, 'Unknown media');
    if (media.owner_id !== user.id && media.kind !== 'sticker') {
      if (media.view_once) throw httpError(403, 'View-once media cannot be forwarded');
      const visible = db
        .prepare(
          `SELECT 1 FROM messages m
             JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = ?
            WHERE m.media_id = ? AND m.deleted_at IS NULL LIMIT 1`
        )
        .get(user.id, media.id);
      if (!visible) throw httpError(403, 'That media is not yours');
    }
  }
  /* View-once is a property of the attachment, so it is stamped on the media row at send
     time. Marking it later would let the sender flip a delivered photo to one-time. */
  if (opts.mediaId && opts.viewOnce) {
    db.prepare('UPDATE media SET view_once = 1 WHERE id = ? AND owner_id = ?').run(opts.mediaId, user.id);
  }
  /* Spoiler media is likewise an attachment property: blurred until tapped, for everyone. */
  if (opts.mediaId && opts.spoiler) {
    db.prepare('UPDATE media SET spoiler = 1 WHERE id = ? AND owner_id = ?').run(opts.mediaId, user.id);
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
         (chat_id,sender_id,type,text,media_id,reply_to,client_id,silent,effect,entities,quote_text,
          album_id,view_once,topic_id,send_at,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(chatId, user.id, type, text || null, opts.mediaId || null, replyTo,
        opts.clientId || null, silent ? 1 : 0, effect,
        entities ? JSON.stringify(entities) : null, quoteText,
        albumId, opts.viewOnce ? 1 : 0, topicId, scheduledAt, now());
    return { scheduled: serializeScheduled(Number(info.lastInsertRowid)), seq: 0 };
  }

  /* Secret chats destroy messages after the chat's timer. The expiry is stored on the row so
     a sweep is a single indexed DELETE and a reconnect mid-wait still hides it on read. */
  const expiresAt = chat.ttl_seconds ? now() + chat.ttl_seconds * 1000 : null;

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
          entities,effect,silent,hidden_sender,quote_text,album_id,topic_id,expires_at,discussion_of)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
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
        albumId,
        topicId,
        expiresAt,
        opts.discussionOf || null
      );
    db.prepare(
      'UPDATE chat_members SET last_read_seq = MAX(last_read_seq, ?), last_delivered_seq = MAX(last_delivered_seq, ?) WHERE chat_id = ? AND user_id = ?'
    ).run(seq, seq, chatId, user.id);
    row = db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(info.lastInsertRowid));
    if (type === 'poll') {
      db.prepare(
        `INSERT INTO polls(message_id,chat_id,question,multiple,anonymous,quiz,correct_option,explanation,close_at)
         VALUES(?,?,?,?,?,?,?,?,?)`
      ).run(
        row.id, chatId, text,
        opts.pollMultiple ? 1 : 0,
        opts.pollAnonymous === false ? 0 : 1,
        opts.quiz ? 1 : 0,
        opts.quiz ? Math.max(0, Math.min(9, Number(opts.correctOption) || 0)) : null,
        opts.quiz && opts.explanation ? cleanText(opts.explanation, 300) : null,
        opts.closeAt ? Math.max(now() + 5000, Number(opts.closeAt)) : null
      );
      const ins = db.prepare('INSERT INTO poll_options(message_id,position,text) VALUES(?,?,?)');
      opts.pollOptions.slice(0, 10).forEach((label, i) => {
        const clean = cleanText(label, 100);
        if (clean) ins.run(row.id, i, clean);
      });
    }
  });

  const message = serializeMessage(row, user.id);
  emitMessage(chatId, 'message:new', row);

  /* A channel post is copied into its linked discussion group, where the comments live. The
     copy is a real message in that group (so it rings, counts and scrolls like one); it points
     back at the post, and every reply to it is a comment on the post. Not mirrored when the
     author is posting *into* the group from a comment box, which is the recursion guard: a
     comment carries `discussionOf`, a channel post never does. */
  if (chat.type === 'channel' && chat.linked_chat_id && !opts.discussionOf) {
    const groupStillThere = db
      .prepare('SELECT id, type FROM chats WHERE id = ?')
      .get(chat.linked_chat_id);
    if (groupStillThere && groupStillThere.type !== 'channel') {
      try {
        createMessage({
          chatId: groupStillThere.id,
          user,
          type: type === 'text' ? 'text' : 'text',
          text: (row.text || '').slice(0, MAX_TEXT),
          forwardedFrom: null,
          discussionOf: row.id,
          quoteText: null,
        });
      } catch (err) {
        /* The post itself already landed; a failed mirror must not fail the send. It is
           visible in the log because a silently missing discussion thread is baffling. */
        console.warn('[discussion] mirror failed for post', row.id, err.message);
      }
    }
  }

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
   everything else is identical for the whole room and goes out once. View-once media is also
   per-reader: a broadcast serialised without a viewer id reported it as still viewable to
   someone who had already opened it, so reacting to (or editing) a burned photo made it look
   fresh again. */
function emitMessage(chatId, event, row) {
  const media = row && row.media_id
    ? db.prepare('SELECT view_once FROM media WHERE id = ?').get(row.media_id)
    : null;
  if (!row || (row.type !== 'poll' && !(media && media.view_once))) {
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
      .prepare(
        `SELECT message_id FROM pins WHERE chat_id = ?
           AND message_id NOT IN (SELECT message_id FROM hidden_messages WHERE user_id = ?)
          ORDER BY pinned_at DESC LIMIT 10`
      )
      .all(chatId, m.id)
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

/* Presence is profile data, so it obeys the same "Last seen & online" rule as the profile.
   This used to be a blind broadcast to every shared chat, which leaked both the online flag
   and an exact last-seen timestamp to people the owner had hidden it from. The audience is
   the union of every chat the user belongs to, de-duplicated so a person who shares three
   chats does not receive the same event three times. */
function broadcastPresence(userId, online, lastSeen) {
  const owner = userById(userId);
  if (!owner) return;
  const audience = new Set();
  for (const chat of db.prepare('SELECT chat_id FROM chat_members WHERE user_id = ?').all(userId)) {
    for (const member of db.prepare('SELECT user_id FROM chat_members WHERE chat_id = ?').all(chat.chat_id)) {
      if (member.user_id !== userId) audience.add(member.user_id);
    }
  }
  for (const memberId of audience) {
    const allowed = canSee(owner, 'lastSeen', memberId);
    io.to('user:' + memberId).emit('presence', {
      userId,
      online: allowed ? !!online : false,
      lastSeen: allowed ? lastSeen : null,
    });
  }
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

/* The native shells serve the UI from a local origin, so their requests carry `app://nest`
   (Electron) or `https://localhost` (Capacitor). Those origins are part of the app, not a
   third-party site, and must keep working when ALLOWED_ORIGINS is used to lock the server
   down to one public hostname. */
function isNativeOrigin(origin) {
  return origin === 'app://nest' ||
    origin === 'https://localhost' ||
    origin === 'capacitor://localhost' ||
    origin === 'http://localhost';
}

function originAllowed(req) {
  const requestOriginValue = requestOrigin(req);
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const browserOrigin = String(req.headers.origin || '');
  if (!browserOrigin) return false;
  if (isNativeOrigin(browserOrigin)) return true;
  if (EXTRA_ORIGINS.includes('*') || EXTRA_ORIGINS.includes(browserOrigin)) return true;
  if (EXTRA_ORIGINS.includes(requestOriginValue) || EXTRA_ORIGINS.includes(host)) return true;
  /* With no explicit allow-list the browser UI is served from the same host, so the only
     origin that needs CORS is that host. Reflecting every Origin (the old behaviour when
     ALLOWED_ORIGINS was unset) let any website read authenticated responses and made the
     "credentials: true" header meaningless. Compare hosts rather than the derived origin so
     a tunnel that rewrites x-forwarded-proto still matches. */
  try {
    if (new URL(browserOrigin).host === host) return true;
  } catch (err) { /* opaque or malformed origin */ }
  return browserOrigin === requestOriginValue;
}

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && originAllowed(req)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Requested-With, tuna-skip-browser-warning');
    res.setHeader('Access-Control-Max-Age', '600');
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

/* What the client compares its own build against, and what the shell puts in `app.js?v=…`.
   Served `no-store` because the whole point is to notice a change.

   The build id covers the shell as well as the bundle. `index.html` carries the CSS, so a
   change that only touched styles used to leave `/api/version` reporting the old build: every
   open tab said "up to date" while the served page was different. Hashing the pair keeps "the
   build changed" and "the picture changed" the same statement, and because the renderer uses
   this same function there is only one value to be right about.

   Each file is hashed through `hashFor`, which caches by mtime and size, so the once-a-minute
   poll from every open tab costs two `stat` calls and no re-read of a half-megabyte bundle. */
function shellBuildHash() {
  try {
    /* Every file the shell loads before the first paint, not just app.js and index.html.
       The list comes from build-files.json so a new script cannot be forgotten here; the
       service worker is the one extra file the web shell has and the native bundles do not. */
    const parts = ASSET_FILES.concat(['sw.js'])
      .map((name) => hashFor(path.join(PUBLIC_DIR, name)));
    return crypto.createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 12);
  } catch (err) {
    /* First run before public/ exists, or a half-written deploy: report no build rather than a
       value that changes on every request. */
    return '';
  }
}

/* The native bundles contain the same UI but no service worker, so the browser's build id
 * would never match the APK or the Electron package. This is the hash those shells bake in
 * as `www/build.json`; `/api/update` uses it to decide whether the package on this server
 * really is the one that goes with the running code. */
function nativeBuildHash() {
  try {
    return computeAssetBuild(PUBLIC_DIR);
  } catch (err) {
    return '';
  }
}

function currentBuild() {
  let version = '0';
  try { version = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version || '0'; } catch (err) { /* ignore */ }
  const hash = shellBuildHash();
  const shell = nativeBuildHash();
  /* `thumbs` is the one runtime capability that fails silently by design: without ffmpeg the
     server still works, so the only symptom is "thumbnails are slow/big", which is impossible
     to diagnose from a phone without this. It reports the last probe, so calling this does not
     spawn a process. */
  return { build: hash || 'dev', shell: shell || 'dev', version, thumbs: ffmpegStatus() };
}

app.get('/api/version', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(currentBuild());
});

/* Which package on this server goes with the running code.
 *
 * A native shell bundles the UI, so updating it means installing another package, not
 * reloading a page. The release folder is the one place the built packages live; `BUILD`,
 * written by tools/pack-apps.sh, records the UI hash those packages were built from. Only
 * answer with a download when that hash is the server's own: mixing a new API with an old
 * shell is how an update leaves the app worse than before, and an old package must never be
 * offered as newer.
 *
 * The answer is deliberately a relative `/apps/...` path. The caller already knows which
 * server it is talking to; behind a tunnel `req.host` is not necessarily what the device
 * should use, and the APK/EXE download must go through the same origin the rest of the app
 * uses. */
function releaseStamp() {
  try {
    const text = fs.readFileSync(path.join(RELEASE_DIR, 'BUILD'), 'utf8');
    const out = {};
    for (const line of text.split(/\r?\n/)) {
      const at = line.indexOf('=');
      if (at > 0) out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
    }
    return out;
  } catch (err) {
    return null;
  }
}

function releaseChecksums() {
  try {
    const text = fs.readFileSync(path.join(RELEASE_DIR, 'SHA256SUMS.txt'), 'utf8');
    const out = {};
    for (const line of text.split(/\r?\n/)) {
      const match = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim());
      if (match) out[match[2].trim()] = match[1].toLowerCase();
    }
    return out;
  } catch (err) {
    return {};
  }
}

/* Binaries are gitignored: a deployment that only has the source tree (the usual case for a
   server that pulls from git) has the checksums but not the 100 MB packages. The build stamp
   carries an optional `base` URL pointing at a release host, so the same download can be
   offered from there. RELEASE_BASE_URL overrides the stamp for a private mirror. */
function releaseBase() {
  const env = String(process.env.RELEASE_BASE_URL || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(env)) return env;
  const stamp = releaseStamp();
  const base = stamp && String(stamp.base || '').trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(base) ? base : '';
}

/* Sizes are not needed to install, but a progress bar that starts at "0 B" looks broken.
   The packer writes them next to the hashes; an absent file simply means unknown. */
function releaseSizes() {
  try {
    const text = fs.readFileSync(path.join(RELEASE_DIR, 'SIZES.txt'), 'utf8');
    const out = {};
    for (const line of text.split(/\r?\n/)) {
      const at = line.indexOf('=');
      if (at > 0) {
        const size = Number(line.slice(at + 1).trim());
        if (Number.isFinite(size) && size > 0) out[line.slice(0, at).trim()] = size;
      }
    }
    return out;
  } catch (err) {
    return {};
  }
}

function releaseDownloadUrl(name) {
  const base = releaseBase();
  return base ? base + '/' + encodeURIComponent(name) : null;
}

app.get('/api/update', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const shell = nativeBuildHash();
  const stamp = releaseStamp();
  /* No release folder on this machine (the binaries are gitignored), or the packages were
   * built before the last UI change: do not guess. The client falls back to the release page,
   * where a human can see what is actually available. */
  if (!shell || !stamp || stamp.shell !== shell) {
    return res.json({
      available: false,
      reason: !stamp ? 'no-release' : 'out-of-date',
      shell: shell || null,
      version: stamp ? stamp.version || null : null,
    });
  }

  const platform = String(req.query.platform || '').toLowerCase();
  const arch = String(req.query.arch || 'x64').toLowerCase();
  const kind = String(req.query.kind || '').toLowerCase();
  const mobileVersion = stamp.mobile || stamp.version || currentBuild().version;
  const desktopVersion = stamp.desktop || stamp.version || mobileVersion;
  let name = '';
  let install = '';
  if (platform === 'android') {
    name = 'Nest-' + mobileVersion + '-android.apk';
    install = 'apk';
  } else if (platform === 'win32' || platform === 'windows') {
    if (!/^[a-z0-9_]+$/i.test(arch)) return res.json({ available: false, reason: 'bad-arch', shell });
    name = 'Nest-' + desktopVersion + '-win-' + arch + '-setup.exe';
    install = 'exe';
  } else if (platform === 'linux') {
    if (kind === 'tar' || kind === 'tarball') {
      name = 'Nest-' + desktopVersion + '-linux-' + arch + '.tar.gz';
      install = 'archive';
    } else {
      const imageArch = arch === 'x64' ? 'x86_64' : arch;
      name = 'Nest-' + desktopVersion + '-linux-' + imageArch + '.AppImage';
      install = 'appimage';
    }
  } else {
    return res.json({ available: false, reason: 'unsupported-platform', shell });
  }

  /* `path.basename` is the only thing needed here because every name was constructed above,
   * but it also makes the guarantee explicit: this route can never read outside release/. */
  const safeName = path.basename(name);
  const file = path.join(RELEASE_DIR, safeName);
  let size = 0;
  let local = false;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error('not a file');
    size = stat.size;
    local = true;
  } catch (err) {
    /* Not on this disk. A git-only deployment is normal; the external release host below is
       the second place the exact same bytes live. */
  }

  /* An artifact without a published hash cannot be verified by the client, so it is not an
     update offer. Advertising it used to make the native shells download and run an
     unchecked executable. */
  const sha256 = releaseChecksums()[safeName] || '';
  if (!sha256) {
    return res.json({ available: false, reason: 'missing-checksum', shell, name: safeName });
  }
  const url = local ? '/apps/' + encodeURIComponent(safeName) : releaseDownloadUrl(safeName);
  if (!url) {
    return res.json({ available: false, reason: 'missing-artifact', shell, name: safeName });
  }
  if (!local) size = releaseSizes()[safeName] || 0;

  res.json({
    available: true,
    shell,
    version: platform === 'android' ? mobileVersion : desktopVersion,
    platform,
    arch,
    name: safeName,
    url,
    sha256,
    size,
    install,
  });
});

/* Android App Links verification. `nest://` links always open the app; an https link only
   opens it when Android has fetched this file from the same domain and found the signing
   certificate's fingerprint. The fingerprints live in the environment because they are a
   property of the key the APK was signed with, not of the code.

     NEST_ANDROID_SHA256=AB:CD:...,AB:CD:...   (comma separated, debug + release key)
     NEST_ANDROID_PACKAGE=ru.newvisual.nest   (defaults to the shipped applicationId)

   With no fingerprints configured the file is an empty statement list, which tells Android
   "no link is verified" — an honest answer that leaves the intent filter's fallback in place
   instead of claiming a verification that was never set up. */
app.get('/.well-known/assetlinks.json', (_req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'public, max-age=300');
  const pkg = process.env.NEST_ANDROID_PACKAGE || 'ru.newvisual.nest';
  const prints = String(process.env.NEST_ANDROID_SHA256 || '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(s));
  if (!prints.length) return res.json([]);
  res.json([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: pkg,
      sha256_cert_fingerprints: prints,
    },
  }]);
});

/* Apple's equivalent, for a future iOS build and for the "open in app" banner Safari shows
   on a shared link. iOS cannot register `nest://`, so the https path is the only one that
   works there; the file lists the two prefixes the app knows how to route. */
app.get('/.well-known/apple-app-site-association', (_req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'public, max-age=300');
  const team = process.env.NEST_APPLE_TEAM || '';
  const bundle = process.env.NEST_APPLE_BUNDLE || 'ru.newvisual.nest.ios';
  /* With no team id there is no app to point at, and an empty appID would associate the
     domain with nothing. Same honest-empty answer as assetlinks.json. */
  if (!team) return res.json({ applinks: { details: [] } });
  res.json({
    applinks: {
      details: [{
        appID: team + '.' + bundle,
        paths: ['/folder/*', '/t/*', '/join/*', 'NOT /api/*', 'NOT /media/*'],
      }],
    },
  });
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
  let allowed =
    media.owner_id === user.id ||
    media.kind === 'sticker' ||
    /* A pinned track is public profile content: it is advertised on every profile and in the
       directory, so refusing its bytes made the "pinned music" row silently unplayable. */
    !!db.prepare('SELECT 1 FROM users WHERE pinned_track_media_id = ? LIMIT 1').get(media.id) ||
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
  if (!allowed) {
    /* A story is addressed to an audience, not to a chat. A live story uses the same rule as
       the rail. An expired story survives only while a highlight references it, and then the
       highlight plus the item's own audience is the permission. Without this every story
       image and video answered 403 for everyone but its author. */
    for (const story of db.prepare('SELECT * FROM stories WHERE media_id = ?').all(media.id)) {
      if (!canSee(userById(story.user_id), 'stories', user.id)) continue;
      if (storyVisibleTo(story, user.id)) { allowed = true; break; }
      if (story.expires_at > now()) continue;
      const archived = db
        .prepare('SELECT 1 FROM story_highlight_items WHERE story_id = ? LIMIT 1')
        .get(story.id);
      if (!archived) continue;
      if (storyAudienceAllows(story, user.id)) { allowed = true; break; }
    }
  }
  if (!allowed) {
    /* Profile photos are a gallery with its own privacy key, separate from the avatar rule
       above: the avatar is visible to people you share a chat with, the older gallery photos
       are not. Without this only the current avatar loaded and every other photo was 403. */
    const photo = db.prepare('SELECT user_id FROM user_photos WHERE media_id = ? LIMIT 1').get(media.id);
    if (photo) allowed = canSee(userById(photo.user_id), 'photos', user.id);
  }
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
  /* A thumbnail request is answered in place of the original, with a much longer cache: a
     chat list asks for the same little JPEG on every render. When the thumbnail cannot be
     made (no ffmpeg, an odd container) the original is the answer, so the client never has
     to know which case it hit. */
  if (req.query.thumb && thumbable(media)) {
    /* `thumb_path` is the fast path; `makeThumbnail` fills it the first time and is itself a
       no-op once the file exists. A moved data folder invalidates the recorded path, hence the
       existsSync check before trusting the column. */
    const recorded = media.thumb_path && fs.existsSync(media.thumb_path) ? media.thumb_path : null;
    const thumb = recorded || makeThumbnail(media);
    if (thumb) {
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
      return res.sendFile(thumb, (err) => {
        if (err && !res.headersSent) res.status(500).end();
      });
    }
  }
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
      let kind = String(req.query.kind || 'file');
      if (!['image', 'video', 'video_note', 'voice', 'audio', 'file', 'sticker'].includes(kind)) kind = 'file';
      /* An empty body reaches express.raw as `{}` rather than a zero-length Buffer. An empty
         document is a perfectly valid file to send, while an empty photo or voice note is a
         truncated recording; treat the two cases differently below. */
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!buf.length && kind !== 'file') return res.status(400).json({ error: 'Empty upload' });
      let mime = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].trim().toLowerCase();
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
      /* The recorder can transcribe the note on-device while it is being spoken. It is sent
         with the upload so every member sees the text; an empty or oversized value is dropped
         rather than stored. */
      const transcript = cleanText(req.query.transcript, 4000) || null;

      if (!mime || mime === 'application/octet-stream') {
        /* Arbitrary documents (archives, executables, unknown extensions) legitimately arrive
           as application/octet-stream. Only playable media needs a real container type. */
        if (kind !== 'file') return res.status(415).json({ error: 'Missing content type' });
        mime = 'application/octet-stream';
      }
      /* A recorder that produced no data still sends a valid Content-Type; a truncated
         upload must not be stored as a playable-looking file that fails in the player.
         Plain files have no header to sniff, so even a one-byte text file is valid. */
      if (buf.length < 32 && kind !== 'file') return res.status(400).json({ error: 'Upload too small' });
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
        'INSERT INTO media(id,owner_id,kind,mime,size,name,duration,width,height,waveform,transcript,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)'
      ).run(id, req.user.id, kind, mime, buf.length, name, duration || null, width || null, height || null, waveformJson, transcript, now());
      const stored = db.prepare('SELECT * FROM media WHERE id = ?').get(id);
      scheduleThumbnail(stored);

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
          transcript,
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
    const displayName = cleanText(req.body.displayName, 64) || username;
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
    const token = createSession(user.id, remember, req);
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
    /* Two-step verification: the account password passed, now the cloud password must too.
       The response is a 401 with `twofa: true` so the client can show the second field
       without treating it as a wrong password and clearing the form. */
    if (user.twofa_hash) {
      if (!verifyPassword(String(req.body.twofaPassword || ''), user.twofa_hash)) {
        return res.status(401).json({
          error: req.body.twofaPassword ? 'Wrong cloud password' : 'This account has a cloud password',
          twofa: true,
        });
      }
    }
    db.prepare('DELETE FROM sessions WHERE last_seen < ?').run(now() - SESSION_TTL);
    const remember = req.body.remember !== false;
    const token = createSession(user.id, remember, req);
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

/* A native Android shell keeps this request open while it is closed. The service shows the
   full-screen call notification and a heartbeat keeps the tunnel from treating the stream as
   idle. The token is read from the query because Java's HttpURLConnection cannot attach an
   Authorization header to every redirect a tunnel may make as reliably as a URL. */
app.get('/api/native/watch', (req, res) => {
  const header = req.headers.authorization || '';
  const token = String(
    (req.query && req.query.token) ||
    (header.startsWith('Bearer ') ? header.slice(7) : '')
  );
  const user = userByToken(token);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  res.write(': nest native watch\n\n');

  let set = nativeWatchers.get(user.id);
  if (!set) {
    set = new Set();
    nativeWatchers.set(user.id, set);
  }
  set.add(res);

  const heartbeat = setInterval(() => {
    try { res.write(': ping ' + Date.now() + '\n\n'); } catch (err) { /* close handler cleans up */ }
  }, 20000);

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    set.delete(res);
    if (!set.size) nativeWatchers.delete(user.id);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);

  /* A watcher that connects while a call is already ringing must ring immediately, exactly
     like the socket replay above. This is the cold-start path: the service was restarted by
     Android after the caller had already dialled. */
  try {
    const ringing = db.prepare(
      `SELECT c.id FROM calls c
         JOIN call_participants cp ON cp.call_id = c.id
        WHERE cp.user_id = ? AND cp.state = 'invited' AND c.status = 'ringing'`
    ).all(user.id);
    for (const row of ringing) {
      const call = callPayload(row.id);
      const chat = call ? db.prepare('SELECT * FROM chats WHERE id = ?').get(call.chatId) : null;
      if (call) res.write('event: call\ndata: ' + JSON.stringify(nativeCallEvent(call, user.id, chat)) + '\n\n');
    }
  } catch (err) {
    console.warn('[native watch] replay', err.message);
  }
});

app.post('/api/push/test', requireAuth, (req, res) => {
  if (!webpush) return res.status(503).json({ error: 'Push is not configured' });
  sendPushToUser(req.user.id, {
    title: 'Nest',
    body: userLanguage(req.user.id) === 'ru'
      ? 'Push-уведомления работают на этом устройстве.'
      : 'Push notifications are working on this device.',
    tag: 'nest-test',
    icon: '/icon-192.png',
    chatId: 0,
    lang: userLanguage(req.user.id),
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
  const displayName = cleanText(req.body.displayName, 64);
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
  /* Emoji status: `status` is the emoji (or null to clear), `statusUntil` a duration in ms
     or null for "forever". An unknown emoji is refused instead of stored, because the client
     renders whatever string it is given. */
  if (req.body.statusEmoji !== undefined || req.body.statusDuration !== undefined) {
    const emoji = req.body.statusEmoji ? String(req.body.statusEmoji) : null;
    if (emoji && !STATUS_EMOJI.has(emoji)) {
      return res.status(400).json({ error: 'That emoji cannot be used as a status' });
    }
    let until = null;
    if (emoji && req.body.statusDuration !== undefined && req.body.statusDuration !== null) {
      const hours = Number(req.body.statusDuration);
      /* A duration in hours keeps the API readable; 0 or negative means forever, which is
         also what omitting it means. */
      if (!Number.isFinite(hours)) return res.status(400).json({ error: 'Bad status duration' });
      if (hours > 0) until = now() + Math.min(hours, 24 * 365) * 3600e3;
    }
    db.prepare('UPDATE users SET status_emoji = ?, status_emoji_until = ? WHERE id = ?')
      .run(emoji, until, req.user.id);
  }
  if (req.body.profileColor !== undefined) {
    const color = req.body.profileColor ? String(req.body.profileColor) : null;
    if (color && !PROFILE_COLORS.has(color)) return res.status(400).json({ error: 'Unknown profile colour' });
    db.prepare('UPDATE users SET profile_color = ? WHERE id = ?').run(color, req.user.id);
  }
  if (req.body.profilePattern !== undefined) {
    const pattern = req.body.profilePattern ? String(req.body.profilePattern) : 'none';
    if (!PROFILE_PATTERNS.has(pattern)) return res.status(400).json({ error: 'Unknown profile pattern' });
    db.prepare('UPDATE users SET profile_pattern = ? WHERE id = ?').run(pattern, req.user.id);
  }
  /* Stealth mode: watch stories without appearing in their viewer lists. A plain boolean, so
     anything that is not clearly false turns it on rather than off — a mistyped request must
     not silently start revealing who watched. */
  if (req.body.storyStealth !== undefined) {
    db.prepare('UPDATE users SET story_stealth = ? WHERE id = ?')
      .run(req.body.storyStealth ? 1 : 0, req.user.id);
  }
  /* Birthday is MM-DD or YYYY-MM-DD; null clears it. Refusing malformed dates here means the
     client never has to defend against "31 February" arriving from another device. */
  if (req.body.birthday !== undefined) {
    const raw = req.body.birthday ? String(req.body.birthday).trim() : '';
    if (raw && !validBirthday(raw)) return res.status(400).json({ error: 'Birthday must be MM-DD or YYYY-MM-DD' });
    db.prepare('UPDATE users SET birthday = ? WHERE id = ?').run(raw || null, req.user.id);
  }
  /* Family badge. A known id or null; an unknown one is refused rather than stored, since the
     client renders a glyph for it. */
  if (req.body.badge !== undefined) {
    const badge = req.body.badge ? String(req.body.badge) : null;
    if (badge && !BADGE_IDS.has(badge)) return res.status(400).json({ error: 'Unknown badge' });
    db.prepare('UPDATE users SET badge = ? WHERE id = ?').run(badge, req.user.id);
  }
  /* Privacy matrix. The whole object is normalised server-side so a client cannot store a
     rule the evaluator does not understand. Normalising alone would silently coerce a typo
     back to the default, so a value outside the allow-list is rejected outright: the person
     who typed it has to learn that their rule was not saved. */
  if (req.body.privacy !== undefined) {
    const incoming = req.body.privacy;
    if (!incoming || typeof incoming !== 'object') return res.status(400).json({ error: 'Privacy must be an object' });
    for (const key of PRIVACY_KEYS) {
      if (incoming[key] !== undefined && !PRIVACY_VALUES.has(incoming[key])) {
        return res.status(400).json({ error: 'Unknown value for ' + key });
      }
    }
    const privacy = normalisePrivacy(incoming);
    db.prepare('UPDATE users SET privacy = ? WHERE id = ?').run(JSON.stringify(privacy), req.user.id);
  }
  /* Interface language. Only the two shipped locales are accepted; an unknown value must
     not silently switch the server-rendered push text to something nobody translated. */
  if (req.body.language !== undefined) {
    const language = String(req.body.language || '').toLowerCase();
    if (language !== 'en' && language !== 'ru') return res.status(400).json({ error: 'Unknown language' });
    db.prepare('UPDATE users SET language = ? WHERE id = ?').run(language, req.user.id);
  }
  const updated = publicUser(userById(req.user.id));
  broadcastUserUpdate(req.user.id);
  res.json({ user: updated });
});

/* The privacy matrix as this account sees it. Kept separate from PATCH so the settings screen
   can load it lazily without a full profile refetch. */
app.get('/api/me/privacy', requireAuth, (req, res) => {
  res.json({ privacy: privacyFor(req.user), keys: PRIVACY_KEYS });
});

/* Two-step verification: a cloud password checked after the account password. Kept distinct
   from the login password so "I forgot my 2FA" does not mean "I lost the account". */
app.post('/api/me/2fa', requireAuth, (req, res) => {
  const current = String(req.body.currentPassword || '');
  const next = req.body.password === null ? null : String(req.body.password || '');
  /* Setting the first 2FA password needs the account password; changing or removing it needs
     the old 2FA password (or the account password when there is none yet). */
  if (!req.user.twofa_hash) {
    if (!verifyPassword(current, req.user.password_hash)) {
      return res.status(403).json({ error: 'Account password is wrong' });
    }
  } else if (!req.body.twofaPassword || !verifyPassword(String(req.body.twofaPassword), req.user.twofa_hash)) {
    return res.status(403).json({ error: 'Current cloud password is wrong' });
  }
  if (next !== null && (next.length < 4 || next.length > 200)) {
    return res.status(400).json({ error: 'Cloud password must be 4–200 characters' });
  }
  db.prepare('UPDATE users SET twofa_hash = ? WHERE id = ?')
    .run(next === null ? null : hashPassword(next), req.user.id);
  res.json({ ok: true, user: publicUser(userById(req.user.id)) });
});

/* Passcode lock: a local unlock code checked when the app opens. It is verified server-side so
   another device cannot bypass it, but it is intentionally weaker than 2FA and separate from
   it — losing it should not lock you out of the account. */
app.post('/api/me/passcode', requireAuth, (req, res) => {
  const current = req.body.currentPassword === undefined ? null : String(req.body.currentPassword);
  const next = req.body.passcode === null ? null : String(req.body.passcode || '');
  /* Changing or removing a passcode needs proof of ownership. The passcode itself is the
     natural proof, but a forgotten passcode must not brick the account: the account password
     unlocks it too, and it is the stronger secret of the two. */
  if (req.user.passcode_hash) {
    const byPasscode = !!current && verifyPassword(current, req.user.passcode_hash);
    const byAccount = !!req.body.accountPassword &&
      verifyPassword(String(req.body.accountPassword), req.user.password_hash);
    if (!byPasscode && !byAccount) {
      return res.status(403).json({ error: 'Current passcode is wrong' });
    }
  } else if (!verifyPassword(String(req.body.accountPassword || ''), req.user.password_hash)) {
    return res.status(403).json({ error: 'Account password is wrong' });
  }
  if (next !== null && !/^\d{4,8}$/.test(next)) {
    return res.status(400).json({ error: 'Passcode must be 4–8 digits' });
  }
  db.prepare('UPDATE users SET passcode_hash = ? WHERE id = ?')
    .run(next === null ? null : hashPassword(next), req.user.id);
  res.json({ ok: true, user: publicUser(userById(req.user.id)) });
});

/* Verify a passcode for the unlock screen. The session already exists, so this only answers
   "is this the right code"; a wrong answer is rate-limited by the same auth limiter. */
app.post('/api/me/passcode/verify', requireAuth, (req, res) => {
  if (!req.user.passcode_hash) return res.json({ ok: true, passcode: false });
  /* A four-digit local lock is only 10,000 guesses. A stolen session could otherwise grind
     through it in a couple of minutes; the same limiter used for logins is enough here. */
  if (limited('passcode|' + req.user.id, 10, 10 * 60 * 1000)) {
    return res.status(429).json({ ok: false, error: 'Too many attempts, wait 10 minutes' });
  }
  const ok = verifyPassword(String(req.body.passcode || ''), req.user.passcode_hash);
  res.status(ok ? 200 : 403).json({ ok, passcode: true });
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
      tx(() => {
        db.prepare('UPDATE users SET avatar_media_id = ? WHERE id = ?').run(id, req.user.id);
        /* A new avatar is a new profile photo. Telegram lists it in the gallery, and keeping the
           two in sync here is what stops a profile from showing a picture the gallery denies.
           Re-uploading the *same* media (the editor re-submits on retry) must move it to the
           front rather than add a second copy of one picture. */
        const existing = db.prepare('SELECT id FROM user_photos WHERE user_id = ? AND media_id = ?')
          .get(req.user.id, id);
        if (existing) {
          db.prepare('UPDATE user_photos SET position = position + 1 WHERE user_id = ?').run(req.user.id);
          db.prepare('UPDATE user_photos SET position = 0 WHERE id = ?').run(existing.id);
          return;
        }
        const count = db.prepare('SELECT COUNT(*) AS c FROM user_photos WHERE user_id = ?').get(req.user.id).c;
        if (count >= 12) {
          /* Drop the oldest rather than refuse: an avatar change must never fail because the
             gallery is full. */
          db.prepare(
            'DELETE FROM user_photos WHERE user_id = ? AND id = (SELECT id FROM user_photos WHERE user_id = ? ORDER BY position DESC, id DESC LIMIT 1)'
          ).run(req.user.id, req.user.id);
        }
        db.prepare('UPDATE user_photos SET position = position + 1 WHERE user_id = ?').run(req.user.id);
        db.prepare('INSERT INTO user_photos(user_id,media_id,position,created_at) VALUES(?,?,0,?)')
          .run(req.user.id, id, now());
      });
      const updated = publicUser(userById(req.user.id));
      broadcastUserUpdate(req.user.id);
      res.json({ user: updated, photos: userPhotos(req.user.id) });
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

/* Active sessions. The token itself is never returned — only a hash-prefix id that can be
   used to terminate one session. `current` marks the row this request came in on, so the
   list can say "this device" and refuse to let you sign yourself out by accident. */
app.get('/api/sessions', requireAuth, (req, res) => {
  const mine = tokenHash(req.token);
  const rows = db
    .prepare('SELECT * FROM sessions WHERE user_id = ? ORDER BY last_seen DESC LIMIT 50')
    .all(req.user.id);
  res.json({
    sessions: rows.map((row) => ({
      id: row.token_hash.slice(0, 16),
      device: describeDevice(row.user_agent),
      userAgent: row.user_agent || '',
      ip: row.ip || '',
      createdAt: row.created_at,
      lastSeen: row.last_seen,
      remember: !!row.remember,
      current: row.token_hash === mine,
    })),
  });
});

/* Terminate one session by its public 16-hex id. The prefix is matched inside the LIMITed set
   of this user's own rows, so one account cannot sign out another's devices. */
app.delete('/api/sessions/:id', requireAuth, (req, res) => {
  const prefix = String(req.params.id || '');
  if (!/^[0-9a-f]{16}$/.test(prefix)) return res.status(400).json({ error: 'Bad session id' });
  const rows = db.prepare('SELECT token_hash FROM sessions WHERE user_id = ?').all(req.user.id);
  const target = rows.find((r) => r.token_hash.startsWith(prefix));
  if (!target) return res.status(404).json({ error: 'Session not found' });
  if (target.token_hash === tokenHash(req.token)) {
    return res.status(400).json({ error: 'That is this device. Use Log out instead.' });
  }
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(target.token_hash);
  res.json({ ok: true });
});

/* Sign out everything except this device. */
app.post('/api/sessions/terminate-others', requireAuth, (req, res) => {
  const info = db
    .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?')
    .run(req.user.id, tokenHash(req.token));
  res.json({ ok: true, terminated: Number(info.changes) || 0 });
});

/* Global search across every chat this user belongs to. Two modes: `q` searches text, and
   `from`/`to` bound a date range so the calendar can jump to a day. Results are grouped by
   chat the way Telegram shows them, and each hit carries the ids needed to jump to it. */
app.get('/api/search', requireAuth, (req, res) => {
  const q = cleanText(req.query.q, 80);
  const from = Number(req.query.from) || 0;
  const to = Number(req.query.to) || 0;
  const limit = Math.min(Math.max(Number(req.query.limit) || 60, 1), 200);
  if (!q && !from && !to) return res.json({ results: [], chats: [] });

  const clauses = [
    'm.deleted_at IS NULL',
    'cm.user_id = ?',
    'm.id NOT IN (SELECT message_id FROM hidden_messages WHERE user_id = ?)',
  ];
  const params = [req.user.id, req.user.id];
  if (q) {
    /* LIKE with the wildcards escaped: a user searching for "100%" must not match everything. */
    clauses.push("m.text LIKE ? ESCAPE '\\'");
    params.push('%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%');
  }
  if (from) { clauses.push('m.created_at >= ?'); params.push(from); }
  if (to) { clauses.push('m.created_at <= ?'); params.push(to); }

  const rows = db
    .prepare(
      `SELECT m.* FROM messages m
         JOIN chat_members cm ON cm.chat_id = m.chat_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY m.created_at DESC LIMIT ?`
    )
    .all(...params, limit);

  /* One extra query per distinct chat rather than a join: the chat payload is what the client
     needs to render a group header, and it is already cached server-side in spirit. */
  const chatIds = Array.from(new Set(rows.map((r) => r.chat_id)));
  const chats = chatIds
    .map((id) => chatPayload(id, req.user.id))
    .filter(Boolean)
    .map((c) => ({ id: c.id, type: c.type, title: c.title, avatarUrl: c.avatarUrl, color: c.color }));

  res.json({
    results: rows.map((row) => {
      const msg = serializeMessage(row, req.user.id);
      return { chatId: row.chat_id, message: msg };
    }),
    chats,
  });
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
  broadcastUserUpdate(req.user.id);
  res.json({ user: updated });
});

app.get('/api/users', requireAuth, (req, res) => {
  const q = cleanText(req.query.q, 24).toLowerCase().replace(/^@/, '');
  if (q.length < 2) return res.json({ users: [] });
  /* A literal % or _ belongs in a name, so they are escaped. Without this typing "%" listed
     every account on the server instead of searching for the character. */
  const pattern = '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
  const rows = db
    .prepare(
      "SELECT * FROM users WHERE username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\' ORDER BY username LIMIT 10"
    )
    .all(pattern, pattern);
  res.json({ users: rows.map((row) => publicUserFor(row, req.user.id)) });
});

/* ------------------------------------------------------------------ */
/* profile photo gallery                                               */
/* ------------------------------------------------------------------ */
/* Telegram keeps several profile photos and shows the newest as the avatar. The gallery is
   an ordered list; uploading prepends, and deleting the one that is currently the avatar
   promotes the next. */
function userPhotos(userId) {
  const rows = db
    .prepare('SELECT * FROM user_photos WHERE user_id = ? ORDER BY position ASC, id ASC')
    .all(userId)
    .map((p) => ({ id: p.id, mediaId: p.media_id, url: '/media/' + p.media_id, createdAt: p.created_at }));
  /* The current avatar is a profile photo even when it never went through the gallery: an
     avatar set before this table existed, or set through the avatar route. Without this the
     gallery looked empty on a profile that clearly had a picture — the exact report. */
  const me = db.prepare('SELECT avatar_media_id FROM users WHERE id = ?').get(userId);
  if (me && me.avatar_media_id && !rows.some((p) => p.mediaId === me.avatar_media_id)) {
    rows.unshift({ id: 0, mediaId: me.avatar_media_id, url: '/media/' + me.avatar_media_id, createdAt: null, isAvatar: true });
  }
  return rows;
}

app.get('/api/users/:id/photos', requireAuth, (req, res) => {
  const target = userById(Number(req.params.id));
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (!canSee(target, 'photos', req.user.id)) return res.json({ photos: [], hidden: true });
  res.json({ photos: userPhotos(target.id) });
});

/* Add a photo. The media is uploaded first, then referenced here; it must be an image this
   user owns, so the gallery cannot point at someone else's file. */
app.post('/api/me/photos', requireAuth, (req, res) => {
  const mediaId = cleanText(req.body && req.body.mediaId, 64);
  const media = mediaId ? db.prepare('SELECT * FROM media WHERE id = ?').get(mediaId) : null;
  if (!media || media.owner_id !== req.user.id || media.kind !== 'image') {
    return res.status(400).json({ error: 'Photo must be an image you uploaded' });
  }
  /* Re-linking a picture that is already in the gallery moves it to the front instead of
     inserting a second row: the same image listed twice is a duplicate the user cannot tell
     apart, and it would also eat one of the twelve slots. */
  const existing = db.prepare('SELECT id FROM user_photos WHERE user_id = ? AND media_id = ?')
    .get(req.user.id, mediaId);
  const count = db.prepare('SELECT COUNT(*) AS c FROM user_photos WHERE user_id = ?').get(req.user.id).c;
  if (!existing && count >= 12) return res.status(400).json({ error: 'A profile keeps up to 12 photos' });
  /* Newest first: shift everyone down, put this at 0. */
  tx(() => {
    db.prepare('UPDATE user_photos SET position = position + 1 WHERE user_id = ?').run(req.user.id);
    if (existing) db.prepare('UPDATE user_photos SET position = 0 WHERE id = ?').run(existing.id);
    else {
      db.prepare('INSERT INTO user_photos(user_id,media_id,position,created_at) VALUES(?,?,0,?)')
        .run(req.user.id, mediaId, now());
    }
    /* The newest photo becomes the avatar automatically, like Telegram. */
    db.prepare('UPDATE users SET avatar_media_id = ? WHERE id = ?').run(mediaId, req.user.id);
  });
  const updated = publicUser(userById(req.user.id));
  broadcastUserUpdate(req.user.id);
  res.json({ user: updated, photos: userPhotos(req.user.id) });
});

app.delete('/api/me/photos/:id', requireAuth, (req, res) => {
  const pid = Number(req.params.id);
  /* `id: 0` is the synthesised entry for an avatar that never went through the gallery. Deleting
     it means "remove the picture", which is a legitimate action and must not 404. */
  if (pid === 0) {
    db.prepare('UPDATE users SET avatar_media_id = NULL WHERE id = ?').run(req.user.id);
    const updated = publicUser(userById(req.user.id));
    broadcastUserUpdate(req.user.id);
    return res.json({ user: updated, photos: userPhotos(req.user.id) });
  }
  const row = db.prepare('SELECT * FROM user_photos WHERE id = ? AND user_id = ?').get(pid, req.user.id);
  if (!row) return res.status(404).json({ error: 'Photo not found' });
  db.prepare('DELETE FROM user_photos WHERE id = ?').run(pid);
  /* If that photo was the avatar, fall back to the newest remaining one. */
  const me = userById(req.user.id);
  if (me.avatar_media_id === row.media_id) {
    const next = db.prepare('SELECT media_id FROM user_photos WHERE user_id = ? ORDER BY position ASC LIMIT 1').get(req.user.id);
    db.prepare('UPDATE users SET avatar_media_id = ? WHERE id = ?').run(next ? next.media_id : null, req.user.id);
  }
  const updated = publicUser(userById(req.user.id));
  broadcastUserUpdate(req.user.id);
  res.json({ user: updated, photos: userPhotos(req.user.id) });
});

/* ------------------------------------------------------------------ */
/* storage usage and cache                                             */
/* ------------------------------------------------------------------ */
/* The breakdown Telegram shows in Data & Storage. Counted straight from the media table
   filtered to this user's chats, so it reflects what the server actually holds for them. */
app.get('/api/storage', requireAuth, (req, res) => {
  const rows = db
    .prepare(
      `SELECT m.kind, COUNT(*) AS count, COALESCE(SUM(m.size),0) AS bytes
         FROM media m
        WHERE m.owner_id = ?
           OR m.id IN (
             SELECT msg.media_id FROM messages msg
               JOIN chat_members cm ON cm.chat_id = msg.chat_id AND cm.user_id = ?
              WHERE msg.media_id IS NOT NULL
           )
        GROUP BY m.kind`
    )
    .all(req.user.id, req.user.id);
  const byKind = {};
  let total = 0;
  for (const row of rows) {
    byKind[row.kind] = { count: row.count, bytes: row.bytes };
    total += row.bytes;
  }
  const dbSize = (() => {
    try { return fs.statSync(path.join(DATA_DIR, 'nest.db')).size; } catch (err) { return 0; }
  })();
  res.json({ total, byKind, dbBytes: dbSize, mediaDir: MEDIA_DIR });
});

/* Clear cached media. A phone-hosted server has one disk, so this deletes media rows the
   caller owns that are not referenced by anything permanent, plus consumed view-once files.
   "Permanent" has to include every place a file can live, not just message attachments:
   a profile photo, an avatar, a story or a sticker pack cover that vanishes makes the app
   look broken, and those are tiny compared with a chat video. */
app.post('/api/storage/clear-cache', requireAuth, (req, res) => {
  const keep = new Set();
  const remember = (sql) => {
    for (const row of db.prepare(sql).all()) if (row.media_id) keep.add(row.media_id);
  };
  remember('SELECT media_id FROM messages WHERE media_id IS NOT NULL AND deleted_at IS NULL');
  remember('SELECT media_id FROM scheduled_messages WHERE media_id IS NOT NULL');
  remember('SELECT avatar_media_id AS media_id FROM users WHERE avatar_media_id IS NOT NULL');
  remember('SELECT avatar_media_id AS media_id FROM chats WHERE avatar_media_id IS NOT NULL');
  remember('SELECT media_id FROM stickers WHERE media_id IS NOT NULL');
  /* Old packs stored the cover as a `/media/<id>` URL, not a bare id. Adding the URL to the
     keep set protected nothing, so "clear cache" could delete a pack's cover. */
  for (const row of db.prepare('SELECT cover_url FROM sticker_packs WHERE cover_url IS NOT NULL').all()) {
    const id = String(row.cover_url).replace(/^\/media\//, '');
    if (id) keep.add(id);
  }
  remember('SELECT media_id FROM user_photos');
  remember('SELECT media_id FROM custom_emoji');
  remember('SELECT media_id FROM stories');
  remember('SELECT cover_media_id AS media_id FROM story_highlights WHERE cover_media_id IS NOT NULL');
  remember('SELECT pinned_track_media_id AS media_id FROM users WHERE pinned_track_media_id IS NOT NULL');
  const mine = db
    .prepare('SELECT * FROM media WHERE owner_id = ?')
    .all(req.user.id)
    .filter((m) => !keep.has(m.id));
  let freed = 0;
  for (const m of mine) {
    freed += m.size || 0;
    try {
      const file = mediaPath(m);
      if (file) fs.unlinkSync(file);
    } catch (err) { /* already gone */ }
    /* The thumbnail is a cache of a file that is being deleted. */
    try { fs.unlinkSync(thumbPath(m)); } catch (err) { /* no thumbnail */ }
    db.prepare('DELETE FROM media WHERE id = ?').run(m.id);
  }
  res.json({ ok: true, freed, removed: mine.length });
});

/* ------------------------------------------------------------------ */
/* shareable folder links                                              */
/* ------------------------------------------------------------------ */
app.post('/api/folders/:id/share', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const folder = db.prepare('SELECT * FROM chat_folders WHERE id = ? AND user_id = ?').get(id, req.user.id);
  if (!folder) return res.status(404).json({ error: 'Folder not found' });
  /* One stable code per folder: re-sharing an already shared folder returns the same link
     rather than littering the table. */
  let link = db.prepare('SELECT * FROM folder_links WHERE folder_id = ?').get(id);
  if (!link) {
    const code = crypto.randomBytes(6).toString('base64url');
    db.prepare('INSERT INTO folder_links(code,folder_id,user_id,created_at) VALUES(?,?,?,?)')
      .run(code, id, req.user.id, now());
    link = { code };
  }
  res.json({ code: link.code, url: '/folder/' + link.code });
});

/* Public folder preview. Anyone signed in can look; joining adds the folder and its chats. */
app.get('/api/folders/shared/:code', requireAuth, (req, res) => {
  const link = db.prepare('SELECT * FROM folder_links WHERE code = ?').get(String(req.params.code));
  if (!link) return res.status(404).json({ error: 'Folder link not found' });
  const folder = db.prepare('SELECT * FROM chat_folders WHERE id = ?').get(link.folder_id);
  if (!folder) return res.status(404).json({ error: 'Folder no longer exists' });
  const owner = userById(link.user_id);
  res.json({
    folder: folderRow(folder),
    owner: owner ? { id: owner.id, displayName: owner.display_name } : null,
  });
});

/* Copy a shared folder (and no chats — a folder is a filter, so "adding" it means recreating
   the rule set with the same title and icon). */
app.post('/api/folders/shared/:code/copy', requireAuth, (req, res) => {
  const link = db.prepare('SELECT * FROM folder_links WHERE code = ?').get(String(req.params.code));
  if (!link) return res.status(404).json({ error: 'Folder link not found' });
  const source = db.prepare('SELECT * FROM chat_folders WHERE id = ?').get(link.folder_id);
  if (!source) return res.status(404).json({ error: 'Folder no longer exists' });
  const count = db.prepare('SELECT COUNT(*) AS c FROM chat_folders WHERE user_id = ?').get(req.user.id).c;
  if (count >= 20) return res.status(400).json({ error: 'Maximum 20 folders' });
  const info = db
    .prepare('INSERT INTO chat_folders(user_id,title,icon,filter_json,position,created_at) VALUES(?,?,?,?,?,?)')
    .run(req.user.id, source.title, source.icon || null, source.filter_json, count, now());
  const row = db.prepare('SELECT * FROM chat_folders WHERE id = ?').get(Number(info.lastInsertRowid));
  res.json({ folder: folderRow(row) });
});

/* ------------------------------------------------------------------ */
/* stories                                                             */
/* ------------------------------------------------------------------ */
/* A story lives for 6, 12, 24 or 48 hours and is visible to a chosen audience. Expiry is
   stored as an absolute timestamp, so a story created just before a restart is still gone
   when the server comes back, and the sweep below is only a cleanup, never the source of
   truth. */
const STORY_TTLS = new Set([6, 12, 24, 48]);
const STORY_PRIVACY = new Set(['everyone', 'contacts', 'close', 'except']);

function storyAudience(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((v) => Number(v))
    .filter((v) => Number.isInteger(v) && v > 0)
    .slice(0, 500);
}

/* The audience part of a story's privacy, without the expiry check. An archived highlight
   item is still governed by the list it was published to, even though it is no longer live. */
function storyAudienceAllows(story, viewerId) {
  if (!story) return false;
  if (story.user_id === viewerId) return true;
  /* Stealth mode hides the fact that this viewer saw the story, but not the story itself. */
  const audience = (() => {
    try { return JSON.parse(story.audience_json || '[]'); } catch (err) { return []; }
  })();
  if (story.privacy === 'close') return audience.includes(Number(viewerId));
  if (story.privacy === 'except') return !audience.includes(Number(viewerId));
  if (story.privacy === 'contacts') return sharesChatWith(story.user_id, viewerId);
  return true;
}

function storyVisibleTo(story, viewerId) {
  if (!story) return false;
  if (story.expires_at <= now()) return false;
  return storyAudienceAllows(story, viewerId);
}

/* A highlight is the permanent copy of a story: once the 24-hour window passes the story is
   no longer live, but it is still on the profile and the viewer still shows its reaction row
   and poll. Interactions therefore have to accept an expired row when a highlight references
   it, under the same audience rule it was published with. */
function storyArchived(storyId) {
  return !!db.prepare('SELECT 1 FROM story_highlight_items WHERE story_id = ? LIMIT 1').get(storyId);
}

function storyInteractive(story, viewerId) {
  if (!story) return false;
  if (!canSee(userById(story.user_id), 'stories', viewerId)) return false;
  if (story.expires_at > now()) return storyAudienceAllows(story, viewerId);
  return storyArchived(story.id) && storyAudienceAllows(story, viewerId);
}

function serializeStory(row, viewerId) {
  const media = db.prepare('SELECT * FROM media WHERE id = ?').get(row.media_id);
  if (!media) return null;
  const viewers = db
    .prepare('SELECT COUNT(*) AS c FROM story_views WHERE story_id = ?')
    .get(row.id).c;
  const mine = viewerId
    ? db.prepare('SELECT reaction FROM story_views WHERE story_id = ? AND user_id = ?').get(row.id, viewerId)
    : null;
  return {
    id: row.id,
    userId: row.user_id,
    mediaId: row.media_id,
    media: {
      id: media.id,
      kind: media.kind,
      mime: media.mime,
      width: media.width,
      height: media.height,
      duration: media.duration,
      size: media.size,
    },
    caption: row.caption || null,
    /* A poll goes out with its tally and the viewer's own vote. The tally is public on a story
       poll — that is the difference from a quiz — so no per-reader filtering is needed. */
    poll: row.poll_question
      ? (() => {
          const votes = db
            .prepare('SELECT choice, user_id FROM story_poll_votes WHERE story_id = ?')
            .all(row.id);
          const mine = viewerId ? votes.find((v) => v.user_id === viewerId) : null;
          return {
            question: row.poll_question,
            options: [
              { id: 'a', text: row.poll_a || 'Yes', votes: votes.filter((v) => v.choice === 'a').length },
              { id: 'b', text: row.poll_b || 'No', votes: votes.filter((v) => v.choice === 'b').length },
            ],
            totalVotes: votes.length,
            myChoice: mine ? mine.choice : null,
          };
        })()
      : null,
    kind: row.kind,
    ttlHours: row.ttl_hours,
    privacy: row.privacy,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    views: viewers,
    /* Your own story is not a thing you "view": the author never gets a story_views row, so
       without this the rail kept drawing the unviewed ring around your own tile forever. */
    mine: viewerId === row.user_id ? true : !!mine,
    myReaction: (mine && mine.reaction) || null,
    viewers: viewerId === row.user_id
      ? db
          .prepare(
            `SELECT sv.user_id, sv.viewed_at, sv.reaction, u.display_name, u.username, u.avatar_media_id
               FROM story_views sv JOIN users u ON u.id = sv.user_id
              WHERE sv.story_id = ? ORDER BY sv.viewed_at DESC LIMIT 200`
          )
          .all(row.id)
          .map((v) => ({
            id: v.user_id,
            displayName: v.display_name,
            username: v.username,
            avatarUrl: v.avatar_media_id ? '/media/' + v.avatar_media_id : null,
            viewedAt: v.viewed_at,
            reaction: v.reaction || null,
          }))
      : null,
  };
}

/* The story rail: one group per author, newest first, with the viewer's progress folded in.
   Expired rows are filtered in SQL so the sweep is not required for correctness. */
app.get('/api/stories', requireAuth, (req, res) => {
  const rows = db
    .prepare('SELECT * FROM stories WHERE expires_at > ? ORDER BY created_at ASC')
    .all(now());
  /* The global "Stories" privacy key gates the whole author, and the story's own audience
     filters further. Both are checked before a row reaches the rail. */
  const ownerAllowed = new Map();
  const canSeeOwner = (userId) => {
    if (!ownerAllowed.has(userId)) {
      ownerAllowed.set(userId, canSee(userById(userId), 'stories', req.user.id));
    }
    return ownerAllowed.get(userId);
  };
  const byUser = new Map();
  for (const row of rows) {
    if (!canSeeOwner(row.user_id)) continue;
    if (!storyVisibleTo(row, req.user.id)) continue;
    if (!byUser.has(row.user_id)) byUser.set(row.user_id, []);
    const item = serializeStory(row, req.user.id);
    if (item) byUser.get(row.user_id).push(item);
  }
  const groups = [];
  for (const [userId, stories] of byUser) {
    const user = userById(userId);
    if (!user) continue;
    groups.push({
      user: publicUserFor(user, req.user.id),
      stories,
      allViewed: stories.every((s) => s.mine),
      hasUnviewed: stories.some((s) => !s.mine),
    });
  }
  /* Your own stories come first, then unseen authors, then the rest by recency. */
  groups.sort((a, b) => {
    if (a.user.id === req.user.id) return -1;
    if (b.user.id === req.user.id) return 1;
    if (a.hasUnviewed !== b.hasUnviewed) return a.hasUnviewed ? -1 : 1;
    return b.stories[b.stories.length - 1].createdAt - a.stories[a.stories.length - 1].createdAt;
  });
  res.json({ groups });
});

/* The stories inside a highlight, filtered by the audience each one was published to. The
   stored cover is just the first item at creation time; a viewer who may not see that item
   must not receive its picture either, so previews are built from this list. */
function highlightItemsFor(highlightId, viewerId) {
  return db
    .prepare(
      `SELECT s.* FROM story_highlight_items hi JOIN stories s ON s.id = hi.story_id
        WHERE hi.highlight_id = ? ORDER BY hi.position ASC`
    )
    .all(highlightId)
    .filter((s) => storyAudienceAllows(s, viewerId));
}

/* A highlight's cover is its first item. Deleting that story used to leave a dead URL, so
   the cover follows the new first item; a highlight with no items left is removed. */
function syncHighlightCover(highlightId) {
  const first = db
    .prepare(
      `SELECT s.media_id FROM story_highlight_items hi JOIN stories s ON s.id = hi.story_id
        WHERE hi.highlight_id = ? ORDER BY hi.position ASC LIMIT 1`
    )
    .get(highlightId);
  if (!first) {
    db.prepare('DELETE FROM story_highlights WHERE id = ?').run(highlightId);
    return;
  }
  db.prepare('UPDATE story_highlights SET cover_media_id = ? WHERE id = ?')
    .run(first.media_id, highlightId);
}

app.get('/api/users/:id/stories', requireAuth, (req, res) => {
  const target = userById(Number(req.params.id));
  if (!target) return res.status(404).json({ error: 'User not found' });
  const allowed = canSee(target, 'stories', req.user.id);
  const rows = allowed
    ? db
        .prepare('SELECT * FROM stories WHERE user_id = ? AND expires_at > ? ORDER BY created_at ASC')
        .all(target.id, now())
        .filter((row) => storyVisibleTo(row, req.user.id))
    : [];
  const stories = rows.map((row) => serializeStory(row, req.user.id)).filter(Boolean);
  const highlights = allowed
    ? db
        .prepare('SELECT * FROM story_highlights WHERE user_id = ? ORDER BY created_at DESC')
        .all(target.id)
        .map((h) => {
          const items = highlightItemsFor(h.id, req.user.id);
          if (!items.length) return null;
          const cover = items[0];
          return {
            id: h.id,
            title: h.title,
            coverUrl: cover.media_id ? '/media/' + cover.media_id : null,
            count: items.length,
          };
        })
        .filter(Boolean)
    : [];
  res.json({ user: publicUserFor(target, req.user.id), stories, highlights });
});

/* Create a story from an already-uploaded image or video. The upload route is the shared
   chunked one, so a big story video streams exactly like a chat attachment. */
app.post('/api/stories', requireAuth, (req, res) => {
  const mediaId = cleanText(req.body && req.body.mediaId, 64);
  const media = mediaId ? db.prepare('SELECT * FROM media WHERE id = ?').get(mediaId) : null;
  if (!media || media.owner_id !== req.user.id || !/^(image|video)\//.test(media.mime)) {
    return res.status(400).json({ error: 'Story media must be a photo or video you uploaded' });
  }
  const ttl = STORY_TTLS.has(Number(req.body.ttlHours)) ? Number(req.body.ttlHours) : 24;
  /* An unknown audience name must never be published to everyone by accident; that is the
     one privacy failure with no undo. */
  const wanted = req.body.privacy === undefined ? 'everyone' : String(req.body.privacy);
  if (!STORY_PRIVACY.has(wanted)) return res.status(400).json({ error: 'Unknown story privacy' });
  const privacy = wanted;
  const audience = storyAudience(req.body.audience);
  const caption = cleanText(req.body.caption, 200) || null;
  /* A poll needs a question and two labels; either it is complete or it is not attached, so a
     half-filled poll never ships as a story with an unanswerable question on it. */
  const rawPoll = req.body && req.body.poll;
  let pollQuestion = null;
  let pollA = null;
  let pollB = null;
  if (rawPoll && typeof rawPoll === 'object') {
    const question = cleanText(rawPoll.question, 120);
    const a = cleanText(rawPoll.a, 40);
    const b = cleanText(rawPoll.b, 40);
    if (question && a && b) {
      pollQuestion = question;
      pollA = a;
      pollB = b;
    } else if (question || a || b) {
      return res.status(400).json({ error: 'A story poll needs a question and two options' });
    }
  }
  const kind = media.mime.startsWith('video/') ? 'video' : 'photo';
  const t = now();
  const info = db
    .prepare(
      `INSERT INTO stories(user_id,media_id,caption,kind,ttl_hours,privacy,audience_json,stealth,created_at,expires_at,
                           poll_question,poll_a,poll_b)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(req.user.id, mediaId, caption, kind, ttl, privacy,
      privacy === 'close' || privacy === 'except' ? JSON.stringify(audience) : null,
      req.body.stealth ? 1 : 0, t, t + ttl * 3600 * 1000,
      pollQuestion, pollA, pollB);
  const story = serializeStory(
    db.prepare('SELECT * FROM stories WHERE id = ?').get(Number(info.lastInsertRowid)),
    req.user.id
  );
  /* Story changes are broadcast to everyone who could plausibly see them. A story is not a
     secret: the visible-to filter is applied per recipient when the rail is fetched. */
  io.emit('stories:updated', { userId: req.user.id });
  res.json({ story });
});

app.delete('/api/stories/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM stories WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Story not found' });
  if (row.user_id !== req.user.id) return res.status(403).json({ error: 'Not your story' });
  const affected = db
    .prepare('SELECT DISTINCT highlight_id FROM story_highlight_items WHERE story_id = ?')
    .all(id)
    .map((r) => r.highlight_id);
  db.prepare('DELETE FROM stories WHERE id = ?').run(id);
  for (const highlightId of affected) syncHighlightCover(highlightId);
  io.emit('stories:updated', { userId: req.user.id });
  res.json({ ok: true });
});

/* Mark seen. The owner never marks their own story seen, and stealth mode makes the view
   anonymous: the row exists (so the owner's count does not change) but the viewer's identity
   is withheld from the viewer list. */
app.post('/api/stories/:id/view', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM stories WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Story not found' });
  /* The author's global Stories key closes every interaction too, not just the rail. A
     viewer who kept a story id from before the key changed must not be able to record a
     view, which the author would see as activity on a story they hid. */
  if (row.expires_at <= now() && !storyArchived(row.id)) {
    return res.status(404).json({ error: 'Story not found' });
  }
  if (!storyInteractive(row, req.user.id)) {
    return res.status(403).json({ error: 'Not visible to you' });
  }
  if (row.user_id !== req.user.id) {
    /* Stealth mode is the viewer's, not the author's: a person who turned it on watches every
       story without appearing in its list. The story's own `stealth` flag is still honoured
       for rows published by older builds. A row is not written at all, because a hidden row
         would still be counted and the count difference would reveal the viewer. */
    const viewer = db.prepare('SELECT story_stealth FROM users WHERE id = ?').get(req.user.id);
    if (row.stealth || (viewer && viewer.story_stealth)) {
      return res.json({ ok: true, stealth: true });
    }
    db.prepare(
      `INSERT INTO story_views(story_id,user_id,viewed_at) VALUES(?,?,?)
       ON CONFLICT(story_id,user_id) DO UPDATE SET viewed_at = excluded.viewed_at`
    ).run(id, req.user.id, now());
  }
  res.json({ ok: true, views: db.prepare('SELECT COUNT(*) AS c FROM story_views WHERE story_id = ?').get(id).c });
});

/* One emoji reaction per viewer, which is what the author's viewer list shows. */
app.post('/api/stories/:id/react', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM stories WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Story not found' });
  if (row.expires_at <= now() && !storyArchived(row.id)) {
    return res.status(404).json({ error: 'Story not found' });
  }
  if (!storyInteractive(row, req.user.id)) {
    return res.status(403).json({ error: 'Not visible to you' });
  }
  const emoji = req.body && req.body.emoji ? cleanText(req.body.emoji, 16) : null;
  db.prepare(
    `INSERT INTO story_views(story_id,user_id,viewed_at,reaction) VALUES(?,?,?,?)
     ON CONFLICT(story_id,user_id) DO UPDATE SET reaction = excluded.reaction`
  ).run(id, req.user.id, now(), emoji);
  io.to('user:' + row.user_id).emit('stories:updated', { userId: row.user_id });
  res.json({ ok: true, reaction: emoji });
});

/* A vote on a story poll. One per viewer, changeable until the story expires — a story poll is
   a mood, not a quiz, so unlike a quiz answer it is not final. */
app.post('/api/stories/:id/vote', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM stories WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Story not found' });
  if (row.expires_at <= now() && !storyArchived(row.id)) {
    return res.status(404).json({ error: 'Story not found' });
  }
  if (!row.poll_question) return res.status(400).json({ error: 'This story has no poll' });
  if (!storyInteractive(row, req.user.id)) {
    return res.status(403).json({ error: 'Not visible to you' });
  }
  const choice = String((req.body && req.body.choice) || '').toLowerCase();
  if (choice !== 'a' && choice !== 'b') return res.status(400).json({ error: 'Pick one of the options' });
  db.prepare(
    `INSERT INTO story_poll_votes(story_id,user_id,choice,voted_at) VALUES(?,?,?,?)
     ON CONFLICT(story_id,user_id) DO UPDATE SET choice = excluded.choice, voted_at = excluded.voted_at`
  ).run(id, req.user.id, choice, now());
  /* Voting is also watching: the author's viewer list should not miss someone who answered
     but closed the story before the seen timer fired. Somebody in stealth mode stays hidden
     here too, or answering a poll would undo the very thing stealth promises. */
  const voter = db.prepare('SELECT story_stealth FROM users WHERE id = ?').get(req.user.id);
  if (!row.stealth && !(voter && voter.story_stealth)) {
    db.prepare(
      `INSERT INTO story_views(story_id,user_id,viewed_at) VALUES(?,?,?)
       ON CONFLICT(story_id,user_id) DO UPDATE SET viewed_at = excluded.viewed_at`
    ).run(id, req.user.id, now());
  }
  io.to('user:' + row.user_id).emit('stories:updated', { userId: row.user_id });
  const fresh = serializeStory(db.prepare('SELECT * FROM stories WHERE id = ?').get(id), req.user.id);
  res.json({ ok: true, poll: fresh.poll });
});

/* Highlights are permanent collections of your own (possibly expired) stories. */
app.post('/api/highlights', requireAuth, (req, res) => {
  const title = cleanText(req.body && req.body.title, 32);
  if (!title) return res.status(400).json({ error: 'Give the highlight a name' });
  const ids = Array.isArray(req.body.storyIds) ? req.body.storyIds.map(Number).filter(Boolean).slice(0, 100) : [];
  const owned = ids.length
    ? db
        .prepare(`SELECT id, media_id FROM stories WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')})`)
        .all(req.user.id, ...ids)
    : [];
  if (!owned.length) return res.status(400).json({ error: 'Pick at least one of your stories' });
  let highlightId;
  tx(() => {
    const info = db
      .prepare('INSERT INTO story_highlights(user_id,title,cover_media_id,created_at) VALUES(?,?,?,?)')
      .run(req.user.id, title, owned[0].media_id, now());
    highlightId = Number(info.lastInsertRowid);
    const ins = db.prepare('INSERT OR IGNORE INTO story_highlight_items(highlight_id,story_id,position) VALUES(?,?,?)');
    owned.forEach((row, i) => ins.run(highlightId, row.id, i));
  });
  res.json({
    highlight: {
      id: highlightId,
      title,
      coverUrl: '/media/' + owned[0].media_id,
      count: owned.length,
    },
  });
});

app.delete('/api/highlights/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM story_highlights WHERE id = ?').get(id);
  if (!row || row.user_id !== req.user.id) return res.status(404).json({ error: 'Highlight not found' });
  db.prepare('DELETE FROM story_highlights WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.get('/api/highlights/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM story_highlights WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Highlight not found' });
  if (!canSee(userById(row.user_id), 'stories', req.user.id)) {
    return res.status(403).json({ error: 'Not visible to you' });
  }
  /* The global permission only says the author's stories may be seen; each item still has
     its own audience, so a close-friends or except-list story never leaks through a
     highlight. */
  const items = highlightItemsFor(id, req.user.id)
    .map((s) => serializeStory(s, req.user.id))
    .filter(Boolean);
  res.json({ highlight: { id: row.id, title: row.title, stories: items } });
});

/* ------------------------------------------------------------------ */
/* custom animated emoji                                               */
/* ------------------------------------------------------------------ */
/* A pack is a named list of (shortcode, media) pairs. The media is uploaded through the
   normal sticker endpoint, so an animated WebP or a short video already works and no new
   bytes path is needed. Rendering inline is a client concern: the text carries an `emoji`
   entity with the media id. */
function packRow(row) {
  return {
    id: row.id,
    title: row.title,
    slug: row.slug || null,
    ownerId: row.owner_id || null,
    emoji: db
      .prepare('SELECT id, shortcode, media_id FROM custom_emoji WHERE pack_id = ? ORDER BY id')
      .all(row.id)
      .map((e) => ({ id: e.id, shortcode: e.shortcode, mediaId: e.media_id, url: '/media/' + e.media_id })),
  };
}

app.get('/api/emoji/packs', requireAuth, (_req, res) => {
  const mine = db.prepare('SELECT * FROM emoji_packs WHERE owner_id IS NOT NULL ORDER BY created_at DESC').all();
  res.json({ packs: mine.map(packRow) });
});

app.post('/api/emoji/packs', requireAuth, (req, res) => {
  const title = cleanText(req.body && req.body.title, 32);
  if (!title) return res.status(400).json({ error: 'Give the pack a name' });
  const info = db
    .prepare('INSERT INTO emoji_packs(owner_id,title,slug,created_at) VALUES(?,?,?,?)')
    .run(req.user.id, title, cleanText(req.body.slug, 24).toLowerCase() || null, now());
  res.json({ pack: packRow(db.prepare('SELECT * FROM emoji_packs WHERE id = ?').get(Number(info.lastInsertRowid))) });
});

app.post('/api/emoji/packs/:id/emoji', requireAuth, (req, res) => {
  const pack = db.prepare('SELECT * FROM emoji_packs WHERE id = ?').get(Number(req.params.id));
  if (!pack || pack.owner_id !== req.user.id) return res.status(404).json({ error: 'Pack not found' });
  const shortcode = cleanText(req.body && req.body.shortcode, 24).replace(/^:|:$/g, '').toLowerCase();
  if (!/^[a-z0-9_]{2,24}$/.test(shortcode)) return res.status(400).json({ error: 'Shortcode must be 2–24 letters, digits or _' });
  const media = db.prepare('SELECT * FROM media WHERE id = ?').get(cleanText(req.body && req.body.mediaId, 64));
  if (!media || media.owner_id !== req.user.id || media.kind !== 'sticker') {
    return res.status(400).json({ error: 'Upload a sticker first' });
  }
  const dup = db.prepare('SELECT 1 FROM custom_emoji WHERE pack_id = ? AND shortcode = ?').get(pack.id, shortcode);
  if (dup) return res.status(400).json({ error: 'That shortcode already exists in the pack' });
  const info = db
    .prepare('INSERT INTO custom_emoji(pack_id,shortcode,media_id,created_at) VALUES(?,?,?,?)')
    .run(pack.id, shortcode, media.id, now());
  res.json({
    emoji: { id: Number(info.lastInsertRowid), shortcode, mediaId: media.id, url: '/media/' + media.id },
    pack: packRow(db.prepare('SELECT * FROM emoji_packs WHERE id = ?').get(pack.id)),
  });
});

app.delete('/api/emoji/:id', requireAuth, (req, res) => {
  const row = db
    .prepare('SELECT e.*, p.owner_id FROM custom_emoji e JOIN emoji_packs p ON p.id = e.pack_id WHERE e.id = ?')
    .get(Number(req.params.id));
  if (!row || row.owner_id !== req.user.id) return res.status(404).json({ error: 'Emoji not found' });
  db.prepare('DELETE FROM custom_emoji WHERE id = ?').run(row.id);
  res.json({ ok: true });
});

/* Resolve a set of shortcodes to media ids so the composer can offer "@pack/shortcode". */
app.get('/api/emoji/resolve', requireAuth, (req, res) => {
  const codes = String(req.query.codes || '')
    .split(',')
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean)
    .slice(0, 40);
  if (!codes.length) return res.json({ emoji: [] });
  /* Two families may define the same shortcode. One answer per code keeps the composer
     deterministic, so the requester's own packs win and everyone else's follow. */
  const rows = db
    .prepare(
      `SELECT e.shortcode, e.media_id, p.title, p.owner_id FROM custom_emoji e
         JOIN emoji_packs p ON p.id = e.pack_id
        WHERE e.shortcode IN (${codes.map(() => '?').join(',')})
        ORDER BY (p.owner_id = ?) DESC, e.id ASC`
    )
    .all(...codes, req.user.id);
  const seen = new Set();
  const emoji = [];
  for (const row of rows) {
    if (seen.has(row.shortcode)) continue;
    seen.add(row.shortcode);
    emoji.push({ shortcode: row.shortcode, mediaId: row.media_id, url: '/media/' + row.media_id, pack: row.title });
  }
  res.json({ emoji });
});

/* ------------------------------------------------------------------ */
/* chunked, resumable uploads (2 GB ceiling)                           */
/* ------------------------------------------------------------------ */
/* A phone uploads in 4 MB slices. Each PUT appends to uploads/<id>.part, and the response
   tells the client how many bytes the server has, so a dropped connection resumes rather
   than restarts. Nothing large is ever held in memory: the slice is streamed to disk. */
const UPLOAD_CHUNK_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_CHUNK_DIR, { recursive: true });
const CHUNK_MAX_TOTAL = 2 * 1024 * 1024 * 1024;

function partialPath(id) {
  return /^[a-f0-9]{32}$/.test(id) ? path.join(UPLOAD_CHUNK_DIR, id + '.part') : null;
}

app.post('/api/uploads', requireAuth, (req, res) => {
  const kind = ['image', 'video', 'video_note', 'voice', 'audio', 'file', 'sticker'].includes(String(req.body.kind))
    ? String(req.body.kind)
    : 'file';
  const total = Number(req.body && req.body.total);
  const minimum = kind === 'file' ? 0 : 1;
  if (!Number.isFinite(total) || total < minimum || total > CHUNK_MAX_TOTAL) {
    return res.status(400).json({ error: 'Total size must be between ' + minimum + ' bytes and 2 GB' });
  }
  /* Match the single-shot route: playable kinds cannot be empty or truncated, while a plain
     document may legitimately be a tiny text file. */
  if (kind !== 'file' && total < 32) return res.status(400).json({ error: 'Upload too small' });
  let mime = String((req.body && req.body.mime) || '').split(';')[0].trim().toLowerCase();
  if (kind === 'file' && (!mime || mime === 'application/octet-stream')) mime = 'application/octet-stream';
  if (!mimeAllowed(kind, mime)) return res.status(415).json({ error: 'Unsupported ' + kind + ' type: ' + mime });
  /* The chunked route is the one used for large files, so it must honour the same per-kind
     ceiling as the single-shot route. Without this a client could stream a 2 GB video past the
     50 MB limit the app advertises and the single-shot path enforces. */
  const limit = LIMITS[kind] || LIMITS.file;
  if (total > limit) {
    return res.status(413).json({ error: 'File too large (max ' + Math.round(limit / 1048576) + ' MB)' });
  }
  const id = crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(partialPath(id), Buffer.alloc(0));
  db.prepare(
    `INSERT INTO upload_sessions(id,user_id,chat_id,kind,mime,name,total,received,duration,width,height,waveform,transcript,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,0,?,?,?,?,?,?,?)`
  ).run(
    id, req.user.id, req.body.chatId ? Number(req.body.chatId) : null, kind, mime,
    cleanText(req.body.name, 120).replace(/[\/\\]/g, '_') || 'file', total,
    Math.max(0, Math.min(3600, Number(req.body.duration) || 0)) || null,
    Math.max(0, Math.min(20000, Number(req.body.width) || 0)) || null,
    Math.max(0, Math.min(20000, Number(req.body.height) || 0)) || null,
    Array.isArray(req.body.waveform) ? JSON.stringify(req.body.waveform.slice(0, 160)) : null,
    cleanText(req.body.transcript, 4000) || null,
    now(), now()
  );
  res.json({ upload: { id, received: 0, total } });
});

app.put('/api/uploads/:id', requireAuth, express.raw({ type: () => true, limit: '8mb' }), (req, res) => {
  if (!uploadGate(req, res)) return;
  const session = db.prepare('SELECT * FROM upload_sessions WHERE id = ?').get(String(req.params.id));
  if (!session || session.user_id !== req.user.id) return res.status(404).json({ error: 'Upload not found' });
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || !buf.length) return res.status(400).json({ error: 'Empty chunk' });
  if (session.received + buf.length > session.total) {
    return res.status(400).json({ error: 'Chunk exceeds the declared total' });
  }
  const file = partialPath(session.id);
  if (!file) return res.status(400).json({ error: 'Bad upload id' });
  fs.appendFileSync(file, buf);
  const received = session.received + buf.length;
  db.prepare('UPDATE upload_sessions SET received = ?, updated_at = ? WHERE id = ?').run(received, now(), session.id);
  res.json({ upload: { id: session.id, received, total: session.total } });
});

/* Where to resume from after a reconnect. */
app.get('/api/uploads/:id', requireAuth, (req, res) => {
  const session = db.prepare('SELECT * FROM upload_sessions WHERE id = ?').get(String(req.params.id));
  if (!session || session.user_id !== req.user.id) return res.status(404).json({ error: 'Upload not found' });
  res.json({ upload: { id: session.id, received: session.received, total: session.total, kind: session.kind } });
});

/* Finish: move the partial file into the media tree and create the media row. The reply is
   the same shape as a single-shot upload, so the composer cannot tell the difference. */
app.post('/api/uploads/:id/finish', requireAuth, (req, res) => {
  const session = db.prepare('SELECT * FROM upload_sessions WHERE id = ?').get(String(req.params.id));
  if (!session || session.user_id !== req.user.id) return res.status(404).json({ error: 'Upload not found' });
  if (session.received !== session.total) {
    return res.status(400).json({ error: 'Upload incomplete', received: session.received, total: session.total });
  }
  const file = partialPath(session.id);
  if (!file || !fs.existsSync(file)) return res.status(410).json({ error: 'Upload bytes are gone' });
  const id = crypto.randomBytes(16).toString('hex');
  const dir = MEDIA_KINDS.includes(session.kind) ? path.join(MEDIA_DIR, session.kind) : MEDIA_DIR;
  fs.renameSync(file, path.join(dir, id));
  db.prepare(
    'INSERT INTO media(id,owner_id,kind,mime,size,name,duration,width,height,waveform,transcript,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)'
  ).run(
    id, req.user.id, session.kind, session.mime, session.total, session.name,
    session.duration || null, session.width || null, session.height || null,
    session.waveform || null, session.transcript || null, now()
  );
  db.prepare('DELETE FROM upload_sessions WHERE id = ?').run(session.id);
  scheduleThumbnail(db.prepare('SELECT * FROM media WHERE id = ?').get(id));
  res.json({
    media: {
      id,
      kind: session.kind,
      mime: session.mime,
      size: session.total,
      name: session.name,
      duration: session.duration || null,
      width: session.width || null,
      height: session.height || null,
      waveform: session.waveform ? JSON.parse(session.waveform) : null,
      transcript: session.transcript || null,
    },
  });
});

app.delete('/api/uploads/:id', requireAuth, (req, res) => {
  const session = db.prepare('SELECT * FROM upload_sessions WHERE id = ?').get(String(req.params.id));
  if (!session || session.user_id !== req.user.id) return res.status(404).json({ error: 'Upload not found' });
  const file = partialPath(session.id);
  try { if (file) fs.unlinkSync(file); } catch (err) { /* already gone */ }
  db.prepare('DELETE FROM upload_sessions WHERE id = ?').run(session.id);
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* Saved Messages tags                                                 */
/* ------------------------------------------------------------------ */
app.get('/api/me/tags', requireAuth, (req, res) => {
  const rows = db
    .prepare(
      `SELECT mt.tag, COUNT(*) AS count FROM message_tags mt
        WHERE mt.user_id = ? GROUP BY mt.tag ORDER BY count DESC, mt.tag ASC LIMIT 100`
    )
    .all(req.user.id);
  res.json({ tags: rows });
});

app.put('/api/messages/:id/tags', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!msg || msg.deleted_at) return res.status(404).json({ error: 'Message not found' });
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(msg.chat_id);
  const mem = membership(msg.chat_id, req.user.id);
  if (!chat || !mem) return res.status(403).json({ error: 'Not a member' });
  /* Tags are a personal filing system, so they only make sense in Saved Messages: in a shared
     chat they would be invisible to everyone else and confusing to the person who set them. */
  const self = chat.type === 'dm'
    && db.prepare('SELECT COUNT(*) AS c FROM chat_members WHERE chat_id = ?').get(msg.chat_id).c === 1;
  if (!self) return res.status(400).json({ error: 'Tags are only available in Saved Messages' });
  const tags = Array.isArray(req.body && req.body.tags) ? req.body.tags : [];
  const clean = [];
  for (const raw of tags.slice(0, 12)) {
    const tag = validTag(raw);
    if (tag && !clean.includes(tag)) clean.push(tag);
  }
  tx(() => {
    db.prepare('DELETE FROM message_tags WHERE message_id = ? AND user_id = ?').run(id, req.user.id);
    const ins = db.prepare('INSERT INTO message_tags(message_id,user_id,tag,color) VALUES(?,?,?,?)');
    for (const tag of clean) ins.run(id, req.user.id, tag, null);
  });
  res.json({ tags: clean });
});

app.get('/api/chats/:id/tags/:tag', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  if (!membership(chatId, req.user.id)) return res.status(403).json({ error: 'Not a member' });
  const tag = validTag(req.params.tag);
  if (!tag) return res.status(400).json({ error: 'Bad tag' });
  const rows = db
    .prepare(
      `SELECT m.* FROM messages m
         JOIN message_tags mt ON mt.message_id = m.id AND mt.user_id = ?
        WHERE m.chat_id = ? AND mt.tag = ? AND m.deleted_at IS NULL
          AND m.id NOT IN (SELECT message_id FROM hidden_messages WHERE user_id = ?)
        ORDER BY m.seq DESC LIMIT 100`
    )
    .all(req.user.id, chatId, tag, req.user.id);
  res.json({ messages: rows.map((row) => serializeMessage(row, req.user.id)) });
});

/* ------------------------------------------------------------------ */
/* invite links                                                        */
/* ------------------------------------------------------------------ */
function inviteRow(row) {
  const chat = db.prepare('SELECT title, type FROM chats WHERE id = ?').get(row.chat_id);
  return {
    code: row.code,
    chatId: row.chat_id,
    chatTitle: chat ? chat.title : null,
    uses: row.uses,
    maxUses: row.max_uses || null,
    expiresAt: row.expires_at || null,
    requiresApproval: !!row.requires_approval,
    createdAt: row.created_at,
    url: '/join/' + row.code,
  };
}

app.post('/api/chats/:id/invites', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  if (!canModerate(chat, mem)) return res.status(403).json({ error: 'Admins only' });
  const code = crypto.randomBytes(9).toString('base64url');
  const hours = Number(req.body && req.body.expiresInHours);
  const expiresAt = hours > 0 ? now() + Math.min(hours, 24 * 365) * 3600 * 1000 : null;
  const maxUses = Number(req.body && req.body.maxUses) > 0 ? Math.min(Number(req.body.maxUses), 10000) : null;
  db.prepare(
    'INSERT INTO invite_links(code,chat_id,created_by,expires_at,max_uses,uses,requires_approval,created_at) VALUES(?,?,?,?,?,0,?,?)'
  ).run(code, chatId, req.user.id, expiresAt, maxUses, req.body && req.body.requiresApproval ? 1 : 0, now());
  res.json({ invite: inviteRow(db.prepare('SELECT * FROM invite_links WHERE code = ?').get(code)) });
});

app.get('/api/chats/:id/invites', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  if (!canModerate(chat, mem)) return res.status(403).json({ error: 'Admins only' });
  const rows = db
    .prepare('SELECT * FROM invite_links WHERE chat_id = ? ORDER BY created_at DESC')
    .all(chatId);
  const requests = db
    .prepare(
      `SELECT jr.id, jr.user_id, jr.created_at, u.display_name, u.username
         FROM join_requests jr JOIN users u ON u.id = jr.user_id
        WHERE jr.chat_id = ? AND jr.state = 'pending' ORDER BY jr.created_at ASC`
    )
    .all(chatId);
  res.json({ invites: rows.map(inviteRow), requests });
});

app.delete('/api/chats/:id/invites/:code', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  if (!canModerate(chat, mem)) return res.status(403).json({ error: 'Admins only' });
  db.prepare('DELETE FROM invite_links WHERE chat_id = ? AND code = ?').run(chatId, String(req.params.code));
  res.json({ ok: true });
});

/* Preview a link before joining, so the client can show "Join <group>" with a title. */
app.get('/api/invites/:code', requireAuth, (req, res) => {
  const link = db.prepare('SELECT * FROM invite_links WHERE code = ?').get(String(req.params.code));
  if (!link) return res.status(404).json({ error: 'Invite link is invalid' });
  if (link.expires_at && link.expires_at <= now()) return res.status(410).json({ error: 'Invite link has expired' });
  if (link.max_uses && link.uses >= link.max_uses) return res.status(410).json({ error: 'Invite link has been used up' });
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(link.chat_id);
  if (!chat) return res.status(404).json({ error: 'Chat no longer exists' });
  res.json({
    invite: inviteRow(link),
    chat: { id: chat.id, type: chat.type, title: chat.title, avatarUrl: chat.avatar_media_id ? '/media/' + chat.avatar_media_id : null },
    member: !!membership(chat.id, req.user.id),
  });
});

app.post('/api/invites/:code/join', requireAuth, (req, res) => {
  const link = db.prepare('SELECT * FROM invite_links WHERE code = ?').get(String(req.params.code));
  if (!link) return res.status(404).json({ error: 'Invite link is invalid' });
  if (link.expires_at && link.expires_at <= now()) return res.status(410).json({ error: 'Invite link has expired' });
  if (link.max_uses && link.uses >= link.max_uses) return res.status(410).json({ error: 'Invite link has been used up' });
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(link.chat_id);
  if (!chat) return res.status(404).json({ error: 'Chat no longer exists' });
  if (membership(chat.id, req.user.id)) {
    return res.json({ ok: true, chat: chatPayload(chat.id, req.user.id), member: true });
  }
  if (link.requires_approval) {
    db.prepare(
      `INSERT INTO join_requests(chat_id,user_id,code,state,created_at) VALUES(?,?,?,'pending',?)
       ON CONFLICT(chat_id,user_id) DO UPDATE SET state='pending', code=excluded.code`
    ).run(chat.id, req.user.id, link.code, now());
    /* Notify admins so the request is actionable without polling. */
    for (const m of chatMembers(chat.id)) {
      if (m.role === 'owner' || m.role === 'admin') {
        io.to('user:' + m.id).emit('join:request', { chatId: chat.id, userId: req.user.id, displayName: req.user.display_name });
      }
    }
    return res.json({ ok: true, pending: true });
  }
  tx(() => {
    db.prepare("INSERT OR IGNORE INTO chat_members(chat_id,user_id,role,joined_at) VALUES(?,?,'member',?)")
      .run(chat.id, req.user.id, now());
    db.prepare('UPDATE invite_links SET uses = uses + 1 WHERE code = ?').run(link.code);
  });
  attachSocketsToChat(chat.id, [req.user.id]);
  systemMessage(chat.id, req.user.display_name + ' joined via invite link');
  emitChatUpdated(chat.id);
  res.json({ ok: true, chat: chatPayload(chat.id, req.user.id), member: true });
});

app.post('/api/chats/:id/join-requests/:uid', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const targetId = Number(req.params.uid);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  if (!canModerate(chat, mem)) return res.status(403).json({ error: 'Admins only' });
  const request = db
    .prepare("SELECT * FROM join_requests WHERE chat_id = ? AND user_id = ? AND state = 'pending'")
    .get(chatId, targetId);
  if (!request) return res.status(404).json({ error: 'No pending request' });
  const approve = !req.body || req.body.approve !== false;
  if (approve) {
    tx(() => {
      db.prepare("INSERT OR IGNORE INTO chat_members(chat_id,user_id,role,joined_at) VALUES(?,?,'member',?)")
        .run(chatId, targetId, now());
      db.prepare("UPDATE join_requests SET state = 'approved' WHERE id = ?").run(request.id);
      if (request.code) db.prepare('UPDATE invite_links SET uses = uses + 1 WHERE code = ?').run(request.code);
    });
    attachSocketsToChat(chatId, [targetId]);
    const targetUser = userById(targetId);
    systemMessage(chatId, (targetUser ? targetUser.display_name : 'Member') + ' joined via invite link');
    emitChatUpdated(chatId);
    io.to('user:' + targetId).emit('chat:new', chatPayload(chatId, targetId));
  } else {
    db.prepare("UPDATE join_requests SET state = 'declined' WHERE id = ?").run(request.id);
  }
  res.json({ ok: true, approved: approve });
});

/* ------------------------------------------------------------------ */
/* forum topics                                                        */
/* ------------------------------------------------------------------ */
function topicRow(row) {
  return {
    id: row.id,
    chatId: row.chat_id,
    title: row.title,
    icon: row.icon || null,
    closed: !!row.closed,
    createdAt: row.created_at,
    messageCount: db.prepare('SELECT COUNT(*) AS c FROM messages WHERE topic_id = ? AND deleted_at IS NULL').get(row.id).c,
  };
}

app.get('/api/chats/:id/topics', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  if (!membership(chatId, req.user.id)) return res.status(403).json({ error: 'Not a member' });
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  if (!chat || !chat.topics_enabled) return res.json({ topics: [], enabled: false });
  const rows = db.prepare('SELECT * FROM topics WHERE chat_id = ? ORDER BY created_at ASC').all(chatId);
  res.json({ topics: rows.map(topicRow), enabled: true });
});

app.post('/api/chats/:id/topics', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  if (!chat.topics_enabled) return res.status(400).json({ error: 'Topics are not enabled' });
  if (!canModerate(chat, mem)) return res.status(403).json({ error: 'Admins only' });
  const title = cleanText(req.body && req.body.title, 64);
  if (!title) return res.status(400).json({ error: 'Give the topic a name' });
  const icon = cleanText(req.body.icon, 8) || null;
  const info = db
    .prepare('INSERT INTO topics(chat_id,title,icon,created_by,created_at) VALUES(?,?,?,?,?)')
    .run(chatId, title, icon, req.user.id, now());
  const row = db.prepare('SELECT * FROM topics WHERE id = ?').get(Number(info.lastInsertRowid));
  emitChatUpdated(chatId);
  res.json({ topic: topicRow(row) });
});

app.patch('/api/chats/:id/topics/:tid', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const topic = db.prepare('SELECT * FROM topics WHERE id = ? AND chat_id = ?').get(Number(req.params.tid), chatId);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!topic || !chat || !mem) return res.status(404).json({ error: 'Topic not found' });
  if (!canModerate(chat, mem)) return res.status(403).json({ error: 'Admins only' });
  if (req.body.title !== undefined) {
    const title = cleanText(req.body.title, 64);
    if (!title) return res.status(400).json({ error: 'Title is required' });
    db.prepare('UPDATE topics SET title = ? WHERE id = ?').run(title, topic.id);
  }
  if (req.body.closed !== undefined) {
    db.prepare('UPDATE topics SET closed = ? WHERE id = ?').run(req.body.closed ? 1 : 0, topic.id);
  }
  const row = db.prepare('SELECT * FROM topics WHERE id = ?').get(topic.id);
  emitChatUpdated(chatId);
  res.json({ topic: topicRow(row) });
});

app.delete('/api/chats/:id/topics/:tid', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const topic = db.prepare('SELECT * FROM topics WHERE id = ? AND chat_id = ?').get(Number(req.params.tid), chatId);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!topic || !chat || !mem) return res.status(404).json({ error: 'Topic not found' });
  if (!canModerate(chat, mem)) return res.status(403).json({ error: 'Admins only' });
  db.prepare('DELETE FROM topics WHERE id = ?').run(topic.id);
  emitChatUpdated(chatId);
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* secret chats, slow mode, TTL                                        */
/* ------------------------------------------------------------------ */
app.post('/api/chats/:id/ttl', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  /* One week is the ceiling Telegram uses; 0 or null turns the timer off. Only a DM can be a
     secret chat, and only its two members may set the timer. */
  if (chat.type !== 'dm') return res.status(400).json({ error: 'The timer applies to one-to-one chats' });
  const raw = Number(req.body && req.body.ttlSeconds);
  const ttl = Number.isFinite(raw) && raw > 0 ? Math.min(Math.max(Math.floor(raw), 1), 604800) : null;
  db.prepare('UPDATE chats SET ttl_seconds = ?, is_secret = ? WHERE id = ?')
    .run(ttl, ttl ? 1 : 0, chatId);
  /* Existing messages keep their old expiry: a timer changes new messages, it does not
     retroactively destroy history. */
  emitChatUpdated(chatId);
  res.json({ ok: true, ttlSeconds: ttl, chat: chatPayload(chatId, req.user.id) });
});

app.post('/api/chats/:id/slow-mode', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  if (!canModerate(chat, mem)) return res.status(403).json({ error: 'Admins only' });
  /* Telegram's ladder: off, 10 s, 30 s, 1 min, 5 min, 15 min, 1 hour. Accepting an arbitrary
     number would let a client lock the group for a year by accident. */
  const allowed = [0, 10, 30, 60, 300, 900, 3600];
  const seconds = allowed.includes(Number(req.body && req.body.seconds)) ? Number(req.body.seconds) : 0;
  db.prepare('UPDATE chats SET slow_mode = ? WHERE id = ?').run(seconds, chatId);
  systemMessage(chatId, seconds ? 'Slow mode is on: one message every ' + (seconds >= 60 ? Math.round(seconds / 60) + ' min' : seconds + ' s') : 'Slow mode is off');
  emitChatUpdated(chatId);
  res.json({ ok: true, slowMode: seconds });
});

app.post('/api/chats/:id/topics-enabled', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  if (!canModerate(chat, mem)) return res.status(403).json({ error: 'Admins only' });
  if (chat.type !== 'group') return res.status(400).json({ error: 'Topics are for groups' });
  const enabled = !!req.body.enabled;
  db.prepare('UPDATE chats SET topics_enabled = ? WHERE id = ?').run(enabled ? 1 : 0, chatId);
  if (enabled && !db.prepare('SELECT 1 FROM topics WHERE chat_id = ?').get(chatId)) {
    db.prepare('INSERT INTO topics(chat_id,title,icon,created_by,created_at) VALUES(?,?,?,?,?)')
      .run(chatId, 'General', '💬', req.user.id, now());
  }
  systemMessage(chatId, enabled ? 'Topics enabled' : 'Topics disabled');
  emitChatUpdated(chatId);
  res.json({ ok: true, topicsEnabled: enabled, chat: chatPayload(chatId, req.user.id) });
});

app.post('/api/chats/:id/live', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  if (!canModerate(chat, mem)) return res.status(403).json({ error: 'Admins only' });
  if (chat.type !== 'channel') return res.status(400).json({ error: 'Live streams are for channels' });
  const live = !!req.body.live;
  db.prepare('UPDATE chats SET live = ? WHERE id = ?').run(live ? 1 : 0, chatId);
  systemMessage(chatId, live ? 'Live stream started' : 'Live stream ended');
  emitChatUpdated(chatId);
  res.json({ ok: true, live, chat: chatPayload(chatId, req.user.id) });
});

/* Link a channel to a discussion group, or unlink it. The group must be a chat the owner can
   moderate and must not be a channel itself (channels cannot hold a comment thread). A post
   made while linked is mirrored into the group, so the link is one field, not a second feed. */
app.post('/api/chats/:id/linked', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  const mem = membership(chatId, req.user.id);
  if (!chat || !mem) return res.status(404).json({ error: 'Chat not found' });
  if (chat.type !== 'channel') return res.status(400).json({ error: 'Only a channel has a discussion group' });
  if (!canModerate(chat, mem)) return res.status(403).json({ error: 'Admins only' });
  const raw = req.body.linkedChatId;
  if (raw === null || raw === undefined || raw === 0 || raw === '') {
    db.prepare('UPDATE chats SET linked_chat_id = NULL WHERE id = ?').run(chatId);
    emitChatUpdated(chatId);
    return res.json({ ok: true, linkedChatId: null, chat: chatPayload(chatId, req.user.id) });
  }
  const targetId = Number(raw);
  const target = db.prepare('SELECT * FROM chats WHERE id = ?').get(targetId);
  const targetMem = membership(targetId, req.user.id);
  if (!target || !targetMem) return res.status(404).json({ error: 'Group not found' });
  if (target.type === 'channel' || target.type === 'dm' || target.type === 'self') {
    return res.status(400).json({ error: 'Discussion needs a group' });
  }
  if (!canModerate(target, targetMem)) return res.status(403).json({ error: 'You must admin the group' });
  if (targetId === chatId) return res.status(400).json({ error: 'A channel cannot discuss into itself' });
  db.prepare('UPDATE chats SET linked_chat_id = ? WHERE id = ?').run(targetId, chatId);
  emitChatUpdated(chatId);
  res.json({ ok: true, linkedChatId: targetId, chat: chatPayload(chatId, req.user.id) });
});

/* The comment thread for one channel post: the mirror message plus its replies, in order. It
   is a normal history page from the group, so the client renders it with the same code. */
app.get('/api/messages/:id/discussion', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const post = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!post || post.deleted_at) return res.status(404).json({ error: 'Message not found' });
  if (!membership(post.chat_id, req.user.id)) return res.status(403).json({ error: 'Not a member' });
  const chat = db.prepare('SELECT linked_chat_id FROM chats WHERE id = ?').get(post.chat_id);
  if (!chat || !chat.linked_chat_id) return res.json({ chatId: null, messages: [] });
  const groupId = chat.linked_chat_id;
  /* Posting the comment is joining the discussion, which needs a seat in the group. A reader
     who is not in it gets the channel post's link but no thread. */
  if (!membership(groupId, req.user.id)) {
    return res.json({ chatId: groupId, joined: false, messages: [], postId: id });
  }
  const mirror = db
    .prepare('SELECT * FROM messages WHERE discussion_of = ? AND chat_id = ? AND deleted_at IS NULL')
    .get(id, groupId);
  if (!mirror) return res.json({ chatId: groupId, joined: true, messages: [], postId: id });
  const rows = db
    .prepare('SELECT * FROM messages WHERE chat_id = ? AND (id = ? OR reply_to = ?) AND deleted_at IS NULL ORDER BY seq ASC LIMIT 200')
    .all(groupId, mirror.id, mirror.id);
  res.json({
    chatId: groupId,
    joined: true,
    postId: id,
    mirrorId: mirror.id,
    messages: rows.map((row) => serializeMessage(row, req.user.id)),
  });
});

/* Joining the discussion group of a channel you already read. Telegram shows a "Join group"
   button instead of an invite link, because the group is a companion to something the person
   already has access to; the seat is a normal member seat from then on. */
app.post('/api/chats/:id/discussion/join', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  if (!chat || !membership(chatId, req.user.id)) return res.status(404).json({ error: 'Chat not found' });
  if (!chat.linked_chat_id) return res.status(400).json({ error: 'This channel has no discussion group' });
  const groupId = chat.linked_chat_id;
  const group = db.prepare('SELECT * FROM chats WHERE id = ?').get(groupId);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const existing = membership(groupId, req.user.id);
  if (!existing) {
    db.prepare('INSERT INTO chat_members(chat_id,user_id,role,joined_at) VALUES(?,?,?,?)')
      .run(groupId, req.user.id, 'member', now());
    systemMessage(groupId, userById(req.user.id).display_name + ' joined the group');
    emitChatUpdated(groupId);
  }
  attachSocketsToChat(groupId, [req.user.id]);
  io.to('user:' + req.user.id).emit('chat:updated', chatPayload(groupId, req.user.id));
  res.json({ ok: true, chatId: groupId, chat: chatPayload(groupId, req.user.id) });
});

/* A channel view counter. One increment per message per viewer, recorded in media_views so
   refreshing a chat does not inflate it. */
app.post('/api/messages/:id/view', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!msg || msg.deleted_at) return res.status(404).json({ error: 'Message not found' });
  if (!membership(msg.chat_id, req.user.id)) return res.status(403).json({ error: 'Not a member' });
  const chat = db.prepare('SELECT type FROM chats WHERE id = ?').get(msg.chat_id);
  if (!chat || chat.type !== 'channel') return res.json({ ok: true, views: msg.views || 0 });
  if (msg.sender_id === req.user.id) return res.json({ ok: true, views: msg.views || 0, own: true });
  db.prepare('UPDATE messages SET views = views + 1 WHERE id = ? AND NOT EXISTS (SELECT 1 FROM media_views WHERE media_id = ? AND user_id = ?)')
    .run(id, 'view-msg-' + id, req.user.id);
  db.prepare('INSERT OR IGNORE INTO media_views(media_id,user_id,viewed_at) VALUES(?,?,?)')
    .run('view-msg-' + id, req.user.id, now());
  const views = db.prepare('SELECT views FROM messages WHERE id = ?').get(id).views;
  res.json({ ok: true, views });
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
    .prepare(
      `SELECT message_id FROM pins WHERE chat_id = ?
         AND message_id NOT IN (SELECT message_id FROM hidden_messages WHERE user_id = ?)
        ORDER BY pinned_at DESC LIMIT 10`
    )
    .all(chat.id, req.user.id)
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
  /* Admins manage admins; only the owner can touch the owner's own row (and that is refused
     below), which keeps a newly promoted admin from demoting the person who promoted them. */
  if (!canModerate(chat, mem)) return res.status(403).json({ error: 'Admins only' });
  if (targetId === req.user.id) return res.status(400).json({ error: 'Cannot change own role' });
  const target = membership(chatId, targetId);
  if (!target) return res.status(404).json({ error: 'Not a member' });
  /* The owner is the one fixed point of the hierarchy. Without this an admin could demote or
     restrict the person who created the group, and could even strip the owner role entirely. */
  if (target.role === 'owner') return res.status(400).json({ error: 'The owner cannot be changed' });
  /* An admin title ("Mom", "Dad") and a restriction set. Both are independent of the role:
     a member with a title is still a member, and an admin cannot be restricted. */
  if (req.body.customTitle !== undefined) {
    const title = cleanText(req.body.customTitle, 16) || null;
    db.prepare('UPDATE chat_members SET custom_title = ? WHERE chat_id = ? AND user_id = ?')
      .run(title, chatId, targetId);
  }
  if (req.body.restrictions !== undefined) {
    const restrictions = normaliseRestrictions(req.body.restrictions);
    db.prepare('UPDATE chat_members SET restrictions = ? WHERE chat_id = ? AND user_id = ?')
      .run(JSON.stringify(restrictions), chatId, targetId);
  }
  if (req.body.role !== undefined) {
    const role = req.body.role === 'admin' ? 'admin' : 'member';
    db.prepare('UPDATE chat_members SET role = ? WHERE chat_id = ? AND user_id = ?').run(role, chatId, targetId);
    /* Promoting clears restrictions, because the whole point of an admin is that they can
       do the things a restricted member cannot. */
    if (role === 'admin') {
      db.prepare("UPDATE chat_members SET restrictions = '{}' WHERE chat_id = ? AND user_id = ?").run(chatId, targetId);
    }
  }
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
  const base =
    `SELECT * FROM messages WHERE chat_id = ? AND deleted_at IS NULL
     AND id NOT IN (SELECT message_id FROM hidden_messages WHERE user_id = ?)`;

  /* `around=<id>` returns a window centred on one message, so a notification for a message
     from last Tuesday opens where it was written instead of at the newest page. It is two
     queries (half the page either side) because SQLite cannot window backwards inside one
     ORDER BY without a subquery that costs more than the second statement. */
  const aroundId = Number(req.query.around) || 0;
  if (aroundId > 0) {
    const anchor = db
      .prepare(`SELECT seq FROM messages WHERE id = ? AND chat_id = ? AND deleted_at IS NULL`)
      .get(aroundId, chatId);
    if (!anchor) return res.status(404).json({ error: 'Message not found' });
    const half = Math.max(4, Math.floor(limit / 2));
    const older = db
      .prepare(base + ' AND seq <= ? ORDER BY seq DESC LIMIT ?')
      .all(chatId, req.user.id, anchor.seq, half)
      .reverse();
    const newer = db
      .prepare(base + ' AND seq > ? ORDER BY seq ASC LIMIT ?')
      .all(chatId, req.user.id, anchor.seq, limit - half);
    const rows = older.concat(newer).slice(0, limit);
    return res.json({
      messages: rows.map((row) => serializeMessage(row, req.user.id)),
      /* `hasMore` keeps its meaning everywhere: more history *above* this window. */
      hasMore: older.length === half,
      hasNewer: newer.length === limit - half,
      anchor: aroundId,
    });
  }

  const params = [chatId, req.user.id];
  let sql = base;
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
      quiz: req.body.quiz,
      correctOption: req.body.correctOption,
      explanation: req.body.explanation,
      closeAt: req.body.closeAt,
      entities: req.body.entities,
      effect: req.body.effect,
      silent: req.body.silent,
      hiddenSender: req.body.hiddenSender,
      quoteText: req.body.quoteText,
      albumId: req.body.albumId,
      viewOnce: req.body.viewOnce,
      spoiler: req.body.spoiler,
      topicId: req.body.topicId,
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
  /* A timed poll stops accepting votes at its close time; the row stays so the result is
     still readable. A quiz accepts exactly one answer and never lets it be taken back — the
     point of a quiz is that the answer is final. */
  if (poll.close_at && poll.close_at <= now()) {
    return res.status(400).json({ error: 'This poll is closed' });
  }
  if (poll.quiz) {
    const existing = db
      .prepare('SELECT 1 FROM poll_votes WHERE message_id = ? AND user_id = ?')
      .get(id, req.user.id);
    if (existing) return res.status(400).json({ error: 'A quiz answer cannot be changed' });
    db.prepare('INSERT INTO poll_votes(message_id,option_id,user_id,created_at) VALUES(?,?,?,?)')
      .run(id, option.id, req.user.id, now());
    const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
    emitMessage(msg.chat_id, 'message:updated', row);
    return res.json({
      message: serializeMessage(row, req.user.id),
      correct: Number(poll.correct_option) === Number(option.position),
    });
  }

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
  /* An edit to the newest message is also an edit to the chat-list preview. Nothing else
     refreshed that row, so it kept showing the old text until a reload. */
  emitChatUpdated(msg.chat_id);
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
    /* The pin drawer and the unread badge are computed from the tables directly, so hiding a
       message has to refresh both for this device. Nothing is sent to the room: the message
       stays visible to everybody else. */
    emitPins(msg.chat_id);
    const updated = chatPayload(msg.chat_id, req.user.id);
    if (updated) io.to('user:' + req.user.id).emit('chat:updated', updated);
    return res.json({ ok: true, scope: 'me' });
  }
  if (msg.sender_id !== req.user.id && !canModerate(chat, mem)) {
    return res.status(403).json({ error: 'Cannot delete this message' });
  }
  db.prepare('UPDATE messages SET deleted_at = ?, text = NULL, media_id = NULL WHERE id = ?').run(now(), id);
  db.prepare('DELETE FROM reactions WHERE message_id = ?').run(id);
  db.prepare('DELETE FROM pins WHERE message_id = ?').run(id);
  emitPins(msg.chat_id);
  io.to('chat:' + msg.chat_id).emit('message:deleted', { chatId: msg.chat_id, messageId: id });
  /* The chat list preview, the unread badge and the pin count all read the tables directly.
     The client can only fall back to what it has loaded, which may be nothing, so the fresh
     row for every member is what keeps the row showing the previous message. */
  emitChatUpdated(msg.chat_id);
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
    /* The same per-viewer hide list the drawer and the socket event use, so the answer to a
       pin tap cannot put a message back that this reader deleted for themselves. */
    pins: db
      .prepare(
        `SELECT message_id FROM pins WHERE chat_id = ?
           AND message_id NOT IN (SELECT message_id FROM hidden_messages WHERE user_id = ?)
          ORDER BY pinned_at DESC LIMIT 10`
      )
      .all(msg.chat_id, req.user.id)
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
  /* The "Forwarded messages" privacy row means "who may forward what I send". Without this
     check the setting was cosmetic and anyone could re-send a message the author had marked
     contacts-only or nobody. Your own messages are always yours to forward. */
  if (msg.sender_id !== req.user.id && !canSee(userById(msg.sender_id), 'forwards', req.user.id)) {
    return res.status(403).json({ error: 'This message cannot be forwarded' });
  }
  const originalMedia = msg.media_id ? db.prepare('SELECT * FROM media WHERE id = ?').get(msg.media_id) : null;
  if (originalMedia && originalMedia.view_once && originalMedia.owner_id !== req.user.id) {
    return res.status(403).json({ error: 'View-once media cannot be forwarded' });
  }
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
      ...publicUserFor(u, req.user.id),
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

  /* Shared media across the chats both people belong to, grouped for the profile tabs.
     Voice notes and music are separate tabs in Telegram, so `kind` decides between them rather
     than routing every audio file into Voice.
     View-once attachments are deliberately absent: the profile grid is a second, permanent
     door to the same bytes, and opening it there never burns the view, so a photo meant to be
     seen once could be replayed forever. Messages the viewer deleted for themselves are
     likewise skipped, because the profile should not resurrect them. */
  const mediaRows = db
    .prepare(
      `SELECT m.kind, m.id, m.mime, m.name, m.duration, m.waveform, msg.created_at
         FROM messages msg
         JOIN media m ON m.id = msg.media_id
         JOIN chat_members cm ON cm.chat_id = msg.chat_id AND cm.user_id = ?
        WHERE msg.sender_id = ? AND msg.deleted_at IS NULL
          AND (m.view_once = 0 OR m.view_once IS NULL)
          AND msg.id NOT IN (SELECT message_id FROM hidden_messages WHERE user_id = ?)
        ORDER BY msg.created_at DESC LIMIT 400`
    )
    .all(req.user.id, id, req.user.id);
  const bucket = { photo: [], video: [], voice: [], music: [], gif: [], file: [] };
  /* `gif` is a stored kind of its own, and an animated GIF can also arrive as an ordinary image
     upload, so the mime decides as well as the kind. Order matters: GIF is checked before the
     plain image branch, or every animation lands in Photos. */
  const bucketOf = (kind, mime) => {
    if (kind === 'gif' || mime === 'image/gif') return 'gif';
    if (kind === 'sticker' || kind === 'image') return 'photo';
    if (kind === 'video' || kind === 'video_note') return 'video';
    if (kind === 'voice') return 'voice';
    if (kind === 'audio') return 'music';
    return 'file';
  };
  for (const row of mediaRows) {
    const key = bucketOf(row.kind, String(row.mime || ''));
    if (bucket[key].length < 48) {
      bucket[key].push({
        id: row.id, url: '/media/' + row.id, kind: row.kind, mime: row.mime,
        name: row.name, duration: row.duration, createdAt: row.created_at,
      });
    }
  }

  /* Links the person posted in a chat the viewer also belongs to. Taken from the stored
     entities so a formatted `[label](url)` counts too, and de-duplicated by URL so one link
     reposted five times is one row. */
  const links = [];
  const seenLinks = new Set();
  const linkRows = db
    .prepare(
      `SELECT msg.text, msg.entities, msg.created_at
         FROM messages msg
         JOIN chat_members cm ON cm.chat_id = msg.chat_id AND cm.user_id = ?
        WHERE msg.sender_id = ? AND msg.deleted_at IS NULL AND msg.type = 'text'
          AND msg.id NOT IN (SELECT message_id FROM hidden_messages WHERE user_id = ?)
        ORDER BY msg.created_at DESC LIMIT 200`
    )
    .all(req.user.id, id, req.user.id);
  for (const row of linkRows) {
    let ents = null;
    if (row.entities) { try { ents = JSON.parse(row.entities); } catch (err) { ents = null; } }
    const found = [];
    if (Array.isArray(ents)) {
      for (const e of ents) {
        if (e && e.type === 'link' && e.url) found.push(String(e.url));
      }
    }
    if (!found.length) {
      const re = /https?:\/\/[^\s<>"')]+/g;
      let hit;
      while ((hit = re.exec(String(row.text || ''))) !== null) found.push(hit[0]);
    }
    for (const url of found) {
      if (seenLinks.has(url) || links.length >= 48) continue;
      seenLinks.add(url);
      links.push({ url, createdAt: row.created_at });
    }
  }

  /* Highlights (permanent stories) belong on the profile, so they get their own tab. They
     follow the same global and per-story privacy rules as the stories endpoint: a preview
     must not show a cover or a count from a story this viewer cannot see. */
  const stories = canSee(user, 'stories', req.user.id)
    ? db
        .prepare('SELECT * FROM story_highlights WHERE user_id = ? ORDER BY created_at DESC LIMIT 24')
        .all(id)
        .map((h) => {
          const items = highlightItemsFor(h.id, req.user.id);
          if (!items.length) return null;
          return {
            id: h.id,
            title: h.title,
            coverUrl: items[0].media_id ? '/media/' + items[0].media_id : null,
            count: items.length,
          };
        })
        .filter(Boolean)
    : [];

  res.json({
    user: publicUserFor(user, req.user.id),
    directChatId: dm ? dm.id : null,
    sharedChats: shared,
    media: bucket,
    links,
    stories,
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

/* Per-chat wallpaper. Telegram scopes this to the chat and shows it to both sides, so it
   lives on the chat row rather than in localStorage. Any member may set it; the last one
   wins, which is the same rule Telegram uses for a shared background. */
app.post('/api/chats/:id/wallpaper', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  if (!chat || !membership(chatId, req.user.id)) return res.status(404).json({ error: 'Chat not found' });
  const raw = req.body && req.body.wallpaper;
  let value = null;
  if (raw && typeof raw === 'object') {
    /* Either a known preset id or an explicit CSS gradient. Both are validated here because
       the string is injected into a style attribute for every member of the chat. */
    if (raw.id) {
      if (!/^[a-z0-9-]{1,24}$/.test(String(raw.id))) return res.status(400).json({ error: 'Unknown wallpaper' });
      value = { id: String(raw.id) };
    } else if (raw.css) {
      const css = String(raw.css);
      if (css.length > 600 || !/^(linear|radial|conic)-gradient\(/i.test(css)) {
        return res.status(400).json({ error: 'Only gradient backgrounds are accepted' });
      }
      /* A gradient built only from colours, stops and directions has no quotes, semicolons
         or url(). The function names and their parentheses are stripped first, so the closing
         paren of a legitimate `linear-gradient(...)` is not mistaken for a stray bracket. */
      const body = css.replace(/\b(linear|radial|conic)-gradient\(/gi, '').replace(/\)/g, '');
      if (/["';]|url\s*:|expression|\(/i.test(body)) {
        return res.status(400).json({ error: 'Only gradient backgrounds are accepted' });
      }
      const dim = Number(raw.dim);
      value = { css, dim: Number.isFinite(dim) ? Math.min(Math.max(dim, 0), 1) : 0.5 };
    }
  }
  db.prepare('UPDATE chats SET wallpaper = ? WHERE id = ?').run(value ? JSON.stringify(value) : null, chatId);
  const payload = chatPayload(chatId, req.user.id);
  /* Everybody in the chat sees the change without re-opening it. */
  io.to('chat:' + chatId).emit('chat:updated', payload);
  res.json({ ok: true, wallpaper: value, chat: payload });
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
  /* Pins point at messages, so clearing the history has to clear the board too. Otherwise a
     pinned bubble that no longer exists stayed at the top of the chat forever. */
  db.prepare('DELETE FROM pins WHERE chat_id = ?').run(chatId);
  emitPins(chatId);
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
        WHERE chat_id = ? AND deleted_at IS NULL AND text LIKE ? ESCAPE '\\'
          AND id NOT IN (SELECT message_id FROM hidden_messages WHERE user_id = ?)
        ORDER BY seq DESC LIMIT 50`
    )
    .all(chatId, '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%', req.user.id);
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
     upgrade. Only the server's own host and the native app origins may open a socket:
     an arbitrary website can no longer subscribe to a family's events just by connecting. */
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    if (!origin) return callback(null, true);
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    let sameHost = false;
    try { sameHost = new URL(origin).host === host; } catch (err) { sameHost = false; }
    const allowed = EXTRA_ORIGINS.includes('*') ||
      EXTRA_ORIGINS.includes(origin) ||
      EXTRA_ORIGINS.includes(host) ||
      isNativeOrigin(origin) ||
      sameHost;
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
      const u = callUser(userById(p.user_id));
      return {
        id: p.user_id,
        state: p.state,
        joinedAt: p.joined_at,
        leftAt: p.left_at,
        /* Group call tiles paint a photo, so the projection has to carry the avatar URL.
           It deliberately does not carry `online`: that field was never read by the call UI
           and leaked presence to every participant regardless of the last-seen setting. */
        username: u ? u.username : null,
        displayName: u ? u.displayName : 'Deleted',
        deleted: !u,
        color: u ? u.color : '#555',
        avatarUrl: u ? u.avatarUrl : null,
        status: u ? u.status : null,
        badge: u ? u.badge : null,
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

/* A call payload travels to every participant, so it must not carry profile fields that are
   private to one viewer. The call UI only needs identity and paint data; last seen, online,
   the birthday card and the owner-only stealth flag stay on the profile endpoint where they
   can be filtered per viewer. */
function callUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    color: row.color,
    avatarUrl: row.avatar_media_id ? '/media/' + row.avatar_media_id : null,
    status: statusFor(row),
    badge: BADGE_IDS.has(row.badge) ? row.badge : null,
  };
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
    caller: callUser(userById(call.caller_id)),
    callee: call.callee_id ? callUser(userById(call.callee_id)) : null,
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
    if (event === 'call:ended') {
      nativeSend(uid, 'call-ended', { callId: id, reason: (extra && extra.reason) || 'ended' });
    }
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
  broadcastPresence(uid, true, now());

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
        quiz: payload && payload.quiz,
        correctOption: payload && payload.correctOption,
        explanation: payload && payload.explanation,
        closeAt: payload && payload.closeAt,
        entities: payload && payload.entities,
        effect: payload && payload.effect,
        silent: payload && payload.silent,
        hiddenSender: payload && payload.hiddenSender,
        quoteText: payload && payload.quoteText,
        albumId: payload && payload.albumId,
        viewOnce: payload && payload.viewOnce,
        spoiler: payload && payload.spoiler,
        topicId: payload && payload.topicId,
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
      /* The privacy matrix has a "Voice & video calls" row. It was stored and shown but never
         consulted, so "Nobody" still rang. It governs direct calls; a group call is a room
         people are already in, and its invitations are not a personal call from one person. */
      if (chat.type === 'dm' && !canSee(userById(others[0]), 'calls', uid)) {
        return fail('This person does not accept calls from you');
      }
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
         into the void for 35 s. For a group, one reachable device is enough to start. A native
         Android background watcher counts as reachable even when no socket is connected. */
      const reachable = others.some((id) =>
        isOnline(id) || pushSubscriptionsFor(id).length || nativeWatcherCount(id) > 0);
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
        nativeSend(other, 'call', nativeCallEvent(call, other, chat));
        const ru = userLanguage(other) === 'ru';
        sendPushToUser(other, {
          title: kind === 'video'
            ? (ru ? 'Входящий видеозвонок' : 'Incoming video call')
            : (ru ? 'Входящий звонок' : 'Incoming call'),
          body: (user.display_name || 'Nest') + (ru ? ' звонит' : ' is calling') +
            (chat.type === 'group' ? ' · ' + (chat.title || (ru ? 'Группа' : 'Group')) : ''),
          tag: 'nest-call-' + id,
          chatId,
          callId: id,
          kind,
          icon: '/icon-192.png',
          acceptLabel: ru ? 'Ответить' : 'Answer',
          declineLabel: ru ? 'Отклонить' : 'Decline',
          lang: ru ? 'ru' : 'en',
          timestamp: Date.now(),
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
      broadcastPresence(uid, false, t);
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
     /api/version reports, or every open tab insists a new version is waiting. `filePath` is the
     shell itself, so a change to either file invalidates the rendered copy. */
  /* The key is the build id itself, so any file in shellBuildHash() invalidates the rendered
     copy and the `?v=` on /app.js can never disagree with /api/version. */
  const key = filePath + ':' + stat.mtimeMs + ':' + stat.size + ':' + shellBuildHash();
  const hit = shellCache.get(key);
  if (hit) return hit;
  let html = fs.readFileSync(filePath, 'utf8');
  try {
    /* The same value /api/version reports, so the bundle URL and the update check cannot
       disagree about which deploy this is. */
    const v = shellBuildHash();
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

/* Shareable folder links are handed out as `/folder/<code>`. That path is not a file, so it
   is translated into the one query form the app already understands and never becomes a
   404 — the code is validated by the API, not here. */
app.get('/folder/:code', (req, res) => {
  const code = String(req.params.code || '');
  if (!/^[A-Za-z0-9_-]{4,40}$/.test(code)) return res.status(404).send('Not found');
  res.redirect(302, '/?folder=' + encodeURIComponent(code));
});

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
/* A deployment that pulls from git has the release page and the checksums but not the
   gitignored binaries. Rather than answering "Cannot GET /apps/Nest-….exe", hand the exact
   package to the release host named in BUILD. The hash check on the client still decides
   whether the bytes are the right ones. */
app.get('/apps/:name', (req, res, next) => {
  const name = path.basename(String(req.params.name || ''));
  if (!name || name !== req.params.name) return res.status(400).send('Bad artifact name');
  const file = path.join(RELEASE_DIR, name);
  if (fs.existsSync(file)) return next();
  if (!releaseChecksums()[name]) return res.status(404).send('No such build');
  const url = releaseDownloadUrl(name);
  if (!url) return res.status(404).send('No builds here');
  res.setHeader('Cache-Control', 'no-store');
  return res.redirect(302, url);
});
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

  /* Expiring things. Self-destructing messages, stories past their TTL and abandoned upload
     sessions are all "delete the row and tell the room". One cheap pass a minute is enough
     for a family server and keeps the sweep independent of any request. */
  sweepExpired();
  const expiryTimer = setInterval(sweepExpired, 60 * 1000);
  expiryTimer.unref();
});

/* Soft-delete a message for everyone. The row stays so sequence numbers and reply targets do
   not shift, but the text and media reference are cleared and every client drops the bubble. */
function destroyMessage(row) {
  db.prepare(
    "UPDATE messages SET deleted_at = ?, text = NULL, media_id = NULL, entities = NULL WHERE id = ?"
  ).run(now(), row.id);
  /* An expired secret-chat message must stop attracting reactions and must leave the pin
     board, or the UI kept a dead bubble above live ones until a restart. */
  db.prepare('DELETE FROM reactions WHERE message_id = ?').run(row.id);
  const pin = db.prepare('DELETE FROM pins WHERE message_id = ?').run(row.id);
  io.to('chat:' + row.chat_id).emit('message:deleted', {
    chatId: row.chat_id,
    messageId: row.id,
  });
  if (Number(pin.changes) > 0) emitPins(row.chat_id);
  /* An expiring secret-chat message can be the newest one, so the list preview has to move on
     instead of keeping the vanished text. */
  emitChatUpdated(row.chat_id);
}

/* Whether any permanent row still points at a media file. The sweep uses it before deleting
   the media of an expired story; the storage clear-cache keeps the same references. */
function mediaReferenced(mediaId) {
  const checks = [
    'SELECT 1 FROM messages WHERE media_id = ? AND deleted_at IS NULL LIMIT 1',
    'SELECT 1 FROM scheduled_messages WHERE media_id = ? LIMIT 1',
    'SELECT 1 FROM users WHERE avatar_media_id = ? LIMIT 1',
    'SELECT 1 FROM chats WHERE avatar_media_id = ? LIMIT 1',
    'SELECT 1 FROM stickers WHERE media_id = ? LIMIT 1',
    'SELECT 1 FROM user_photos WHERE media_id = ? LIMIT 1',
    'SELECT 1 FROM custom_emoji WHERE media_id = ? LIMIT 1',
    'SELECT 1 FROM stories WHERE media_id = ? LIMIT 1',
    'SELECT 1 FROM story_highlights WHERE cover_media_id = ? LIMIT 1',
    'SELECT 1 FROM users WHERE pinned_track_media_id = ? LIMIT 1',
  ];
  if (checks.some((sql) => !!db.prepare(sql).get(mediaId))) return true;
  /* A legacy sticker-pack cover was stored as a /media/ URL rather than a bare id. */
  return !!db
    .prepare('SELECT 1 FROM sticker_packs WHERE cover_url = ? OR cover_url = ? LIMIT 1')
    .get(mediaId, '/media/' + mediaId);
}

function sweepExpired() {
  try {
    const due = db
      .prepare('SELECT * FROM messages WHERE expires_at IS NOT NULL AND expires_at <= ? AND deleted_at IS NULL LIMIT 200')
      .all(now());
    for (const row of due) destroyMessage(row);
  } catch (err) { console.warn('[sweep] messages', err.message); }
  try {
    /* A story that a highlight references is kept after expiry: the highlight is the
       permanent copy. Every rail query filters on expires_at, so a kept row never appears as
       a live story. Unreferenced stories are deleted for real, and their media goes with them
       when no other row uses it. */
    const gone = db
      .prepare(
        `SELECT id, media_id FROM stories s
          WHERE s.expires_at <= ?
            AND NOT EXISTS (SELECT 1 FROM story_highlight_items hi WHERE hi.story_id = s.id)`
      )
      .all(now());
    for (const row of gone) {
      db.prepare('DELETE FROM stories WHERE id = ?').run(row.id);
      if (!row.media_id || mediaReferenced(row.media_id)) continue;
      const media = db.prepare('SELECT * FROM media WHERE id = ?').get(row.media_id);
      if (!media) continue;
      try {
        const file = mediaPath(media);
        if (file) fs.unlinkSync(file);
      } catch (err) { /* already gone */ }
      try { fs.unlinkSync(thumbPath(media)); } catch (err) { /* no thumbnail */ }
      db.prepare('DELETE FROM media WHERE id = ?').run(media.id);
    }
  } catch (err) { console.warn('[sweep] stories', err.message); }
  try {
    /* An upload that has been idle for a day will never be resumed; its partial bytes are
       the one thing here that can genuinely fill a phone's disk. */
    const stale = db.prepare('SELECT id FROM upload_sessions WHERE updated_at < ?').all(now() - 24 * 3600 * 1000);
    for (const row of stale) {
      const file = partialPath(row.id);
      try { if (file) fs.unlinkSync(file); } catch (err) { /* already gone */ }
      db.prepare('DELETE FROM upload_sessions WHERE id = ?').run(row.id);
    }
  } catch (err) { console.warn('[sweep] uploads', err.message); }
}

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
        albumId: row.album_id || null,
        viewOnce: !!row.view_once,
        topicId: row.topic_id || null,
        scheduledAt: null,
      });
    } catch (err) {
      db.prepare('DELETE FROM scheduled_messages WHERE id = ?').run(row.id);
      console.warn('[scheduled] dropped', row.id, err.message);
    }
  }
}
