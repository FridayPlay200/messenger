# Nest desktop (Electron)

A window around the same web app. The point of the native build is:

- microphone and camera permission granted by the shell instead of silently denied;
- tray icon so closing the window does not kill an upload or a call;
- native installers: `.exe` (NSIS + portable) and `.AppImage` / `.deb`.

## Run against your server

```bash
cd desktop
npm install
NEST_URL=https://newvisual.ru npm start
```

`NEST_URL` defaults to `https://newvisual.ru`. Point it at `http://127.0.0.1:4020` for local
work — `127.0.0.1` is a secure context, so `getUserMedia` works without TLS.

## Build

```bash
cd desktop
npm install

# Windows installer + portable .exe (run on Linux with Wine, or on Windows)
npm run dist:win

# Linux AppImage + .deb
npm run dist:linux

# Everything the host can build
npm run dist
```

Output lands in `desktop/dist/`:

```
Nest-4.0.0-win-x64.exe
Nest-4.0.0-linux-x86_64.AppImage
nest_4.0.0_amd64.deb
```

### Icons

`electron-builder` needs:

- `build/icon.ico` — Windows, 256×256 multi-size
- `build/icons/` — Linux, PNGs named `16x16.png`, `32x32.png`, …, `512x512.png`

Reuse `public/icon-512.png` from the web app:

```bash
mkdir -p desktop/build/icons
for s in 16 32 48 64 128 256 512; do
  convert public/icon-512.png -resize ${s}x${s} desktop/build/icons/${s}x${s}.png
done
convert public/icon-512.png -define icon:auto-resize=256,128,64,48,32,16 desktop/build/icon.ico
cp public/icon-512.png desktop/tray.png
```

## Permission model

`main.js` installs both `setPermissionRequestHandler` and `setPermissionCheckHandler` and
allows only these on the Nest origin:

| Permission | Why |
| --- | --- |
| `media` | mic + camera for notes and calls |
| `notifications` | message and call notifications |
| `fullscreen` | fullscreen video note |
| `clipboard-sanitized-write` | copy a message |

Everything else, and every other origin, is denied.
