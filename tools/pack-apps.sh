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
# `npx electron-builder --linux tar.gz` in desktop/ first.
set -euo pipefail

cd "$(dirname "$0")/.."

# Two version numbers, deliberately. `package.json` is the *server*; the shells in mobile/ and
# desktop/ bundle the web UI and talk to that server, so they move on their own schedule.
# Naming a file after the server and stamping the shell's version into it made an APK called
# "-6.2.0-" that reported 4.2.0 in Settings → Apps. Use the version of whoever produced each
# artifact.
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
  "$OUT"/Nest-*-linux-*.tar.gz "$OUT"/Nest-*-win-*.exe "$OUT"/BUILD "$OUT"/SIZES.txt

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
copy "desktop/dist/Nest-$DESKTOP_VERSION-linux-x64.tar.gz" \
  "Nest-$DESKTOP_VERSION-linux-x64.tar.gz" || true
copy "desktop/dist/Nest-$DESKTOP_VERSION-linux-x86_64.AppImage" \
  "Nest-$DESKTOP_VERSION-linux-x86_64.AppImage" || true
copy "desktop/dist/Nest-$DESKTOP_VERSION-win-x64-setup.exe" \
  "Nest-$DESKTOP_VERSION-win-x64-setup.exe" || true
copy "desktop/dist/Nest-$DESKTOP_VERSION-win-x64-portable.exe" \
  "Nest-$DESKTOP_VERSION-win-x64-portable.exe" || true

echo
cd "$OUT"
ls -lh
echo
sha256sum Nest-* > SHA256SUMS.txt 2>/dev/null && cat SHA256SUMS.txt
# Sizes let a server that only has the checksums show an honest progress bar before the
# first byte of an externally hosted artifact arrives.
for f in Nest-*; do
  [ -f "$f" ] && printf '%s=%s\n' "$f" "$(wc -c < "$f" | tr -d ' ')"
done > SIZES.txt
echo

# `/api/update` only offers a package when it was built from the UI the server is running.
# The hash is baked into each native bundle by its sync:www script; using those files (rather
# than hashing public again) records what is actually inside the packages that were copied.
if [ -f ../desktop/www/build.json ]; then
  DESKTOP_BUILD="$(node -p "JSON.parse(require('fs').readFileSync('../desktop/www/build.json','utf8')).build")"
  if [ -f ../mobile/www/build.json ]; then
    MOBILE_BUILD="$(node -p "JSON.parse(require('fs').readFileSync('../mobile/www/build.json','utf8')).build")"
    if [ "$MOBILE_BUILD" != "$DESKTOP_BUILD" ]; then
      echo "error: mobile bundle is $MOBILE_BUILD but desktop bundle is $DESKTOP_BUILD" >&2
      echo "       rebuild both from the same public/ before packing." >&2
      exit 1
    fi
  fi
  # Binaries are gitignored, so a server that pulls from git has BUILD but not the packages.
  # `base` is where the same files are published; override it for a private mirror.
  RELEASE_BASE="${RELEASE_BASE_URL:-https://github.com/FridayPlay200/messenger/releases/download/nest-$SHELL_VERSION}"
  printf 'version=%s\nmobile=%s\ndesktop=%s\nshell=%s\nbase=%s\nbuilt=%s\n' \
    "$SHELL_VERSION" "$SHELL_VERSION" "$DESKTOP_VERSION" "$DESKTOP_BUILD" "$RELEASE_BASE" \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > BUILD
  echo "update stamp: shell $DESKTOP_BUILD"
  echo "release base: $RELEASE_BASE"
else
  echo "warning: desktop/www/build.json is missing; /api/update will stay disabled" >&2
fi
echo
echo "server $SERVER_VERSION · shells $SHELL_VERSION"
