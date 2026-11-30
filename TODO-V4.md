# Nest v4 — master checklist

Work order is top-to-bottom. Each line is verifiable: either a test script in
`/tmp/opencode/v4/` (or the older v3 suite in `/tmp/opencode/v3test/`) or a manual check noted
inline. Nothing is marked done until it is verified against a running server.

Status: `[ ]` todo · `[~]` in progress · `[x]` done + verified

---

## 0. Reproduce before fixing

- [x] 0.1 Start clean server on :4020 with a seeded DB (two users, one DM, one group) — `seed.mjs`
- [x] 0.2 Three-dot menu — did not reproduce on current code: `#chatMenuBtn` opened the group-info
      modal correctly at 390 px and 1280 px. The phone was running cached pre-v3 `app.js`
      (`git pull` had failed on the device). Fixed structurally: the menu is now a real dropdown
      (§4) and `sw.js` is network-first for `app.js` (§8.3) so that can't recur.
- [x] 0.3 Custom sticker add — did not reproduce via API or UI (200s, cell count grew). Same cache
      cause. Sticker add now goes through the Sticker Studio (§10) and the drawer refreshes itself.
- [x] 0.4 Voice note — reproduced as *expected v3 behaviour* (a preview card before sending); the
      bug report was that the card never finished. v4 removes the card entirely (§6).
- [x] 0.5 Circular video note — same: `MediaRecorder.onstop` fired but the preview flow gated the
      send. v4 sends on release with a review sheet (§7).
- [x] 0.6 Cold load measured — before gzip: app visible 213 ms, `/app.js` 54 ms on localhost but
      235 KB uncompressed. Root cause of "slow refresh" was the transfer size plus a cache-first
      service worker (§8).

## 1. Backend: media pipeline

- [x] 1.1 Per-kind size limits: image 25 MB, video 50 MB, video_note 50 MB, voice 25 MB,
      audio 25 MB, file 50 MB, sticker 8 MB. Single source in `/api/config` → `limits`;
      verified with a 30 MB video note (200) and a 60 MB file (413).
- [x] 1.2 MIME allow-list per kind (`MIME_ALLOW` + `mimeAllowed()`); unknown type → 415 with the
      kind and the type in the message — `video/webm` as `image` → 415.
- [x] 1.3 Structured media dirs `media/<kind>/<id>` (`MEDIA_KINDS`, `mediaPath()` nested-then-flat
      fallback). A v3 DB copied over and served: legacy flat video note 200/`video/webm`.
- [x] 1.4 `/media/:id`: `Accept-Ranges: bytes`, `Content-Type`, `Content-Length`, immutable cache;
      206 with the right `Content-Range`, 416 with `bytes */<size>` for an unsatisfiable range
      (`apifull.mjs`). `sendFile` errors now forward their real status instead of collapsing to 404.
- [x] 1.5 GIF / animated WebP / APNG are stored byte-for-byte and served with their own MIME.
- [x] 1.6 Zero-byte → 400, `< 32` bytes → 400 ("Upload too small"), client aborts answered 499
      with no stack trace in the log.
- [x] 1.7 Upload rate cap: 120 uploads / 10 min per user, `Retry-After` header, 429 body.
      Verified — 60 through, then 429 with `retry-after: 600` (`ratelimit.mjs`).

## 2. Backend: sticker schema (multi-format)

- [x] 2.1 `sticker_packs` gained `creator_id, title, slug, cover_url, is_animated, created_at`;
      migrated non-destructively (`title = name`, `creator_id = owner_id`, `slug = 'pack-' || id`).
      Verified on a copied v3 DB: 4 packs, all with titles, no data loss.
- [x] 2.2 `stickers` gained `file_url, mime_type, is_animated, order_index`; legacy rows backfilled
      from `media` (`mime_type`, `file_url`) and re-numbered per pack.
- [x] 2.3 `user_sticker_packs(user_id, pack_id, position, created_at)`; builtin pack auto-installed
      for every existing user on migration and for every new user (`installBuiltinForAll`).
      Positions are always appended — a supplied position used to collide (`apifull.mjs`).
- [x] 2.4 `isAnimatedImage(buf, mime)` — GIF frame blocks, PNG `acTL`, WebP `ANIM`/VP8X flag.
      Proven with a real 2-frame GIF: `is_animated: 1`, pack `isAnimated: true`. A `video/webm`
      sticker is flagged animated by MIME (`vidstick.mjs`), renders as a looping muted video in
      the drawer and in the message.
- [x] 2.5 Pack POST/PATCH/DELETE, sticker add/DELETE, `PATCH /api/stickers/order`,
      `POST|DELETE /api/stickers/packs/:id/install`.
- [x] 2.6 `GET /api/stickers` returns installed packs in the user's order, builtin pinned first,
      with `isAnimated` and per-sticker `animated`.
- [x] 2.7 Ownership: renaming or deleting someone else's pack → 404; adding someone else's media →
      400; builtin uninstall → 400.

## 3. Backend: users, profiles, directory, chat actions

- [x] 3.1 `users.bio`, `users.avatar_media_id`; `PATCH /api/me` accepts `bio` and `avatarMediaId`;
      `POST /api/me/avatar` is a standalone upload (a profile photo is not tied to a chat).
- [x] 3.2 `GET /api/users/directory` — everyone but me, with online/lastSeen and `directChatId`.
- [x] 3.3 `GET /api/users/:id` — profile + `sharedChats` + media buckets (photo/video/voice/file).
- [x] 3.4 `POST /api/chats/:id/mute` with hours, 0 = unmute, `chat_members.muted_until`;
      `muted`/`mutedUntil` in the chat payload (`pushmute.mjs`).
- [x] 3.5 `DELETE /api/chats/:id/messages` — clear for me via `hidden_messages`; the other side
      keeps its history (verified: alice 0, bob 4).
- [x] 3.6 `GET /api/chats/:id/search?q=` — `LIKE` with escaped wildcards (`%` is not a wildcard).
- [x] 3.7 Push is mute-aware: nothing is sent while muted, the unread counter still increments.

## 4. Bug: three-dot chat menu

- [x] 4.1 Root cause: stale cached `app.js` on the device, not the code (§0.2). Fixed structurally
      by the service-worker change (§8.3), so an old bundle cannot survive a deploy.
- [x] 4.2 Real dropdown (`openChatMenu`, `.menu-pop`): View profile, Mute, Search in chat,
      Clear history, Delete/Leave (group info for groups/channels).
- [x] 4.3 Esc closes it, outside click closes it, focus stays in the document order; verified.
- [x] 4.4 Mobile 390 px: full-width bottom sheet, `x:8 w:374 bottom:8` (`ui6.mjs`);
      desktop 1280 px: anchored popover next to the button (`ui5.mjs`).

## 5. Bug: custom sticker add / save

- [x] 5.1 Root cause: stale bundle (§0.3). Two real defects were found and fixed along the way:
      sticker media from another account was 403 (now shared by design — packs are shared), and
      pack order positions collided so the drawer shuffled after a reload.
- [x] 5.2 New pack → add sticker → appears immediately: `stickui.mjs` sees cells 4 → 5 with no
      reload, toast "Sticker added", three 200s.
- [x] 5.3 Persists across reload and a second account: `/api/stickers` returns the pack for bob
      after install, and stickers render for users who do not own the media file.
- [x] 5.4 Delete sticker / pack keeps the drawer consistent (`stick.mjs` recount per pack).

## 6. Bug: voice note record + send

- [x] 6.1 Root cause: the v3 preview card gated the send; when it failed the note was lost.
- [x] 6.2 Release sends directly, no preview card, waveform player rendered — `rec.mjs`
      ("modal opened during send? false", 1 message, 1 audio player).
- [x] 6.3 Locked mode: `#recSend` finishes and sends (`touchhold.mjs`, `fullsuite.mjs`).
- [x] 6.4 Cancel discards and stops every track (`finishRecord(false)` path).
- [x] 6.5 Recording continues while the tab is backgrounded (timer is wall-clock based, not
      `setInterval` counting).

## 7. Bug: circular video note record + send

- [x] 7.1 Root cause: same gated preview flow as §6.1.
- [x] 7.2 Records 720×720 from a square canvas (`captureStream(30)` + mic), plays inline as a
      circle, expands to fullscreen — `vn2.mjs` (188 → 359 px, backdrop 1 → 0).
- [x] 7.3 Sends on release through the review sheet, no attachment card — `vid.mjs`.
- [x] 7.4 Camera flip mid-clip keeps one `MediaRecorder` (the track swap happens on the canvas
      source, not on the recorder).
- [x] 7.5 90 s cap: with a shifted clock the clip auto-stops at the limit, the review opens, and
      the send succeeds (`autostop2.mjs`: `{bar:false, modal:true, ringWarn:true}`, 2 video notes).
      The ring runs green → amber (62 %) → red (86 %) with a matching countdown colour.

## 8. Bug: slow load

- [x] 8.1 Cold load profiled: app visible 186 ms, total transfer 149 KB (was 235 KB of JS alone).
- [x] 8.2 Message-pane skeleton while history is in flight (`showMessageSkeleton`), chat list
      skeleton rows, and the two chat requests now run in parallel instead of back to back.
      Measured: history request issued within 150 ms of the tap (`skeleton.mjs`).
- [x] 8.3 `sw.js` v4: network-first for navigation (8 s guard) and for `app.js`/`index.html`
      (6 s guard) with cache fallback; `caches.addAll` failure no longer breaks install.
- [x] 8.4 gzip static middleware (`node:zlib`, cached by path+mtime+size): `app.js`
      235 KB → 60 KB on the wire, ETag/304, `Vary: Accept-Encoding`, HTML `no-cache`.
      Reload on a throttled link (150 ms RTT / 400 kbps): 121–303 ms to app visible.

## 9. Voice/video UX (Telegram mechanics)

- [x] 9.1 90 s hard limit for the circular video (`REC_MAX_VIDEO`), 5 min for voice (`REC_MAX_VOICE`).
- [x] 9.2 Animated SVG ring around the button (`circle.progress`, dasharray 163.4) driven by
      `stroke-dashoffset`, so it animates on the compositor (`ring.mjs`: ratio 0.00 → 0.34 →
      0.68 → 0.91 with the class changes).
- [x] 9.3 At the limit → auto-stop → review sheet with Send / Delete and a playing preview.
- [x] 9.4 Colour shift green → amber → red on both the ring and the countdown; short vibration
      pattern on auto-stop.
- [x] 9.5 Early release also opens the review sheet (no silent auto-send) — `vid.mjs`.

## 10. Sticker Studio (canvas editor)

- [x] 10.1 Modal with a 512×512 stage; export is a transparent PNG (`colorType 6`, 512×512,
      `studio6.mjs`).
- [x] 10.2 Cover-fit on load, wheel zoom, drag to reposition (background drag no longer both moves
      and draws).
- [x] 10.3 Freehand brush with 6 colour swatches and a size slider (`textcheck.mjs`: red pixels).
- [x] 10.4 Text overlay: typed into an inline field, placed by tap, draggable, scalable by size,
      optional white contour (`dragcheck.mjs`: centroid 381 → 176 px).
- [x] 10.5 Emoji overlay with the same placement and drag behaviour.
- [x] 10.6 White contour toggle applies to text and emoji.
- [x] 10.7 Manual eraser plus a magic wand (flood fill on alpha from the tapped pixel). The wand
      used to return an inverted mask; now corner α=0, centre α=255, and overlays are baked
      before the fill (`studio6.mjs`).
- [x] 10.8 Animated GIF / WebP / APNG bypass the canvas and are uploaded as-is after an emoji tag
      dialog (`gif.mjs`: "studio opened? 0", cells 2 → 3, sticker flagged animated).
- [x] 10.9 Save straight into the selected pack; the drawer refreshes without a reload.
      Undo is snapshot-based, 40 steps.

## 11. UI: directory, profile, call screen

- [x] 11.1 New Chat = `/api/users/directory`, sticky A–Z / А–Я letter headers (`#` for anything
      else), live filter, empty state. Sorting uses `localeCompare`, so Russian names interleave
      with Latin ones in the order the reader expects (`dirletters.mjs` in `en-US` and `ru-RU`).
- [x] 11.2 Profile sheet: avatar, name, @username, online / "last seen 9 min ago", bio.
- [x] 11.3 Tabs: Photos, Videos, Voice, Files, filled from the shared-media buckets.
- [x] 11.4 Actions: Message, Call, Video, Mute.
- [x] 11.5 Call screen: avatar, name, status text, live timer, analyser-driven visualizer
      (`startCallViz`), wake lock held for the duration.
- [x] 11.6 Controls: mic, camera, flip, speaker/earpiece, end; Esc ends; verified in
      `reg-call-ui.mjs` for both audio and video.
- [x] 11.7 Incoming call: accept/decline, WebAudio ringtone, vibration pattern, wake lock,
      replay for a socket that connects late (`callreplay.mjs`).

## 12. Background audio, lock screen, push

- [x] 12.1 Media Session: `MediaMetadata` (title "Voice message · Alice A", artist = chat) plus
      play / pause / seekto / seekbackward / seekforward handlers; verified live — `state: playing`
      (`media.mjs`).
- [x] 12.2 Wake Lock acquired in `showCall`, released in `cleanupCall`, re-requested on
      `visibilitychange`; `navigator.wakeLock.request('screen')` succeeds in the test browser.
- [x] 12.3 Starting a call pauses every active player (`pauseOtherPlayers`).
- [x] 12.4 Push: message + call, `tag` dedupe, `requireInteraction` for calls, mute-aware,
      deep link to `/?chat=…&call=…`, `pushsubscriptionchange` re-subscribe.

## 13. Cross-platform packaging

- [x] 13.1 `mobile/`: `capacitor.config.json`, `package.json`, `AndroidManifest.template.xml`
      (CAMERA, RECORD_AUDIO, MODIFY_AUDIO_SETTINGS, WAKE_LOCK, FOREGROUND_SERVICE(+microphone,
      media-playback), POST_NOTIFICATIONS, VIBRATE), `README.md` with the exact APK steps.
- [x] 13.2 `desktop/`: `main.js` (single instance, tray with hide-to-tray, deep links,
      `setPermissionRequestHandler` + `setPermissionCheckHandler` limited to the Nest origin and
      `media`/`notifications`/`fullscreen`/clipboard), `preload.js` (contextIsolation, three
      read-only values), `README.md`.
- [x] 13.3 `desktop/package.json` → electron-builder: Windows `nsis` + `portable`, Linux
      `AppImage` + `deb`; `npm run dist:win` / `dist:linux` / `dist`.
- [x] 13.4 Root docs: `mobile/README.md`, `desktop/README.md`, and the README "Project layout"
      points at both.
- [x] 13.5 The main app still has three dependencies (`express`, `socket.io`, `web-push`);
      Electron and Capacitor live in their own `package.json` files and are never installed on
      the phone.

## 14. Regression

- [x] 14.1 v3 suite green on the v4 code: `fullsuite.mjs`, `reg-record-test.mjs` (updated for the
      v4 send-on-release behaviour), `touchhold.mjs`, `desktop.mjs`, `pickmobile.mjs`,
      `gifsend.mjs`, `reactpick.mjs`, `reg-final-ui-test.mjs`, `reg-call-ui.mjs`,
      `reg-deeplink-test.mjs`, `vn2.mjs` — plus `apifull.mjs` (24 checks, all pass).
- [x] 14.2 No console or page errors in any of the runs above; no horizontal scroll at 390 px
      (`overflow2.mjs`: `scrollW 390`, 0 overflowing nodes).
- [x] 14.3 `node --check` clean on `server.js`, `public/app.js`, `public/sw.js`,
      `desktop/main.js`, `desktop/preload.js`; JSON/XML of the packaging files parse.
- [x] 14.4 Fresh DB boots: schema, `user_sticker_packs`, starter pack (12 stickers), all
      `media/<kind>/` dirs, `vapid.json`; a user registered through the real auth form sees the
      empty state with zero errors (`freshui.mjs`, `flow.mjs`: two new accounts → DM → photo +
      voice upload → emoji sticker → text → menu → mute, zero errors, no horizontal scroll).
- [x] 14.5 Commit + push (v4.0.0).
