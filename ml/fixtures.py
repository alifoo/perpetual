"""Writes src-tauri/tests/features.json: synthetic lines in page units and their features, so
the Rust port (src-tauri/src/htr.rs) is checked against features.py."""

import json
from pathlib import Path

import numpy as np

from features import features
from synth import Corpus, render

ROW_H, BASE = 56.0, 36 + 4 * 56 - 9.0

rng = np.random.default_rng(42)
corpus = Corpus(42)
cases = []
for text in ["amor", "reunião às 10h", "o que você já aprendeu hoje", corpus.sample(), corpus.sample(), "i"]:
    strokes = render(text, rng)
    page = []
    for st in strokes:
        flat = []
        for k, (x, y) in enumerate(st):
            flat += [round(float(44 + x * ROW_H), 3), round(float(BASE + y * ROW_H), 3), 0.5, 10 * k]
        page.append(flat)
    rows = [np.array([[s[i] / ROW_H, (s[i + 1] - BASE) / ROW_H] for i in range(0, len(s), 4)]) for s in page]
    cases.append({"text": text, "baseline": BASE, "row_h": ROW_H, "strokes": page, "features": features(rows).tolist()})
out = Path(__file__).parent.parent / "src-tauri" / "tests" / "features.json"
out.parent.mkdir(exist_ok=True)
out.write_text(json.dumps(cases))
print(out, sum(len(c["features"]) for c in cases), "points")
