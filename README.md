# Nest

A self-hosted messenger for your phone. One Node.js process, built-in SQLite, no external services, no native modules.

Built for a Tecno Spark 20 running Termux 24/7, reachable from any phone through an HTTPS tunnel.

## Features

- Accounts with username + password (scrypt hashes), **Remember me** on trusted devices
- Direct messages, groups and broadcast channels
- Owner/admin/member roles, add/remove members, leave chats
- Text messages, replies, edits, delete for me / for everyone
- Emoji reactions, pinned messages, forwarding
- Photos (auto-compressed), video, files, voice messages
- **Voice messages with a real Telegram-style waveform** (recorded from the microphone)
- **Circular video messages** with a custom player and progress ring
- **Custom audio player** with waveform seeking and 1× / 1.5× / 2× speed
- **Custom video player** with play, seek, mute and fullscreen
- **File previews** for text/code, images, audio, video, and download for everything else
- Attachment sheet: photo/video, camera, any file, video message
- **Preview before sending**, captions, paste screenshots with Ctrl+V, drag & drop
- **1:1 audio and video calls** with mute, camera, flip camera, speaker/earpiece and end controls
- Call system messages in the chat (ended, declined, missed, cancelled, duration)
- Typing indicators, online status, read receipts in DMs
- Browser notifications with a proper permission prompt
- Mobile-first Telegram-style dark UI, inline SVG icons and smooth animations
- All data stays on your phone: `data/nest.db` + `data/media/`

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

### 3. Reserve a permanent subdomain

Pick a name that is not taken, for example `nest-alex`:

```bash
tuna domain reserve nest-alex
```

### 4. Run the tunnel

In a second tmux window, while `node server.js` runs in the first:

```bash
tuna http 3000 --subdomain=nest-alex
```

Tuna prints a URL like `https://nest-alex.tuna.am`. Open it on any phone. The tunnel stays up until you stop it, and the address survives restarts.

### 5. Run both 24/7

```bash
termux-wake-lock
tmux new -s nest
# window 0: node server.js

# Ctrl-b c  (new tmux window)
tuna http 3000 --subdomain=nest-alex

# Ctrl-b d  (detach both)
# tmux attach -t nest   (later)
```

Also:

- Disable battery optimization for Termux in Android settings.
- Keep the phone charging.
- If Android still kills it, open Termux occasionally and check `tmux attach -t nest`.

### Tuna alternatives (Russia-friendly)

If Tuna is unavailable, these also work from Russian networks:

- **CloudPub** — <https://cloudpub.ru> (Russian, free tier, CLI/account).
- **RuTunnel** — <https://rutunnel.ru> (Russian, paid plans).
- SSH reverse tunnels such as `localhost.run` or your own VPS.

Pinggy is no longer the primary option because its free addresses are unreliable from Russia.

## Custom domain `newvisual.ru` (registered at Beget)

You have two realistic paths. **Tuna custom domain** is the simplest, but own-domain support is on Tuna's paid plans (the free plan includes a permanent `*.tuna.am` subdomain). Check the current plan page before starting.

### Option A — Tuna custom domain

1. Make sure your Tuna plan supports custom domains.
2. Reserve the domain in Tuna:

   ```bash
   tuna domain reserve newvisual.ru
   tuna domain get newvisual.ru
   ```

   `tuna domain get` prints the exact DNS records Tuna expects (TXT for validation and/or CNAME/A/AAAA for traffic).
3. In Beget: **Домены → newvisual.ru → DNS-записи**. Add exactly the records Tuna printed.
   - If Tuna gives a CNAME for the apex and Beget refuses CNAME at `@`, add the CNAME for `www` and use `www.newvisual.ru`, or use the A/AAAA records Tuna prints.
   - Keep existing MX records if you use Beget mail.
4. Wait for DNS (usually minutes, up to 24 hours), then revalidate:

   ```bash
   tuna domain revalidate newvisual.ru
   tuna domain get newvisual.ru
   ```

5. Start the tunnel on the domain:

   ```bash
   tuna http 3000 --domain=newvisual.ru
   ```

6. Open `https://newvisual.ru`. Tuna issues the HTTPS certificate automatically.

### Option B — free path: keep the Tuna subdomain

Leave DNS at Beget and use `https://nest-alex.tuna.am` as the public address. In Beget you can add a URL redirect from `newvisual.ru` to the Tuna address (domain settings → redirect), but the address bar will still show the Tuna host. This is the zero-cost option.

### Option C — VPS reverse proxy

If you already have a VPS:

1. Point `newvisual.ru` A/AAAA records at the VPS in Beget DNS.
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

This avoids Tuna's paid plan but needs a VPS and a reliable SSH connection.

## First use

1. Open the HTTPS URL.
2. Tap **Create account**, choose a username (`a-z`, `0-9`, `_`), display name and password.
3. Leave **Remember me** checked on your own phone; uncheck it on shared devices.
4. Share the same URL with friends. Each person creates their own account.
5. Tap **+ → Direct**, search for `@username`, and start chatting.
6. On Android, use the browser menu → **Add to Home screen** for an app-like shortcut.
7. Tap **Enable message notifications** once so the browser can ask for permission.

### Invite code (recommended for a public URL)

By default anyone who knows the URL can register. To close registration:

```bash
INVITE_CODE='some-long-secret' node server.js
```

Then the **Invite code** field is required when creating an account. Existing accounts still log in normally.

## Sending media

- **Paperclip → Photo or video** opens the gallery/file picker.
- **Paperclip → Camera** opens the phone camera and sends the photo.
- **Paperclip → File** sends any file up to 25 MB.
- **Camera button** in the composer records a circular video message in the app.
- **Microphone button** records a voice message with a live waveform.
- **Ctrl+V** pastes a screenshot from the clipboard as an attachment.
- Drag files onto the window on desktop.
- Every attachment opens a preview first: remove items, add a caption, or cancel before sending.
- Tap an image to open it fullscreen. Tap a text file to preview its contents. All files have a download button.

## Limits

| Item | Limit |
|---|---|
| Text message | 4000 characters |
| Photo / video / voice / video message | 10 MB each |
| Other files | 25 MB each |
| Voice recording | 5 minutes |
| Video message | 60 seconds |
| Photo resize | longest side 1600 px, JPEG |

Photos are compressed in the browser before upload. Videos are uploaded as-is.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address |
| `DATA_DIR` | `./data` | Database and media folder |
| `INVITE_CODE` | empty | If set, required for new registrations |

Example:

```bash
PORT=3000 INVITE_CODE='friends-2026' DATA_DIR="$HOME/nest-data" node server.js
```

The database is migrated automatically on start (adds the `media.waveform` and `sessions.remember` columns), so an existing `data/` folder keeps working after `git pull`.

## Backup and update

Stop the server first, then copy the data folder:

```bash
cp -r ~/my_messenger/data ~/nest-backup-$(date +%F)
```

Update the app (data is kept):

```bash
cd ~/my_messenger
git pull
npm install --omit=dev
# restart: Ctrl-C in the server window, then node server.js
```

## Security notes

- Passwords are hashed with scrypt and a random salt; session tokens are random 256-bit values.
- Sessions live in an HttpOnly `SameSite=Lax` cookie and a Bearer token. **Remember me** uses `localStorage` + a 90-day cookie; without it the token is kept in `sessionStorage` and the cookie expires when the browser closes.
- Media files require a valid session **and** membership in a chat that contains the file.
- CSP, `no-referrer`, `nosniff` and `SAMEORIGIN` headers are enabled.
- Always use the HTTPS tunnel URL. Plain HTTP on the LAN will not get microphone/camera access and exposes traffic.
- If you share the URL publicly, set `INVITE_CODE`.
- This is a friends-and-family messenger, not a hardened public platform. There is no push notification service, no end-to-end encryption, and no TURN relay.

## Known limitations

- **Notifications while the tab is closed.** Browsers do not keep WebSockets alive forever. Notifications work while the page is open in the background; for reliable background delivery you would need Web Push (not included).
- **Calls need a workable network path.** 1:1 audio/video calls use WebRTC with public STUN servers. If both sides are behind strict carrier NAT, the call may not connect without a TURN relay. Chat, media and groups are unaffected.
- **Earpiece/speaker switching is best-effort.** Android browsers expose only part of the audio-output API. Nest tries `setSinkId`; if the browser does not support it, use the phone's volume/output controls.
- **Tuna free plan** includes a permanent `*.tuna.am` subdomain but not custom domains.
- **Channels are broadcast-only**: owner/admin can post, members read.

## Troubleshooting

**`node:sqlite is unavailable`** — Node is too old. Run `pkg install -y nodejs` and check `node -v` (23.4+).

**`EADDRINUSE`** — another copy is already running:

```bash
pkill -f "node server.js"
```

**`tuna: command not found`** — add `$HOME/bin` to `PATH` (`source ~/.bashrc`) or run `~/bin/tuna`.

**Tuna login fails in Termux** — use `--insecure-storage` (Termux has no keyring) or an API key with `--with-api-key`.

**Microphone/camera blocked** — open the `https://` URL, not `http://192.168...`, and allow the permission in the browser.

**Images show a broken icon** — cookies are blocked or the session expired. Log out and log in again.

**Tunnel returns 530 / stops responding** — the Termux process was frozen or the tunnel died. Re-run `tuna http 3000 --subdomain=...`, keep `termux-wake-lock`, disable battery optimization.

**Call says "User is offline"** — both people must be online and the chat must be a direct message.

**No sound for notifications** — tap the page once after opening it, allow notifications, and check the phone's media volume. Browsers suspend audio until the first user gesture.

## Project layout

```
server.js                 Express + Socket.IO + node:sqlite backend
public/index.html         UI shell, styles and inline SVG icon sprite
public/app.js             frontend logic (chats, media, players, calls)
public/sw.js              service worker for notification clicks
public/manifest.webmanifest
public/icon.svg
data/                     created on first run (ignored by git)
```
