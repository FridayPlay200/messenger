# Nest v3 checklist

Everything below was exercised against a local server (`PORT=4011`, separate `DATA_DIR`)
with Node 26 / Firefox 159 (Playwright). Screenshots live in `/tmp/opencode/v3test/shots`.

## 1. Unified record button — done

- Tap switches voice ↔ video; the icon, title, hint and `localStorage.nest_rec_mode` update.
- Press & hold starts recording after a 130 ms threshold (a tap never touches the camera).
- During recording the composer is removed and the record bar takes its place; pointer
  tracking lives on `window`, so losing the button under the finger cannot cancel.
- Live waveform (voice) or camera preview (video) + timer.
- Swipe up > 44 px locks hands-free; Cancel/Send stay visible and the timer keeps running.
- Slide left > 70 px or swipe down > 64 px discards without a preview.
- Tapping the button while locked sends.
- Secondary pointer (camera flip) is ignored by the gesture state machine (`pointerId` guard).

Tests: `gesture2.mjs`, `recfull.mjs`, `desctop.mjs`, `reclook.mjs`.

## 2. Video note — done

- Recorded from a `<canvas>` fed by the camera; audio muxed in from the mic.
- Front camera is mirrored in the canvas, cover-cropped square 720×720.
- Flip swaps only the camera source: `MediaRecorder.stop` count stays 0 during the flip
  (`flip3.mjs`), and the resulting clip is 720×720 with the expected duration.
- Tap in the chat expands the circle over a blurred full-screen backdrop, unmutes and keeps
  the playback position; tap the circle again, the × button, backdrop or Esc collapses.
- The node is moved to `<body>` while expanded so no bubble can clip the fixed overlay.

Tests: `videonote.mjs`, `vn2.mjs`, `flip3.mjs`.

## 3. Reactions — done

- Chips render emoji (`rx-emoji`) or sticker media (`rx-img`) with counters.
- Own reactions are highlighted; clicking a chip toggles with a pop animation.
- The `+` button in the quick row opens the full picker in reaction mode; any emoji from
  search or any sticker from any pack becomes a reaction (`reactpick.mjs`).
- Server stores up to 64 characters, so multi-codepoint emoji and `sticker:<mediaId>` fit.

## 4. Media picker — done

- Tabs: Emoji (8 categories, recents, keyword search over the CLDR index), Stickers (packs,
  create pack, upload sticker, delete) and GIFs (searchable grid).
- Mobile: bottom sheet, full width, 66dvh.
- Desktop (≥861 px): floating popover anchored above the button that opened it, clamped to
  the viewport, click-through wrapper, closes on outside click / resize repositions it.
- Emoji index is fetched lazily on first open (42 KB JSON), not at startup.

Tests: `emojisearch.mjs`, `pickerdesk.mjs`, `pickmobile.mjs`, `gifsend.mjs`.

## 5. Desktop load — done

- Both scripts are `defer`, shell paints first (FCP ~170 ms locally).
- Startup is `/api/me` + cache hydration only; SW, push, stickers run ~1.2 s later on idle.
- `fetchWithTimeout` everywhere (6 s boot, 5 s TURN, 6 s config).
- Media device enumeration happens only inside call setup, never on load: a simulated 4 s
  `enumerateDevices` stall still yields a visible app in ~330 ms (`perf2.mjs`).
- GIF thumbnails are lazy, emoji index lazy, service worker network-first for navigation.

Tests: `perf.mjs`, `perf2.mjs`.

## 6. Web Push — done

- `data/vapid.json` generated on first run (or `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`).
- `/api/config` advertises the public key; client subscribes via `/sw.js`.
- `push` handler shows a notification; `notificationclick` focuses an existing window and
  posts `open-chat`, otherwise opens `/?chat=<id>`; call pushes open `/?call=<id>`.
- `pushsubscriptionchange` re-subscribes and posts the new subscription to open windows.
- Key change on the server → client detects the mismatch, unsubscribes and re-subscribes.
- Requests with no permission still reconcile an existing subscription (`requestNotifications`).
- Delivery verified end to end: Firefox registered a real Mozilla endpoint, the tab was
  closed, Bob sent a DM, `push_subscriptions.last_used` advanced (`pushmsg.mjs`,
  `/api/push/test` → `{"delivered":1}`).
- Stale endpoints (404/410/403) are pruned; each user keeps at most 8 devices, and entries
  silent for 90 days are dropped.
- Key rotation verified: new VAPID keys + old subscription → opening the app detects the
  mismatch, unsubscribes, re-subscribes and stores a new endpoint (`rekeyStep2.mjs`).
- Calls ring on a closed browser: an offline callee with a push subscription is allowed
  (`call:start` no longer fails "User is offline"), receives a high-urgency push, and when
  their socket later joins the still-ringing call is replayed so the call screen opens.
  Verified: call started with the callee absent, callee opened the app and immediately got
  the ring screen, accepted, and the call timer ran (`callreplay.mjs`).

## 7. TURN — done

- `TURN_URLS` + `TURN_SECRET` produce HMAC-SHA1 time-limited credentials at `/api/turn`
  (verified with a direct HMAC comparison), static `TURN_USERNAME`/`TURN_CREDENTIAL` also work.
- Client merges TURN with a single two-URL STUN entry, keeping the total at or below the
  browser's five-server warning threshold.
- `bundlePolicy: max-bundle`, `rtcpMuxPolicy: require`, `iceCandidatePoolSize: 4`.

## 8. Speaker / earpiece — done

- `audioOutputSupported()` feature-detects `setSinkId` + `enumerateDevices`.
- The Earpiece/Speaker control only renders when supported; otherwise a toast explains that
  the phone's own output control must be used.
- Toggle lists real outputs, prefers a speaker for on and an earpiece/handset for off, and
  reverts the UI state if the request fails.

Tests: `reg-call-ui.mjs`.

## 9. Deployment

- Tuna Free: permanent auto-assigned subdomain, unlimited uptime, one HTTP tunnel.
  `tuna domain list` → `tuna http 3000`.
- Own domain is paid on Tuna/CloudPub; free paths are a DNS redirect to the Tuna host or a
  VPS reverse proxy (documented in README).
- CloudPub Free is the documented backup.

## 10. Push deep links and offline ringing — done

`sw.js` builds `/?chat=<id>&call=<id>` for call pushes, and the client parses `call`.

- `notificationclick` prefers the full URL, so a call notification opens both the chat and
  the ring screen; a message notification still opens just the chat.
- If the call already ended, the client opens the chat, shows "That call has already
  ended", and leaves no dead URL behind (`history.replaceState` clears the query).
- `call:start` previously refused any offline callee, which made the call push unreachable
  in the one case it matters. It now proceeds when the callee has at least one push
  subscription (and still fails fast when there is no way to reach them), and the socket
  replays ringing calls on connect.
