"""Handwriting by people: Google's DIDI diagrams (CC BY 4.0,
https://github.com/google-research/google-research/tree/master/didi_dataset), drawn with a pen on
a screen, with words inside the shapes. The file is 1.2 GB, so it is read as it arrives and only
the pen's path is kept.

  .venv/bin/python didi.py fetch     # -> data/didi/drawings.pkl, data/didi/labels.json
  .venv/bin/python didi.py words     # -> data/didi/words.pkl: what people wrote inside the shapes
"""

from __future__ import annotations

import json
import pickle
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

DIR = Path(__file__).parent / "data" / "didi"
SOURCE = "https://storage.googleapis.com/digital_ink_diagram_data"
FILE = "diagrams_20200131.ndjson"
# Points closer than this to the last one kept are dropped; a drawing is about 2400 units wide.
NEAR = 3.0


def thin(xs: list[float], ys: list[float]) -> np.ndarray:
    keep = [0]
    for i in range(1, len(xs)):
        if (xs[i] - xs[keep[-1]]) ** 2 + (ys[i] - ys[keep[-1]]) ** 2 >= NEAR * NEAR:
            keep.append(i)
    if keep[-1] != len(xs) - 1:
        keep.append(len(xs) - 1)
    return np.round(np.array([[xs[i], ys[i]] for i in keep])).astype(np.int16)


def fetch() -> None:
    DIR.mkdir(parents=True, exist_ok=True)
    drawings = []
    with urllib.request.urlopen(f"{SOURCE}/{FILE}", timeout=60) as r:
        for line in r:
            d = json.loads(line)
            g = d["writing_guide"]
            drawings.append((d["key"], d["label_id"], d["split"], (g["width"], g["height"]), [thin(s[0], s[1]) for s in d["drawing"]]))
            if len(drawings) % 2000 == 0:
                print(len(drawings), "drawings", flush=True)
    with open(DIR / "drawings.pkl", "wb") as f:
        pickle.dump(drawings, f, protocol=5)
    print(len(drawings), "drawings,", len({d[1] for d in drawings}), "prompts", flush=True)
    labels(sorted({d[1] for d in drawings}))


def labels(ids: list[str]) -> None:
    out = DIR / "labels.json"
    have = json.loads(out.read_text()) if out.exists() else {}

    def one(i: str) -> tuple[str, str]:
        for _ in range(3):
            try:
                return i, urllib.request.urlopen(f"{SOURCE}/xdot/{i}.xdot", timeout=20).read().decode()
            except OSError as e:
                err = e
        return i, f"error {err}"

    with ThreadPoolExecutor(12) as ex:
        for i, text in ex.map(one, [i for i in ids if i not in have]):
            if not text.startswith("error"):
                have[i] = text
    out.write_text(json.dumps(have))
    print(len(have), "of", len(ids), "prompts read", flush=True)


NODE = re.compile(r"^\t(\d+)\t \[(.*?)\];", re.S | re.M)
# The x-height the words are brought to, in rows: the middle of what synth.py draws.
X_HEIGHT = 0.21
TALL, TAIL = 1.45, 0.45


def nodes(xdot: str) -> tuple[tuple[float, float, float, float], list[tuple[str, float, float, float, float]]]:
    """The prompt's bounding box and its shapes as (label, x, y, width, height), y down."""
    bb = [float(v) for v in re.search(r'bb="([^"]+)"', xdot)[1].split(",")]
    out = []
    for _, body in NODE.findall(xdot):
        field = lambda k: (re.search(rf'\b{k}="([^"]*)"', body) or re.search(rf"\b{k}=([^,\]\s]+)", body))
        label, pos, w, h = field("label"), field("pos"), field("width"), field("height")
        if not (label and pos and w and h):
            continue
        x, y = (float(v) for v in pos[1].split(","))
        out.append((label[1].strip(), x, bb[3] - y, float(w[1]) * 72, float(h[1]) * 72))
    return (0.0, 0.0, bb[2], bb[3]), out


def on_row(strokes: list[np.ndarray], label: str) -> list[np.ndarray]:
    """The strokes as if written on a row of the page: baseline at 0, a usual size, from x = 0."""
    ys = np.concatenate([s[:, 1] for s in strokes])
    top, bottom = float(ys.min()), float(ys.max())
    tall = bool(re.search(r"[A-Zbdfhklt?]", label))
    tail = bool(re.search(r"[gjpqy]", label))
    units = (TALL if tall else 1.0) + (TAIL if tail else 0.0)
    xh = max(1e-3, (bottom - top) / units)
    base = bottom - (TAIL * xh if tail else 0.0)
    x0 = min(float(s[:, 0].min()) for s in strokes)
    k = X_HEIGHT / xh
    return [np.column_stack([(s[:, 0] - x0) * k, (s[:, 1] - base) * k]).astype(np.float32) for s in strokes]


def turning(s: np.ndarray, step: float) -> tuple[float, float]:
    """Path length and how much the direction changes along it (radians), ignoring jitter."""
    d = np.linalg.norm(np.diff(s, axis=0), axis=1)
    total = float(d.sum())
    if total < step * 2:
        return total, 0.0
    cum = np.concatenate([[0.0], np.cumsum(d)])
    at = np.linspace(0, total, max(3, int(total / step) + 1))
    v = np.diff(np.column_stack([np.interp(at, cum, s[:, 0]), np.interp(at, cum, s[:, 1])]), axis=0)
    a = np.arctan2(v[:, 1], v[:, 0])
    return total, float(np.abs((np.diff(a) + np.pi) % (2 * np.pi) - np.pi).sum())


def words() -> None:
    drawings = pickle.loads((DIR / "drawings.pkl").read_bytes())
    prompts = {k: nodes(v) for k, v in json.loads((DIR / "labels.json").read_text()).items()}
    out, asked = [], 0
    for key, label_id, split, _, strokes in drawings:
        if label_id not in prompts or not strokes:
            continue
        (_, _, pw, ph), shapes = prompts[label_id]
        asked += len(shapes)
        lines = [s.astype(np.float32) for s in strokes]
        b = np.array([[s[:, 0].min(), s[:, 1].min(), s[:, 0].max(), s[:, 1].max()] for s in lines], dtype=float)
        w, h = b[:, 2] - b[:, 0], b[:, 3] - b[:, 1]
        # People copied the prompt's layout: the box around everything drawn is the prompt's box.
        big = np.maximum(w, h) > 0.03 * max(b[:, 2].max() - b[:, 0].min(), 1)
        if not big.any():
            continue
        x0, y0, x1, y1 = b[big, 0].min(), b[big, 1].min(), b[big, 2].max(), b[big, 3].max()
        kx, ky = (x1 - x0) / max(pw, 1), (y1 - y0) / max(ph, 1)
        unit = float(np.median([sh[4] for sh in shapes])) * ky if shapes else 0  # height of a shape
        if unit < 40:
            continue
        # A shape or an arrow runs long and turns little; a written word turns with every letter.
        outline = np.zeros(len(lines), bool)
        for i, s in enumerate(lines):
            if max(w[i], h[i]) > 0.55 * unit:
                length, turn = turning(s, 0.07 * unit)
                outline[i] = turn / (length / unit) < 5.0 or h[i] > 0.95 * unit
        text = np.flatnonzero(~outline)
        cx, cy = (b[:, 0] + b[:, 2]) / 2, (b[:, 1] + b[:, 3]) / 2
        # Strokes side by side on one line are one label.
        group = {int(i): int(i) for i in text}
        def root(i: int) -> int:
            while group[i] != i:
                i = group[i]
            return i
        for n, i in enumerate(text):
            for k in text[n + 1 :]:
                gap = max(b[i, 0], b[k, 0]) - min(b[i, 2], b[k, 2])
                drop = max(b[i, 1], b[k, 1]) - min(b[i, 3], b[k, 3])
                # A dot sits over its letter, higher than a line's strokes are from each other.
                dot = min(max(w[i], h[i]), max(w[k], h[k])) < 0.12 * unit and gap < 0.03 * unit
                if gap < 0.42 * unit and drop < (0.4 if dot else 0.12) * unit:
                    group[root(int(k))] = root(int(i))
        blocks: dict[int, list[int]] = {}
        for i in text:
            blocks.setdefault(root(int(i)), []).append(int(i))
        for label, sx, sy, sw, sh in shapes:
            gx, gy, gw, gh = x0 + sx * kx, y0 + sy * ky, sw * kx, sh * ky
            here = []
            for ids in blocks.values():
                mx = (b[ids, 0].min() + b[ids, 2].max()) / 2
                my = (b[ids, 1].min() + b[ids, 3].max()) / 2
                if abs(mx - gx) < gw * 0.3 and abs(my - gy) < gh * 0.38:
                    here.append(ids)
            if not label or len(here) != 1:
                continue
            # A piece of the shape left at either end: straight, tall and apart from the word.
            ids = sorted(here[0], key=lambda i: b[i, 0])
            for end in (0, -1, 0, -1):
                if len(ids) < 2:
                    break
                i, rest = ids[end], [k for k in ids if k != ids[end]]
                gap = b[rest, 0].min() - b[i, 2] if end == 0 else b[i, 0] - b[rest, 2].max()
                if gap > 0.13 * unit and h[i] > 0.2 * unit and turning(lines[i], 0.07 * unit)[1] < 2.2:
                    ids = rest
            wide, high = b[ids, 2].max() - b[ids, 0].min(), b[ids, 3].max() - b[ids, 1].min()
            mine = [lines[i] for i in sorted(ids)]
            if high < 24 or high > gh:
                continue
            row = on_row(mine, label)
            each = max(float(s[:, 0].max()) for s in row) / X_HEIGHT / len(label)  # width of a letter in x-heights
            if not 0.62 < each < 2.3:
                continue
            out.append((split, key, label, row))
    (DIR / "words.pkl").write_bytes(pickle.dumps(out, protocol=5))
    print(len(out), "words kept of", asked, {k: sum(o[0] == k for o in out) for k in ("train", "valid", "test")})


if __name__ == "__main__":
    {"fetch": fetch, "words": words}[sys.argv[1]]()
