# Nest — next iteration plan

Checklist for the "Telegram-grade" upgrade, mapped to this repository's actual files.
Order is deliberate: each phase is independently shippable and testable, because the server
runs on a phone and cannot be restarted casually mid-refactor.

## Correction 1 — there is no React here

`public/app.js` started at 6 523 lines of dependency-free JavaScript: 321 `createElement` /
`innerHTML` calls, one `<script>` tag, three server dependencies (`express`, `socket.io`,
`web-push`). The brief asks for React keys, re-render elimination and state reconciliation.

The *goals* are right and are kept verbatim in Phase 1. The *mechanisms* are translated:

| Brief says | Here it means |
|---|---|
| stable `key` prop (`client_id ?? id`) | stable DOM identity: `data-id` / `data-cid` on the row, matched by `findNode()` |
| "don't remount the bubble" | `replaceNode()` already swaps one row in place instead of `renderMessages()` |
| "don't reset scroll position" | save `scrollTop` / `scrollHeight` around any DOM write, restore after |
| "no global loading spinners" | no `innerHTML = ''` on a live list; patch the affected row |

Adding React would violate the project's own constraint (pure JS, no framework, 3 deps) and
would grow the bundle from 18 KB to ~50 KB gzipped on a 400 KB/s phone link. Not doing it.

## Correction 2 — the brief is two briefs, and half of it already exists

The audit below is from the code, not from memory. Several "missing" features are already
built, and building them again would be the fastest way to break what works.

### Already working — do not rebuild

| Feature | Where |
|---|---|
| Optimistic send (`clientId`, `pending`, clock icon, in-place reconcile) | `sendText` 2568, `appendMessage` 1325, `replaceNode` 1344, `updateTicks` 1380 |
| Read receipts (clock → ✓ → ✓✓ blue) | `tickState` 1369, `onDelivered` / `onRead` 6170+ |
| Groups and channels, roles, admin rights | `chats.type IN ('dm','group','channel')` 200, `role` in `chat_members` 211 |
| Stickers, sticker editor, GIF picker | `studio*`, `#stickerPacks`, GIF proxy |
| Voice notes with waveform, 90 s circular video notes | `waveform` on `media`, `videoNoteInput` |
| Edit, delete-for-everyone, forward, reply, reactions | `edited_at`, `deleted_at`, `forwarded_from`, `reactions` table |
| Pinned messages, typing, presence, global search | `pinned`, `message:typing`, `presence`, `/search` |
| Mentions highlight in text | `renderText` 1080 |
| SQLite WAL + `synchronous=NORMAL` | `server.js` 176–177 |
| Reconnect to the socket, catch-up on reconnect | `socket.io` client, `boot()` |

### Genuinely missing — this is the real work

| # | Gap | Evidence |
|---|---|---|
| 1 | **Chat list flicker** — `renderChatList()` does `innerHTML = ''` on *every* websocket message | `renderChatList` 820–823 |
| 2 | Archived chats | no `archived` column anywhere |
| 3 | Saved Messages (self-chat) | no self-chat; only a fallback title string at 743 |
| 4 | Polls | table absent, 2 incidental hits |
| 5 | Chat folders / tabs | none |
| 6 | Profile music + global mini-player | none |
| 7 | Light theme, accent colour, wallpaper | `:root` is dark-only, no `data-theme` |
| 8 | Audio output sheet, `devicechange`, auto-fallback | `setSinkId` used, `devicechange` never subscribed |
| 9 | Group calls (mesh), PiP, active speaker, screen share | `call:start` requires `chat.type === 'dm'` 2372; signalling is 1:1 only |
| 10 | Swipe-to-reply, edge-swipe back | none |

## Architecture decisions that constrain the rest

1. **No new dependencies.** Every feature below is reachable with what is installed.
2. **Schema changes are additive.** The codebase already migrates with
   `try { db.exec('ALTER TABLE …') } catch {}` (line 318). Every new column follows that
   pattern so an existing `data/` folder keeps working after `git pull`.
3. **Group calls are mesh, and mesh has a hard ceiling.** A mesh of *n* participants is
   n(n−1)/2 peer connections, and each phone uploads its own video *n−1* times. Realistic
   limits for a phone-hosted server: **voice up to 6, video up to 4**. The UI enforces this
   and says why, rather than degrading into unusable audio.
4. **Nothing in a phase depends on a later phase.**

---

## Master checklist

### Phase 0 — groundwork
- [x] Audit code, confirm the two corrections above
- [x] Decide translation of React idioms to DOM identity
- [x] `server.js`: `PRAGMA optimize` on a slow timer + boot pruning (Phase 7 touches here)

### Phase 1 — Zero-flicker state sync (`public/app.js`)
- [x] Split `renderChatList()` 820 into `buildChatItem(chat)` / `patchChatItem(node, chat)` /
      `reconcileChatList()`; full rebuild only on search change, folder switch, first load
- [x] `scheduleChatList()` — one rAF-coalesced pass per event burst
- [x] Reorder by moving the existing node (`insertBefore`), never re-creating it
- [x] Replace every `renderChatList()` call in websocket handlers with `scheduleChatList()`
- [x] Keep `scrollTop` across patches; only auto-scroll the list when the user is at the top
- [x] Message feed: `withScrollAnchor(fn)` around `replaceNode()` / `removeNode()`
- [x] Guard the archive row against duplicate rebuilds (it is reconciled, not re-created)

### Phase 2 — Archive, Saved Messages, folders (`server.js`, `public/app.js`, `public/index.html`)
- [x] `ALTER TABLE chat_members ADD COLUMN archived INTEGER NOT NULL DEFAULT 0`
- [x] `ALTER TABLE chat_members ADD COLUMN folder TEXT` (custom order is client-side)
- [x] `POST /api/chats/:id/archive` and `POST /api/chats/:id/unarchive` (additive)
- [x] `chatPayload()` 740 — include `archived`
- [x] Self-chat created on register and backfilled for existing users; exposed as
      **Saved Messages** in `chatPayload` (title + `isSelf`)
- [x] `POST /api/chats` — allow `{type:'dm', self:true}` for the own self-chat
- [x] Client: archive row pinned above the list, collapsed by default, muted count,
      one-tap expand; swipe-left-to-archive + context menu
- [x] Folder tabs: All / Personal / Groups / Channels (derived from `chat.type`, no schema)
- [x] `public/index.html`: markup + CSS for archive row, tab strip, swipe affordance

### Phase 3 — Profile music + mini-player (`server.js`, `public/app.js`, `public/index.html`)
- [x] `ALTER TABLE users ADD COLUMN pinned_track_media_id TEXT`
- [x] `PUT /api/me/pinned-track` — accept an existing audio `mediaId` or `null`
- [x] `publicUser()` — return `pinnedTrack: { id, url, name, duration, mime }`
- [x] `user:updated` carries the new track so other clients update live
- [x] Profile modal: music bar under the bio with play/pause
- [x] One global `<audio id="miniAudio">`; mini-player bar above the shell, scrub + close
- [x] Pin/clear control on your own profile

### Phase 4 — Audio routing & Bluetooth (`public/app.js`, `public/index.html`)
- [x] Subscribe to `navigator.mediaDevices.devicechange` once, refresh an open sheet live
- [x] Classify outputs: speaker / earpiece / headset / bluetooth, from label + groupId
- [x] `setOutput(deviceId)` replaces `toggleSpeaker()`; keep a one-tap shortcut button
- [x] Audio output sheet on the call screen with icons, names, selected state
- [x] Automatic fallback to earpiece when the active device disappears; toast once
- [x] Handle empty labels before permission is granted (still show "Speaker" etc.)

### Phase 5 — Group audio/video calls, mesh (`server.js`, `public/app.js`, `public/index.html`)
- [x] `calls` gains a group mode; new table `call_participants(call_id,user_id,state,joined_at,left_at)`
- [x] `call:start` — allow `group` chats, ring every member, participant cap enforced server-side
- [x] `call:join` / `call:leave` / `call:roster`; participants list in `callPayload`
- [x] `rtc:signal` — route by **target user id**, authorise against the participant list
- [x] `disconnect` — mark the participant left, notify the rest, end only when empty
- [x] Client: `S.peers: Map<userId, RTCPeerConnection>` replaces `S.pc`
- [x] Deterministic offer role (lower user id offers) so two peers never offer at once
- [x] Participant grid, `ResizeObserver`-free CSS grid, active-speaker ring via `AnalyserNode`
- [x] Controls: mute, camera, flip, output sheet, add member
- [x] Screen share (`getDisplayMedia`, guarded, `replaceTrack` on every peer) — actually
      implemented in round 5; it had been ticked here before it existed
- [x] PiP mini-call card when the user goes back to the chat list mid-call
- [x] Enforce voice ≤ 6 / video ≤ 4 with a clear message

### Phase 6 — Theme, wallpapers, motion (`public/index.html`, `public/app.js`)
- [x] `[data-theme="light"]` palette; dark stays default; `--accent` already exists
- [x] Settings: theme switch, accent swatches, chat wallpaper (solid / gradient / image)
- [x] Wallpaper persisted in `localStorage`, applied to `#messages`
- [x] Slide-in/out for chat open/close and modals, `transform`/`opacity` only,
      honour `prefers-reduced-motion`
- [x] Spring micro-animations: bubble in, reaction pop, sheet rise, video-note expand
- [x] Swipe-to-reply on a bubble; edge-swipe back on mobile

### Phase 7 — Phone-hosting hygiene (`server.js`, `README.md`)
- [x] `PRAGMA optimize` every 30 min; `wal_autocheckpoint` at 200 pages
- [x] Boot prune: expired sessions, stale `hits` if present, ended calls older than a week
- [x] Server-side cap on concurrent group-call participants
- [x] Print the resolved public origin at startup
- [x] README: `termux-wake-lock`, battery exemption, WAL notes

---

## Testable acceptance (run against a seeded local server)

Each one is covered by a scripted check against a seeded server, not by clicking around.

| # | Claim | How it was verified |
|---|---|---|
| 1 | The chat list is patched, never rebuilt | a marker on the row node survives 20 incoming messages; `renderChatList` runs `buildChatItem` only for rows that do not exist yet |
| 2 | Archive a chat → it moves under the archive row and stays there | `ui.mjs`: archive, collapse, expand, swipe-right to unarchive, ordering assert that the archive block stays on top |
| 3 | Saved Messages: send to yourself and read it back, always exactly one | `saved.mjs`: register → self-chat exists, titled and grey, send, reopen, one chat |
| 4 | Profile music keeps playing between chats; a pinned track shows on other clients | `apitest.mjs`: upload, pin, visible to another user, non-audio refused, clear |
| 5 | The output sheet lists devices, follows `devicechange`, and falls back | `audio.mjs`: simulated `setSinkId` + device list, pick Bluetooth, unplug it, assert fallback and toast |
| 6 | Three clients in one group call all hear each other; one leaves, two stay | `call.mjs`: real WebRTC mesh in a browser, 3 tiles and 2 peer audio elements each, leave, minimised PiP, hang up |
| 7 | Light theme + wallpaper survive a reload | `ui.mjs`: switch theme, accent and wallpaper, reload, assert the theme is still light |
| 8 | Swipe a bubble to reply; edge-swipe closes the chat | `saved.mjs` and `mobile.mjs`: pointer swipe opens the reply bar; a left-edge touch swipe hides the chat |

### Extra checks added while working

- **Mesh ceilings** (`captest.mjs`): 9-person audio refused, 6 allowed, 5-person video refused,
  4 allowed — enforced both in the client and in `call:start`.
- **Upgrade in place** (`migtest.mjs`): a database written by the previous release opens with the
  new server, keeps its sessions, chats and history, gains a Saved Messages chat, and accepts a
  poll and an archive flag.
- **Offline reload** (`offline.mjs`): with the network cut, the session and cached chats stay and
  the bar says so; a real 401 still signs out.
- **Failed send** (`retry.mjs`): a text typed with the network cut keeps its bubble, turns its
  clock into a red retry marker, and one tap after reconnecting produces exactly one copy on the
  server — the same `clientId` deduplicates a message that never actually left.
- **Anonymous polls** (`pollanon.mjs`, `pollui.mjs`): totals are visible to everyone, the voter
  list is only ever the viewer's own id, and the UI marks your choice without naming anyone.
- **Phone layout** (`mobile.mjs`): 393 px viewport, no horizontal overflow, composer glued to the
  bottom, touch-only chrome.

### Files added for this

- `tests/` — the twelve scripts above plus `seed-old.mjs` and a README explaining how to run
  them against a scratch `DATA_DIR`.
- `PLAN.md` — this document.
