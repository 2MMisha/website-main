#!/usr/bin/env bash
# Builds the door staff app, no Gradle:  ANDROID_HOME=... KEYSTORE=... KEYSTORE_PASS=... android/build.sh out.apk
# Needs platforms;android-34 and build-tools;35.0.0 from the Android SDK, and a JDK.
# The signing key is not in this repository. A new version installs over the old one only with the same key
# and a higher VERSION_CODE.
set -euo pipefail
out=$(realpath -m "$1"); cd "$(dirname "$0")"
jar=$ANDROID_HOME/platforms/android-34/android.jar; tools=$ANDROID_HOME/build-tools/35.0.0
b=$(mktemp -d); trap 'rm -rf "$b"' EXIT; mkdir "$b/gen" "$b/classes" "$b/dex"
"$tools/aapt2" compile --dir res -o "$b/res.zip"
"$tools/aapt2" link -o "$b/app.apk" -I "$jar" --manifest AndroidManifest.xml --java "$b/gen" --auto-add-overlay \
  --min-sdk-version 26 --target-sdk-version 34 --version-code "${VERSION_CODE:-1}" --version-name "${VERSION_NAME:-1.0}" "$b/res.zip"
javac -nowarn -Xlint:-options --release 8 -encoding UTF-8 -cp "$jar" -d "$b/classes" $(find src "$b/gen" -name '*.java')
"$tools/d8" --release --min-api 26 --lib "$jar" --output "$b/dex" $(find "$b/classes" -name '*.class')
(cd "$b/dex" && zip -q ../app.apk classes.dex)
"$tools/zipalign" -f 4 "$b/app.apk" "$b/aligned.apk"
"$tools/apksigner" sign --ks "$KEYSTORE" --ks-pass env:KEYSTORE_PASS --out "$out" "$b/aligned.apk"
"$tools/apksigner" verify "$out"
echo "$out: $(du -k "$out" | cut -f1) KB"
