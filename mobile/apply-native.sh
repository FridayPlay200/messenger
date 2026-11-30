#!/usr/bin/env bash
# Copy the checked-in native files into the generated Android project.
#
# `npx cap add android` (and `npx cap sync` after a Capacitor upgrade) regenerates
# mobile/android from a template: the manifest, the launcher icons and the splash screens
# all go back to Capacitor's defaults. This script puts Nest's versions back, so the
# sequence is always:
#
#     npx cap add android      # only the first time
#     ./apply-native.sh        # manifest + icons
#     npx cap sync android
#     cd android && ./gradlew assembleDebug
#
# Run it from mobile/. Safe to run repeatedly: it only copies.
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -d android ]; then
  echo "android/ is missing — run 'npx cap add android' first." >&2
  exit 1
fi

cp AndroidManifest.template.xml android/app/src/main/AndroidManifest.xml
echo "manifest  -> android/app/src/main/AndroidManifest.xml"

if [ -d android-res ]; then
  # Only the buckets Nest owns; anything else Capacitor generated stays untouched.
  for dir in android-res/*/; do
    name="$(basename "$dir")"
    mkdir -p "android/app/src/main/res/$name"
    cp -f "$dir"* "android/app/src/main/res/$name/"
  done
  echo "icons     -> android/app/src/main/res/{mipmap-*,drawable*,values}"
fi

# Gradle needs the SDK path for command-line builds.
if [ -z "${ANDROID_HOME:-}" ]; then
  echo "warning: ANDROID_HOME is not set; gradle will ask for an SDK location." >&2
else
  echo "sdk.dir=$ANDROID_HOME" > android/local.properties
  echo "sdk       -> android/local.properties ($ANDROID_HOME)"
fi
