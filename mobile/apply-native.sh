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

# The native plugin and the activity come from this checkout, not from a generated template.
# Every file under native/android/java is copied into the generated project, so editing a
# .java file here is enough — no Gradle changes, because Mobile/ applies the sources that
# Capacitor already compiles.
if [ -d native/android/java ]; then
  while IFS= read -r src; do
    rel="${src#native/android/java/}"
    dest="android/app/src/main/java/$rel"
    mkdir -p "$(dirname "$dest")"
    cp -f "$src" "$dest"
    echo "java      -> $dest"
  done < <(find native/android/java -name '*.java')
fi

if [ -d android-res ]; then
  # Only the buckets Nest owns; anything else Capacitor generated stays untouched.
  for dir in android-res/*/; do
    name="$(basename "$dir")"
    mkdir -p "android/app/src/main/res/$name"
    cp -f "$dir"* "android/app/src/main/res/$name/"
  done
  echo "icons     -> android/app/src/main/res/{mipmap-*,drawable*,values}"
fi

# FileProvider needs the updater's Download/ directory in its allow-list. Capacitor writes
# its own copy of this file, so it has to be replaced on every sync, like the manifest.
if [ -f native/android/res/xml/file_paths.xml ]; then
  mkdir -p android/app/src/main/res/xml
  cp -f native/android/res/xml/file_paths.xml android/app/src/main/res/xml/file_paths.xml
  echo "xml       -> android/app/src/main/res/xml/file_paths.xml"
fi

# Gradle needs the SDK path for command-line builds.
if [ -z "${ANDROID_HOME:-}" ]; then
  echo "warning: ANDROID_HOME is not set; gradle will ask for an SDK location." >&2
else
  # Gradle's properties parser treats backslashes as escapes, so a Windows path must use
  # forward slashes here; `D:\Android\sdk` otherwise resolves to an invalid location.
  sdk_path="$(printf '%s' "$ANDROID_HOME" | tr '\\' '/')"
  echo "sdk.dir=$sdk_path" > android/local.properties
  echo "sdk       -> android/local.properties ($sdk_path)"
fi

# The generated build.gradle always says versionName "1.0", versionCode 1. Keep the APK in
# step with package.json so "4.0.0" is what Settings → Apps and adb report.
VERSION="$(node -p "require('./package.json').version" 2>/dev/null || echo 0.0.0)"
CODE="$(( $(echo "$VERSION" | cut -d. -f1) * 10000 + $(echo "$VERSION" | cut -d. -f2) * 100 + $(echo "$VERSION" | cut -d. -f3) ))"
sed -i -E "s/^([[:space:]]*)versionCode [0-9]+/\1versionCode $CODE/; s/^([[:space:]]*)versionName \".*\"/\1versionName \"$VERSION\"/" android/app/build.gradle
echo "version   -> $VERSION ($CODE)"
