"""Writes the lines `decode_eval.rs` measures the word search on: held-out handwriting styles
writing text the word lists (`words.py`) never saw.

  .venv/bin/python decode_eval.py runs/v2/htr.onnx data/eval

Five kinds of line, reported apart: `modern` (sentences left out of the lists), `notes`
(phrases of study notes), `outside` (notes with names, acronyms and terms no list has), and two
where a word search can only do harm: `number` (numbers, dates, times, percentages) and `madeup`
(random letters, no word at all). Four more are drawn by people no training saw: `people` (words
of the DIDI drawings), `unseen` (the same, only words the training left out), `signs` (each arrow, tick, Greek letter... between two words) and `formula`.
"""

from __future__ import annotations

import pickle
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

from synth import Corpus

HELD = Path(__file__).parent / "data" / "tatoeba"
PER_WORKER = 160
WORKERS = 5


def lines(args: tuple[str, int]) -> list[tuple[str, str, np.ndarray]]:
    import onnxruntime as ort

    from features import features
    from glyphs import fonts
    from hands import HELD_WORDS
    from synth import SYMBOLS, by_people, render
    from train import HELD_OUT

    model, seed = args
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    net = ort.InferenceSession(model, opts, providers=["CPUExecutionProvider"])
    rng = np.random.default_rng(40_000 + seed)
    corpus = Corpus(40_000 + seed)
    pool = [f for f in fonts() if f.name in HELD_OUT]
    outside = (Path(__file__).parent / "outside.txt").read_text().splitlines()
    held = {k: (HELD / f"held-{k}.txt").read_text().splitlines() for k in ("pt", "en")}
    read = lambda f: net.run(None, {"features": f[None].astype(np.float32)})[0][0].astype(np.float32)
    out = []
    for i, c in enumerate(SYMBOLS * 8):
        if i % WORKERS == seed:
            a, b = (corpus._span(corpus.r.choice(held["pt"]).split(), 1, 1) for _ in range(2))
            text = f"{a} {c} {b}"
            out.append(("signs", text, read(features(by_people(text, rng, HELD_OUT, split="test")))))
    for i in range(40):
        text = corpus._formula()[:32]
        out.append(("formula", text, read(features(by_people(text, rng, HELD_OUT, split="test")))))
    words = [w for w in pickle.loads((HELD.parent / "didi" / "words.pkl").read_bytes()) if w[0] == "test"]
    for kind, some in (("people", [w for w in words if w[2] not in HELD_WORDS]), ("unseen", [w for w in words if w[2] in HELD_WORDS])):
        for i in np.random.default_rng(7).choice(len(some), min(1000, len(some)), replace=False)[seed::WORKERS]:
            out.append((kind, some[i][2], read(features(some[i][3]))))
    for i in range(PER_WORKER):
        kind = ("modern", "outside", "notes", "number", "modern", "outside", "modern", "madeup")[i % 8]
        if kind == "modern":
            words = corpus.r.choice(held["en" if i % 8 == 4 else "pt"]).split()
            at = corpus.r.randrange(max(1, len(words) - 6))
            text = " ".join(words[at : at + 7])[:48].strip()
        elif kind == "notes":
            text = corpus.r.choice(corpus.notes)[:48].strip()
        elif kind == "outside":
            text = outside[(seed * PER_WORKER + i) // 4 % len(outside)]
        else:
            want = corpus.r.randint(1, 4)
            tokens: list[str] = []
            while len(tokens) < want:
                w = corpus._token()
                if any(c.isdigit() for c in w) == (kind == "number"):
                    tokens.append(w)
            text = " ".join(tokens)
        out.append((kind, text, read(features(render(text, rng, font=pool[(seed * PER_WORKER + i) % len(pool)])))))
    return out


def main() -> None:
    model, out = sys.argv[1], Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor(WORKERS) as ex:
        rows = [r for part in ex.map(lines, [(model, s) for s in range(WORKERS)]) for r in part]
    with open(out / "lines.tsv", "w") as t, open(out / "lines.bin", "wb") as b:
        for kind, text, lp in rows:
            t.write(f"{kind}\t{lp.shape[0]}\t{text}\n")
            b.write(lp.tobytes())
    print(len(rows), "lines")


if __name__ == "__main__":
    main()
