#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
OUT="$PWD/test-results/android"
mkdir -p "$OUT"
# A phase breadcrumb survives a blocked subprocess. Internal deadlines fail
# before the GitHub job deadline so failure diagnostics can be uploaded.
phase() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" | tee -a "$OUT/android-phases.log"; }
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
  local status=$?
  trap - EXIT
  set +e
  phase 'cleanup start'
  if [[ -n "$emu_pid" ]]; then
    timeout --kill-after=5s 10s adb forward --remove tcp:9222 >/dev/null 2>&1
    timeout --kill-after=5s 10s adb reverse --remove tcp:4173 >/dev/null 2>&1
    phase 'request emulator shutdown'
    timeout --kill-after=5s 10s adb emu kill >/dev/null 2>&1
    kill -TERM "$emu_pid" 2>/dev/null
    # The emulator logs a 20s graceful-shutdown allowance; reserve a little
    # extra time, then reap/force-stop only this disposable runner's process.
    for _ in $(seq 1 25); do
      kill -0 "$emu_pid" 2>/dev/null || break
      sleep 1
    done
    if kill -0 "$emu_pid" 2>/dev/null; then
      phase 'emulator still running; send SIGKILL to disposable process'
      kill -KILL "$emu_pid" 2>/dev/null
      for _ in $(seq 1 2); do
        kill -0 "$emu_pid" 2>/dev/null || break
        sleep 1
      done
    fi
    # Never block on a kernel-stuck emulator process; fail and let the
    # disposable runner finish its own orphan cleanup.
    if kill -0 "$emu_pid" 2>/dev/null; then
      phase 'emulator failed to terminate'
      [[ "$status" != 0 ]] || status=1
    else
      wait "$emu_pid" 2>/dev/null
      phase 'emulator terminated'
    fi
  fi
  if [[ -n "$adb_home" ]]; then
    # Only the disposable CI daemon has loaded this private key.
    timeout --kill-after=5s 10s adb kill-server >/dev/null 2>&1
    rm -rf -- "$adb_home"
  fi
  # Avoid putting even the ephemeral public key in retained diagnostics.
  if [[ -f "$OUT/emulator.log" ]]; then
    sed -i -E 's/(Sending adb public key).*/\1 [redacted]/;s/(androidboot\.qemu\.adb\.pubkey=).*/\1[redacted]/' "$OUT/emulator.log"
  fi
  kill "$preview_pid" 2>/dev/null
  phase "cleanup complete; exit $status"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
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
phase 'ADB server startup'
timeout --kill-after=5s 15s adb kill-server >/dev/null 2>&1 || true
timeout --kill-after=5s 30s adb start-server
echo 'ADB server started before emulator; keypair present (not logged).' | tee "$OUT/adb-startup.log"
timeout --kill-after=5s 15s adb devices -l >>"$OUT/adb-startup.log"
phase 'emulator startup'
"${ANDROID_HOME:?}/emulator/emulator" -avd sites-ci -port 5554 -no-window -no-audio -no-boot-anim -no-snapshot -no-metrics -wipe-data -memory 4096 -gpu swiftshader_indirect -camera-back emulated -camera-front emulated >"$OUT/emulator.log" 2>&1 &
emu_pid=$!
# Distinguish transport/authentication from Android boot. Keep a bounded wait
# and report unauthorized/offline explicitly rather than a silent exit 124.
echo 'Waiting for authorized Android emulator transport.' | tee -a "$OUT/adb-startup.log"
if ! timeout --kill-after=5s 300 bash -c 'until [[ "$(adb get-state 2>/dev/null)" == device ]]; do adb devices -l; sleep 3; done' >>"$OUT/adb-startup.log" 2>&1; then
  adb devices -l | tee -a "$OUT/adb-startup.log"
  echo 'Android ADB transport did not reach authorized device state.' >&2
  exit 1
fi
echo 'ADB transport authorized; waiting for Android sys.boot_completed.' | tee -a "$OUT/adb-startup.log"
if ! timeout --kill-after=5s 300 bash -c 'until [[ "$(adb shell getprop sys.boot_completed | tr -d "\r")" == 1 ]]; do sleep 3; done'; then
  adb devices -l | tee -a "$OUT/adb-startup.log"
  echo 'Android guest boot did not complete.' >&2
  exit 1
fi
echo 'Android guest boot completed.' | tee -a "$OUT/adb-startup.log"
phase 'guest setup and fixtures'
# Bound individual guest commands as well; a healthy local fixture never needs
# minutes for a single ADB call.
ADB_BIN="$(command -v adb)"
adb() { timeout --kill-after=5s 30s "$ADB_BIN" "$@"; }
# This test-only device uses the local host server via adb reverse. Do not let
# the Play-enabled fresh guest download/update unrelated packages during tests.
# AOSP's own DeviceSetup uses svc data/wifi disable for isolated test devices.
# https://android.googlesource.com/platform/tools/tradefederation/+/refs/heads/main/src/com/android/tradefed/targetprep/DeviceSetup.java
phase 'isolate disposable Android guest network'
adb shell svc wifi disable
adb shell svc data disable
# No default network means the guest cannot use ordinary external connectivity.
# Confirm the actual ConnectivityService state, not just the requested setting.
# https://android.googlesource.com/platform/packages/modules/Connectivity/+/5eb96faaf63dc953cd2192db5706eafd013311d1/service/src/com/android/server/ConnectivityService.java
offline=false
for _ in $(seq 1 15); do
  adb shell dumpsys connectivity >"$OUT/connectivity-startup.txt"
  if grep -Eq '^[[:space:]]*Active default network:[[:space:]]*none[[:space:]]*$' "$OUT/connectivity-startup.txt"; then
    offline=true
    break
  fi
  sleep 1
done
if [[ "$offline" != true ]]; then
  phase 'guest isolation failed: active default network remains or state unknown'
  exit 1
fi
{
  echo 'Requested guest RAM: 4096 MiB'
  free -m
  adb shell cat /proc/meminfo
  adb shell settings get global wifi_on
  adb shell settings get global mobile_data
} >"$OUT/android-memory-startup.txt"
phase 'guest default network absent; ADB transport remains usable'
for i in $(seq 1 30); do
  curl --max-time 3 -fsS http://127.0.0.1:4173/ >/dev/null && break
  sleep 1
done
curl --max-time 3 -fsS http://127.0.0.1:4173/ >/dev/null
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
# ADB reverse is independent of guest Wi-Fi/mobile-data state; prove local
# traffic still reaches the actual fixture, without contacting any outside URL.
# https://developer.android.com/develop/ui/views/layout/webapps/access-local-server
adb reverse --list >"$OUT/adb-reverse.txt"
grep -F 'tcp:4173 tcp:4173' "$OUT/adb-reverse.txt"
# Keep nc's input open briefly: immediate pipe EOF can half-close the ADB
# reverse transport before its HTTP response arrives. HTTP/1.1 with explicit
# close lets the server close the connection after its response. Record the
# command's own status and stderr separately from the HTTP data.
# https://android.googlesource.com/platform/external/toybox/+/refs/heads/main/toys/net/netcat.c
probe_ok=false
for attempt in 1 2 3; do
  probe_status=0
  adb shell "(printf 'GET / HTTP/1.1\r\nHost: 127.0.0.1:4173\r\nConnection: close\r\n\r\n'; sleep 3) | toybox nc -w 5 -W 8 127.0.0.1 4173" \
    >"$OUT/local-reverse-probe-$attempt.txt" 2>"$OUT/local-reverse-probe-$attempt.stderr.txt" || probe_status=$?
  cp "$OUT/local-reverse-probe-$attempt.txt" "$OUT/local-reverse-probe.txt"
  phase "local reverse probe attempt $attempt exit $probe_status bytes $(wc -c <"$OUT/local-reverse-probe.txt")"
  if [[ "$probe_status" == 0 ]] && grep -Eq '^HTTP/1\.[01] 200[[:space:]]' "$OUT/local-reverse-probe.txt" && grep -Fq 'お薬手帳' "$OUT/local-reverse-probe.txt"; then
    probe_ok=true
    break
  fi
  sleep 1
done
if [[ "$probe_ok" != true ]]; then
  phase 'local reverse probe failed: require successful HTTP 200 and app title'
  exit 1
fi
phase 'local preview HTTP verified through adb reverse (offline guest)'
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
phase 'browser tests start (bounded)'
set +e
timeout --kill-after=15s 18m node tests/android-chrome.mjs 2>&1 | tee "$OUT/results.txt"
pipeline_status=("${PIPESTATUS[@]}")
test_status=${pipeline_status[0]}
if [[ "$test_status" == 0 && "${pipeline_status[1]}" != 0 ]]; then
  test_status=${pipeline_status[1]}
fi
set -e
phase "browser tests exit $test_status"
if [[ "$test_status" != 0 ]]; then
  # Use the actual executable; timeout cannot invoke a shell function.
  timeout --kill-after=5s 15s "$ADB_BIN" exec-out screencap -p >"$OUT/failure-screen.png" || true
  # Disposable dummy emulator only: capture process death / activity routing /
  # renderer crash context, not full device logs. No session reinitialization.
  timeout --kill-after=5s 15s adb logcat -d -v threadtime -s ActivityManager ActivityTaskManager lmkd chromium AndroidRuntime DEBUG >"$OUT/chrome-failure-logcat.txt" 2>&1 || true
  timeout --kill-after=5s 10s adb shell dumpsys meminfo com.android.chrome >"$OUT/chrome-failure-meminfo.txt" 2>&1 || true
  timeout --kill-after=5s 10s adb shell pidof com.android.chrome >"$OUT/chrome-failure-pids.txt" 2>&1 || true
  timeout --kill-after=5s 15s adb shell dumpsys activity exit-info com.android.chrome >"$OUT/chrome-failure-exit-info.txt" 2>&1 || true
  timeout --kill-after=5s 15s adb logcat -b events -d -v threadtime -s am_proc_died am_kill am_crash am_low_memory am_anr >"$OUT/chrome-failure-events.txt" 2>&1 || true
  timeout --kill-after=5s 15s adb logcat -b crash -d -v threadtime >"$OUT/chrome-failure-crash.txt" 2>&1 || true
  timeout --kill-after=5s 10s adb shell cat /proc/meminfo >"$OUT/android-memory-failure.txt" 2>&1 || true
  timeout --kill-after=5s 10s adb shell dumpsys connectivity >"$OUT/connectivity-failure.txt" 2>&1 || true
  exit "$test_status"
fi
