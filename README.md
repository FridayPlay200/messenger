# Nest

Self-hosted voice + text room for 3–6 friends. Node.js + Express + Socket.io, one HTML file, mesh WebRTC audio, no database.

## Room code

```
QWBD1UjPwroA6f6rF4Fo
```

Change it with `ROOM_SECRET`:

```bash
ROOM_SECRET='another-secret' node server.js
```

## Run on Termux

```bash
pkg update -y && pkg install -y nodejs cloudflared git
git clone https://github.com/FridayPlay200/messenger.git ~/my_messenger
cd ~/my_messenger && npm install --omit=dev
termux-wake-lock && node server.js
# second Termux session:
cloudflared tunnel --url http://localhost:3000
```

Open the `https://*.trycloudflare.com` URL on every device (HTTPS is required for microphone access).

## Env

| Var | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | bind address |
| `ROOM_SECRET` | built-in code | room password |
