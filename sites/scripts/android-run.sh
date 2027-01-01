#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
OUT="$PWD/test-results/android"
mkdir -p "$OUT"
# Refuse local execution: this harness owns its GitHub runner's ADB daemon.
[[ "${GITHUB_ACTIONS:-}" == true ]] || { echo 'Android emulator harness requires a disposable GitHub Actions runner.' >&2; exit 1; }
# Fresh test-only fixture DB. Never call the deployed Sites or existing GAS.
if [[ -e .preview-data/dummy.sqlite ]]; then
  echo 'Refusing to overwrite an existing preview fixture DB.' >&2
  exit 1
fi
node scripts/dev.mjs --port 4173 >"$OUT/preview.log" 2>&1 &
preview_pid=$!
emu_pid=''
adb_home=''
cleanup() {
  if [[ -n "$emu_pid" ]]; then
    timeout 10 adb forward --remove tcp:9222 >/dev/null 2>&1 || true
    timeout 10 adb reverse --remove tcp:4173 >/dev/null 2>&1 || true
    timeout 10 adb emu kill >/dev/null 2>&1 || true
    kill "$emu_pid" 2>/dev/null || true
    wait "$emu_pid" 2>/dev/null || true
  fi
  if [[ -n "$adb_home" ]]; then
    # Only the disposable CI daemon has loaded this private key.
    timeout 10 adb kill-server >/dev/null 2>&1 || true
    rm -rf -- "$adb_home"
  fi
  # Avoid putting even the ephemeral public key in retained diagnostics.
  if [[ -f "$OUT/emulator.log" ]]; then
    sed -i -E 's/(Sending adb public key).*/\1 [redacted]/;s/(androidboot\.qemu\.adb\.pubkey=).*/\1[redacted]/' "$OUT/emulator.log"
  fi
  kill "$preview_pid" 2>/dev/null || true
}
trap cleanup EXIT
# The Android CI runner is disposable. Prepare the same host RSA key before
# starting the ADB daemon and emulator; otherwise emulator boot can inject a
# key different from the one an auto-started ADB server uses.
# https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/client/auth.cpp
export ANDROID_SERIAL=emulator-5554
adb_home="$(mktemp -d "${RUNNER_TEMP:?}/sites-ci-adb.XXXXXX")"
chmod 700 "$adb_home"
# AOSP adb host resolves its default key as $HOME/.android/adbkey,
# whereas emulator resolves its key via the Android user/emulator home.
# https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/adb_utils.cpp
export HOME="$adb_home"
export ANDROID_USER_HOME="$HOME/.android"
export ANDROID_EMULATOR_HOME="$ANDROID_USER_HOME"
mkdir -m 700 "$ANDROID_USER_HOME"
# ANDROID_AVD_HOME remains the explicit workflow-created AVD directory.
(umask 077; adb keygen "$ANDROID_USER_HOME/adbkey" >/dev/null)
test -s "$ANDROID_USER_HOME/adbkey"
test -s "$ANDROID_USER_HOME/adbkey.pub"
chmod 600 "$ANDROID_USER_HOME/adbkey" "$ANDROID_USER_HOME/adbkey.pub"
# Verify the public half actually belongs to the private half without logging it.
derived_public="$(adb pubkey "$ANDROID_USER_HOME/adbkey" | awk '{print $1}')"
stored_public="$(awk '{print $1}' "$ANDROID_USER_HOME/adbkey.pub")"
test -n "$derived_public"
test "$derived_public" = "$stored_public"
unset derived_public stored_public
export ADB_VENDOR_KEYS="$ANDROID_USER_HOME/adbkey"
# Restart the disposable CI server to ensure the new environment/key is loaded.
adb kill-server >/dev/null 2>&1 || true
adb start-server
echo 'ADB server started before emulator; keypair present (not logged).' | tee "$OUT/adb-startup.log"
adb devices -l >>"$OUT/adb-startup.log"
"${ANDROID_HOME:?}/emulator/emulator" -avd sites-ci -port 5554 -no-window -no-audio -no-boot-anim -no-snapshot -no-metrics -wipe-data -gpu swiftshader_indirect -camera-back emulated -camera-front emulated >"$OUT/emulator.log" 2>&1 &
emu_pid=$!
# Distinguish transport/authentication from Android boot. Keep a bounded wait
# and report unauthorized/offline explicitly rather than a silent exit 124.
echo 'Waiting for authorized Android emulator transport.' | tee -a "$OUT/adb-startup.log"
if ! timeout 300 bash -c 'until [[ "$(adb get-state 2>/dev/null)" == device ]]; do adb devices -l; sleep 3; done' >>"$OUT/adb-startup.log" 2>&1; then
  adb devices -l | tee -a "$OUT/adb-startup.log"
  echo 'Android ADB transport did not reach authorized device state.' >&2
  exit 1
fi
echo 'ADB transport authorized; waiting for Android sys.boot_completed.' | tee -a "$OUT/adb-startup.log"
if ! timeout 300 bash -c 'until [[ "$(adb shell getprop sys.boot_completed | tr -d "\r")" == 1 ]]; do sleep 3; done'; then
  adb devices -l | tee -a "$OUT/adb-startup.log"
  echo 'Android guest boot did not complete.' >&2
  exit 1
fi
echo 'Android guest boot completed.' | tee -a "$OUT/adb-startup.log"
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
  # Disposable dummy emulator only: capture process death / activity routing /
  # renderer crash context, not full device logs. No session reinitialization.
  timeout 15 adb logcat -d -v threadtime -s ActivityManager ActivityTaskManager lmkd chromium AndroidRuntime DEBUG >"$OUT/chrome-failure-logcat.txt" 2>&1 || true
  timeout 10 adb shell dumpsys meminfo com.android.chrome >"$OUT/chrome-failure-meminfo.txt" 2>&1 || true
  timeout 10 adb shell pidof com.android.chrome >"$OUT/chrome-failure-pids.txt" 2>&1 || true
  exit 1
fi
