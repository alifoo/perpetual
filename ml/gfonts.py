"""Handwriting fonts from Google Fonts (SIL Open Font License) turned into pen strokes.

The fonts are outlines; each glyph is drawn large, thinned to its centerline, and the
centerline is walked like a pen would: from the leftmost free end, straight on through
crossings, closed loops from their top right going counterclockwise, small marks (dots,
accents, bars) last. The result is a Font in glyphs.py units.

  .venv/bin/python gfonts.py          # builds data/gfonts/strokes.pkl from data/gfonts/*.ttf
"""

from __future__ import annotations

import pickle
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from skimage.measure import label
from skimage.morphology import skeletonize

from glyphs import Font, _add_accents

DIR = Path(__file__).parent / "data" / "gfonts"
OUT = DIR / "strokes.pkl"
SIZE = 140
CHARS = (
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    "áàâãéêíóôõúüçÁÀÂÃÉÊÍÓÔÕÚÇ.,;:!?'\"-()/%&+=*#@$<>[]_"
)
NB = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]


def _render(font: ImageFont.FreeTypeFont, c: str) -> tuple[np.ndarray, int, int]:
    w = int(SIZE * 3)
    h = int(SIZE * 3)
    img = Image.new("L", (w, h), 0)
    ox, base = SIZE // 2, int(SIZE * 1.9)
    ImageDraw.Draw(img).text((ox, base), c, font=font, fill=255, anchor="ls")
    return np.asarray(img) > 127, ox, base


def _trace(sk: np.ndarray) -> list[np.ndarray]:
    """The skeleton's pixels as pen paths."""
    ys, xs = np.nonzero(sk)
    pix = set(zip(ys.tolist(), xs.tolist()))
    if not pix:
        return []

    def nbrs(p):
        return [(p[0] + dy, p[1] + dx) for dy, dx in NB if (p[0] + dy, p[1] + dx) in pix]

    deg = {p: len(nbrs(p)) for p in pix}
    used: set[frozenset] = set()

    def edge(a, b):
        return frozenset((a, b))

    def walk(start, first=None):
        path = [start]
        cur, prev = start, None
        if first is not None:
            used.add(edge(start, first))
            path.append(first)
            prev, cur = start, first
        while True:
            options = [n for n in nbrs(cur) if edge(cur, n) not in used]
            if not options:
                break
            if prev is None:
                nxt = options[0]
            else:
                # Straight on: the neighbour closest to the current direction (looking 4 steps back).
                back = path[-5] if len(path) >= 5 else path[0]
                d = np.array([cur[0] - back[0], cur[1] - back[1]], dtype=float)
                d /= np.linalg.norm(d) + 1e-9
                nxt = max(options, key=lambda n: float(np.dot(d, [n[0] - cur[0], n[1] - cur[1]])) / np.hypot(n[0] - cur[0], n[1] - cur[1]))
            used.add(edge(cur, nxt))
            path.append(nxt)
            prev, cur = cur, nxt
        return path

    paths = []
    while True:
        left = [p for p in pix if any(edge(p, n) not in used for n in nbrs(p))]
        if not left:
            break
        ends = [p for p in left if deg[p] == 1]
        if ends:
            start = min(ends, key=lambda p: p[1] * 1.0 + p[0] * 0.35)
            path = walk(start)
        else:
            # A closed loop: from its top right, counterclockwise.
            start = min(left, key=lambda p: p[0] - p[1] * 0.5)
            opts = [n for n in nbrs(start) if edge(start, n) not in used]
            first = min(opts, key=lambda n: n[1])  # go left first = counterclockwise from the top
            path = walk(start, first)
        if len(path) >= 2:
            paths.append(np.array([(x, y) for y, x in path], dtype=np.float32))
        else:
            break
    # Single isolated pixels (tiny dots)
    for p in pix:
        if deg[p] == 0:
            paths.append(np.array([(p[1], p[0]), (p[1] + 0.5, p[0] + 0.5)], dtype=np.float32))
    return paths


def _simplify(p: np.ndarray, eps: float = 0.8) -> np.ndarray:
    if len(p) < 3:
        return p
    a, b = p[0], p[-1]
    ab = b - a
    n = np.linalg.norm(ab)
    if n < 1e-9:
        d = np.linalg.norm(p - a, axis=1)
    else:
        d = np.abs(ab[0] * (p[:, 1] - a[1]) - ab[1] * (p[:, 0] - a[0])) / n
    i = int(np.argmax(d))
    if d[i] > eps:
        return np.concatenate([_simplify(p[: i + 1], eps)[:-1], _simplify(p[i:], eps)])
    return np.stack([a, b])


def _smooth(p: np.ndarray) -> np.ndarray:
    if len(p) < 4:
        return p
    q = p.copy()
    q[1:-1] = (p[:-2] + 2 * p[1:-1] + p[2:]) / 4
    return q


def _strokes(b: np.ndarray, xh: float) -> list[np.ndarray]:
    """The pen strokes of a drawn glyph. Each separate piece is traced by itself: a small round one
    is a dot (of an i, a colon, a question mark) and becomes a short touch of the pen, a small
    straight one is an accent, and the
    crumbs that thinning leaves at the crossings of a bigger one are dropped."""
    parts = label(b, connectivity=2)
    out = []
    for k in range(1, parts.max() + 1):
        ys, xs = np.nonzero(parts == k)
        w, h = np.ptp(xs) + 1, np.ptp(ys) + 1
        if len(xs) < 12:
            continue  # a speck of the rendering
        if max(w, h) < 0.45 * xh:
            pts = np.column_stack([xs, ys]).astype(np.float32)
            center = pts.mean(axis=0)
            spread, axes = np.linalg.eigh(np.cov((pts - center).T))
            if spread[1] < 2.2 * spread[0]:  # round: a dot
                out.append(np.stack([center, center + np.float32([0.02 * xh, 0.03 * xh])]))
                continue
            across, along = ((pts - center) @ axes).T
            # Straight and not lying flat (that would be a tilde): an acute or a grave, from its top.
            if np.abs(across).max() < 0.3 * np.ptp(along) and abs(axes[1, 1]) > 0.4:
                ends = np.stack([center + axes[:, 1] * along.min(), center + axes[:, 1] * along.max()])
                out.append(ends[np.argsort(ends[:, 1])].astype(np.float32))
                continue
        traced = [_smooth(_simplify(_smooth(p))) for p in _trace(skeletonize(parts == k))]
        size = [np.ptp(p[:, 0]) + np.ptp(p[:, 1]) for p in traced]
        big = max(size, default=0.0)
        out += [p for p, n in zip(traced, size) if len(p) >= 2 and (n > 0.06 * xh or n == big)]
    return out


# Fonts that draw small letters as capitals, or an a that reads as an o.
MISLEADING = {"yujihentaiganaakari", "yujihentaiganaakebono", "sedgwickavedisplay", "nerkoone"}


def build_font(path: Path) -> Font | None:
    if path.stem in MISLEADING:
        return None
    try:
        font = ImageFont.truetype(str(path), SIZE)
    except OSError:
        return None
    notdef, _, _ = _render(font, "\uffff")
    xbin, _, base = _render(font, "x")
    if not xbin.any():
        return None
    ys = np.nonzero(xbin)[0]
    xh = float(ys.max() - ys.min() + 1)
    if xh < SIZE * 0.15:
        return None
    glyphs: dict[str, tuple[list[np.ndarray], float]] = {}
    strokes_per_lower = []
    for c in CHARS:
        b, ox, base = _render(font, c)
        if not b.any() or (notdef.shape == b.shape and np.array_equal(b, notdef)):
            continue
        paths = _strokes(b, xh)
        if not paths:
            continue
        # Big strokes first, left to right; small marks (dots, accents, bars) after.
        size = [float(np.ptp(p[:, 0]) + np.ptp(p[:, 1])) for p in paths]
        big = max(size)
        order = sorted(range(len(paths)), key=lambda i: (size[i] < big * 0.3, float(paths[i][:, 0].min())))
        strokes = [np.column_stack([(paths[i][:, 0] - ox) / xh, (paths[i][:, 1] - base) / xh]).astype(np.float32) for i in order]
        adv = font.getlength(c) / xh
        glyphs[c] = (strokes, adv)
        if c.islower() and c.isascii():
            strokes_per_lower.append(len(strokes))
    glyphs[" "] = ([], font.getlength(" ") / xh)
    lower = sum(1 for c in "abcdefghijklmnopqrstuvwxyz" if c in glyphs)
    if lower < 26 or not strokes_per_lower or np.mean(strokes_per_lower) > 3.2:
        return None  # missing letters, or a textured / outlined face that thins into fragments
    joined = sum(1 for c in "acdehiklmnu" if np.linalg.norm(glyphs[c][0][0][0] - glyphs[c][0][-1][-1]) > 0.3)
    return Font(path.stem, glyphs, cursive=joined >= 6)


def build_all() -> list[Font]:
    files = sorted(DIR.glob("*.ttf"))
    with ProcessPoolExecutor(6) as ex:
        out = [f for f in ex.map(build_font, files) if f]
    for f in out:
        _add_accents(f)
    with open(OUT, "wb") as fh:
        pickle.dump(out, fh)
    return out


def load() -> list[Font]:
    if not OUT.exists():
        return []
    with open(OUT, "rb") as fh:
        return pickle.load(fh)


if __name__ == "__main__":
    if len(sys.argv) > 1:
        f = build_font(DIR / f"{sys.argv[1]}.ttf")
        print(f and {c: len(f.glyphs[c][0]) for c in "aeigmotçã"})
    else:
        fs = build_all()
        print(len(fs), "fonts kept")
