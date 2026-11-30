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

# The generated build.gradle always says versionName "1.0", versionCode 1. Keep the APK in
# step with package.json so "4.0.0" is what Settings → Apps and adb report.
VERSION="$(node -p "require('./package.json').version" 2>/dev/null || echo 0.0.0)"
CODE="$(( $(echo "$VERSION" | cut -d. -f1) * 10000 + $(echo "$VERSION" | cut -d. -f2) * 100 + $(echo "$VERSION" | cut -d. -f3) ))"
sed -i -E "s/^([[:space:]]*)versionCode [0-9]+/\1versionCode $CODE/; s/^([[:space:]]*)versionName \".*\"/\1versionName \"$VERSION\"/" android/app/build.gradle
echo "version   -> $VERSION ($CODE)"
