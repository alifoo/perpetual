#!/usr/bin/env bash
# Checks that an installed Perpetual updates itself. It makes two versions signed with a key that
# only lives for this run, installs the older one, offers it the newer one from a server on this
# machine, closes the app and looks at the version that is installed then. On Linux it also does
# it with the .deb, which waits for a click.
#
#   check-update.sh <rust target>
set -euo pipefail
target=$1
port=8899 newer=99.0.0
work=$(mktemp -d)
bundle=src-tauri/target/$target/release/bundle
os=$(uname -s)
native() { if command -v cygpath >/dev/null; then cygpath -w "$1"; else echo "$1"; fi; }

pnpm tauri signer generate --ci -p "" -w "$work/key" >/dev/null
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
TAURI_SIGNING_PRIVATE_KEY=$(cat "$work/key")
export TAURI_SIGNING_PRIVATE_KEY

build() { # <version> <folder for its installers>
  node -e '
    const [version, port, pubkey] = process.argv.slice(1);
    console.log(JSON.stringify({ version, plugins: { updater: { pubkey, endpoints: [`http://127.0.0.1:${port}/latest.json`], dangerousInsecureTransportProtocol: true } } }));
  ' "$1" $port "$(cat "$work/key.pub")" > "$work/config.json"
  rm -rf "$bundle"
  pnpm tauri build --target "$target" --bundles "$kinds" --config "$(native "$work/config.json")"
  mkdir "$2"
  case "$os" in
    Darwin) cp -R "$bundle/macos/Perpetual.app" "$2/"
      for end in "" .sig; do cp "$bundle/macos/Perpetual.app.tar.gz$end" "$2/Perpetual_$1_$arch.app.tar.gz$end"; done ;;
    Linux) cp "$bundle"/deb/*.deb* "$bundle"/appimage/*.AppImage* "$2/" ;;
    *) cp "$bundle"/nsis/*.exe* "$2/" ;;
  esac
  ls -l "$2"
}
case "$target" in aarch64-*) arch=aarch64 ;; *) arch=x64 ;; esac
case "$os" in Darwin) kinds=app ;; Linux) kinds=deb,appimage ;; *) kinds=nsis ;; esac
older=$(node -p 'require("./src-tauri/tauri.conf.json").version')
build "$older" "$work/old"
build $newer "$work/new"

python=$(command -v python3 || command -v python)
"$python" .github/latest-json.py $newer "$work/new" "http://127.0.0.1:$port" > "$work/new/latest.json"
cat "$work/new/latest.json"
"$python" -u -m http.server $port --bind 127.0.0.1 --directory "$(native "$work/new")" 2> "$work/server.log" &
server=$!
trap 'kill $server 2>/dev/null; cat "$work/server.log"' EXIT

wait_for() { # <what> <seconds> <command...>
  local what=$1 left=$2
  shift 2
  until "$@"; do
    left=$((left - 1))
    [ $left -gt 0 ] || { echo "waited too long for $what"; return 1; }
    sleep 1
  done
  echo "ok: $what"
}
fetched() { grep -q "GET /[^ ]*$1 HTTP[^ ]* 200" "$work/server.log"; }
picture() {
  case "$os" in
    Darwin) screencapture -x "$1" ;;
    Linux) import -window root "$1" ;;
  esac
}

case "$os" in
  Darwin)
    rm -rf /Applications/Perpetual.app
    cp -R "$work/old/Perpetual.app" /Applications/
    version() { defaults read /Applications/Perpetual.app/Contents/Info CFBundleShortVersionString; }
    is() { [ "$(version)" = "$1" ]; }
    running() { pgrep -x perpetual >/dev/null; }
    gone() { ! running; }
    is "$older"
    open /Applications/Perpetual.app
    wait_for "the newer version to be fetched" 90 fetched .app.tar.gz
    sleep 8
    is "$older"
    osascript -l JavaScript -e 'ObjC.import("AppKit"); const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier("app.tryperpetual.desktop"); for (let i = 0; i < apps.count; i++) apps.objectAtIndex(i).terminate'
    wait_for "the app to close" 30 gone
    wait_for "version $newer in place" 5 is $newer
    codesign --verify --deep --strict --verbose=2 /Applications/Perpetual.app
    open /Applications/Perpetual.app
    wait_for "the newer version to open" 20 running
    sleep 6
    picture update.png
    running
    ;;
  Linux)
    # Started again inside a virtual screen with a window manager, which is what closes windows.
    chmod +x "$work"/old/*.AppImage
    WORK=$work OLDER=$older NEWER=$newer xvfb-run -a -s "-screen 0 1280x860x24" dbus-run-session -- .github/check-update-linux.sh
    ;;
  *)
    exe="$(cygpath "$LOCALAPPDATA")/Perpetual/perpetual.exe"
    version() { powershell -NoProfile -Command "(Get-Item '$(cygpath -w "$exe")').VersionInfo.ProductVersion" | tr -d '\r'; }
    is() { [ "$(version)" = "$1" ]; }
    gone() { ! tasklist //FI "IMAGENAME eq perpetual.exe" | grep -qi perpetual.exe; }
    powershell -NoProfile -Command "Start-Process -Wait '$(cygpath -w "$(ls "$work"/old/*-setup.exe)")' -ArgumentList '/S'"
    is "$older"
    "$exe" &
    wait_for "the newer version to be fetched" 90 fetched -setup.exe
    sleep 8
    is "$older"
    taskkill //IM perpetual.exe
    wait_for "the app to close" 30 gone
    wait_for "version $newer in place" 90 is $newer
    # The program is the first file the installer copies: the newer version works when it reads.
    cp src-tauri/tests/features.json "$work/rows.json"
    reads() {
      "$exe" "--read=$(cygpath -w "$work/rows.json")" && [ "$(head -1 "$work/rows.txt" | tr -d '\r')" = amor ]
    }
    wait_for "the newer version to read handwriting" 60 reads
    ;;
esac
echo "updated from $older to $newer"
