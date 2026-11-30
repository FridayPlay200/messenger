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

VERSION="$(node -p "require('./package.json').version")"
OUT="release"
mkdir -p "$OUT"

copy() { # copy <source> <dest-name>
  if [ ! -f "$1" ]; then
    echo "missing: $1  (build it first)" >&2
    return 1
  fi
  cp -f "$1" "$OUT/$2"
  echo "$2"
}

copy "mobile/android/app/build/outputs/apk/debug/app-debug.apk" "Nest-$VERSION-android.apk" || true
copy "desktop/dist/Nest-$VERSION-linux-x86_64.AppImage" "Nest-$VERSION-linux-x86_64.AppImage" || true
copy "desktop/dist/Nest-$VERSION-linux-amd64.deb" "Nest-$VERSION-linux-amd64.deb" || true

echo
cd "$OUT"
ls -lh
echo
sha256sum Nest-* > SHA256SUMS.txt 2>/dev/null && cat SHA256SUMS.txt
