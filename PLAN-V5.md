# Nest — round 5 plan

Findings first, because three of the eight items were not what they looked like.

| Reported | What the code actually does |
|---|---|
| Calls stopped working | 1:1 works (tested: `Ringing…` → `Incoming call…` → audio both ways). **Group calls are unreachable**: `renderChatHeader()` does `callBtn.hidden = chat.type !== 'dm'`, so the button is `display: none` in every group. The whole mesh server was built for groups and no user could ever start one. |
| Avatar missing in the profile view | `/media/:id` needs a token or the session cookie, and it works — verified. The real defect is that `applyAvatar()` only ever paints initials. It never renders a photo, anywhere: chat list, chat header, message rows, member list, tiles. Only the two profile sheets appended an `<img>` by hand, and the next `applyAvatar()` call wiped it. |
| Avatar scaling broken | There is no scaling: `.avatar` has no `img` rule, so a photo in a chat-list row renders at natural size and overflows the circle. |
| Clear history should clear for everyone | `DELETE /api/chats/:id/messages` only inserts into `hidden_messages` — per-user by design, with a confirm dialog that says so. |

## What landed

### P1 — Group calls reachable, and what Phase 5 claimed
- [x] `renderChatHeader()`: call buttons for `dm` **and** `group`
- [x] `startCall()` keeps the cap check and names the real ceiling
- [x] Screen share: `getDisplayMedia`, guarded, `replaceTrack` on every peer
- [x] `call.mjs` (24 checks) and `groupcall.mjs` (23 checks) drive the real click from the
      group screen — the hidden button is exactly what `captest.mjs` could not catch

Two real defects were found while making screen share actually arrive:
- `pc.ontrack` replaced the peer's stream instead of merging tracks, so starting video
  dropped the audio.
- A voice call has no video m-line, so a late `addTrack` needs renegotiation, and Firefox
  drops that offer on a busy link. Each mesh link now pre-negotiates a `sendrecv` video
  transceiver, which makes sharing a plain `replaceTrack` with no signalling at all.

### P2 — One avatar renderer, used everywhere
- [x] `paintAvatar(el, { name, color, avatarUrl })` — `img` for a photo, initials otherwise;
      replaces all 18 `applyAvatar` call sites
- [x] `serializeMessage().sender.avatarUrl`, `chatMembers().avatarUrl`, `chatPayload()`
      avatar for the chat itself
- [x] `.avatar img` CSS: `object-fit: cover`, `border-radius: inherit`, on every size
- [x] `/media` permission rule: an avatar is readable by anyone who shares a chat with its
      owner, and a group photo by any member. Without this every foreign avatar was a 403.

### P3 — Avatar editor
- [x] Modal: circular crop frame, drag to pan, wheel + pinch zoom, Reset, Cancel, Save
- [x] Renders to a 512×512 JPEG before upload
- [x] Same editor for a **group photo** (`chats.avatar_media_id`, additive migration,
      admin-only, rejected on DMs)
- [x] **Reset avatar** in the profile, which clears it back to initials

### P4 — Clear history for everyone
- [x] `DELETE /api/chats/:id/messages?scope=all` — soft-deletes for every member
- [x] Allowed for any DM participant, and for a group's owner/admin; 403 otherwise
- [x] `chat:cleared` socket event, so another open window empties without a reload
- [x] Menu offers both: "Clear for me" and "Clear for everyone"

### P5 — Update prompt
- [x] `/api/version` — build id from the `app.js` hash, `Cache-Control: no-store`
- [x] The shell's `?v=` and `/api/version` are the same hash. The shell cache key had to
      include `app.js`'s mtime, or a deploy that only touched `app.js` left every tab
      permanently convinced a new version was waiting
- [x] Green "New version — reload" bar; tapping it skips the waiting worker, clears caches
      and reloads
- [x] Checked once a minute while visible and on returning to the tab — no polling in the
      background

### P6 — Closer to Telegram
- [x] 54 px list avatars, 15 px name over a 13.5 px preview, tighter row rhythm
- [x] Online dot moved onto the avatar's corner instead of floating before the preview
- [x] Bubble grouping: only the last bubble of a run keeps the pointed corner
- [x] Date pills, jump-to-latest button with an unread count
- [x] Default accent `#3390ec`

### P7 — Tests and docs
- [x] `avatars.mjs` 24, `groupcall.mjs` 23, `clearall.mjs` 22, `update.mjs` 17, `polish.mjs` 24
- [x] `run-all.sh` — a fresh server per suite, because the in-memory registration limiter
      otherwise makes the eleventh suite fail like a product bug
- [x] README: features, security notes, known limitations, troubleshooting, migration list
- [x] `tests/README.md`: the new suites and the runner

## Still open

- [x] The mobile upload abort at exactly 16 000 bytes: the chunked uploader now catches a
      rejected `fetch` (a dropped tunnel request has no HTTP status at all), re-reads the
      server cursor and retries with exponential backoff. `tests/upload.mjs` aborts the first
      PUT and asserts the same file still arrives complete.
- [x] The one «Посетить» tap is Tuna's own interstitial for a free tunnel, not the app: the
      tunnel answers the first navigation with a landing page before it forwards to Nest. It
      cannot be removed from this codebase; the README explains it. Packaged builds are
      unaffected.
- [x] `PLAN.md` Phase 5 now says screen share was implemented in round 5.

## Version numbers

`package.json` said 4.1.0 while the service worker cache said `nest-v4.3`, so
"New version 4.1.0 — reload" could appear for a completely different release. Both now say
**5.0.0** / `nest-v5.0`, and `/api/version` reports the package version next to the build hash.
The hash is still what decides whether the bar appears — the number is only there to be read.
