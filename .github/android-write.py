"""Prints a script for Android's `monkey` that writes a row of tests/features.json with a finger.

android-write.py <row> <left> <top> <scale> : where the page is on the screen, and how many of the
screen's pixels make one of the page's units.
"""

import json
import sys

row, left, top, scale = int(sys.argv[1]), *map(float, sys.argv[2:5])
strokes = json.load(open("src-tauri/tests/features.json"))[row]["strokes"]
events = []
now = 1000
for stroke in strokes:
    down = now
    points = [(left + x * scale, top + y * scale) for x, y in zip(stroke[0::4], stroke[1::4])]
    for i, (x, y) in enumerate([*points, points[-1]]):
        action = 0 if i == 0 else 1 if i == len(points) else 2
        events.append(f"DispatchPointer({down},{now},{action},{x:.1f},{y:.1f},0.5,1.0,0,1.0,1.0,0,0)")
        events.append("UserWait(8)")
        now += 8
    events.append("UserWait(120)")
    now += 120
print("type= raw events\ncount= %d\nspeed= 1.0\nstart data >>" % len(events))
print("\n".join(events))
