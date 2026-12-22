#!/usr/bin/env bash
# Installs the app on the connected Android device and uses it: opens, looks, writes with a pen.
#
#   check-android.sh <app.apk>
set -euo pipefail
app=app.tryperpetual
adb install -r "$1"
adb logcat -c
trap 'adb logcat -d > tablet.log; grep -E "FATAL|panicked|AndroidRuntime|chromium|RustStdoutStderr" tablet.log | tail -40' EXIT
picture() { adb exec-out screencap -p > "tablet-$1.png"; }
adb shell am start -W -n $app/.MainActivity
sleep 12
picture 1-open
adb shell pidof $app
adb shell dumpsys webviewupdate | grep -i 'current webview'
adb shell ls -R "/sdcard/Android/data/$app/files" || true
