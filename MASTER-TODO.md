# Nest — Master To-Do Plan (v6.1 → v6.2)

Prioritised, mapped to the files that change. `[x]` already landed, `[~]` partial, `[ ]` this round.

The project already ships: zero-flicker messaging, rich formatting, effects, pinned messages,
folders/archive/drafts/Saved Messages, profiles + statuses + profile cards + per-chat wallpaper,
global search, active sessions, group mesh calls, audio routing, and the Android/Electron shells.
This plan closes the rest of the Telegram + Premium surface.

## Priority 0 — correctness and data safety

| # | Task | Files | State |
|---|------|-------|-------|
| 0.1 | Additive-only migrations for every new table/column; old `data/` opens unchanged | `server.js` | [x] |
| 0.2 | New API test suite covering every new endpoint | `tests/premium.mjs`, `tests/run-all.sh` | [x] |
| 0.3 | `node --check` on server/app/sw and a full green `run-all.sh` | — | [x] |

## Section 1 — Native packaging & deep links

| # | Task | Files | State |
|---|------|-------|-------|
| 1.1 | Deep-link grammar `nest://chat/:id[/:msg]`, `call/:id`, `story/[:uid]`, `t/:username`, `@username`, `join/:code`, `folder/:code`, `share`; `?chat=`/`?call=`/`?story=`/`?t=`/`?join=`/`?folder=` | `public/app.js` `parseDeepLink`/`handleDeepLink`, `mobile/AndroidManifest.template.xml`, `desktop/main.js` | [x] |
| 1.2 | One parser shared by web, SW, Electron, Capacitor | `public/app.js`, `public/sw.js` | [x] |
| 1.3 | Android permissions: `BLUETOOTH_CONNECT`/`SCAN`, `FOREGROUND_SERVICE_CAMERA`, `USE_FULL_SCREEN_INTENT`, `READ_MEDIA_*`, `SCHEDULE_EXACT_ALARM`, share-sheet `SEND`/`SEND_MULTIPLE` | `mobile/AndroidManifest.template.xml` | [x] |
| 1.4 | Local notifications + full-screen incoming call + inline reply + mark-as-read via a Capacitor bridge; Web Push fallback | `mobile/native/android/java/ru/newvisual/nest/*`, `public/app.js` | [x] |
| 1.5 | Native `AudioManager` routing (earpiece/speaker/BT SCO/A2DP, fallback) | `mobile/native/android/java/ru/newvisual/nest/*`, `public/app.js` | [x] |
| 1.6 | Hardware back button → close sheet/modal/chat | `mobile/native/android/java/ru/newvisual/nest/*`, `public/app.js` | [x] |
| 1.7 | Share-sheet target → `nest://share` → file picker into a chat | manifest + `public/app.js` | [x] |
| 1.8 | Electron tray badge, dock/taskbar count, global shortcuts, autostart, native notifications | `desktop/main.js`, `desktop/preload.js` | [x] |
| 1.9 | App Links verification `/ .well-known/assetlinks.json` | `server.js` | [x] |

## Section 2 — Premium features (free for all)

| # | Task | Files | State |
|---|------|-------|-------|
| 2.1 | **Stories**: tables, ring row, viewer with progress bars, privacy, TTL 6/12/24/48 h, viewer list + reactions, highlights; **stealth as a viewer preference** (`users.story_stealth`, honoured by `/view` and `/vote`) | `server.js`, `public/app.js`, `public/index.html` | [x] |
| 2.2 | **Story editor**: photo, text overlay, draw, emoji sticker, place tag; **story poll** (`stories.poll_question/poll_a/poll_b` + `story_poll_votes`, two options, tally and changeable vote) | `server.js`, `public/app.js`, `public/index.html` | [x] |
| 2.3 | 3 reactions per user (landed); custom animated emoji / sticker as reaction | `server.js`, `public/app.js` | [x] |
| 2.4 | **Custom animated emoji packs** inline in text/captions/polls | `server.js`, `public/app.js` | [x] |
| 2.5 | Emoji status | landed | [x] |
| 2.6 | Profile colours + patterns (landed); **profile badges** | `server.js`, `public/app.js` | [x] |
| 2.7 | Per-chat wallpaper shared by both sides | landed | [x] |
| 2.8 | Send with effect | landed | [x] |
| 2.9 | Voice/video-note → text via local `SpeechRecognition` | `public/app.js` | [x] |
| 2.10 | **2 GB chunked resumable uploads** + progress ring | `server.js`, `public/app.js` | [x] |
| 2.11 | 10 pins + 20 folders (landed); **shareable folder links** | `server.js`, `public/app.js` | [x] |
| 2.12 | **Tags in Saved Messages** | `server.js`, `public/app.js` | [x] |
| 2.13 | No ads / priority socket | landed | [x] |

## Section 3 — Core messaging & media

| # | Task | Files | State |
|---|------|-------|-------|
| 3.1 | Zero-flicker state sync | landed | [x] |
| 3.2 | Rich formatting | landed | [x] |
| 3.3 | Quote a substring | landed | [x] |
| 3.4 | Forward (hide sender, strip caption) | landed | [x] |
| 3.5 | Scheduled messages; **media scheduling** | `public/app.js` | [x] |
| 3.6 | Silent messages | landed | [x] |
| 3.7 | Multiple pinned (cap 10) | landed | [x] |
| 3.8 | Voice/video note UX | landed | [x] |
| 3.9 | View-once (landed); **album mosaic grid + spoiler media** | `public/app.js`, `public/index.html` | [x] |
| 3.10 | Sticker Studio + animated import | landed | [x] |

## Section 4 — Chat architecture

| # | Task | Files | State |
|---|------|-------|-------|
| 4.1 | **Secret chats**: TTL 1 s…1 week + screenshot notice | `server.js`, `public/app.js` | [x] |
| 4.2 | **Admin titles + restrictions** (media/stickers/links/polls) | `server.js`, `public/app.js` | [x] |
| 4.3 | **Slow mode** | `server.js`, `public/app.js` | [x] |
| 4.4 | **Invite links** (expiring, approval) | `server.js`, `public/app.js` | [x] |
| 4.5 | **Forum topics** | `server.js`, `public/app.js` | [x] |
| 4.6 | Polls (landed); **quiz + explanation + timed close** | `server.js`, `public/app.js` | [x] |
| 4.7 | **Channel view counters + linked discussion**: `chats.linked_chat_id`, `POST /api/chats/:id/linked`, mirror via `messages.discussion_of`, `/api/messages/:id/discussion`, comment button + thread modal, `POST /api/chats/:id/discussion/join` | `server.js`, `public/app.js`, `public/index.html` | [x] |
| 4.8 | Live streams = capped mesh, labelled | `server.js`, `public/app.js` | [x] |
| 4.9 | Folders/archive/drafts/Saved Messages | landed | [x] |

## Section 5 — Profiles, contacts, settings

| # | Task | Files | State |
|---|------|-------|-------|
| 5.1 | **Avatar gallery** (multiple photos) | `server.js`, `public/app.js` | [x] |
| 5.2 | Birthday + animation | landed | [x] |
| 5.3 | Pinned profile music + mini-player | landed | [x] |
| 5.4 | Shared media tabs: Media/Stories/Files/Music/Voice/Links/GIFs/Members | `server.js`, `public/app.js` | [x] |
| 5.5 | A–Z directory with a sticky jump rail (one button per letter, scrolls the list) | `public/app.js`, `public/index.html` | [x] |
| 5.6 | Global search + jump-to-date | landed | [x] |
| 5.7 | **Privacy matrix** (phone/last-seen/photos/calls/forwards/birthday; everybody/contacts/nobody + exceptions) | `server.js`, `public/app.js` | [x] |
| 5.8 | **2FA cloud password + passcode/biometric lock** | `server.js`, `public/app.js` | [x] |
| 5.9 | Active sessions | landed | [x] |
| 5.10 | **Notification tones, vibration, per-chat exceptions** | `public/app.js`, `public/index.html` | [x] |
| 5.11 | **Storage usage + cache cleanup + auto-download rules** (`nest_autodownload`: photos / voice / video / files per Wi-Fi vs mobile, size cap, tap-to-load placeholder and `repaintHistory`) | `server.js`, `public/app.js`, `public/index.html` | [x] |
| 5.12 | Themes/AMOLED/accent/typography | landed | [x] |

## Section 6 — Audio routing & calls

| # | Task | Files | State |
|---|------|-------|-------|
| 6.1 | `enumerateDevices` + `devicechange` + native AudioManager | landed | [x] |
| 6.2 | Earpiece/speaker/wired/BT + fallback | landed | [x] |
| 6.3 | Lock-screen incoming call + Media Session | `public/app.js`, native bridge | [x] |
| 6.4 | Group mesh, grid, active glow, flip, screen share; **in-call reactions** | `public/app.js` | [x] |
| 6.4b | **Real Picture-in-Picture** — a Document PiP window (remote video or avatar, live timer, mute, hang-up), the element PiP fallback for browsers without it, and Android `PictureInPictureParams` with auto-enter on Home. The in-page `#pipCall` card stays as the in-app minimise. | `public/app.js`, `mobile/native/android/java/ru/newvisual/nest/*`, `mobile/AndroidManifest.template.xml`, `tests/call.mjs` | [x] |

## Section 7 — Phone hosting

| # | Task | Files | State |
|---|------|-------|-------|
| 7.1 | SQLite WAL + checkpoint tuning | landed | [x] |
| 7.2 | Chunked uploads → no big RAM spike | `server.js` | [x] |
| 7.3 | **Server-side thumbnailing** for images / poster frames | `server.js`, `/media/:id?thumb=1` | [x] |
| 7.4 | Idle RAM/CPU budget | landed | [x] |

## Execution waves

1. **Wave G — schema + stories** (0.1, 2.1, 2.2)
2. **Wave H — identity** (2.3, 2.4, 2.6, 2.12, 5.1, 5.4)
3. **Wave I — chat architecture** (4.1–4.7, 3.5, 3.9)
4. **Wave J — privacy & settings** (5.7, 5.8, 5.10, 5.11)
5. **Wave K — media pipeline** (2.9, 2.10, 2.11, 7.3)
6. **Wave L — native shells & calls** (Section 1, 6.3, 6.4)

Every wave ships with checks in `tests/premium.mjs` and a green `run-all.sh`.

## Where each wave landed

| Wave | Shipped as |
|------|------------|
| G | `stories`, `story_views`, `story_highlights`, `story_highlight_items` + `/api/stories*`, the rail, the composer, the canvas editor and the viewer in `public/app.js` |
| H | `emoji_packs`, `custom_emoji`, `/api/emoji*`, badges, `user_photos`, shared-media tabs, `message_tags` |
| I | Secret-chat TTL, admin `custom_title`/`restrictions`, `slow_mode`, `invite_links`/`join_requests`, `topics`, `polls.quiz/correct_option/explanation/close_at` (+ quiz composer and verdict UI), channel views, linked discussion group, album/spoiler media, scheduled media |
| J | `/api/me/privacy` + the matrix, `/api/me/2fa`, `/api/me/passcode`, `/api/storage*`, per-device notification prefs, fingerprint unlock |
| K | Chunked `upload_sessions` (2 GB), `folder_links` + `/folder/:code`, local `SpeechRecognition` transcription, `ffmpeg` thumbnails served from `/media/:id?thumb=1`, auto-download rules + tap-to-load placeholder |
| L | `mobile/AndroidManifest.template.xml`, `mobile/native/android/java/ru/newvisual/nest/*`, `desktop/main.js` + `desktop/preload.js`, `/.well-known/assetlinks.json`, `/.well-known/apple-app-site-association` |

## Native checks

`tests/shells.mjs` parses `server.js`, `public/app.js`, `public/sw.js` and both `desktop/*.js`
files with `node --check`, then compiles the three Java sources with `javac` against the
platform `android.jar` and the Capacitor stubs in `tests/java-stubs/`. It finds the SDK through
`ANDROID_HOME`, `ANDROID_SDK_ROOT`, `mobile/android/local.properties`, or the SDK bundled with
Unity; without one it prints a skip rather than a false pass. The manifest check asserts that
the activity opts into Picture-in-Picture and is resizable. The Gradle build in `mobile/` is
still the final word on the APK. Everything the shells call into — the deep-link grammar, the
notification payloads, the audio routes, the share-sheet hand-off and the PiP mode change — is
exercised through the web app in `tests/premium.mjs` and `tests/call.mjs`.
