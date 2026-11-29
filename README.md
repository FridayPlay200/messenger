# Nest

A self-hosted messenger for your phone. One Node.js process, built-in SQLite, no external services, no native modules.

Built for a Tecno Spark 20 running Termux 24/7, reachable from any phone through an HTTPS tunnel.

## Features

- Accounts with username + password (scrypt hashes, 90-day sessions)
- Direct messages, groups and broadcast channels
- Owner/admin/member roles, add/remove members, leave chats
- Text messages, replies, edits, delete for me / for everyone
- Emoji reactions, pinned messages, forwarding
- Photos (auto-compressed), video, files, voice messages
- Typing indicators, online status, read receipts in DMs
- 1:1 WebRTC voice calls with mute
- Mobile-first Telegram-style dark UI
- All data stays on your phone: `data/nest.db` + `data/media/`

## Quick start on Termux

```bash
pkg update -y
pkg install -y nodejs git openssh tmux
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

Open `http://localhost:3000` on the phone to confirm it starts. Microphone access needs HTTPS, so use the tunnel URL below for real use.

## Make it reachable from any phone

The phone is behind home NAT, so use an SSH tunnel. Keep the tunnel and the server in two Termux sessions (or tmux windows).

### Pinggy (no account)

```bash
ssh -p 443 -R0:localhost:3000 free.pinggy.io
```

If it asks for a password, just press Enter. Copy the printed `https://...` URL and open it on any phone.

### localhost.run (no account)

```bash
ssh -R 80:localhost:3000 nokey@localhost.run
```

### Cloudflare quick tunnel (optional)

```bash
pkg install -y cloudflared
cloudflared tunnel --protocol http2 --url http://localhost:3000
```

Cloudflare sometimes gets frozen when Android backgrounds Termux. `termux-wake-lock` and disabling battery optimization help. The `--protocol http2` flag avoids QUIC problems on some networks.

Free tunnel URLs change when the tunnel restarts. For a permanent address you need a stable tunnel/domain (for example a named Cloudflare tunnel) — that is outside this app.

## First use

1. Open the HTTPS URL.
2. Tap **Create account**, choose a username (`a-z`, `0-9`, `_`), display name and password.
3. Share the same URL with friends. Each person creates their own account.
4. Tap **+ → Direct**, search for `@username`, and start chatting.
5. On Android, use the browser menu → **Add to Home screen** for an app-like shortcut.

### Invite code (recommended for a public URL)

By default anyone who knows the URL can register. To close registration:

```bash
INVITE_CODE='some-long-secret' node server.js
```

Then the **Invite code** field is required when creating an account. Existing accounts still log in normally.

## Run it 24/7

```bash
termux-wake-lock
tmux new -s nest
node server.js
# detach: Ctrl-b then d
# reattach later: tmux attach -t nest
```

In a second tmux window run the tunnel. Also:

- Disable battery optimization for Termux in Android settings.
- Keep the phone charging.
- If Android still kills it, open Termux occasionally and check `tmux attach -t nest`.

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

## Limits

| Item | Limit |
|---|---|
| Text message | 4000 characters |
| Photo / video / voice | 10 MB each |
| Other files | 25 MB each |
| Voice recording | 5 minutes |
| Photo resize | longest side 1600 px, JPEG |

Photos are compressed in the browser before upload. Videos are uploaded as-is.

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
- Sessions live in an HttpOnly `SameSite=Lax` cookie and a Bearer token in `localStorage`. Changing the password logs out other devices.
- Media files require a valid session **and** membership in a chat that contains the file.
- CSP, `no-referrer`, `nosniff` and `SAMEORIGIN` headers are enabled.
- Always use the HTTPS tunnel URL. Plain HTTP on the LAN will not get microphone access and exposes traffic.
- If you share the URL publicly, set `INVITE_CODE`.
- This is a friends-and-family messenger, not a hardened public platform. There is no push notification service, no end-to-end encryption, and no TURN relay.

## Known limitations

- **No push notifications.** Messages arrive while the page/socket is open. Mobile browsers may suspend background tabs; keep Nest open or pinned.
- **Calls need a workable network path.** 1:1 calls use WebRTC with public STUN servers. If both sides are behind strict carrier NAT, the call may not connect without a TURN relay. Chat, media and groups are unaffected.
- **Tunnel URL changes** when a free tunnel restarts.
- **No video calls yet** (the server tracks a call kind, but the UI is voice-only).
- **Channels are broadcast-only**: owner/admin can post, members read.

## Troubleshooting

**`node:sqlite is unavailable`** — Node is too old. Run `pkg install -y nodejs` and check `node -v` (23.4+).

**`EADDRINUSE`** — another copy is already running:

```bash
pkill -f "node server.js"
```

**Microphone blocked** — open the `https://` tunnel URL, not `http://192.168...`, and allow microphone permission.

**Images show a broken icon** — cookies are blocked or the session expired. Log out and log in again.

**Tunnel returns 530 / stops responding** — the Termux process was frozen or the tunnel died. Re-run the tunnel, keep `termux-wake-lock`, disable battery optimization.

**Call says "User is offline"** — both people must be online and the chat must be a direct message.

## Project layout

```
server.js          Express + Socket.IO + node:sqlite backend
public/index.html  UI shell and styles
public/app.js      frontend logic
data/              created on first run (ignored by git)
```
