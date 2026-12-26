#!/bin/sh
# Compila build/voz-tv.apk sin Android Studio ni Gradle.
# Ubuntu: apt install aapt apksigner zipalign dalvik-exchange libandroid-23-java openjdk-21-jdk-headless
# Y Rust con el destino armv7-unknown-linux-musleabihf, para matter/ (el dispositivo "Sala").
# FIRMA: el almacén de claves (se crea si falta). Guárdalo: sin él no se puede actualizar la app ya instalada.
set -eu
cd "$(dirname "$0")"
JAR=${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}
FIRMA=${FIRMA:-build/firma.keystore}
CLAVE=${CLAVE:-voz-tv-local}
mkdir -p build
rm -rf build/clases build/gen build/voz-tv*.apk build/classes.dex
mkdir -p build/clases build/gen
[ -f "$FIRMA" ] || keytool -genkeypair -keystore "$FIRMA" -storepass "$CLAVE" -alias voztv \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Voz TV"
aapt package -f -m -J build/gen -M AndroidManifest.xml -S res -I "$JAR" -F build/voz-tv-0.apk
javac -Xlint:-options -encoding UTF-8 -source 8 -target 8 -bootclasspath "$JAR" -d build/clases \
    $(find src build/gen -name '*.java')
dalvik-exchange --dex --min-sdk-version=21 --output=build/classes.dex build/clases
# Un ejecutable, no una biblioteca: con este nombre Android lo instala donde la app puede ejecutarlo
ARM=armv7-unknown-linux-musleabihf
(cd matter && CARGO_TARGET_DIR=../build/matter RUSTFLAGS="-C linker=rust-lld -C target-feature=+crt-static" \
    cargo build --release --locked --target "$ARM")
mkdir -p build/lib/armeabi-v7a
cp "build/matter/$ARM/release/sala" build/lib/armeabi-v7a/libsala.so
(cd build && aapt add voz-tv-0.apk classes.dex lib/armeabi-v7a/libsala.so >/dev/null)
zipalign -f 4 build/voz-tv-0.apk build/voz-tv-1.apk
apksigner sign --ks "$FIRMA" --ks-pass "pass:$CLAVE" --min-sdk-version 21 --out build/voz-tv.apk build/voz-tv-1.apk
apksigner verify --min-sdk-version 21 build/voz-tv.apk
rm -f build/voz-tv-0.apk build/voz-tv-1.apk
ls -l build/voz-tv.apk
