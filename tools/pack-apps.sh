#!/usr/bin/env bash
# Collect the three installers into one folder with stable file names.
#
# The build tools write into generated folders (`mobile/android/…`, `desktop/dist/`) that are
# gitignored and get wiped on a rebuild. This copies the finished files into `release/` so
# there is one place to upload from, and prints checksums to quote in the release notes.
#
#     ./tools/pack-apps.sh          # -> release/
#
# Nothing is built here: run `npm run apk:debug` in mobile/ and
# `npx electron-builder --linux AppImage deb` in desktop/ first.
set -euo pipefail

cd "$(dirname "$0")/.."

# Two version numbers, deliberately. `package.json` is the *server*; the shells in mobile/ and
# desktop/ are native wrappers that load the web app from the server, so they move on their own
# schedule. Naming a file after the server and stamping the shell's version into it made an
# APK called "-6.2.0-" that reported 4.2.0 in Settings → Apps. Use the version of whoever
# produced each artifact.
SERVER_VERSION="$(node -p "require('./package.json').version")"
SHELL_VERSION="$(node -p "require('./mobile/package.json').version")"
DESKTOP_VERSION="$(node -p "require('./desktop/package.json').version")"

if [ "$SHELL_VERSION" != "$DESKTOP_VERSION" ]; then
  echo "warning: mobile is $SHELL_VERSION but desktop is $DESKTOP_VERSION" >&2
fi

OUT="release"
mkdir -p "$OUT"

# A release folder that mixes generations is how an old build gets uploaded by accident.
# Every artifact this script owns is removed first; the landing page, the screenshots and
# anything else a human put there are left alone.
rm -f "$OUT"/Nest-*-android.apk "$OUT"/Nest-*-linux-*.AppImage "$OUT"/Nest-*-linux-*.deb \
  "$OUT"/Nest-*-win-*.exe

copy() { # copy <source> <dest-name>
  if [ ! -f "$1" ]; then
    echo "missing: $1  (build it first)" >&2
    return 1
  fi
  cp -f "$1" "$OUT/$2"
  echo "$2"
}

copy "mobile/android/app/build/outputs/apk/debug/app-debug.apk" \
  "Nest-$SHELL_VERSION-android.apk" || true
copy "desktop/dist/Nest-$DESKTOP_VERSION-linux-x86_64.AppImage" \
  "Nest-$DESKTOP_VERSION-linux-x86_64.AppImage" || true
copy "desktop/dist/Nest-$DESKTOP_VERSION-linux-amd64.deb" \
  "Nest-$DESKTOP_VERSION-linux-amd64.deb" || true
copy "desktop/dist/Nest-$DESKTOP_VERSION-win-x64-setup.exe" \
  "Nest-$DESKTOP_VERSION-win-x64-setup.exe" || true
copy "desktop/dist/Nest-$DESKTOP_VERSION-win-x64-portable.exe" \
  "Nest-$DESKTOP_VERSION-win-x64-portable.exe" || true

echo
cd "$OUT"
ls -lh
echo
sha256sum Nest-* > SHA256SUMS.txt 2>/dev/null && cat SHA256SUMS.txt
echo
echo "server $SERVER_VERSION · shells $SHELL_VERSION (AppImage and .deb report $DESKTOP_VERSION)"
