# Nest on Android (Capacitor)

The APK is a thin shell: it loads `https://newvisual.ru` in a WebView, so a deploy updates
every installed copy without shipping a new binary. Only a change to the manifest, the icon
or the permissions needs a rebuild.

## One-time setup on a computer (not on the phone)

Android builds need the Android SDK and a JDK; Termux cannot produce an APK reliably.

```bash
sudo apt install -y openjdk-17-jdk unzip
# Android command-line tools + platform 34, then:
export ANDROID_HOME="$HOME/Android/Sdk"
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH"
```

## Build

```bash
cd mobile
npm install
npx cap add android          # once, generates mobile/android
cp AndroidManifest.template.xml android/app/src/main/AndroidManifest.xml
npx cap sync android
cd android
./gradlew assembleDebug      # -> app/build/outputs/apk/debug/app-debug.apk
```

Install it:

```bash
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

## Signed release APK

```bash
keytool -genkey -v -keystore nest.keystore -alias nest \
  -keyalg RSA -keysize 2048 -validity 10000
```

`mobile/android/key.properties` (never commit it):

```properties
storeFile=/absolute/path/nest.keystore
storePassword=…
keyAlias=nest
keyPassword=…
```

Then `./gradlew assembleRelease` → `app/build/outputs/apk/release/app-release.apk`.

## Why these permissions

| Permission | Used by |
| --- | --- |
| `CAMERA` | circular video notes, video calls |
| `RECORD_AUDIO` | voice notes, calls |
| `MODIFY_AUDIO_SETTINGS` | speaker / earpiece switching during a call |
| `WAKE_LOCK` | Screen Wake Lock during calls and long playback |
| `FOREGROUND_SERVICE` (+ mic, playback) | audio keeps running when the app is backgrounded |
| `POST_NOTIFICATIONS` | Android 13+ silently drops push without it |
| `VIBRATE` | incoming call vibration |

Capacitor's WebView grants `getUserMedia` only after the WebChromeClient asks for the
runtime permission, which `@capacitor/core` does; the manifest entries above are what the
prompt is for.
