#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
OUT="$PWD/test-results/android"
mkdir -p "$OUT"
# Fresh test-only fixture DB. Never call the deployed Sites or existing GAS.
if [[ -e .preview-data/dummy.sqlite ]]; then
  echo 'Refusing to overwrite an existing preview fixture DB.' >&2
  exit 1
fi
node scripts/dev.mjs --port 4173 >"$OUT/preview.log" 2>&1 &
preview_pid=$!
emu_pid=''
cleanup() {
  timeout 10 adb forward --remove tcp:9222 >/dev/null 2>&1 || true
  timeout 10 adb reverse --remove tcp:4173 >/dev/null 2>&1 || true
  timeout 10 adb emu kill >/dev/null 2>&1 || true
  if [[ -n "$emu_pid" ]]; then kill "$emu_pid" 2>/dev/null || true; fi
  kill "$preview_pid" 2>/dev/null || true
}
trap cleanup EXIT
"${ANDROID_HOME:?}/emulator/emulator" -avd sites-ci -no-window -no-audio -no-boot-anim -no-snapshot -wipe-data -gpu swiftshader_indirect -camera-back emulated -camera-front emulated >"$OUT/emulator.log" 2>&1 &
emu_pid=$!
timeout 300 adb wait-for-device
timeout 300 bash -c 'until [[ "$(adb shell getprop sys.boot_completed | tr -d "\r")" == 1 ]]; do sleep 3; done'
for i in $(seq 1 30); do
  curl -fsS http://127.0.0.1:4173/ >/dev/null && break
  sleep 1
done
curl -fsS http://127.0.0.1:4173/ >/dev/null
adb shell input keyevent 82
adb shell settings put system accelerometer_rotation 0
adb shell settings put system user_rotation 0
adb shell settings put system screen_off_timeout 2147483647
adb shell pm path com.android.chrome | grep -q '^package:'
adb shell dumpsys package com.android.chrome | awk '/versionName=/ && !seen++ {print}' >"$OUT/chrome-version.txt"
adb shell getprop ro.build.version.release >"$OUT/android-version.txt"
# System images default to en-US (the picker has English labels). Record actual
# locale instead of changing device language on the running image.
{
  adb shell getprop persist.sys.locale
  adb shell getprop ro.product.locale
  adb shell settings get system system_locales
} >"$OUT/android-locale.txt"
adb shell pm grant com.android.chrome android.permission.CAMERA
adb shell am set-debug-app --persistent com.android.chrome || echo 'Chrome release may ignore debug command-line flags'
adb shell am force-stop com.android.chrome
# Only the disposable emulator gets Chrome flags, not the deployed application.
adb shell "printf '%s\n' 'chrome --no-first-run --disable-fre --use-fake-ui-for-media-stream' > /data/local/tmp/chrome-command-line"
adb reverse tcp:4173 tcp:4173
adb forward tcp:9222 localabstract:chrome_devtools_remote
adb shell am start -W -a android.intent.action.VIEW -d 'http://127.0.0.1:4173/' -p com.android.chrome
adb shell mkdir -p /sdcard/Download/sites-qr-tests
for f in ../tests/fixtures/qr/*.png; do
  remote="/sdcard/Download/sites-qr-tests/$(basename "$f")"
  adb push "$f" "$remote" >/dev/null
  expected="$(sha256sum "$f" | awk '{print $1}')"
  actual="$(adb shell sha256sum "$remote" | tr -d '\r' | awk '{print $1}')"
  test "$expected" = "$actual"
  printf '%s %s\n' "$expected" "$(basename "$f")" >>"$OUT/device-fixture-sha256.txt"
  # ADB push does not necessarily index an image in Android MediaStore.
  # The native DocumentsUI path can still select the original by name; this is
  # a diagnostic scan request for the alternative Android Photo Picker.
  adb shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d "file://$remote" >>"$OUT/media-index.txt" 2>&1 || echo "Media scan request unavailable for $(basename "$f")" >>"$OUT/media-index.txt"
done
adb shell content query --uri content://media/external/images/media --projection _display_name:relative_path >>"$OUT/media-index.txt" 2>&1 || echo 'MediaStore query unavailable; DocumentsUI still required' >>"$OUT/media-index.txt"
if ! node tests/android-chrome.mjs 2>&1 | tee "$OUT/results.txt"; then
  adb exec-out screencap -p >"$OUT/failure-screen.png" || true
  exit 1
fi
