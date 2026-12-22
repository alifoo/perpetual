"""Installs the app on the connected Android device and uses it as a person would.

check-android.py <app.apk> : leaves the pictures in tablet-*.png and the device's log in tablet.log.
"""

import json
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

APP = "app.tryperpetual"
NOTES = f"/sdcard/Android/data/{APP}/files/Documents/Notes"
PAGE_W, ROW_H = 820, 56  # inkPage.ts
ROWS = json.load(open("src-tauri/tests/features.json"))
failed = []


def adb(*args, timeout=60):
    """A device that stops answering ends the check instead of holding it."""
    return subprocess.run(["adb", *args], capture_output=True, timeout=timeout).stdout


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


def find(name):
    return next((bounds for n, bounds in screen() if n.startswith(name)), None)


def middle(b):
    return (b[0] + b[2]) // 2, (b[1] + b[3]) // 2


def tap(name):
    b = wait_for(f"“{name}” on the screen", lambda: find(name), 30)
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
    if pen:
        lines = []
        for s in strokes:
            for i, (x, y) in enumerate(s):
                lines.append(f"input stylus motionevent {'MOVE' if i else 'DOWN'} {x:.1f} {y:.1f}")
            lines.append(f"input stylus motionevent UP {s[-1][0]:.1f} {s[-1][1]:.1f}")
        command = "sh /data/local/tmp/write"
    else:
        lines, now = [], 1000
        for s in strokes:
            down = now
            for i, (x, y) in enumerate([*s, s[-1]]):
                action = 0 if i == 0 else 1 if i == len(s) else 2
                lines += [f"DispatchPointer({down},{now},{action},{x:.1f},{y:.1f},0.5,1.0,0,1.0,1.0,0,0)", "UserWait(8)"]
                now += 8
            lines.append("UserWait(120)")
            now += 120
        lines = ["type= raw events", f"count= {len(lines)}", "speed= 1.0", "start data >>", *lines]
        command = "monkey -f /data/local/tmp/write 1"
    open("write.txt", "w").write("\n".join(lines) + "\n")
    adb("push", "write.txt", "/data/local/tmp/write")
    start = time.time()
    out = shell(command, timeout=240)
    print(f"wrote “{data['text']}” in {time.time() - start:.1f} s", out[-200:] if "rror" in out else "")


def note(name="Untitled"):
    return shell(f"cat {NOTES}/{name}.md 2>/dev/null")


def main(apk):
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
        wait_for("the pen's “reunião” in the note's file", lambda: "reuni" in note(), 40)
        picture("4-pen")
        before = note()
        x, y = middle(page)
        shell(f"input swipe {x} {y + 100} {x} {y - 150} 300")
        time.sleep(3)
        check(note() == before, "after the pen, a finger doesn't write")
        print("the note says:", repr(before))
        print(shell(f"ls -R {NOTES}"))

    # A long press on a note, and back.
    b = next((b for n, b in reversed(screen()) if n == "Untitled"), None)
    if check(bool(b), "the note in the files"):
        x, y = middle(b)
        shell(f"input swipe {x} {y} {x} {y} 900")
        if wait_for("a long press to open the note's menu", lambda: find("Rename"), 10):
            picture("5-menu")
            shell("input keyevent 4")
            time.sleep(1)
            check(not find("Rename"), "back closes the menu")

    # Upright and back.
    shell("settings put system accelerometer_rotation 0; settings put system user_rotation 1")
    time.sleep(4)
    check(not find("New folder"), "upright, the files leave room for the note")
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
    for _ in range(6):
        if APP not in shell("dumpsys window | grep mCurrentFocus"):
            break
        shell("input keyevent 4")
        time.sleep(1.5)
    check(APP not in shell("dumpsys window | grep mCurrentFocus"), "back leaves the app")


log = subprocess.Popen(["adb", "logcat"], stdout=open("tablet.log", "wb"))
try:
    main(sys.argv[1])
except subprocess.TimeoutExpired as e:
    check(False, f"the device to answer: {e}")
finally:
    log.kill()
    lines = open("tablet.log", errors="replace").read().splitlines()
    ours = [l for l in lines if re.search(r"FATAL|panicked|AndroidRuntime: |chromium: |lowmemorykiller|Watchdog|ANR in", l)]
    print("\n".join(l[:300] for l in ours[-60:]))
sys.exit(1 if failed else 0)
