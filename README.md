# Nest

A self-hosted messenger for your phone. One Node.js process, built-in SQLite, no external services, no native modules.

Built for a Tecno Spark 20 running Termux 24/7, reachable from any phone through an HTTPS tunnel.

## Features

- Accounts with username + password (scrypt hashes), **Remember me** on trusted devices
- Direct messages, groups and broadcast channels
- **Saved Messages** — a self-chat every account gets, created on register and backfilled at
  startup for accounts that predate it
- **Archive** — swipe a chat left (or use its menu) to hide it under a collapsed archive row
  at the top of the list; swipe right there to bring it back. Archived chats stay archived
  across restarts
- **Folder tabs** — All / Personal / Groups / Channels, derived from the chat type, no schema
  and no per-chat sorting to maintain; plus **up to 20 custom folders** with their own rules
  (direct / groups / channels, only-unread, exclude muted), a tab each, and editing by
  right-click or long-press on the tab
- **Rich text** — `**bold**`, `*italic*`, `++underline++`, `~~strike~~`, `` `code` ``,
  ```` ```lang ```` code blocks with a copy button, `||spoiler||` you tap to reveal,
  `> quotes` that collapse, masked links and a formatting toolbar (Ctrl+B/I/U/S/K)
- **Reply to a selected phrase** — long-press a message with text selected and the reply bar
  quotes those words instead of the whole message
- **Forward with two switches** — hide the original author, or drop the caption and keep the photo
- **Scheduled messages** — park a message for a preset time or a picked date; it lives in the
  database, survives a restart, and is sent by the server ticker even if no client is open.
  The outbox lists and cancels them
- **Silent messages** — delivered without a sound, banner or push, marked with a bell-off in
  the bubble so both sides can see why it was quiet
- **Send with effect** — long-press Send for confetti, hearts, fire, fireworks, thumbs or party
  drawn on a canvas over the chat; skipped for `prefers-reduced-motion`
- **Three reactions per user per message** — a fourth tap replaces the oldest, like Telegram
- **View-once photos and videos** — a blurred tile that asks the server for the bytes on tap and
  is burned for that reader after one open; the sender's own upload is not burned
- **Cloud drafts** — a half-written message is saved server-side and comes back on any device
- Owner/admin/member roles, add/remove members, leave chats
- Text messages, replies, edits, delete for me / for everyone
- **Any emoji and any sticker as a reaction**, with counters, highlighted own reactions and pop animations, up to three at once
- Pinned messages (up to ten per chat), forwarding
- **Polls** — 2–10 options, single or multiple choice, anonymous or named, live result bars;
  tapping your own choice again withdraws the vote
- Photos (auto-compressed), video, files, GIFs, voice messages, stickers
- **One smart record button**: tap to switch voice ↔ video, hold to record, swipe up to lock, slide away to cancel
- **Voice messages with a real Telegram-style waveform** (recorded from the microphone) — sent on release
- **Circular video messages**, 90 s max, with a live SVG ring that turns amber then red; at the limit the
  clip stops itself and opens a review sheet (Send / Delete) where you can watch it before it is permanent
- **Unified emoji / sticker / GIF picker**: 1100+ searchable emoji in 8 categories, sticker packs, GIF grid
- **Sticker Studio**: crop/fit to 512×512, freehand brush with colour + size, background eraser,
  magic-wand remove, draggable text and emoji with a white contour — saves straight into a pack.
  Animated GIF / WebP / APNG are uploaded untouched so the animation survives
- **Profiles and directory**: avatar, @username, bio, online / last seen, shared media tabs;
  New Chat shows everyone A–Z (and А–Я in Russian) with letter headers and a live filter
- **Avatars everywhere**: a photo replaces initials in the chat list, header, message rows,
  member lists, call tiles and the profile itself — with a circular crop editor (drag to pan,
  wheel or pinch to zoom, 512 px JPEG before upload) and a reset that goes back to initials.
  Groups and channels have their own photo, admin-only
- **Profile music** — pin an audio file to your profile; it plays for anyone who opens it, with
  a mini-player bar that keeps playing while you move between chats
- **Chat menu**: view profile, mute for 8 h / 1 week / forever, search inside the chat,
  **clear history for yourself or for everyone**, delete or leave
- **Background playback**: Media Session metadata with lock-screen controls, plus a Screen Wake Lock
  during calls
- **Packaging**: Capacitor Android shell in `mobile/`, Electron app in `desktop/`
- **Web Push notifications** that arrive with the tab and browser closed (VAPID, no third-party service)
- **TURN relay support** for calls that cannot connect peer-to-peer
- **Custom audio player** with waveform seeking and 1× / 1.5× / 2× speed
- **Custom video player** with play, seek, mute and fullscreen
- **File previews** for text/code, images, audio, video, and download for everything else
- Attachment sheet: photo/video, camera, any file, video message (same engine as the record button)
- **Preview before sending**, captions, paste screenshots with Ctrl+V, drag & drop
- **1:1 and small group audio / video calls** — a mesh, no SFU: up to 6 people on audio and 4
  on video (each pair is one connection). Participant grid, per-tile mute state, active-speaker
  highlight, an in-app minimise card, and **real Picture-in-Picture** — a Document PiP window
  with the video or avatar, live timer, mute and hang-up, an element PiP fallback for browsers
  without it, and Android's native PiP that survives leaving the app. Leaving a group call does
  not end it for the others. **Screen sharing** in group calls: the display replaces the camera
  track on every peer connection, and stopping it puts the camera back
- **Audio output switcher** — earpiece, speaker, wired headset and Bluetooth (A2DP/HFP) with
  `enumerateDevices` + `devicechange`; a removed device falls back automatically
- Call system messages in the chat (ended, declined, missed, cancelled, duration)
- Typing indicators, online status, read receipts in DMs
- Browser notifications with a proper permission prompt, plus full background Web Push
- **Light and dark themes, six accent colours and nine procedural wallpapers**, applied before
  the first paint from `localStorage`; honours `prefers-reduced-motion`
- **Swipe right on a bubble to reply**, edge-swipe from the left to go back
- Mobile-first Telegram-style UI, inline SVG icons and smooth animations
- All data stays on your phone: `data/nest.db` + `data/media/`
- Media picker as a bottom sheet on phones and a floating popover on desktop

## Quick start on Termux

```bash
pkg update -y
pkg install -y nodejs git tmux termux-api curl
git clone https://github.com/FridayPlay200/messenger.git ~/my_messenger
cd ~/my_messenger
npm install --omit=dev
termux-wake-lock
node server.js
```

Check that Node is new enough (needs `node:sqlite`):

```bash
node -v          # 23.4 or newer
```

Open `http://localhost:3000` on the phone to confirm it starts. Microphone and camera access need HTTPS, so use the Tuna URL below for real use.

## Public HTTPS with Tuna (recommended)

[Tuna](https://tuna.am) is a Russian tunneling service. It works from Russian networks, gives a permanent `*.tuna.am` subdomain on the free plan, and does not limit tunnel uptime. That makes it the primary option for this phone.

### 1. Install the Tuna CLI on Termux

The Linux ARM64 build is a static binary and runs in Termux:

```bash
mkdir -p ~/bin
cd /tmp
curl -fL -o tuna.tar.gz https://releases.tuna.am/tuna/latest/tuna_linux_arm64.tar.gz
tar -xzf tuna.tar.gz
mkdir -p ~/bin
cp tuna ~/bin/tuna
chmod 755 ~/bin/tuna
echo 'export PATH="$HOME/bin:$PATH"' >> ~/.bashrc
source ~/.bashrc
tuna --help
```

### 2. Log in

Termux has no system keyring, so use the browser link and store the session in a file:

```bash
tuna login --no-browser --insecure-storage
```

Open the printed link on the phone, approve the device, and return to Termux.

Alternative for servers: create an API key at <https://tuna.am> → profile → API keys, then:

```bash
echo 'PASTE_API_KEY' | tuna login --with-api-key
```

### 3. Find your free subdomain

On the free plan Tuna assigns one permanent address to the account and it cannot be renamed.
Read it with:

```bash
tuna domain list
```

The output contains one name such as `calm-otter-4821`, which maps to
`https://calm-otter-4821.ru.tuna.am` (some accounts get the plain `*.tuna.am` form).
Custom names and own domains need a paid plan — see [Custom domain](#custom-domain-newvisualru-registered-at-beget).

### 4. Run the tunnel

In a second tmux window, while `node server.js` runs in the first:

```bash
tuna http 3000
```

Tuna prints the public URL. Open it on any phone. The tunnel stays up until you stop it, and the address survives restarts because it belongs to the account, not to one process.

This project's own address is `merry-squid-2022.a.tuna.free`. Take the exact flag from
`tuna domain list` (it prints a ready-made command per name) and use it every time: started
without a name, the tunnel gets a random one, and the apps — which open this address — would
show their setup screen instead of the messenger. Nothing in `server.js` depends on the
hostname; only the two shells know it.

If your plan or account does allow a chosen name, pass it explicitly:

```bash
tuna http 3000 --subdomain=your-name
```

### 5. Run both 24/7

```bash
termux-wake-lock
tmux new -s nest
# window 0: node server.js

# Ctrl-b c  (new tmux window)
tuna http 3000

# Ctrl-b d  (detach both)
# tmux attach -t nest   (later)
```

Also:

- Disable battery optimization for Termux in Android settings.
- Keep the phone charging.
- If Android still kills it, open Termux occasionally and check `tmux attach -t nest`.

### Hosting it on a phone without wearing it out

The database runs in WAL mode with `synchronous = NORMAL`: commits are not `fsync`ed on every
message, only checkpoints are, which is the difference between a warm phone and a hot one.
Two settings in `server.js` are tuned for flash rather than for a server:

- `wal_autocheckpoint = 200` pages (the SQLite default is 1000). The `-wal` file stays a few
  hundred KB instead of growing to megabytes between checkpoints — less to write, less to
  recover after Android kills the process.
- `PRAGMA optimize` runs at startup and then every 30 minutes, so the planner keeps good
  statistics on the `messages`/`chat_members` indexes as the database grows.

Startup also does a little housekeeping off the request path: expired sessions and calls that
ended more than a week ago are deleted, and every account gets its Saved Messages chat if it
does not have one yet.

Practical notes:

- `termux-wake-lock` is not optional. Without it Android suspends the CPU when the screen goes
  off and both the server and the tunnel stop answering.
- Settings → Apps → Termux → Battery → **Unrestricted**. On MIUI/EMUI/ColorOS also enable
  "Autostart" and lock the app in the recents screen.
- A 5 V/2 A charger keeps up with a phone that is serving a handful of chats; wireless charging
  does not.
- `data/nest.db-wal` is normal and is not a leak. If it is ever larger than a few MB, the
  process was killed mid-checkpoint; SQLite repairs it on the next start.

### Tuna alternatives (Russia-friendly)

If Tuna is unavailable, these also work from Russian networks:

- **CloudPub** — <https://cloudpub.ru> (Russian, free tier, CLI/account).
- **RuTunnel** — <https://rutunnel.ru> (Russian, paid plans).
- SSH reverse tunnels such as `localhost.run` or your own VPS.

Pinggy is no longer the primary option because its free addresses are unreliable from Russia.

## Custom domain `newvisual.ru` (registered at Beget)

**Reality check first.** Tuna's free plan does not include own domains: `tuna domain reserve
newvisual.ru` answers `402 Payment Required`, and both Tuna (Профи, 299 ₽/mo) and CloudPub
(PRO, 399 ₽/mo) charge for it. The free option is to keep the assigned `*.tuna.am` address
and point `newvisual.ru` at it with a redirect service, or to run your own VPS proxy.

### Option A — free: redirect the domain to the tunnel

DNS alone cannot return an HTTP redirect, and Beget's zone editor has no "forwarding" row.
The free way is a redirect service that answers HTTPS for your apex domain:

1. Start the tunnel and note the address from `tuna domain list` (for example
   `https://abcdef.tuna.am`).
2. Register at [redirect.pizza](https://redirect.pizza/register) → **Add redirect**:
   source `newvisual.ru`, destination `https://abcdef.tuna.am`, type **308**, with path and
   query forwarding on. Add `www.newvisual.ru` to the same destination.
3. In Beget: **Домены → newvisual.ru → DNS-записи** (the zone editor, not nameservers).
   Delete the old A record for `@`, then add:

   | Type | Name | Value |
   | --- | --- | --- |
   | A | `@` | `89.106.200.1` |
   | AAAA | `@` | `2a12:5240::1` |
   | CNAME | `www` | `edge.redirect.pizza` |

   Copy the addresses from the redirect.pizza panel — they are theirs and can change.
   If the editor offers no CNAME, use A + AAAA on `www` with the same two addresses.
   Keep the NS, MX and `v=spf1 redirect=beget.com` TXT records: removing them breaks mail.
4. Result: `newvisual.ru` opens the messenger, but the address bar switches to the Tuna
   host. Zero cost, certificate handled by the redirect service.

The native apps are no longer tied to the tunnel at build time: the UI is bundled, and the
tunnel address is entered in **Server connection** (the gear on the login card) or read from
`NEST_URL` in the desktop shell. Update the deep-link host in the Android manifest if you use
verified https links. Step-by-step with verification commands: [`DOMAIN.md`](DOMAIN.md).

### Option B — paid: Tuna custom domain (apex)

If you subscribe to a plan that includes own domains:

```bash
tuna domain reserve newvisual.ru
tuna domain get newvisual.ru     # prints the exact records Tuna expects
```

For an **apex-only** setup (`newvisual.ru`, no `www`) Tuna expects A records, never AAAA:

| Type | Name | Value |
|---|---|---|
| A | `@` | `185.247.185.62` |
| A | `@` | `31.130.149.54` |
| TXT | `@` | the validation value from `tuna domain get` |

Keep the existing `v=spf1 redirect=beget.com` TXT record if you use Beget mail — it is a
different TXT record and can live next to the validation one. Do not add AAAA records: Tuna
does not support IPv6 for custom domains, and an AAAA record makes some resolvers prefer a
dead path. Then:

```bash
tuna domain revalidate newvisual.ru
tuna http 3000 --domain=newvisual.ru
```

Tuna issues and renews the HTTPS certificate. To also serve `www`, either reserve it
separately with `--redirect-to=www.newvisual.ru` (308 gateway) or add a CNAME for `www` to
the apex.

### Option C — VPS reverse proxy (free if you already have a VPS)

1. Point `newvisual.ru` A records at the VPS in Beget DNS.
2. On the VPS install Caddy or nginx and proxy `https://newvisual.ru` to the tunnel.
3. From Termux keep a reverse SSH tunnel to the VPS:

   ```bash
   ssh -N -R 127.0.0.1:3000:127.0.0.1:3000 user@your-vps
   ```

4. Caddy example:

   ```caddyfile
   newvisual.ru {
       reverse_proxy 127.0.0.1:3000
   }
   ```

This is the only free way to get your own domain in the address bar, and it needs a VPS
plus a reliable SSH connection.

## Installable apps (optional)

The web app is the product; the two shells below only add native packaging. Neither is needed
to use Nest on a phone — "Add to Home Screen" already gives you a full-screen app with push.

**Android APK** (`mobile/`, Capacitor) — the UI is bundled in the APK, so it opens instantly and
works offline; only `/api`, `/media` and `/socket.io` go to the server chosen in
**Server connection**:

```bash
cd mobile && npm install
npx cap add android      # once, generates mobile/android
npm run apk:debug        # manifest + icons + sync + build
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

`npm run apk:debug` runs `apply-native.sh`, which copies the manifest and the checked-in
icons into the generated project — `npx cap add android` resets both to Capacitor defaults —
and stamps `mobile/package.json`'s version into `build.gradle`, so the APK reports `4.4.0`
instead of Gradle's default `1.0`.

There are two version numbers and they are allowed to differ: `package.json` at the root is
the **server**, `mobile/package.json` and `desktop/package.json` are the **shells**. A shell
rebuild is needed when native code changes or when you want the latest web UI inside the
bundle (`npm run sync:www` copies `public/` into the shell before every build), so the pair
moves independently. `tools/pack-apps.sh` names each artifact after the shell
that produced it and prints both numbers, which is why a release is `Nest-4.4.0-*.apk`
against a `6.5.0` server.
Android builds need a JDK 17 and the Android SDK, so do this on a computer, not in Termux.
No address is compiled in: install the APK, open **Server connection** from the login card,
and enter the tunnel address (and, optionally, the home Wi-Fi address for automatic LAN
failover). Details: [`mobile/README.md`](mobile/README.md).

**Desktop** (`desktop/`, Electron) — a window with working microphone/camera permissions and a
tray icon:

```bash
cd desktop && npm install
NEST_URL=https://your-address npm start     # run once against any server
npm run dist:linux                          # Linux tar.gz bundle
npm run dist:win                            # NSIS installer + portable .exe
```

The UI is **bundled**: `desktop/www` is served through the `app://nest` protocol, so the window
paints immediately and cached chats are readable without a network. The server address lives
in **Server connection** (also editable from the login card) and is saved to `server.json` in
the app's config directory; only `/api`, `/media` and `/socket.io` are proxied to it. If the
address stops answering, the page shows its reconnect bar instead of an empty grey window.
`NEST_URL` overrides it, which is how the dev server is tested.

Both shells are built from one icon: edit `assets/icon-1024.png`, run
`python3 tools/make_icons.py`, then rebuild.

The three installers are also committed nowhere but collected by one script, because the
build folders are wiped on every rebuild:

```bash
./tools/pack-apps.sh     # -> release/Nest-<shell-version>-{android.apk,linux-x64.tar.gz,win-x64-setup.exe,win-x64-portable.exe}
```

It copies what is already built, writes `release/SHA256SUMS.txt` and prints the sums; it does
not build anything. It also writes `release/BUILD`, which records the UI hash that the copies
actually contain; `/api/update` refuses to offer a package whose stamp does not match the
running server code, so a half-updated release folder cannot hand out the wrong build. The
server also serves that folder at **`/apps`**, so a phone on the same network (or anyone with
the tunnel URL) can download the APK straight from the app's own address instead of
transferring it over adb. `release/` is gitignored except for the landing page, the checksums,
the size manifest and `BUILD`; on a git-only deployment the binaries are fetched from the
release host named in `release/BUILD` (or `RELEASE_BASE_URL`), so `/apps/<file>` redirects
instead of answering 404.

Details: [`desktop/README.md`](desktop/README.md).

## First use

1. Open the HTTPS URL.
2. Tap **Create account**, choose a username (`a-z`, `0-9`, `_`), display name and password.
3. Leave **Remember me** checked on your own phone; uncheck it on shared devices.
4. Share the same URL with friends. Each person creates their own account.
5. Tap **+ → Direct**, search for `@username`, and start chatting.
6. On Android, use the browser menu → **Add to Home screen** for an app-like shortcut.
   On iPhone, use Safari → **Share** → **Add to Home Screen** (see below).
7. Tap **Enable message notifications** once so the browser can ask for permission.

### iPhone (Home Screen web app)

There is no native iOS build. Safari can install the same web app, and iOS 16.4+ delivers Web
Push only to that installed copy:

1. Open the server URL in **Safari** (not Chrome or an in-app browser).
2. Tap **Share** → **Add to Home Screen** → **Add**.
3. Open Nest from the new icon, sign in, and allow notifications when asked.

Notifications then arrive while Nest is closed. In a normal Safari tab there is no
`Notification` API at all; the app shows **Add Nest to Home Screen** instead of a bell that
cannot work, and opening that banner repeats these steps. Camera, microphone and calls work in
the installed app on iOS 16.4+ as well. Older iOS can still use chats, but not background push.

### Invite code (recommended for a public URL)

By default anyone who knows the URL can register. To close registration:

```bash
INVITE_CODE='some-long-secret' node server.js
```

Then the **Invite code** field is required when creating an account. Existing accounts still log in normally.

## The record button

The right-hand button in the composer does everything in one gesture:

| Gesture | Result |
|---|---|
| Tap | switches between voice and video (the icon and hint update) |
| Press and hold | starts recording immediately in the selected mode, with a live waveform or camera preview and timer |
| Swipe up while holding | locks hands-free; **Cancel** and **Send** stay on screen |
| Slide left / swipe down | discards the recording without sending |
| Tap the record button while locked | sends |
| Flip button in the video preview | switches front/rear camera **without restarting the recorder** |

Recording starts only after a ~130 ms hold, so a tap never flashes the camera or asks for
microphone permission. Video notes are recorded from a square canvas fed by the camera, which
is why the camera can be swapped mid-clip: the `MediaRecorder` keeps recording the same stream.

What happens when you let go:

- **Voice** — sent immediately. There is no preview card, because the waveform in the chat
  already shows what you recorded. Max 5 minutes.
- **Circular video** — max 90 s, with the ring around the button counting down (violet → amber
  at 62 % → red at 86 %). At the limit the clip stops itself and both an early release and the
  auto-stop open a review sheet with the clip playing muted, a timer, and **Send / Delete**.
  Nothing is uploaded until you tap Send, and `Esc` deletes.

## Sending media

- **Paperclip → Photo or video** opens the gallery/file picker.
- **Paperclip → Camera** opens the phone camera and sends the photo.
- **Paperclip → File** sends any file up to 50 MB.
- **Smiley button** opens the unified picker: emoji (8 categories + keyword search),
  stickers (packs, plus your own) and GIFs (searchable grid).
- **Ctrl+V** pastes a screenshot from the clipboard as an attachment.
- Drag files onto the window on desktop.
- Photos, videos and files open a preview first: remove items, add a caption, or cancel before
  sending. A voice note does not — it goes straight to the chat.
- Tap an image to open it fullscreen. Tap a text file to preview its contents. All files have a download button.

### Sticker Studio

**Picker → Stickers → + Add** opens the editor. A static image becomes a 512×512 transparent
sticker; a GIF, animated WebP or APNG skips the editor and asks for an emoji tag, because
flattening it would cost the animation.

| Tool | What it does |
|---|---|
| Move | drag the image to reframe it, or drag a piece of text/emoji to place it |
| Brush | freehand drawing, six colours, size slider |
| Eraser | rubs pixels back to transparent |
| Wand | flood-fills from the tapped pixel and makes that colour transparent (one tap on the background) |
| Text | type into the field, then tap the canvas; drag to move, adjust size |
| Emoji | same placement, from the emoji field |
| Contour | white outline behind text and emoji so they read on any chat background |
| Undo | back to the previous edit, 40 steps |

The result is stored as a real PNG with an alpha channel, in the pack you selected. Packs can be
created, renamed and removed from the same drawer, and a sticker's emoji tag is used for its
search and for reactions.

### Reactions

Open a message's menu and tap ☺ to add a reaction. Counters appear under the bubble, your
own reactions are highlighted, and tapping a chip toggles it with a small pop animation.
The **+** button at the end of the quick row opens the full picker in reaction mode, so
*any* emoji or *any* sticker from your packs can be a reaction — not just the presets.

## Limits

| Item | Limit |
|---|---|
| Text message | 4000 characters |
| Photo, sticker | 25 MB, 8 MB |
| Video, video message, other files | 50 MB each |
| Voice / audio | 25 MB |
| Voice recording | 5 minutes |
| Video message | 90 seconds |
| Photo resize | longest side 1600 px, JPEG |
| Audio / video call | 6 people on audio, 4 on video |
| Poll | 10 options, 4000-character question |
| Uploads | 120 per user per 10 minutes |

Photos are compressed in the browser before upload. Videos, voice notes and animated stickers are
uploaded as-is. The server refuses a file whose MIME type does not belong to the upload kind (415),
too-large bodies (413, with the ceiling in the message) and truncated uploads (400). The numeric
limits live in one place — `LIMITS` in `server.js` — and are published to the client through
`/api/config`, so the browser never refuses a file the server would accept.

## Speed on a slow link

The app is one HTML shell, one script and one socket library; everything else is fetched on
demand. Four things keep the first paint cheap over a phone connection:

- **The shell is gzipped.** `index.html` is 98 KB on disk and 21 KB on the wire. The
  compression step tests the resolved file, not the request path, so `/` is covered — it used
  to be the one file served uncompressed, and it is the one every visit waits on.
- **`app.js` is versioned by content.** The shell is rendered with `/app.js?v=<hash>`, so the
  browser caches the script (79 KB gzipped) for a year and a returning visit transfers
  **0 bytes** of it. A deploy changes the hash and the URL with it, so there is no
  stale-code trade-off.
- **socket.io loads after login.** 37 KB gzipped, needed only by a signed-in user; the login
  screen no longer downloads it. If the download fails it is retried, with the connection bar
  visible instead of a silent dead app.
- **The service worker gives the network 2.2 s, then serves the cache.** It used to wait 8 s
  before falling back, which on a weak signal looked like a frozen page; an offline reload now
  paints in well under a second.

Measured through a 120 ms / 400 KB/s link: cold load 512 → 372 ms, shell 98 → 21 KB, second
visit 0 bytes for the script. `/api/config` is `max-age=60` so a phone does not refetch the
limits on every visit. The chat list now patches rows in place instead of re-rendering, so an
incoming message costs one text node per field rather than a rebuild of the list.

### Signed out is not the same as out of range

A phone in a lift and a phone whose session was revoked look identical from inside the app, and
the old build treated both as "log in again" — which threw away the token and the cached chat
list the moment the tunnel hiccuped. They are now handled apart. `boot()` clears the session
only on a real `401`/`403` from `/api/me`; any network failure keeps the token, shows the cached
shell with the chats already rendered, and puts **No connection — showing saved chats** in the
bar that socket reconnects already uses. A 5-second timer retries `/api/me`; the first
successful answer drops the bar and reconnects, and a genuine `401` at that point still signs
out. A message that cannot leave the phone keeps its bubble with a red **retry** marker instead
of a clock that never stops; tapping it re-sends under the same `clientId`, so a message that
did arrive is deduplicated rather than posted twice.

### When the tunnel, not the app, is what hangs

Tuna answers a **browser-looking** request with its own page on free accounts — «Требуется
подтверждение», a «Посетить» button that stays disabled for five seconds, and a stylesheet
loaded from `fonts.cdnfonts.com`. That stylesheet can hang, so the button never enables and
the site looks like it loads forever without ever reaching the login form. Tuna documents the
way past it: the request header **`tuna-skip-browser-warning`**.

Four defences are in place:

- **The apps never see it.** The APK (`overrideUserAgent`) and the desktop window send a
  non-browser User-Agent *and* the `tuna-skip-browser-warning` header on every request to the
  app's origin (`webRequest.onBeforeSendHeaders` in `desktop/main.js`). Verified on the
  packaged desktop build: `https://merry-squid-2022.a.tuna.free` opens straight to the login
  screen with zero external requests and no interstitial.
- **A browser pays for it once, at most.** The first visit has no service worker yet, so it
  gets Tuna's page — one press of «Посетить». From then on the worker forwards every
  navigation with the skip header, so the page does not come back even after Tuna's own
  one-week cookie expires. Verified in a simulated tunnel (`swskip.mjs`): exactly one
  interstitial, then the app on every later visit and on deep links, with cookies cleared.
- **The worker cannot poison itself.** A navigation response is cached only if the HTML really
  contains `/app.js`. A tunnel interstitial is also `200 text/html`, and caching it as the app
  shell used to make the app unable to start ever again, even after the tunnel recovered.
- **Nothing waits forever.** `api()` had no deadline at all, so a stalled login left the button
  disabled indefinitely; `boot()` retried silently in a loop. Now a stalled request is
  abandoned after 12 s (5 s for the boot check), `boot()` tries twice more and then shows the
  login screen with "The server is not answering…" — about 20 s end to end, measured.

With the interstitial out of the way the app itself is quick: 309 ms cold, 91 ms warm and a
32 ms login round trip through the tunnel.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address |
| `DATA_DIR` | `./data` | Database, media, VAPID keys and GIF cache |
| `INVITE_CODE` | empty | If set, required for new registrations |
| `PUBLIC_URL` | auto | Canonical public origin, e.g. `https://calm-otter-4821.ru.tuna.am` |
| `ALLOWED_ORIGINS` | empty | Comma-separated extra origins allowed for CORS and the socket |
| `VAPID_SUBJECT` | `mailto:admin@example.com` | Contact address sent with push messages |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | generated | Fixed VAPID keys instead of `data/vapid.json` |
| `TURN_URLS` | empty | Comma-separated `turn:` URLs |
| `TURN_SECRET` | empty | coturn `static-auth-secret`, enables time-limited credentials |
| `TURN_USERNAME` / `TURN_CREDENTIAL` | empty | Static TURN login if you have no shared secret |

Example:

```bash
PORT=3000 \
INVITE_CODE='friends-2026' \
DATA_DIR="$HOME/nest-data" \
PUBLIC_URL='https://calm-otter-4821.ru.tuna.am' \
node server.js
```

### Web Push

Push works out of the box: on first start the server writes `data/vapid.json` with a VAPID
key pair and advertises the public key at `/api/config`. The browser subscribes through
`/sw.js`, the subscription is stored in `push_subscriptions`, and new messages are pushed to
anyone who has no live socket. Nothing leaves your phone except the encrypted push payload
sent to the browser vendor's push service.

- Keep `data/vapid.json` in your backups. Replacing it invalidates subscriptions; clients
  detect the key change on next open and re-subscribe automatically.
- If you change the public URL (new tunnel, own domain), open the app once on that origin
  and enable notifications again: push subscriptions are bound to the origin.
- iOS Safari only delivers Web Push to a site added to the Home Screen (16.4+).
- `POST /api/push/test` (authenticated) sends a test notification to the caller.

### TURN for calls

Calls try STUN first and fall back to TURN when both sides are behind strict carrier NAT.
Two ways to provide it:

```bash
# static credentials
TURN_URLS='turn:turn.example.org:3478?transport=udp,turn:turn.example.org:3478?transport=tcp' \
TURN_USERNAME=nest TURN_CREDENTIAL='secret' node server.js

# coturn shared secret (credentials are derived per user and expire in 12 h)
TURN_URLS='turn:turn.example.org:3478?transport=udp' TURN_SECRET='coturn-static-auth-secret' node server.js
```

Free relays such as Metered's OpenRelay work too — put their URLs and credentials in the same
variables. `/api/turn` returns the `iceServers` array the browser should use, so no
credentials are ever hard-coded in the client.

The database is migrated automatically on start (adds the `media.waveform` and `sessions.remember` columns), so an existing `data/` folder keeps working after `git pull`.

## Backup and update

Stop the server first, then copy the data folder:

```bash
cp -r ~/my_messenger/data ~/nest-backup-$(date +%F)
```

Update the app (data is kept):

```bash
cd ~/my_messenger
git stash push README.md      # only if you edited the README on the phone
git pull
npm install --omit=dev
# restart: Ctrl-C in the server window, then node server.js
```

The schema migrates itself on start: sticker packs and stickers gain the v4 columns, old
packs get a title and a creator, every user is attached to the builtin pack, and media files
stay where they are (`/media/:id` reads both the old flat layout and `media/<kind>/`). This
version adds `chat_members.archived`, `users.pinned_track_media_id`, `calls.group_mode`,
`chats.avatar_media_id`, `messages.quote_text` / `silent` / `effect` / `entities` / `album_id` /
`hidden_sender` and `media.view_once`, plus the `call_participants`, `polls`, `poll_options`,
`poll_votes`, `media_views`, `drafts`, `scheduled_messages` and `chat_folders` tables. Every
change is additive and wrapped in `try { db.exec('ALTER TABLE …') } catch {}`, so
an existing `data/` folder opens unchanged and old rows simply read as "not archived, no pinned
track, no group photo, 1:1 call, plain text".
Nothing is deleted, but take the backup above anyway.

After the restart, **close the app completely once** (swipe it out of recents) and reopen it.
The service worker is network-first for `app.js` and `index.html`, so from this version on a
deploy takes effect on the next open instead of after a cache clear. Open tabs are told as well:
they poll `/api/version` once a minute and show a green "New version — reload" bar.

## Security notes

- Passwords are hashed with scrypt and a random salt; session tokens are random 256-bit values.
- Sessions live in an HttpOnly `SameSite=Lax` cookie and a Bearer token. **Remember me** uses `localStorage` + a 90-day cookie; without it the token is kept in `sessionStorage` and the cookie expires when the browser closes.
- Media files require a valid session **and** a reason to see that file: ownership, being an
  attachment in a chat you are in, a sticker (packs are shared), a chat photo of a chat you are
  in, or the avatar of somebody you share a chat with. The id is 128 random bits and there is no
  endpoint that lists them.
- CSP, `no-referrer`, `nosniff` and `SAMEORIGIN` headers are enabled. `img-src`/`media-src` stay `'self'`, so even the GIF picker is served through this server rather than a third-party CDN.
- Socket upgrades are origin-checked when `ALLOWED_ORIGINS` is set, which stops another site from opening your socket through a tunnel.
- Push payloads are encrypted end-to-end between this server and the browser's push service. Message text never goes to Tenor, Google or any other third party.
- Rate limits apply to login and message sends; media requires chat membership.
- Always use the HTTPS tunnel URL. Plain HTTP on the LAN will not get microphone/camera access and exposes traffic.
- If you share the URL publicly, set `INVITE_CODE`.
- This is a friends-and-family messenger, not a hardened public platform. There is no end-to-end encryption between users.

## Known limitations

- **Push needs permission and HTTPS.** Background delivery works with the tab and browser closed on Chrome/Edge/Firefox for Android and desktop. iOS Safari requires the site to be added to the Home Screen (16.4+); older iOS only notifies while the tab is open.
- **Push subscriptions are per origin.** Changing from the Tuna address to your own domain means re-enabling notifications once on the new origin.
- **Calls still need a usable network path.** With `TURN_URLS` configured, relayed calls work behind strict carrier NAT. Without TURN, two symmetric-NAT peers may fail; chat, media and groups are unaffected.
- **Group calls are a mesh, not an SFU.** Every participant connects to every other one, so the
  cap is 6 people on audio and 4 on video (`6·5/2 = 15` and `4·3/2 = 6` connections). The limit
  is enforced in the UI and in `call:start` rather than silently degrading; a bigger call needs
  a media server, which this project deliberately does not ship.
- **Screen sharing is a group-call feature.** It swaps the display track into a video m-line
  that is pre-negotiated on every mesh link, so a 1:1 call does not offer it. Shared tab audio is
  not captured: one microphone plus a tab's sound in the same call is mostly feedback.
- **Earpiece/speaker/Bluetooth switching is best-effort.** The output sheet is built from
  `enumerateDevices()` and `setSinkId`, so it is hidden when `setSinkId` is missing (notably
  iOS). On Android, Chrome honours it for A2DP output; HFP (headset microphone) depends on the
  OS mixing the route, and other browsers may ignore the request, in which case the phone's own
  output routing applies.
- **Picture-in-Picture depends on the browser.** Chromium supports the Document PiP window
  used for voice calls; Firefox supports only element PiP, so there a video call floats its
  video while a voice call keeps the in-app card. Android uses the system PiP window and needs
  the 4.3 shell or newer; the web app alone cannot create it.
- **Video note camera flip** is offered on mobile only. On some browsers (Firefox) swapping tracks on a live `MediaRecorder` stops it, which is why the recorder consumes a canvas instead.
- **Video stickers work but are not created in the app.** A `.webm` sticker uploaded through the
  API is stored, flagged animated, rendered as a looping muted video in the picker and in the
  chat. There is no in-app recorder for one, and no Telegram pack import: a pack lives on the
  server that stores its files, so installing someone's pack on the same server works while
  importing a `.tgs`/Telegram link does not.
- **Tuna free plan** includes one permanent auto-assigned `*.tuna.am` subdomain, not custom domains and not a chosen name.
- **Channels are broadcast-only**: owner/admin can post, members read.
- **GIF catalog is curated** (20 animated clips). Adding more means editing `GIF_CATALOG` in `server.js`; there is no Tenor API key and no user-supplied GIF search.

## Troubleshooting

**`node:sqlite is unavailable`** — Node is too old. Run `pkg install -y nodejs` and check `node -v` (23.4+).

**`EADDRINUSE`** — another copy is already running:

```bash
pkill -f "node server.js"
```

**Tuna shows a «Посетить» page on the first visit** — that is Tuna's own interstitial for a
free tunnel, not Nest. Tap it once; the tunnel then forwards to the app, and the installed
shells and a custom domain do not show it.

**`tuna: command not found`** — add `$HOME/bin` to `PATH` (`source ~/.bashrc`) or run `~/bin/tuna`.

**Tuna login fails in Termux** — use `--insecure-storage` (Termux has no keyring) or an API key with `--with-api-key`.

**Microphone/camera blocked** — open the `https://` URL, not `http://192.168...`, and allow the permission in the browser.

**Images show a broken icon** — cookies are blocked or the session expired. Log out and log in again.

**Tunnel returns 530 / stops responding** — the Termux process was frozen or the tunnel died. Re-run `tuna http 3000`, keep `termux-wake-lock`, disable battery optimization.

**`tuna domain reserve` returns 402** — own domains are a paid feature. Use the free
`*.tuna.am` address, or see [Custom domain](#custom-domain-newvisualru-registered-at-beget)
for the redirect and VPS options.

**No push notifications** — check `GET /healthz` (`"push": true`), confirm the site is on
HTTPS, allow notifications in the browser, then open profile → notifications again. On iOS
add the site to the Home Screen first. `POST /api/push/test` reports how many devices
accepted the message.

**Calls connect but have no audio** — a firewall may be blocking UDP. Set `TURN_URLS` with
`?transport=tcp` as one of the URLs so calls can fall back to TCP 443.

**The call button is missing in a group** — it should not be; group calls are supported. Make
sure you are on the current build: the header shows the call buttons in direct **and** group
chats, and an older cached `app.js` hid them in groups. Reload once, or wait for the
"New version — reload" bar.

**A new deploy does not reach the phone** — the browser build polls `/api/version` once a
minute and shows a green "New version — reload" bar. The Android and desktop apps bundle the
UI, so they cannot reload into new code: they poll the same endpoint, compare it with the
`build.json` inside the package, and show "New version — update". Tapping it asks the server
for the package that matches the running code (`/api/update`), downloads it and starts the
system installer (the APK installer on Android, the setup on Windows; AppImage replaces
itself). The server must have `release/` beside `server.js` and the folder must have been
written by `tools/pack-apps.sh`; otherwise the bar opens the `/apps` download page instead.
When the deployment only has the git tree, `/api/update` returns the release host from
`release/BUILD` (or `RELEASE_BASE_URL`), the device downloads the same bytes from there, and
the SHA-256 check still runs before anything is installed. Server-side API changes do not need
a new APK. A build from before the updater existed cannot update itself — install the current
package once; every build after that can.

**The update button opens "Cannot GET /apps/Nest-….exe"** — that answer comes from Express,
not from Nest, so the server is running but has no `release/` folder beside `server.js`. Git
does not store the 80–100 MB packages: a clone has `release/BUILD`, `SHA256SUMS.txt` and the
landing page, but not the binaries. Fix it in one of two ways: copy the `release/` folder from
the build machine, or leave the git-only tree and let the server redirect to the release host
named in `release/BUILD` (`base=…`, or set `RELEASE_BASE_URL`). The redirect works only when
`SHA256SUMS.txt` lists that exact file name, because the device still verifies the hash before
installing. To download by hand, open `/apps/` and use the links on that page.

**My new avatar still shows initials** — the photo is only readable by people who share a chat
with you, and the client falls back to initials when the image fails. If the upload succeeded
but nothing changed, check that `/media/<id>` returns 200 in a private window while signed in.
A group photo has to be set by an owner or admin.

**Thumbnails are not generated / the log says "ffmpeg not found"** — `ffmpeg` is optional and
only makes small previews; without it the originals are served and everything else works. Ask
the server what it thinks instead of guessing:

```bash
curl -s localhost:3000/api/version          # {"thumbs":{"available":true|false,"reason":…}}
```

If it says `false`, the reason now distinguishes the cases: `not installed` means `pkg install
-y ffmpeg` on Termux; `not executable`, `cannot execute (wrong architecture?)` or `timed out`
means a package that is present but cannot be run and is a different problem. Installing ffmpeg
while the server is already running is fine — a failed probe is retried every minute, so new
media gets a thumbnail without a restart. Media uploaded in the meantime is not lost: the
first `?thumb=1` request after ffmpeg starts working generates it.

**"Transcription failed: network" on a voice note** — transcription runs in the browser's own
speech service; nothing is uploaded. It needs the browser's speech backend, which is online, and
the note's audio has to be decodable by the browser (`opus`/`webm`, `m4a`/AAC, `wav` all are).
A note recorded in this app now carries its transcript from the moment it is spoken: the
recogniser listens to the same microphone track the recorder writes, so the text is stored on
the message and appears for everyone, including on a browser that cannot transcribe at all.
Received notes are transcribed on demand by decoding the file and feeding the track to the
recogniser — never by playing it out loud. If the button says "This browser can only transcribe
while you record", that engine (Firefox today) has no support for recognising a supplied track;
notes recorded there still get a transcript.

**The speaker button is missing in a call** — the browser cannot switch audio outputs
(`setSinkId` unsupported, common on iOS). Use the phone's own output control.

**Call says "User is offline"** — the other person has no live tab **and** no push
subscription to wake. Calls ring on a closed browser through Web Push; if they never enabled
notifications, open the app once and tap the notification banner. Calls only exist in direct
chats.

**No sound for notifications** — tap the page once after opening it, allow notifications, and check the phone's media volume. Browsers suspend audio until the first user gesture.

**The app looks like an old version after an update** — in v4 or later, close it fully and
reopen. On an older version, clear the site data once, or open the address with
`?v=4` appended. The v4 service worker never serves a cached `app.js` when the network answers.

**"Too many uploads. Try again in 10 min."** — the per-user upload budget (120 files per
10 minutes). It exists so a phone stuck in a retry loop cannot fill the disk. Usually it means
a large file kept aborting: check the signal, then retry once.

**Stickers from a pack added by someone else show as blank** — v4 makes sticker files readable
to any signed-in user, because a pack is shared. If you still see blanks, the server is running
pre-v4 code: restart it and check that `git log -1` shows the v4 commit.

**"Too many accounts from this network, try later"** — registration is capped at 10 new
accounts per hour per address, which a family behind one router can reach while testing. Wait,
or start the server with a higher allowance by editing the `limited('reg|'…)` call in
`server.js`. Existing accounts are unaffected.

**A video message is refused as "too short"** — anything under 2 seconds (or a clip the
recorder produced with no frames) is discarded rather than stored as an unplayable file. Hold
the button slightly longer.

## Project layout

```
server.js                 Express + Socket.IO + node:sqlite backend
public/index.html         UI shell, styles and inline SVG icon sprite
public/app.js             frontend logic (chats, media, players, studio, calls)
public/sw.js              service worker: Web Push, notification clicks, offline shell
public/emoji-index.json   CLDR keyword index for emoji search (1138 emoji)
public/manifest.webmanifest
public/icon.svg, icon-192.png, icon-512.png
mobile/                   Capacitor Android shell + manifest template (see mobile/README.md)
desktop/                  Electron app + electron-builder config (see desktop/README.md)
TODO-V4.md                the v4 checklist, every line verified against a running server
PLAN.md                   the "Telegram-grade" upgrade checklist and how each claim was tested
tests/                    runnable checks (API, browser, mesh calls, upgrade-in-place); see tests/README.md
data/                     created on first run (ignored by git)
  nest.db                 SQLite database
  media/<kind>/           uploaded files, one directory per kind:
                          image/ video/ video_note/ voice/ audio/ file/ sticker/ gif/
  gifs/                   cached GIF thumbnails
  vapid.json              Web Push key pair (back this up)
```

`media/<kind>/<id>` is the current layout; files from older versions that still sit flat in
`data/media/` keep working, `/media/:id` checks both locations.
