"""Installs the app on the connected Android device and uses it as a person would.

check-android.py <app.apk> <newer.apk> : leaves the pictures in tablet-*.png and the device's log in
tablet.log. Both look for updates at http://127.0.0.1:8899/latest.json.
"""

import functools
import http.server
import json
import re
import subprocess
import sys
import tempfile
import threading
import time
import xml.etree.ElementTree as ET
from pathlib import Path

APP = "app.tryperpetual"
NOTES = f"/sdcard/Android/data/{APP}/files/Documents/Notes"
PAGE_W, ROW_H = 820, 56  # inkPage.ts
ROWS = json.load(open("src-tauri/tests/features.json"))
failed = []


class Gone(Exception):
    """The emulator closed by itself, which says nothing of the app."""


def adb(*args, timeout=60):
    """A device that stops answering ends the check instead of holding it."""
    done = subprocess.run(["adb", *args], capture_output=True, timeout=timeout)
    said = done.stderr.decode(errors="replace")
    if done.returncode and re.search(r"^(adb|error): (device .*(offline|not found)|no devices)", said, re.M):
        raise Gone(said.strip())
    return done.stdout


def shell(command, timeout=60):
    return adb("shell", command, timeout=timeout).decode(errors="replace").strip()


def picture(name):
    open(f"tablet-{name}.png", "wb").write(adb("exec-out", "screencap -p"))


def check(ok, what):
    print("ok:" if ok else "FAILED:", what, flush=True)
    if not ok:
        failed.append(what)
    return ok


def wait_for(what, probe, seconds=60):
    end = time.time() + seconds
    while time.time() < end:
        if found := probe():
            check(True, what)
            return found
        time.sleep(1)
    check(False, what)
    picture(f"failed-{len(failed)}")
    print(shell("dumpsys activity activities | grep -E 'ResumedActivity|mCurrentFocus'"))
    print([name for name, _ in screen()][:80])
    return None


def screen():
    """What the screen says to someone who can't see it: (name, bounds) of each element."""
    shell("uiautomator dump /sdcard/ui.xml")
    try:
        root = ET.fromstring(adb("exec-out", "cat /sdcard/ui.xml"))
    except ET.ParseError:
        return []
    found = []
    for node in root.iter("node"):
        name = node.get("content-desc") or node.get("text")
        if name:
            found.append((name, tuple(map(int, re.findall(r"-?\d+", node.get("bounds"))))))
    return found


def find(name, button=False):
    """The first thing named so, or a dialog's button: its whole name, and the last one, after the title."""
    found = [bounds for n, bounds in screen() if (n.lower() == name.lower() if button else n.startswith(name))]
    return (found[-1] if button else found[0]) if found else None


def in_front():
    return APP in shell("dumpsys window | grep mCurrentFocus")


def in_files(name):
    """The note in the list of files, and not its tab or its title."""
    names = screen()
    after = next((i for i, (n, _) in enumerate(names) if n == "Collapse all"), 0)
    return next((b for n, b in names[after:] if n == name), None)


def middle(b):
    return (b[0] + b[2]) // 2, (b[1] + b[3]) // 2


def tap(name, button=False):
    b = wait_for(f"“{name}” on the screen", lambda: find(name, button), 60)
    if b:
        x, y = middle(b)
        shell(f"input tap {x} {y}")
    return b


def write(row, page, rows_down, pen):
    """Writes a row of features.json on the page, twice its size, with the pen or with a finger."""
    k = (page[2] - page[0]) / PAGE_W
    data = ROWS[row]
    left, base = 40, data["baseline"]
    at = lambda x, y: (page[0] + (left + (x - left) * 2) * k, page[1] + (base + (y - base) * 2 + rows_down * ROW_H) * k)
    strokes = [[at(x, y) for x, y in zip(s[0::4], s[1::4])] for s in data["strokes"]]
    touch = f"input {'stylus' if pen else 'touchscreen'} motionevent"
    lines = []
    for s in strokes:
        lines += [f"{touch} {'MOVE' if i else 'DOWN'} {x:.1f} {y:.1f}" for i, (x, y) in enumerate(s)]
        lines.append(f"{touch} UP {s[-1][0]:.1f} {s[-1][1]:.1f}")
    open("write.txt", "w").write("\n".join(lines) + "\n")
    adb("push", "write.txt", "/data/local/tmp/write")
    start = time.time()
    out = shell("sh /data/local/tmp/write", timeout=240)
    print(f"wrote “{data['text']}” in {time.time() - start:.1f} s", out[-200:] if "rror" in out else "")


def note(name="Untitled"):
    return shell(f"cat {NOTES}/{name}.md 2>/dev/null")


def main(apk, newer):
    # The same page with a quarter of the pixels: the emulator draws without a graphics card.
    shell("wm size 1280x800; wm density 160")
    print(adb("install", "-r", apk, timeout=180).decode().strip())
    print(shell(f"am start -W -n {APP}/.MainActivity"))
    if not wait_for("the app to open", lambda: find("New note"), 120):
        return
    picture("1-open")

    tap("New note")
    page = wait_for("a page to write on", lambda: find("Handwriting page"), 30)
    picture("2-page")
    if page:
        write(0, page, 0, pen=False)
        wait_for("a finger's “amor” in the note's file", lambda: "amor" in note(), 40)
        picture("3-finger")
        write(1, page, 2, pen=True)
        wait_for("the pen's “reunião às 10h” in the note's file", lambda: "reunião às 10h" in note(), 40)
        picture("4-pen")
        before = note()
        x, y = middle(page)
        shell(f"input swipe {x} {y + 100} {x} {y - 150} 300")
        time.sleep(3)
        check(note() == before, "after the pen, a finger doesn't write")
        print("the note says:", repr(before))
        print(shell(f"ls -R {NOTES}"))

    # A long press on a note, and back.
    b = in_files("Untitled")
    if check(bool(b), "the note in the files"):
        x, y = middle(b)
        shell(f"input swipe {x} {y} {x} {y} 900")
        if wait_for("a long press to open the note's menu", lambda: find("Rename"), 10):
            picture("5-menu")
            shell("input keyevent 4")
            time.sleep(1)
            check(not find("Rename"), "back closes the menu")
            check(in_front(), "back with the menu open stays in the app")

    # A second note, deleted.
    tap("New note")
    b = wait_for("a second note", lambda: in_files("Untitled 1"), 20)
    if b:
        x, y = middle(b)
        shell(f"input swipe {x} {y} {x} {y} 900")
        tap("Delete...")
        time.sleep(1)
        picture("5b-delete")
        tap("Delete", button=True)
        wait_for("the deleted note out of the list", lambda: find("New folder") and not in_files("Untitled 1"), 20)
        check(shell(f"ls -A {NOTES}/.trash") == "Untitled 1.md", "the deleted note in .trash")

    # Upright and back.
    shell("settings put system accelerometer_rotation 0; settings put system user_rotation 1")
    time.sleep(4)
    check(not find("New folder") and find("More options"), "upright, the files leave room for the note")
    picture("6-upright")
    shell("settings put system user_rotation 0")
    wait_for("the files to come back lying down", lambda: find("New folder"), 15)

    # The keyboard, with the text of the note.
    if b := find("Filter"):
        x, y = middle(b)
        shell(f"input tap {x} {y}")
        time.sleep(3)
        picture("7-keyboard")
        shell("input keyevent 4")
        time.sleep(1)

    # The note is still there when the app is opened again.
    shell(f"am force-stop {APP}")
    shell(f"am start -W -n {APP}/.MainActivity")
    wait_for("the app to open again on the page", lambda: find("Handwriting page"), 60)
    time.sleep(2)
    picture("8-again")
    running = shell(f"pidof {APP}")
    for _ in range(6):
        if not in_front():
            break
        shell("input keyevent 4")
        time.sleep(1.5)
    check(not in_front(), "back leaves the app")
    check(bool(running) and shell(f"pidof {APP}") == running, "the app back left is still running")
    updates(apk, newer)


def version():
    return shell(f"dumpsys package {APP} | grep -m1 versionName").removeprefix("versionName=")


def start():
    shell(f"am force-stop {APP}")
    shell(f"am start -W -n {APP}/.MainActivity")


def updates(apk, newer):
    """The app finds the newer version, and takes it the two ways it can."""
    old, kept, went_in = version(), note(), 0
    folder = Path(tempfile.mkdtemp())
    (folder / "newer.apk").write_bytes(Path(newer).read_bytes())
    serve = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(folder))
    threading.Thread(target=http.server.ThreadingHTTPServer(("127.0.0.1", 8899), serve).serve_forever, daemon=True).start()
    adb("reverse", "tcp:8899", "tcp:8899")
    offer = lambda v: (folder / "latest.json").write_text(
        json.dumps({"version": v, "platforms": {"android-x86_64": {"signature": "", "url": "http://127.0.0.1:8899/newer.apk"}}})
    )
    # The emulator's connection counts as paid by use, and the app would wait for another one.
    shell("cmd wifi set-metered-network AndroidWifi false")
    shell("cmd netpolicy set metered-network AndroidWifi false")

    offer(old)
    start()
    tap("Settings")
    tap("About")
    tap("Check now")
    wait_for("“You have the latest version.”", lambda: find("You have the latest version."), 30)
    picture("9-about")

    # Allowed once: it goes in when the person leaves the app.
    offer("99.0.0")
    shell(f"appops set {APP} REQUEST_INSTALL_PACKAGES allow")
    start()
    if wait_for("the newer version to be downloaded", lambda: find("Update to 99.0.0"), 90):
        picture("10-update")
        shell("input keyevent 3")
        wait_for("the newer version in place after leaving the app", lambda: version() == "99.0.0", 60)
        check(note() == kept, "the notes are the same")
        went_in = time.time()
        start()
        wait_for("the newer version to open on the page", lambda: find("Handwriting page"), 60)
        picture("11-newer")

    # From the start, before it was allowed.
    adb("uninstall", APP)
    adb("install", apk, timeout=180)
    check(version() == old, "the older version back")
    start()
    if tap("Update to 99.0.0"):
        picture("12-ask")
        # Android asks about an app that updated itself less than 30 seconds ago.
        time.sleep(max(0, went_in + 35 - time.time()))
        tap("Continue")
        time.sleep(3)
        picture("13-allow")
        switch = wait_for("Android's switch to allow it", lambda: find("Allow from this source"), 15)
        if switch:
            x, y = middle(switch)
            shell(f"input tap {x} {y}")
            time.sleep(2)
            picture("14-allowed")
            shell("input keyevent 4")
            if not wait_for("the newer version in place after allowing it", lambda: version() == "99.0.0", 60):
                # Android may close an app that was just allowed: it goes in the next time.
                start()
                wait_for("the version downloaded still there", lambda: find("Update to 99.0.0"), 60)
                shell("input keyevent 3")
                wait_for("the newer version in place the next time", lambda: version() == "99.0.0", 60)


log = subprocess.Popen(["adb", "logcat"], stdout=open("tablet.log", "wb"))
try:
    main(*sys.argv[1:3])
except subprocess.TimeoutExpired as e:
    check(False, f"the device to answer: {e}")
except Gone as e:
    # android.yml starts another emulator and tries again.
    check(False, f"the emulator to stay open: {e}")
    Path("emulator-gone").touch()
finally:
    log.kill()
    lines = open("tablet.log", errors="replace").read().splitlines()
    ours = [l for l in lines if re.search(r"FATAL|panicked|AndroidRuntime: |chromium: |PerpetualUpdates|ANR in", l)]
    print("\n".join(l[:300] for l in ours[-60:]))
sys.exit(1 if failed else 0)
