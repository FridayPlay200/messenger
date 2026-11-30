# Nest on Android (Capacitor)

The APK is a thin shell: it loads `https://newvisual.ru` in a WebView, so a deploy updates
every installed copy without shipping a new binary. Only a change to the manifest, the icon
or the permissions needs a rebuild.

## The server address

`server.url` in `capacitor.config.json` is the address the app opens. `newvisual.ru` is an
HTTP redirect to the tunnel, so the WebView follows the 308 hop — that is why `*.tuna.am` is
listed in `allowNavigation` as well. If the address ever stops answering, Capacitor shows
`server.errorPath`, which is `mobile/www/index.html`: a small page that asks for the server
address, remembers it in `localStorage`, and opens it on the next launch. So a changed tunnel
host costs one field edit on the phone, not a rebuild. `?reset=1` forgets it.

## One-time setup on a computer (not on the phone)

Android builds need the Android SDK and **JDK 17**; Termux cannot produce an APK reliably.
JDK 21+ fails on Capacitor 6's Gradle 8.2.1, so pin 17 for the build shell.

```bash
sudo apt install -y openjdk-17-jdk unzip python3-pil
# Android command-line tools + platform 34, then:
export ANDROID_HOME="$HOME/Android/Sdk"
export JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH"
```

Without the SDK manager installed, it needs three packages:

```bash
yes | sdkmanager --licenses
sdkmanager "platform-tools" "platforms;android-34" "build-tools;34.0.0"
```

## Build

```bash
cd mobile
npm install
npx cap add android      # once, generates mobile/android
npm run apk:debug        # -> android/app/build/outputs/apk/debug/app-debug.apk
```

`apk:debug` runs `apply-native.sh` first. It copies `AndroidManifest.template.xml` and the
checked-in icons/splash screens from `android-res/` over the generated project, then writes
`android/local.properties` with `sdk.dir=$ANDROID_HOME`. Run it again after every
`npx cap add android` or Capacitor upgrade, because those reset all three.

Install it:

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

Or copy the file to the phone and tap it (allow "install unknown apps" for the file
manager). The debug APK is signed with the debug key, which is fine for personal use.

## Icons and splash

| File | Purpose |
| --- | --- |
| `../assets/icon-1024.png` | master, rounded square, transparent corners |
| `../assets/icon-foreground-512.png` | adaptive-icon foreground, no square |
| `android-res/` | generated launcher icons + splash for every density |
| `../tools/make_icons.py` | regenerates all of the above (needs Pillow) |

`android-res/` is committed because `android/` is generated. After changing the artwork:

```bash
python3 ../tools/make_icons.py
./apply-native.sh
npx cap sync android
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
