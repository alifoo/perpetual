#!/usr/bin/env bash
# Checks an installed Perpetual: it reads handwriting with the model it was installed with, then
# opens a note, and the screen is kept as a picture.
#
#   check-installed.sh <the app's program> <picture.png>
set -euo pipefail
app=$1 shot=$2
here=$(mktemp -d)
path() { if command -v cygpath >/dev/null; then cygpath -w "$1"; else echo "$1"; fi; }

cp src-tauri/tests/features.json "$here/rows.json"
"$app" "--read=$(path "$here/rows.json")"
echo "read: $(tr '\n' '|' < "$here/rows.txt")"
printf 'amor\nreunião às 10h\no que você já aprendeu hoje\n' | diff - <(head -3 "$here/rows.txt")

mkdir "$here/Notes"
printf '# Welcome\n\nThis note was opened by **Perpetual**, installed on this system.\n\n- [x] Install\n- [ ] Write\n\n$$x^2 + 3 \\ge 12$$\n' > "$here/Notes/Welcome.md"
"$app" "$(path "$here/Notes/Welcome.md")" &
pid=$!

take() {
  case "$(uname -s)" in
    Darwin) screencapture -x "$1" ;;
    Linux) import -window root "$1" ;;
    *) powershell -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; \$s = [System.Windows.Forms.SystemInformation]::VirtualScreen; \$b = New-Object System.Drawing.Bitmap \$s.Width, \$s.Height; [System.Drawing.Graphics]::FromImage(\$b).CopyFromScreen(\$s.Location, [System.Drawing.Point]::Empty, \$s.Size); \$b.Save('$(path "$1")')" ;;
  esac
}
# An empty virtual screen is all one color.
drawn() { [ "$(uname -s)" != Linux ] || [ "$(identify -format %k "$shot")" -gt 200 ]; }
# Until the window is drawn and the screen stops changing.
take "$here/before.png"
for i in $(seq 1 30); do
  sleep 2
  kill -0 $pid || { echo "the app closed by itself"; exit 1; }
  take "$shot"
  if [ "$i" -ge 4 ] && drawn && cmp -s "$shot" "$here/before.png"; then break; fi
  cp "$shot" "$here/before.png"
done
drawn || { echo "no window after a minute"; exit 1; }
echo "opened after $((i * 2)) s"
kill $pid
