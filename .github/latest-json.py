"""Prints latest.json, what installed apps read to find a newer version.

latest-json.py <version> <folder with the files and their .sig> <address of the folder>
"""

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

version, folder, address = sys.argv[1], Path(sys.argv[2]), sys.argv[3].rstrip("/")
# The end of a file's name says which installation it updates.
KINDS = {
    "_aarch64.app.tar.gz": "darwin-aarch64-app",
    "_x64.app.tar.gz": "darwin-x86_64-app",
    "_x64-setup.exe": "windows-x86_64-nsis",
    "_amd64.AppImage": "linux-x86_64-appimage",
    "_amd64.deb": "linux-x86_64-deb",
    "_android.apk": "android-aarch64",
}
platforms = {}
for file in sorted(folder.iterdir()):
    for end, key in KINDS.items():
        if file.name.endswith(end):
            # Android checks an app's signature by itself, against the one installed.
            signature = "" if end.endswith(".apk") else (folder / f"{file.name}.sig").read_text().strip()
            platforms[key] = {"signature": signature, "url": f"{address}/{file.name}"}
if not platforms:
    sys.exit("no file to update from")
if "--all" in sys.argv and len(platforms) != len(KINDS):
    sys.exit(f"missing: {sorted(set(KINDS.values()) - set(platforms))}")
now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
print(json.dumps({"version": version, "pub_date": now, "platforms": platforms}, indent=2))
