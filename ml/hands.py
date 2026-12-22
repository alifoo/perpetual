"""Letters and words written by people, for synth.py to write new text with.

Words come from the DIDI drawings (`didi.py words`). They are only 143 different ones, so most
of their use is as letters: a trained model says where each letter of a word is, and the pen's
path is cut there. Letters and digits also come from HWRT, the symbols people drew for Detexify
(ODbL, https://zenodo.org/records/50022).

  .venv/bin/python hands.py runs/v3/htr.onnx     # -> data/hands.pkl, data/hands-{valid,test}.pkl
  .venv/bin/python hands.py symbols              # -> data/symbols.pkl (arrows, checks, Greek...)
  .venv/bin/python hands.py pieces runs/v6/htr.onnx   # -> data/pieces.pkl

The pieces are the training words again, with the places where each can be cut, so that synth.py
can write "dv" and "ilv" as someone did, joined as they joined them, in words nobody drew: with
whole words only, a model learns the hundred words there are instead of the letters in them.
"""

from __future__ import annotations

import csv
import json
import pickle
import subprocess
import sys
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
from pathlib import Path

import numpy as np

DATA = Path(__file__).parent / "data"
OUT = {"train": DATA / "hands.pkl", "valid": DATA / "hands-valid.pkl", "test": DATA / "hands-test.pkl"}
SYMBOLS_OUT = DATA / "symbols.pkl"
PIECES_OUT = DATA / "pieces.pkl"
XH = 0.21  # didi.X_HEIGHT

# Words no training ever sees written by a person, to measure reading of new words.
HELD_WORDS = frozenset(
    "Advance|artichoke|auburn|Unplug|customer|documentation|fuchsia|gold|help|hotline|magenta|market|navy blue|"
    "payment|Quit?|Resume|shipment|street|Turn off|violet|zip code|Zoom in".split("|")
)
TALL = frozenset("bdfhklt")
TAILS = frozenset("gjpqy")


def _path(strokes: list[np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
    """The points features.py makes of the strokes, and the stroke each is from."""
    from features import resample

    pts = [resample(np.asarray(s, dtype=np.float64)) for s in strokes]
    return np.concatenate(pts), np.concatenate([np.full(len(p), i) for i, p in enumerate(pts)])


def _align(lp: np.ndarray, ids: list[int]) -> tuple[float, list[tuple[int, int]]]:
    """The likeliest frames (first, last) of each character of the label, and the path's score."""
    seq = [0]
    for i in ids:
        seq += [i, 0]
    T, S = len(lp), len(seq)
    cost = np.full((T, S), -np.inf)
    back = np.zeros((T, S), np.int8)
    cost[0, 0], cost[0, 1] = lp[0, 0], lp[0, seq[1]]
    for t in range(1, T):
        for s in range(S):
            best, k = cost[t - 1, s], 0
            if s > 0 and cost[t - 1, s - 1] > best:
                best, k = cost[t - 1, s - 1], 1
            if s > 1 and seq[s] and seq[s] != seq[s - 2] and cost[t - 1, s - 2] > best:
                best, k = cost[t - 1, s - 2], 2
            cost[t, s] = best + lp[t, seq[s]]
            back[t, s] = k
    s = S - 1 if cost[-1, S - 1] > cost[-1, S - 2] else S - 2
    score = float(cost[-1, s])
    spans: dict[int, tuple[int, int]] = {}
    for t in range(T - 1, -1, -1):
        if seq[s]:
            n = (s - 1) // 2
            spans[n] = (t, spans.get(n, (t, t))[1])
        s -= int(back[t, s])
    return score, [spans[n] for n in range(len(ids))] if len(spans) == len(ids) else []


def _owners(label: str, strokes: list[np.ndarray], spans: list[tuple[int, int]]) -> tuple[np.ndarray, np.ndarray, np.ndarray] | None:
    """The points of the word's path, the stroke each is from and the letter each belongs to."""
    ext = [float(np.ptp(s[:, 0]) + np.ptp(s[:, 1])) / XH for s in strokes]
    # Dots and crossings made after the word go to the letter they sit on.
    late, reach = set(), -1e9
    for i, s in enumerate(strokes):
        mid = float(s[:, 0].min() + s[:, 0].max()) / 2
        if i and mid < reach - 0.35 * XH and ext[i] < 1.6:
            late.add(i)
        else:
            reach = max(reach, float(s[:, 0].max()))
    pts, of = _path(strokes)
    owner = np.full(len(pts), -1)
    peaks = [min(len(pts) - 1, 2 * (a + b)) for a, b in spans]
    if any(int(of[p]) in late for p, c in zip(peaks, label) if c != " "):
        return None
    start = 0
    for n in range(len(label)):
        if n + 1 < len(label):
            lo, hi = peaks[n], max(peaks[n] + 1, peaks[n + 1])
            lifts = [k for k in range(lo + 1, hi + 1) if k < len(of) and of[k] != of[k - 1]]
            if lifts:
                cut = lifts[len(lifts) // 2]
            else:
                # Joined letters meet low, between the two.
                seg = pts[lo : hi + 1, 1] / XH - 0.6 * np.abs(np.linspace(-1, 1, hi + 1 - lo))
                cut = lo + int(seg.argmax())
        else:
            cut = len(pts)
        owner[start:cut] = n
        start = max(start, cut)
    for i in late:
        x = float(pts[of == i, 0].mean())
        near = [abs(float(pts[(owner == n) & ~np.isin(of, list(late)), 0].mean()) - x) if ((owner == n) & ~np.isin(of, list(late))).any() else 9e9 for n in range(len(label))]
        owner[of == i] = int(np.argmin(near))
    return pts, of, owner


def _letters(label: str, strokes: list[np.ndarray], spans: list[tuple[int, int]]) -> list[tuple[str, list[np.ndarray], float]]:
    """The word cut into letters: (letter, strokes from x = 0 in x-heights, advance)."""
    owned = _owners(label, strokes, spans)
    if owned is None:
        return []
    pts, of, owner = owned
    out = []
    lefts = [float(pts[owner == n, 0].min()) if (owner == n).any() else None for n in range(len(label))]
    for n, c in enumerate(label):
        if c == " " or lefts[n] is None:
            continue
        mine = [pts[(owner == n) & (of == i)] for i in range(len(strokes))]
        mine = [(p - [lefts[n], 0]) / XH for p in mine if len(p)]
        allp = np.concatenate(mine)
        top, low, wide = -float(allp[:, 1].min()), float(allp[:, 1].max()), float(np.ptp(allp[:, 0]))
        high = c in TALL or c.isupper() or c == "?"
        # The size and place the letter should have; a bad cut rarely has them.
        if not ((0.95 if high else 0.45) < top < (2.3 if high else 1.7)) or not ((0.12 if c in TAILS else -0.6) < low < (1.3 if c in TAILS else 0.45)):
            continue
        if not (0.0 if c in "ilIj1" else 0.22 if c in "tr" else 0.3) <= wide < (2.6 if c in "mwMW" else 1.9):
            continue
        after = next((lefts[k] for k in range(n + 1, len(label)) if label[k] != " " and lefts[k] is not None), None)
        joined = n + 1 < len(label) and label[n + 1] != " " and after is not None
        adv = (after - lefts[n]) / XH if joined else wide + 0.25
        out.append((c, [p.astype(np.float32) for p in mine], float(np.clip(adv, max(0.25, 0.6 * wide), wide + 0.8))))
    return out


# Letters that look the same alone: which one it was, only the word can tell.
ALIKE = ["oO0", "lI1i", "sS5", "cC", "vVuUr", "xX", "zZ2", "kK", "pP", "wW", "gq9y", "mM", "nNh", "bB6", "tTf", "yY", "jJ", "eE", "aA", "?"]


def _stands_alone(net, c: str, strokes: list[np.ndarray]) -> bool:
    """Whether a cut letter still reads as itself: a bad cut leaves a piece of it, or two."""
    from features import features
    from synth import INDEX

    lp = net.run(None, {"features": features([s * XH for s in strokes])[None].astype(np.float32)})[0][0]
    group = next((g for g in ALIKE if c in g), c)
    return max(_align(lp, [INDEX[k]])[0] for k in {c, c.lower(), c.upper(), *group}) > -1.6


def _style(letters: list[tuple[str, list[np.ndarray], float]], usual: dict[str, np.ndarray]) -> np.ndarray | None:
    """A hand in four numbers: how wide, how tall, how slanted and how broken up its letters are,
    against the usual for each letter."""
    out = [_shape(st) - usual[c] for c, st, _ in letters if c in usual]
    return np.mean(out, axis=0) if len(out) > 5 else None


def _shape(strokes: list[np.ndarray]) -> np.ndarray:
    p = np.concatenate(strokes)
    d = np.concatenate([np.diff(s, axis=0) for s in strokes if len(s) > 1] or [np.zeros((1, 2))])
    down = d[np.abs(d[:, 1]) > 1.2 * np.abs(d[:, 0])]
    lean = float(-(down[:, 0] * np.sign(down[:, 1])).sum() / max(1e-3, np.abs(down[:, 1]).sum())) if len(down) else 0.0
    return np.array([np.log(np.ptp(p[:, 0]) + 0.1) * 1.5, np.log(np.ptp(p[:, 1]) + 0.1) * 1.5, lean * 2.0, (len(strokes) - 1) * 0.5])


def _cut(args: tuple[str, list[tuple[str, str, list[np.ndarray]]]]) -> list[tuple[str, str, list[np.ndarray], float, list]]:
    import onnxruntime as ort

    from features import features
    from synth import encode

    model, words = args
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    net = ort.InferenceSession(model, opts, providers=["CPUExecutionProvider"])
    out = []
    for key, label, strokes in words:
        lp = net.run(None, {"features": features(strokes)[None].astype(np.float32)})[0][0]
        # Some copied "Reload" as "reload" or "RELOAD": the label is the one the ink fits best.
        tries = []
        for text in dict.fromkeys([label, label.lower(), label.upper(), label.capitalize()]):
            ids = encode(text)
            if len(lp) >= len(ids) + sum(a == b for a, b in zip(ids, ids[1:])):
                score, spans = _align(lp, ids)
                tries.append((score / len(ids) - (0.0 if text == label else 0.35), text, spans))
        if not tries:
            continue
        score, text, spans = max(tries, key=lambda t: t[0])
        letters = _letters(text, strokes, spans) if spans and score > -2.2 else []
        out.append((key, text, strokes, score, [l for l in letters if _stands_alone(net, l[0], l[1])]))
    return out


# A word that can be cut: its text, for each letter its runs of points (stroke, points in x-heights),
# and whether it can be cut before each letter and at its end.
Piece = tuple[str, list[list[tuple[int, np.ndarray]]], list[bool]]


def _pieces(args: tuple[str, list[tuple[int, str, list[np.ndarray]]]]) -> list[tuple[int, Piece]]:
    import onnxruntime as ort

    from features import features
    from synth import encode

    model, words = args
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    net = ort.InferenceSession(model, opts, providers=["CPUExecutionProvider"])
    out = []
    for hand, text, strokes in words:
        lp = net.run(None, {"features": features(strokes)[None].astype(np.float32)})[0][0]
        ids = encode(text)
        if len(lp) < len(ids) + sum(a == b for a, b in zip(ids, ids[1:])):
            continue
        score, spans = _align(lp, ids)
        owned = _owners(text, strokes, spans) if spans and score / len(ids) > -1.0 else None
        if owned is None:
            continue
        pts, of, owner = owned
        parts, whole = [], []
        for n, c in enumerate(text):
            runs = [(i, (pts[(owner == n) & (of == i)] / XH).astype(np.float32)) for i in range(len(strokes)) if ((owner == n) & (of == i)).any()]
            parts.append(runs)
            left = min((float(q[:, 0].min()) for _, q in runs), default=0.0)
            whole.append(c == " " or (bool(runs) and _stands_alone(net, c, [q - [left, 0] for _, q in runs])))
        if any(c != " " and not runs for c, runs in zip(text, parts)):
            continue  # a letter was left with no ink
        # A good cut leaves a whole letter on each side.
        ends = [True, *(whole[n - 1] and whole[n] for n in range(1, len(text))), True]
        out.append((hand, (text, parts, ends)))
    return out


def build_pieces(model: str) -> None:
    words = [(i, text, strokes) for i, h in enumerate(load()["hands"]) for text, strokes in h["words"]]
    words = [words[i] for i in np.random.default_rng(0).permutation(len(words))]
    out: dict[int, list[Piece]] = defaultdict(list)
    with ProcessPoolExecutor(5) as ex:
        for part in ex.map(_pieces, [(model, words[i : i + 300]) for i in range(0, len(words), 300)]):
            for hand, piece in part:
                out[hand].append(piece)
    PIECES_OUT.write_bytes(pickle.dumps(dict(out), protocol=5))
    made = [p for v in out.values() for p in v]
    print(len(made), "words of", len(words), "and", sum(sum(e[1:-1]) for _, _, e in made), "places to cut, of", sum(len(t) - 1 for t, _, _ in made))


def piece(word: Piece, a: int, b: int) -> tuple[list[np.ndarray], float]:
    """Letters a to b (not b itself) of a word as they were written: strokes from x = 0, advance."""
    text, parts, _ = word
    strokes: list[tuple[int, np.ndarray]] = []
    for i, q in sorted((r for n in range(a, b) for r in parts[n]), key=lambda r: r[0]):
        if strokes and strokes[-1][0] == i:
            strokes[-1] = (i, np.concatenate([strokes[-1][1], q]))
        else:
            strokes.append((i, q))
    left = min(float(q[:, 0].min()) for _, q in parts[a])
    wide = max(float(q[:, 0].max()) for _, q in strokes) - left
    after = min((float(q[:, 0].min()) for _, q in parts[b]), default=None) if b < len(text) and text[b] != " " else None
    adv = wide + 0.25 if after is None else after - left
    return [q - np.array([left, 0], dtype=np.float32) for _, q in strokes], float(np.clip(adv, max(0.25, 0.6 * wide), wide + 0.8))


@lru_cache(1)
def pieces() -> dict[int, list[Piece]]:
    return pickle.loads(PIECES_OUT.read_bytes())


@lru_cache(1)
def cuts() -> dict[str, list[tuple[Piece, int]]]:
    """Every run of 2 to 5 letters that can be cut out of a word, and where some of them are."""
    out: dict[str, list[tuple[Piece, int]]] = defaultdict(list)
    for words in pieces().values():
        for word in words:
            text, _, ends = word
            for a in range(len(text)):
                for b in range(a + 2, min(len(text), a + 5) + 1):
                    if ends[a] and ends[b] and " " not in text[a:b] and len(out[text[a:b]]) < 150:
                        out[text[a:b]].append((word, a))
    return dict(out)


def _symbols(member: str) -> dict[str, list[tuple[list[np.ndarray], float]]]:
    """HWRT's letters and digits, brought to the size and place each has on a line."""
    out: dict[str, list[tuple[list[np.ndarray], float]]] = defaultdict(list)
    tar = str(DATA / "hwrt" / "2015-01-28-data.tar")
    table = subprocess.run(["tar", "-xOf", tar, "symbols.csv"], capture_output=True, text=True, check=True).stdout
    names = {r[0]: r[1] for r in csv.reader(table.splitlines(), delimiter=";") if len(r[1]) == 1 and r[1].isalnum() and r[1].isascii()}
    # 1.2 GB unpacked, so it is read as it comes out of the archive.
    with subprocess.Popen(["tar", "-xOf", tar, member], stdout=subprocess.PIPE, text=True) as p:
        for line in p.stdout:
            c = names.get(line.split(";", 1)[0])
            if c is None:
                continue
            row = next(csv.reader([line], delimiter=";"))
            try:
                strokes = [np.array([(p["x"], p["y"]) for p in s], dtype=np.float32) for s in json.loads(row[2]) if s]
            except (json.JSONDecodeError, KeyError, TypeError, IndexError):
                continue
            if not strokes:
                continue
            allp = np.concatenate(strokes)
            tall, tail = c in TALL or c.isupper() or c.isdigit() or c == "j", c in TAILS
            units = (1.45 if tall else 1.0) + (0.45 if tail else 0.0) + (0.3 if c == "i" else 0.0)
            size = float(np.ptp(allp[:, 1]))
            if size < 8 or len(allp) < 4:
                continue
            k, base = units / size, float(allp[:, 1].max())
            strokes = [((s - [float(allp[:, 0].min()), base]) * k + [0, 0.45 if tail else 0.0]).astype(np.float32) for s in strokes]
            wide = float(np.ptp(np.concatenate(strokes)[:, 0]))
            if wide < 2.4:
                out[c].append((strokes, wide + 0.25))
    return out


# Character: its names in HWRT, how it sits on the row, and its size in x-heights (from, to).
# "wide" is sized by its width and the others by their height; "mid" is centred on the letters,
# "base" stands on the baseline, "tail" goes 0.45 below it, "top" hangs from the capitals' height.
SIGNS: dict[str, tuple[str, str, float, float]] = {
    "→": (r"\rightarrow \longrightarrow \shortrightarrow", "wide", 1.6, 6.0), "←": (r"\leftarrow", "wide", 1.6, 6.0),
    "↔": (r"\leftrightarrow", "wide", 1.8, 6.0), "⇒": (r"\Rightarrow \Longrightarrow", "wide", 1.6, 5.0),
    "⇔": (r"\Leftrightarrow \Longleftrightarrow", "wide", 1.8, 5.0), "↑": (r"\uparrow", "mid", 1.2, 2.4), "↓": (r"\downarrow", "mid", 1.2, 2.4),
    "✓": (r"\checkmark \checked", "mid", 1.0, 2.2), "☐": (r"\square", "mid", 1.0, 2.2), "☒": (r"\boxtimes", "mid", 1.0, 2.2),
    "★": (r"\star", "mid", 1.0, 2.2), "♥": (r"\heartsuit", "mid", 1.0, 2.0), "⚡": (r"\lightning", "mid", 1.3, 2.3),
    "•": (r"\bullet \cdot", "mid", 0.12, 0.45), "°": (r"\degree \circ", "top", 0.35, 0.6),
    "×": (r"\times", "mid", 0.6, 1.1), "÷": (r"\div", "mid", 0.7, 1.2), "±": (r"\pm", "mid", 1.0, 1.6), "≈": (r"\approx", "mid", 0.5, 0.9),
    "≠": (r"\neq", "mid", 0.8, 1.4), "≤": (r"\leq \leqslant", "mid", 0.9, 1.4), "≥": (r"\geq \geqslant", "mid", 0.9, 1.4),
    "≡": (r"\equiv", "mid", 0.6, 1.0), "~": (r"\sim", "wide", 0.8, 1.5), "∞": (r"\infty", "mid", 0.7, 1.1), "√": (r"\sqrt{}", "mid", 1.4, 2.2),
    "∑": (r"\sum \Sigma", "mid", 1.4, 2.2), "∏": (r"\prod \Pi", "mid", 1.3, 2.0), "∫": (r"\int", "mid", 1.6, 2.6),
    "∂": (r"\partial", "base", 1.3, 1.6), "∇": (r"\nabla", "base", 1.2, 1.6), "∝": (r"\propto", "mid", 0.7, 1.0), "∈": (r"\in", "mid", 0.9, 1.4),
    "∅": (r"\emptyset \varnothing \diameter", "mid", 1.2, 1.7), "∀": (r"\forall", "base", 1.3, 1.6), "∃": (r"\exists", "base", 1.3, 1.6),
    "∴": (r"\therefore", "mid", 0.6, 1.1), "∵": (r"\because", "mid", 0.6, 1.1),
    "α": (r"\alpha", "base", 0.9, 1.1), "β": (r"\beta", "tail", 1.7, 2.1), "γ": (r"\gamma", "tail", 1.3, 1.6), "δ": (r"\delta", "base", 1.3, 1.6),
    "ε": (r"\varepsilon \epsilon", "base", 0.9, 1.1), "θ": (r"\theta", "base", 1.3, 1.6), "λ": (r"\lambda", "base", 1.3, 1.6),
    "μ": (r"\mu", "tail", 1.3, 1.6), "π": (r"\pi", "base", 0.9, 1.2), "ρ": (r"\rho", "tail", 1.3, 1.6), "σ": (r"\sigma", "base", 0.9, 1.1),
    "τ": (r"\tau", "base", 0.9, 1.1), "φ": (r"\varphi \phi", "tail", 1.4, 1.9), "ψ": (r"\psi", "tail", 1.4, 1.9), "ω": (r"\omega", "base", 0.8, 1.0),
    "Δ": (r"\Delta \triangle \vartriangle", "base", 1.3, 1.6), "Ω": (r"\Omega \ohm", "base", 1.3, 1.6),
    "£": (r"\pounds", "base", 1.4, 1.7), "§": (r"\S \mathsection", "mid", 1.5, 2.1), "{": (r"\{", "mid", 1.6, 2.2), "}": (r"\}", "mid", 1.6, 2.2),
    # Characters the fonts have too, as people draw them.
    "&": (r"\&", "base", 1.3, 1.6), "%": (r"\%", "base", 1.3, 1.6), "#": (r"\#", "base", 1.3, 1.6), "$": (r"\$", "mid", 1.5, 1.9),
    "[": ("[", "mid", 1.6, 2.0), "]": ("]", "mid", 1.6, 2.0), "/": ("/", "mid", 1.5, 2.0), "+": ("+", "mid", 0.7, 1.1), "<": ("<", "mid", 0.7, 1.1), ">": (">", "mid", 0.7, 1.1),
}


def _sit(c: str, strokes: list[np.ndarray], rng: np.random.Generator) -> tuple[list[np.ndarray], float] | None:
    """One drawing of a symbol at the size and place it has in a line of writing."""
    _, place, lo, hi = SIGNS[c]
    p = np.concatenate(strokes)
    (x0, y0), (x1, y1) = p.min(0), p.max(0)
    size = float(max(x1 - x0, y1 - y0)) if place == "wide" or c == "•" else float(y1 - y0)
    if c != "•" and (size < 8 or len(p) < 3):
        return None
    k = rng.uniform(lo, hi) / max(size, 1.0)
    # People make an arrow as long as the space they have, with the same head.
    wide = rng.uniform(1.0, 1.0 if c == "~" else 1.6) if place == "wide" else 1.0
    q = [((s - [x0, y0]) * [k * wide, k]).astype(np.float32) for s in strokes]
    h, w = float(y1 - y0) * k, float(x1 - x0) * k * wide
    if w > 7:
        return None
    y = {"base": -h, "tail": 0.45 - h, "top": -1.45}.get(place, -0.55 + rng.normal(0, 0.1) - h / 2)
    return [s + np.array([0, y], dtype=np.float32) for s in q], w + 0.25


def _read_signs(member: str) -> dict[str, list]:
    tar = str(DATA / "hwrt" / "2015-01-28-data.tar")
    table = subprocess.run(["tar", "-xOf", tar, "symbols.csv"], capture_output=True, text=True, check=True).stdout
    chars = {name: c for c, (names, *_) in SIGNS.items() for name in names.split()}
    ids = {r[0]: chars[r[1]] for r in csv.reader(table.splitlines(), delimiter=";") if r[1] in chars}
    rng = np.random.default_rng(3)
    out: dict[str, list] = defaultdict(list)
    with subprocess.Popen(["tar", "-xOf", tar, member], stdout=subprocess.PIPE, text=True) as p:
        for line in p.stdout:
            c = ids.get(line.split(";", 1)[0])
            if c is None or len(out[c]) >= 1500:
                continue
            row = next(csv.reader([line], delimiter=";"))
            try:
                strokes = [np.array([(q["x"], q["y"]) for q in s], dtype=np.float32) for s in json.loads(row[2]) if s]
            except (json.JSONDecodeError, KeyError, TypeError, IndexError):
                continue
            glyph = _sit(c, strokes, rng) if strokes else None
            if glyph:
                out[c].append(glyph)
    # A ticked box, from a box and a tick.
    for (box, adv), (tick, _) in zip(out["☐"][:600], (out["✓"] * 3)[:600]):
        b = np.concatenate(box)
        t = np.concatenate(tick)
        k = float(np.ptp(b[:, 1])) / max(float(np.ptp(t[:, 1])), 0.1) * rng.uniform(0.6, 1.3)
        at = b.mean(0) + rng.normal(0, 0.1, 2) - t.mean(0) * k
        out["☑"].append((box + [(s * k + at).astype(np.float32) for s in tick], adv))
    return dict(out)


def build_symbols() -> None:
    with ProcessPoolExecutor(2) as ex:
        train, test = ex.map(_read_signs, ["train-data.csv", "test-data.csv"])
    rng = np.random.default_rng(0)
    # Small raised figures, as in m².
    pool = load()["pool"]
    for c, d in (("²", "2"), ("³", "3")):
        raised = [([(s * 0.55 + [0, -0.85]).astype(np.float32) for s in st], adv * 0.6) for st, adv in pool[d]]
        train[c], test[c] = raised[40:], raised[:40]
    cap = lambda d, n: {c: [v[i] for i in rng.permutation(len(v))[:n]] for c, v in d.items()}
    train, test = cap(train, 700), cap(test, 60)
    SYMBOLS_OUT.write_bytes(pickle.dumps({"train": train, "test": test}, protocol=5))
    print("train", {c: len(v) for c, v in train.items()})
    print("test", {c: len(v) for c, v in test.items()})


def build(model: str, split: str = "train") -> None:
    """`split` "valid" and "test" make the letters of people no training sees, to measure with."""
    train = split == "train"
    words = [(k, l, s) for sp, k, l, s in pickle.loads((DATA / "didi" / "words.pkl").read_bytes()) if sp == split and not (train and l in HELD_WORDS)]
    n = 400
    with ProcessPoolExecutor(5) as ex:
        symbols = ex.submit(_symbols, "train-data.csv" if train else "test-data.csv")
        cut = [r for part in ex.map(_cut, [(model, words[i : i + n]) for i in range(0, len(words), n)]) for r in part]
        pool = defaultdict(list, symbols.result())
    from_symbols = sum(map(len, pool.values()))
    scores = np.array([c[3] for c in cut])
    # The worst fits are mostly bad cuts of the drawing: pieces of a shape, letters missing.
    floor = max(-4.0, float(np.quantile(scores, 0.06)))
    hands: dict[str, dict] = defaultdict(lambda: {"letters": defaultdict(list), "words": []})
    for key, text, strokes, score, letters in cut:
        if score >= floor:
            hands[key]["words"].append((text, strokes))
        for c, st, adv in letters:
            hands[key]["letters"][c].append((st, adv))
            pool[c].append((st, adv))
    rng = np.random.default_rng(0)
    pool = {c: [v[i] for i in rng.permutation(len(v))[:500]] for c, v in pool.items()}
    usual = {c: np.median([_shape(st) for st, _ in v], axis=0) for c, v in pool.items()}
    for h in hands.values():
        h["style"] = _style([(c, st, adv) for c, v in h["letters"].items() for st, adv in v], usual)
    out = {"hands": [{"letters": dict(h["letters"]), "words": h["words"], "style": h["style"]} for h in hands.values()], "pool": pool}
    OUT[split].write_bytes(pickle.dumps(out, protocol=5))
    print(len(cut), "words, fit", np.round(np.quantile(scores, [0.05, 0.25, 0.5]), 2), "floor", round(floor, 2))
    print(sum(len(h["words"]) for h in hands.values()), "words and", sum(len(v) for h in hands.values() for v in h["letters"].values()), "letters of", len(hands), "drawings;", from_symbols, "symbols")
    print({c: len(v) for c, v in sorted(pool.items())})


@lru_cache(3)
def load(split: str = "train") -> dict:
    return pickle.loads(OUT[split].read_bytes())


@lru_cache(3)
def styles(split: str = "train") -> tuple[np.ndarray, np.ndarray]:
    """The hands with enough letters to know their style: their numbers, and the styles."""
    known = [(i, h["style"]) for i, h in enumerate(load(split)["hands"]) if h["style"] is not None]
    return np.array([i for i, _ in known]), np.array([s for _, s in known])


@lru_cache(3)
def whole_styles(split: str = "train") -> np.ndarray:
    """The styles of the whole hands (letters.py), measured as those of the drawings are."""
    import letters

    usual = {c: np.median([_shape(st) for st, _ in v], axis=0) for c, v in load("train")["pool"].items()}
    return np.array([_style([(c, st, adv) for c, v in h.items() if c.islower() for st, adv in v], usual) for h in letters.load()["whole"][split]])


@lru_cache(2)
def signs(split: str = "train") -> dict[str, list]:
    return pickle.loads(SYMBOLS_OUT.read_bytes())[split]


if __name__ == "__main__":
    if sys.argv[1] == "symbols":
        build_symbols()
    elif sys.argv[1] == "pieces":
        build_pieces(sys.argv[2])
    else:
        for split in OUT:
            build(sys.argv[1], split)
