# Nest — Master Plan: Telegram-Parity + Premium, Native Shells

Status legend: `[x]` landed, `[~]` partial, `[ ]` to do.
Every line names the file(s) that change. No line depends on a new npm package in the
main app: `server.js` keeps exactly `express`, `socket.io`, `web-push`.

Constraints that shape everything below:

* Phone-hosted, Termux, SQLite WAL, one Node process. No media server, no SFU.
* Schema changes are additive only (`try { db.exec('ALTER TABLE …') } catch {}`), so an
  existing `data/` opens unchanged — verified by `tests/migtest.mjs`.
* No AI/LLM anywhere. "Transcribe" is the browser's local `SpeechRecognition`.
* Native binaries are built on a machine with the Android SDK / JDK 17; this repo holds
  the complete source and config so `npx cap add android` + `gradlew assembleDebug`
  produces the APK, and `electron-builder` produces the desktop installers.

---

## Section 1 — Native packaging & deep-linked push

| # | Task | Files |
|---|------|-------|
| 1.1 | Deep-link grammar `nest://chat/:id`, `nest://call/:id`, `nest://story/:uid`, `nest://t/:username`, `?chat=`/`?call=`/`?story=`/`?t=` | `public/app.js` (`boot`, `handleDeepLink`), `mobile/AndroidManifest.template.xml`, `desktop/main.js` (`open-url`, `second-instance`) |
| 1.2 | Unified link parser shared by web, SW, Electron, Capacitor | `public/app.js` `parseDeepLink()`; SW posts `{type:'open-chat'|'open-story'|'open-call'}` |
| 1.3 | Android manifest: `CAMERA`, `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`, `BLUETOOTH_CONNECT`/`SCAN`, `WAKE_LOCK`, `FOREGROUND_SERVICE(+MIC/MEDIA_PLAYBACK/CAMERA)`, `POST_NOTIFICATIONS`, `USE_FULL_SCREEN_INTENT`, `READ_MEDIA_IMAGES/VIDEO/AUDIO`, `VIBRATE`, `SCHEDULE_EXACT_ALARM`, share-sheet `SEND`/`SEND_MULTIPLE` filters | `mobile/AndroidManifest.template.xml` |
| 1.4 | Local notifications + full-screen incoming call + inline reply + Mark-as-read, via a small Capacitor plugin bridge; falls back to Web Push when absent | `mobile/native/android/java/ru/newvisual/nest/*`, `mobile/capacitor.config.json`, `public/app.js` `notifyMessage/notifyIncomingCall` |
| 1.5 | Native `AudioManager` routing bridge (earpiece/speaker/Bluetooth SCO/A2DP, auto-fallback on disconnect) | `mobile/native/android/java/ru/newvisual/nest/*`, `public/app.js` `setAudioOutput` |
| 1.6 | Hardware back button → `history.back`/close sheet/modal/chat | `mobile/native/android/java/ru/newvisual/nest/*`, `public/app.js` |
| 1.7 | Android Share Sheet target (media/files into a chat) | manifest `intent-filter` + `App.java` `onNewIntent` → `nest://share` |
| 1.8 | Electron: tray badge count, dock/taskbar `setBadgeCount`, `globalShortcut` (Ctrl+Shift+N new chat, Ctrl+Shift+M mute), autostart `app.setLoginItemSettings`, native notifications | `desktop/main.js`, `desktop/preload.js` |
| 1.9 | App Links verification file for the host | `server.js` route `/ .well-known/assetlinks.json` (config-driven) |

## Section 2 — Premium feature set (free for all)

| # | Task | Files |
|---|------|-------|
| 2.1 | **Stories**: tables `stories`, `story_views`, `story_highlights`, `story_highlight_items`; ring row above chat list; viewer with progress bars; privacy (all/selected/excluded); TTL 6/12/24/48 h; stealth mode; viewer list + reactions; save to highlights | `server.js` (`/api/stories*`), `public/app.js` `renderStoryRing/openStoryViewer/openStoryEditor`, `public/index.html` `.story-*` |
| 2.2 | **Story editor**: photo/video, text overlay, draw brush, sticker, location tag, poll/reaction sticker; canvas export | `public/app.js` `openStoryEditor` (reuse `STICKER_SIZE` canvas) |
| 2.3 | `[x]` **3 reactions per user, any emoji** (4th replaces the oldest). Custom animated emoji + sticker-as-reaction still open | `server.js` `/api/messages/:id/react` cap→3, `public/app.js` `toggleReaction` |
| 2.4 | **Custom animated emoji packs** inline in text/captions/polls | tables `emoji_packs`, `custom_emoji`; `messages.entities` JSON; `public/app.js` `renderText` |
| 2.5 | **Emoji status** (animated badge, expiry 1 h/8 h/2 d/forever) next to names | `users.status_emoji_id`, `status_emoji_until`; `public/app.js` `paintStatus` |
| 2.6 | **Profile colours + cover patterns**, badges | `users.profile_color`, `profile_pattern`, `badge`; `public/app.js` `openProfile` |
| 2.7 | **Per-chat wallpaper for both sides** | `chats.wallpaper` + `POST /api/chats/:id/wallpaper`; `public/app.js` `applyTheme` |
| 2.8 | `[x]` **Send with effect** (confetti/hearts/fire/fireworks/thumbs/party) | `messages.effect`; `public/app.js` `playEffect`, long-press send |
| 2.9 | **Voice/video-note → text** via local `SpeechRecognition` | `public/app.js` `transcribe()` next to `buildAudioPlayer`/`buildVideoNote` |
| 2.10 | **2 GB chunked resumable uploads** + progress ring | table `upload_sessions`; `POST /api/uploads` (init), `PUT /api/uploads/:id` (chunk), `POST /api/uploads/:id/complete`; `public/app.js` `uploadChunked` |
| 2.11 | `[x]` **10 pins + 20 custom folders with rules**; shareable folder links (`/folder/:code`) landed | `server.js` pin cap; `chat_folders`; `public/app.js` `updateFolderTabs`, `openFolderEditor` |
| 2.12 | **Tags in Saved Messages** | table `message_tags`; `public/app.js` tag input + filter bar |
| 2.13 | No ads / priority socket | already true; mirrored in `README.md` |

## Section 3 — Core messaging & media (zero flicker)

| # | Task | Files |
|---|------|-------|
| 3.1 | Zero-flicker: already `data-id`/`data-cid` + `findNode/replaceNode/withScrollAnchor`; keep | `public/app.js` |
| 3.2 | `[x]` **Rich formatting**: bold, italic, underline, strike, `code`, fenced code block with copy, `spoiler`, collapsible quote, masked links, composer toolbar + shortcuts | `public/app.js` `parseMarkdown/renderRich`, `public/index.html` `.fmt-*` |
| 3.3 | `[x]` **Quote a substring** on reply | `messages.quote_text`; `public/app.js` `startReply(m, quote)` |
| 3.4 | `[x]` **Forward**: hide sender, strip caption | `messages.hidden_sender`; `createMessage` opts; `public/app.js` `openForward` |
| 3.5 | `[x]` **Scheduled messages**: server ticker, outbox with cancel, formatting/quote/silence/effect preserved through the wait; media scheduling landed | table `scheduled_messages`, `flushScheduled`; `public/app.js` `openSchedulePicker`, `openScheduledList` |
| 3.6 | `[x]` **Silent messages** (no sound, banner or push) | `messages.silent`; `pushNewMessage`, `notifyMessage`, `sfx` |
| 3.7 | `[x]` **Multiple pinned**, cap 10 with oldest evicted | `server.js` pin route, `public/app.js` `openPinnedModal` |
| 3.8 | `[x]` **Voice/video note UX**: tap=voice, hold=record, swipe-up=lock, cancel/send, 1×/1.5×/2× with `preservesPitch`, 90 s ring, flip camera | `public/app.js` `buildAudioPlayer` speed button, record button gestures |
| 3.9 | `[x]` **View-once + spoiler media**; album mosaic grid landed | `media.view_once`, `media_views`; `public/app.js` `buildViewOnce`; `messages.album_id` reserved |
| 3.10 | **Sticker Studio**: crop/brush/text/contour/eraser (landed); add animated sticker import | `public/app.js` `openStickerStudio` |

## Section 4 — Chat architecture

| # | Task | Files |
|---|------|-------|
| 4.1 | **Secret chats** with self-destruct TTL (1 s…1 week) + screenshot notice | `chats.ttl_seconds`, `chats.is_secret`; `public/app.js` `openSecretChat`, `screenshotNotice` |
| 4.2 | **Supergroup admin rights**, custom titles, restrictions (media/stickers/links/polls) | `chat_members.custom_title` + `restrictions`; `server.js` `canPost`/`canSendKind`; `public/app.js` `openChatInfo` |
| 4.3 | **Slow mode** | `chats.slow_mode`; `createMessage` throttle |
| 4.4 | **Invite links** (expiring, approval) | table `invite_links`; `/join/:code`; `public/app.js` `joinByCode` |
| 4.5 | **Forum topics** | table `topics`, `messages.topic_id`; `public/app.js` `openTopics` |
| 4.6 | **Polls/quizzes**: multiple (landed), quiz + explanation + timed close | `polls.quiz/explanation/close_at`; `public/app.js` `buildPoll`, `openPollComposer` |
| 4.7 | **Channels**: view counters, reactions, linked discussion | `messages.views`, `chats.linked_chat_id` |
| 4.8 | **Live streams** — honest scope: no SFU, so a channel "live" is a mesh call with ≤6 viewers, capped and labelled | `CALL_LIMITS`, `public/app.js` `startCall` |
| 4.9 | `[x]` **Folders / archive / cloud drafts / Saved Messages** | `chat_folders`, `drafts`, `saved` |

## Section 5 — Profiles, contacts, settings

| # | Task | Files |
|---|------|-------|
| 5.1 | Avatar gallery (multiple photos, video avatar) | table `user_photos`; `public/app.js` `openProfile` |
| 5.2 | Birthday + animation + gift banner | `users.birthday`; `public/app.js` |
| 5.3 | Pinned profile music + global mini-player (landed) | `users.pinned_track_media_id` |
| 5.4 | Shared media tabs: Media/Stories/Files/Music/Voice/Links/GIFs/Members | `/api/users/:id` extend; `public/app.js` `openProfile` tabs |
| 5.5 | A–Z directory + live search (landed) | `/api/users/directory` |
| 5.6 | **Global search** with filters + jump-to-date calendar | `/api/search`; `public/app.js` `openGlobalSearch` |
| 5.7 | Privacy matrix (phone/last-seen/photos/calls/forwards/birthday; everybody/contacts/nobody + exceptions) | `users.privacy` JSON; `publicUser` gate |
| 5.8 | **2FA cloud password** + **passcode/biometric lock** | `users.twofa_hash`, `users.passcode_hash`; `server.js` auth; `public/app.js` `openLock` |
| 5.9 | **Active sessions** manager (list/terminate) | `sessions` + `user_agent/ip`; `/api/sessions` |
| 5.10 | Notification tones, vibration, per-chat exceptions (mute landed) | `public/app.js` settings |
| 5.11 | **Storage usage** breakdown + cache cleanup + auto-download rules | `/api/storage`; `public/app.js` `openStorage` |
| 5.12 | Appearance: themes (dark/AMOLED/tinted/light), accent, wallpapers (landed), font slider, bubble radius, animation toggles | `public/index.html` `body[data-theme=amoled]`, CSS vars |

## Section 6 — Audio routing & calls

| # | Task | Files |
|---|------|-------|
| 6.1 | `enumerateDevices` + `devicechange` + native `AudioManager` bridge | landed + `mobile/plugins` |
| 6.2 | Earpiece/speaker/wired/BT with auto-fallback | `public/app.js` `setAudioOutput` |
| 6.3 | Lock-screen full-screen incoming call + Media Session keeps audio alive | `mobile/plugins` + `public/app.js` `setMediaSession` |
| 6.4 | Group mesh 3–10 (voice ≤6 / video ≤4), speaker grid, active glow, flip, screen share, in-call chat/reactions, in-app minimise and real Picture-in-Picture (Document PiP / element PiP / Android native) | landed |

## Section 7 — Phone hosting

| # | Task | Files |
|---|------|-------|
| 7.1 | SQLite WAL + checkpoint tuning (landed) | `server.js` |
| 7.2 | Chunked uploads → less RAM spike per big file | `upload_sessions` |
| 7.3 | Server-side thumbnail pre-generation (avoid decoding full images) | `/media/:id?thumb=1` + `sharp`-free canvas on client; server stores opcode-free `thumb` blob |
| 7.4 | Idle RAM/CPU: no polling loops beyond the 30 s scheduler tick; `scheduleIdle` on client | `server.js`, `public/app.js` |

---

## Execution order (each wave ships green tests)

1. **Wave A — messaging mechanics** `[x]` (3.2, 3.3, 3.4, 3.5, 3.6, 2.8, 2.3 cap, 4.9 drafts,
   4.9 folders, 3.7 pins, 3.9 view-once) — shipped with `tests/messaging.mjs`, 95 checks.
   Highest visible value, no native toolchain needed.
2. **Wave B — profiles/settings** (2.5–2.7, 5.4, 5.6–5.12).
3. **Wave C — secret chats, topics, quizzes, invites, albums, view-once** (4.1–4.7, 3.9).
4. **Wave D — stories + custom emoji** (2.1, 2.2, 2.4).
5. **Wave E — big uploads, reactions polish, in-call reactions** (2.10, 7.3).
6. **Wave F — native shells** (Section 1) — config and source complete; binaries built on a
   machine with the SDK, not in this sandbox.
