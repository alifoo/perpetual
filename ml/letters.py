"""Whole hands: every letter, figure and punctuation mark as one person writes it, from UJI Pen
Characters 2 (60 people, https://archive.ics.uci.edu/dataset/177), and the figures of the 44
people of Pen-Based Recognition of Handwritten Digits (https://archive.ics.uci.edu/dataset/81).
Both are CC BY 4.0. The drawings of DIDI (hands.py) have few capitals and hardly any figures.

  .venv/bin/python -I letters.py     # data/uji, data/pendigits -> data/letters.pkl

People the authors set apart for testing are never in the training: half measure while it runs
("valid"), half measure the finished model ("test").
"""

from __future__ import annotations

import pickle
from collections import defaultdict
from functools import lru_cache
from pathlib import Path

import numpy as np

DATA = Path(__file__).resolve().parent / "data"
OUT = DATA / "letters.pkl"
SMALL = "acemnorsuvwxz"  # letters that go from the baseline to the x-height

Glyph = tuple[list[np.ndarray], float]  # strokes in x-heights from the baseline, and the advance


def _stroke(numbers: list[str]) -> np.ndarray:
    p = np.array(numbers, dtype=np.float32).reshape(-1, 2)
    return p[np.r_[True, np.any(np.diff(p, axis=0) != 0, axis=1)]]


def _glyph(strokes: list[np.ndarray], size: float, base: float) -> Glyph:
    x0 = min(float(s[:, 0].min()) for s in strokes)
    out = [((s - [x0, base]) / size).astype(np.float32) for s in strokes]
    return out, max(float(s[:, 0].max()) for s in out) + 0.25


def uji() -> dict[str, list[dict[str, list[Glyph]]]]:
    raw: dict[str, dict[str, list[list[np.ndarray]]]] = defaultdict(lambda: defaultdict(list))
    with open(DATA / "uji" / "ujipenchars2.txt", encoding="utf-8") as f:
        for line in f:
            part = line.split()
            if not part or part[0] == "//":
                continue
            if part[0] == "WORD":
                here = raw[part[2].rsplit("-", 1)[0]][part[1]]
                here.append([])
            elif part[0] == "POINTS":
                here[-1].append(_stroke(part[3:]))
    out: dict[str, list] = {"train": [], "valid": [], "test": []}
    aside = 0
    for who, chars in sorted(raw.items()):
        # The boxes had two guides, but each hand has its own size and floor.
        plain = [np.concatenate(s) for c in SMALL for s in chars.get(c, []) if s]
        size = float(np.median([np.ptp(p[:, 1]) for p in plain]))
        base = float(np.median([p[:, 1].max() for p in plain]))
        hand = {c: [_glyph(s, size, base) for s in v if s] for c, v in chars.items()}
        if who.startswith("trn"):
            out["train"].append(hand)
        else:
            aside += 1
            out["valid" if aside % 2 else "test"].append(hand)
    return out


def pendigits() -> dict[str, list[dict[str, list[Glyph]]]]:
    out: dict[str, list] = {"train": [], "valid": [], "test": []}
    for name in ("tra", "tes"):
        people: dict[str, dict[str, list[list[np.ndarray]]]] = defaultdict(lambda: defaultdict(list))
        digit, pen = "", []
        with open(DATA / "pendigits" / f"{name}.txt", encoding="latin1") as f:
            for line in f:
                part = line.split()
                if not part:
                    continue
                if part[0] == ".SEGMENT":
                    digit = part[4].strip('"')
                elif part[0] == ".COMMENT" and digit:
                    here = people[part[2]][digit]
                    here.append([])
                elif part[0] == ".PEN_DOWN":
                    pen = []
                elif part[0] == ".PEN_UP" and pen:
                    here[-1].append(_stroke(pen) * [1, -1])  # the tablet counts upwards
                elif part[0].lstrip("-").isdigit():
                    pen += part[:2]
        for k, (_, chars) in enumerate(sorted(people.items())):
            tall = float(np.median([np.ptp(np.concatenate(s)[:, 1]) for v in chars.values() for s in v if s]))
            hand = {c: [_glyph(s, tall / 1.45, float(np.concatenate(s)[:, 1].max())) for s in v if s] for c, v in chars.items()}
            out["train" if name == "tra" else "valid" if k % 2 else "test"].append(hand)
    return out


@lru_cache(1)
def load() -> dict[str, dict[str, list[dict[str, list[Glyph]]]]]:
    return pickle.loads(OUT.read_bytes())


if __name__ == "__main__":
    data = {"whole": uji(), "figures": pendigits()}
    OUT.write_bytes(pickle.dumps(data, protocol=5))
    for kind, splits in data.items():
        print(kind, {s: (len(v), sum(len(g) for h in v for g in h.values())) for s, v in splits.items()})
