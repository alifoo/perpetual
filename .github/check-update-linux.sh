#!/usr/bin/env bash
# The Linux half of check-update.sh, run inside the virtual screen.
set -euo pipefail
openbox & sleep 1
export APPIMAGE_EXTRACT_AND_RUN=1
wait_for() { # <what> <seconds> <command...>
  local what=$1 left=$2
  shift 2
  until "$@"; do
    left=$((left - 1))
    [ $left -gt 0 ] || { echo "waited too long for $what"; import -window root update-failed.png; return 1; }
    sleep 1
  done
  echo "ok: $what"
}
fetched() { grep -q "GET /[^ ]*$1 HTTP[^ ]* 200" "$WORK/server.log"; }
window() { xdotool search --onlyvisible --name Perpetual >/dev/null; }
no_window() { ! window; }

# The AppImage: the file itself is replaced when the window closes.
mkdir -p "$HOME/Apps"
app="$HOME/Apps/Perpetual.AppImage"
cp "$WORK"/old/*.AppImage "$app"
"$app" &
wait_for "the newer AppImage to be fetched" 90 fetched .AppImage
sleep 8
cmp "$app" "$WORK"/old/*.AppImage
import -window root update-appimage.png
wmctrl -c Perpetual
wait_for "the window to close" 30 no_window
wait_for "the newer AppImage in place" 30 cmp -s "$app" "$WORK"/new/*.AppImage
[ -x "$app" ]
"$app" &
wait_for "the newer AppImage to open" 60 window
sleep 3
wmctrl -c Perpetual
wait_for "the window to close" 30 no_window

# The .deb: closing changes nothing, since the system asks for a password; a click on the status
# bar installs it and opens the app again.
version() { dpkg-query -W -f '${Version}' perpetual; }
is() { [ "$(version)" = "$1" ]; }
sudo dpkg -i "$WORK"/old/*.deb
is "$OLDER"
perpetual &
old=$!
wait_for "the newer .deb to be fetched" 90 fetched .deb
sleep 8
import -window root update-deb.png
# The window fills the screen; the offer is the last thing on its bottom right, above the frame.
xdotool mousemove 1220 840 sleep 0.5 mousemove 1224 845 sleep 0.5 click 1
sleep 4
import -window root update-deb-click.png
xdotool getmouselocation
pgrep -a 'pkexec|sudo|dpkg|zenity' || true
wait_for "version $NEWER in place" 60 is "$NEWER"
closed() { ! kill -0 $old 2>/dev/null; }
wait_for "the older version to close" 30 closed
wait_for "the newer version to open by itself" 60 window
sleep 3
import -window root update-deb-after.png
