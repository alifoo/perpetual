"""Synthetic handwritten lines: text drawn with single-line fonts, then distorted the way
hands distort it (slant, size, spacing, wobble, joined cursive, dots and accents put in after
the word). Units are the app's: the row height is 1, y is relative to the row's baseline.
"""

from __future__ import annotations

import random
import re
import unicodedata
from pathlib import Path

import numpy as np

from glyphs import Font, fonts

TEXT_DIR = Path(__file__).parent / "data" / "text"
TATOEBA = Path(__file__).parent / "data" / "tatoeba"

CHARSET = (
    " abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    "áàâãéêíóôõúüçÁÀÂÃÉÊÍÓÔÕÚÇ"
    ".,;:!?'\"-()/%&+=*#@$<>[]_"
)
INDEX = {c: i + 1 for i, c in enumerate(CHARSET)}  # 0 is the CTC blank


def encode(text: str) -> list[int]:
    return [INDEX[c] for c in text if c in INDEX]


def _clean(s: str) -> str:
    s = unicodedata.normalize("NFC", s)
    s = s.replace("\u2014", "-").replace("\u2013", "-").replace("\u2019", "'").replace("\u2018", "'")
    s = s.replace("\u201c", '"').replace("\u201d", '"').replace("_", "")
    s = "".join(c for c in s if c in INDEX or c in " \n")
    return re.sub(r"[ \t]+", " ", s)


def _gutenberg_body(t: str) -> str:
    a = t.find("*** START")
    b = t.find("*** END")
    if a >= 0:
        t = t[t.find("\n", a) + 1 : b if b > a else None]
    return t


class Corpus:
    """Text to write: everyday sentences in Portuguese and English (Tatoeba, see `words.py`), some
    old books, and made-up tokens (numbers, dates, names), so the model reads letters and not only
    likely words. `held` gives the sentences left out of training."""

    def __init__(self, seed: int = 0, held: bool = False) -> None:
        self.r = random.Random(seed)
        self.sentences: dict[str, list[str]] = {}
        for lang in ("pt", "en"):
            lines = (TATOEBA / f"{'held' if held else 'train'}-{lang}.txt").read_text().splitlines()
            # Enough for the whole training without holding two million strings in every worker.
            self.sentences[lang] = self.r.sample(lines, min(len(lines), 250_000))
        self.books: list[str] = []
        if not held:
            for p in sorted(TEXT_DIR.glob("*.txt")):
                self.books.extend(_clean(_gutenberg_body(p.read_text(errors="ignore"))).split())
        extra = Path(__file__).parent / "notes.txt"
        self.notes = [l.strip() for l in extra.read_text().splitlines() if l.strip()] if extra.exists() else []

    def _span(self, words: list[str], lo: int, hi: int) -> str:
        n = self.r.randint(lo, hi)
        i = self.r.randrange(0, max(1, len(words) - n + 1))
        return " ".join(words[i : i + n])

    def _token(self) -> str:
        r = self.r
        k = r.random()
        if k < 0.25:
            return str(r.randint(0, 10 ** r.randint(1, 5)))
        if k < 0.4:
            return f"{r.randint(1, 31):02d}/{r.randint(1, 12):02d}" + (f"/{r.randint(1990, 2030)}" if r.random() < 0.5 else "")
        if k < 0.55:
            return f"{r.randint(0, 23)}h{r.randint(0, 59):02d}" if r.random() < 0.5 else f"{r.randint(1, 999)},{r.randint(0, 99):02d}"
        if k < 0.7:
            return f"{r.randint(1, 100)}%"
        letters = "abcdefghijklmnopqrstuvwxyzáãçéêíóõú"
        w = "".join(r.choice(letters) for _ in range(r.randint(2, 9)))
        return w.capitalize() if r.random() < 0.3 else w

    def sample(self) -> str:
        r = self.r.random()
        if r < 0.75:
            s = self._span(self.r.choice(self.sentences["pt" if r < 0.45 else "en"]).split(), 1, 7)
        elif r < 0.85 and self.books:
            s = self._span(self.books, 1, 7)
        else:
            s = " ".join(self._token() for _ in range(self.r.randint(1, 4)))
        if self.r.random() < 0.08:
            s = s.upper()
        elif self.r.random() < 0.15:
            s = s.lower()
        s = s.strip()[:48].strip()
        return s or "a"


def _wobble(st: np.ndarray, amp: float, r: np.random.Generator) -> np.ndarray:
    """Low-frequency displacement along the stroke, like a hand that is not a plotter."""
    if len(st) < 2 or amp <= 0:
        return st
    seg = np.linalg.norm(np.diff(st, axis=0), axis=1)
    s = np.concatenate([[0.0], np.cumsum(seg)])
    out = st.copy()
    for axis in (0, 1):
        f1, f2 = r.uniform(0.5, 2.0), r.uniform(2.0, 5.0)
        p1, p2 = r.uniform(0, 6.3), r.uniform(0, 6.3)
        out[:, axis] += amp * (np.sin(s * f1 + p1) + 0.4 * np.sin(s * f2 + p2))
    return out


def _densify(st: np.ndarray, step: float) -> np.ndarray:
    if len(st) < 2:
        return st
    out = [st[0]]
    for a, b in zip(st[:-1], st[1:]):
        n = max(1, int(np.ceil(np.linalg.norm(b - a) / step)))
        for k in range(1, n + 1):
            out.append(a + (b - a) * (k / n))
    return np.asarray(out, dtype=np.float32)


def render(text: str, rng: np.random.Generator, font: Font | None = None, exclude: tuple[str, ...] = ()) -> list[np.ndarray]:
    """The strokes of `text` written on one row, in writing order."""
    fs = [f for f in fonts() if f.name not in exclude]
    if font is None:
        # Cursive fonts are what people mostly write; weight them up.
        w = np.array([3.0 if f.cursive else 1.0 for f in fs])
        font = fs[rng.choice(len(fs), p=w / w.sum())]
    xh = rng.uniform(0.15, 0.28)  # x-height in rows
    slant = rng.normal(0.12, 0.15)  # shear: x += -slant * y
    spacing = rng.uniform(0.75, 1.08)
    space = rng.uniform(0.5, 1.1)
    join = font.cursive and rng.random() < 0.85
    wob = rng.uniform(0.0, 0.06)
    late_dots = rng.random() < 0.6
    mix = rng.random() < 0.3

    x = 0.0
    words: list[list[np.ndarray]] = [[]]
    for c in text:
        if c == " ":
            adv = font.glyphs.get(" ", ([], 0.8))[1]
            x += adv * space * spacing
            if words[-1]:
                words.append([])
            continue
        g = font.glyphs.get(c)
        if g is None:
            # Never skip it: the label would name a character that is not in the ink.
            having = [f for f in fs if c in f.glyphs]
            g = having[rng.integers(len(having))].glyphs[c]
        strokes, adv = g
        if mix and rng.random() < 0.25:
            other = fs[rng.integers(len(fs))]
            if c in other.glyphs:
                strokes, adv = other.glyphs[c]
        sc = rng.normal(1.0, 0.07)
        sx = sc * rng.normal(1.0, 0.07)
        dy = rng.normal(0.0, 0.05)
        dxj = rng.normal(0.0, 0.04)
        sh = rng.normal(0.0, 0.08)
        placed = []
        for st in strokes:
            px = st[:, 0] * sx - sh * st[:, 1]
            q = np.column_stack([x + dxj + px, st[:, 1] * sc + dy]).astype(np.float32)
            if len(q) > 1 and rng.random() < 0.06:
                q = q[::-1].copy()  # some hands draw a stroke the other way
            placed.append(q)
        words[-1].extend(placed)
        x += adv * spacing * sc
    if not words[-1]:
        words.pop()

    lines: list[np.ndarray] = []
    for word in words:
        main: list[np.ndarray] = []
        later: list[np.ndarray] = []
        for st in word:
            ext = float(np.ptp(st[:, 0]) + np.ptp(st[:, 1])) if len(st) > 1 else 0.0
            small = ext < 0.45 and len(main) > 0
            if late_dots and small:
                later.append(st)
                continue
            if join and main and np.linalg.norm(main[-1][-1] - st[0]) < 0.4:
                main[-1] = np.concatenate([main[-1], st[1:] if np.linalg.norm(main[-1][-1] - st[0]) < 1e-3 else st])
            else:
                main.append(st)
        lines.extend(main + later)

    out: list[np.ndarray] = []
    rot = np.deg2rad(rng.normal(0, 1.5))
    drift = rng.normal(0, 0.02)
    base = rng.normal(0.0, 0.06)
    cr, sr = np.cos(rot), np.sin(rot)
    for st in lines:
        st = _densify(st, 0.15)
        st = _wobble(st, wob, rng)
        p = st * xh
        px = p[:, 0] - slant * p[:, 1]
        py = p[:, 1]
        qx = cr * px - sr * py
        qy = sr * px + cr * py + base + drift * px
        q = np.column_stack([qx, qy]) + rng.normal(0, 0.002, size=(len(st), 2))
        out.append(q.astype(np.float32))
    return out


if __name__ == "__main__":
    import sys

    from PIL import Image, ImageDraw

    rng = np.random.default_rng(int(sys.argv[1]) if len(sys.argv) > 1 else 0)
    corpus = Corpus(0)
    H = 80
    img = Image.new("L", (1400, H * 12), 255)
    d = ImageDraw.Draw(img)
    for row in range(12):
        t = corpus.sample()
        strokes = render(t, rng)
        by = H * row + H * 0.72
        d.line([(0, by), (1400, by)], fill=210)
        for st in strokes:
            pts = [(10 + px * H, by + py * H) for px, py in st]
            if len(pts) > 1:
                d.line(pts, fill=0, width=2)
            else:
                d.ellipse([pts[0][0] - 1, pts[0][1] - 1, pts[0][0] + 1, pts[0][1] + 1], fill=0)
        d.text((1000, H * row + 4), t[:40], fill=120)
    out = Path(sys.argv[2] if len(sys.argv) > 2 else "/tmp/synth.png")
    img.save(out)
    print(out)
