"""Single-line fonts as stroke tables: every glyph in one unit system.

Units: x grows right, y grows down, the baseline is y = 0 and the x-height is 1, so a
lowercase "x" spans y in [-1, 0]. Each glyph is (strokes, advance), strokes a list of
(n, 2) arrays in drawing order.

Sources: the Hershey fonts (via the Hershey-Fonts package) and the EMS single-line SVG
fonts from Inkscape (SIL Open Font License, data/fonts/OFL.txt).
"""

from __future__ import annotations

import html
import re
from dataclasses import dataclass
from pathlib import Path

import numpy as np

FONTS_DIR = Path(__file__).parent / "data" / "fonts"

HERSHEY = ["scripts", "cursive", "futural", "rowmans"]
EMS = ["EMSAllure", "EMSElfin", "EMSFelix", "EMSNixish", "EMSNixishItalic", "EMSReadability",
       "EMSReadabilityItalic", "EMSTech"]


@dataclass
class Font:
    name: str
    glyphs: dict[str, tuple[list[np.ndarray], float]]
    cursive: bool


def _hershey(name: str) -> Font:
    from HersheyFonts import HersheyFonts

    f = HersheyFonts()
    f.load_default_font(name)
    x = list(f.glyphs_for_text("x"))[0]
    xs = [p for s in x.strokes for p in s]
    xh = max(p[1] for p in xs) - min(p[1] for p in xs)
    base = x.base_line
    out: dict[str, tuple[list[np.ndarray], float]] = {}
    for code in range(32, 127):
        c = chr(code)
        gs = list(f.glyphs_for_text(c))
        if not gs:
            continue
        g = gs[0]
        strokes = [
            np.array([((px - g.left_offset) / xh, (py - base) / xh) for px, py in s], dtype=np.float32)
            for s in g.strokes
            if len(s) > 0
        ]
        out[c] = (strokes, g.char_width / xh)
    return Font(name, out, cursive=name.startswith("script") or name == "cursive")


_CMD = re.compile(r"[MLCZmlcz]|-?\d*\.?\d+(?:e-?\d+)?")


def _svg_path(d: str) -> list[np.ndarray]:
    toks = _CMD.findall(d)
    strokes: list[list[tuple[float, float]]] = []
    cur: list[tuple[float, float]] = []
    i, cmd = 0, "M"
    pos = (0.0, 0.0)

    def num() -> float:
        nonlocal i
        v = float(toks[i])
        i += 1
        return v

    while i < len(toks):
        t = toks[i]
        if t.isalpha():
            cmd = t
            i += 1
            if cmd in "Zz":
                if cur:
                    cur.append(cur[0])
                continue
            continue
        rel = cmd.islower()
        c = cmd.upper()
        if c == "M":
            x, y = num(), num()
            if rel:
                x, y = pos[0] + x, pos[1] + y
            if len(cur) > 1:
                strokes.append(cur)
            cur = [(x, y)]
            pos = (x, y)
            cmd = "l" if rel else "L"
        elif c == "L":
            x, y = num(), num()
            if rel:
                x, y = pos[0] + x, pos[1] + y
            cur.append((x, y))
            pos = (x, y)
        elif c == "C":
            p = [num() for _ in range(6)]
            if rel:
                p = [p[k] + pos[k % 2] for k in range(6)]
            x0, y0 = pos
            for s in np.linspace(0, 1, 9)[1:]:
                a, b, cc, dd = (1 - s) ** 3, 3 * (1 - s) ** 2 * s, 3 * (1 - s) * s * s, s**3
                cur.append((a * x0 + b * p[0] + cc * p[2] + dd * p[4], a * y0 + b * p[1] + cc * p[3] + dd * p[5]))
            pos = (p[4], p[5])
        else:
            i += 1
    if len(cur) > 1:
        strokes.append(cur)
    return [np.array(s, dtype=np.float32) for s in strokes]


def _ems(name: str) -> Font:
    s = (FONTS_DIR / f"{name}.svg").read_text()
    default_adv = float(re.search(r'<font[^>]*horiz-adv-x="([^"]*)"', s).group(1))
    raw: dict[str, tuple[list[np.ndarray], float]] = {}
    for m in re.finditer(r"<glyph\b([^>]*)/?>", s):
        attrs = dict(re.findall(r'([\w-]+)="([^"]*)"', m.group(1)))
        if "unicode" not in attrs:
            continue
        c = html.unescape(attrs["unicode"])
        if len(c) != 1:
            continue
        adv = float(attrs.get("horiz-adv-x", default_adv))
        strokes = _svg_path(attrs.get("d", ""))
        raw[c] = ([np.column_stack([st[:, 0], -st[:, 1]]) for st in strokes], adv)
    xs = np.concatenate(raw["x"][0])
    xh = float(xs[:, 1].max() - xs[:, 1].min())
    out = {c: ([st / xh for st in strokes], adv / xh) for c, (strokes, adv) in raw.items()}
    return Font(name, out, cursive=name in ("EMSAllure", "EMSElfin", "EMSFelix"))


# Accents drawn over a base letter, for fonts without precomposed glyphs.
_ACCENTS = {
    "\u0301": [[(-0.15, -1.25), (0.2, -1.6)]],  # acute
    "\u0300": [[(-0.2, -1.6), (0.15, -1.25)]],  # grave
    "\u0302": [[(-0.25, -1.25), (0.0, -1.6), (0.25, -1.25)]],  # circumflex
    "\u0303": [[(-0.3, -1.3), (-0.15, -1.45), (0.0, -1.35), (0.15, -1.3), (0.3, -1.45)]],  # tilde
    "\u0308": [[(-0.2, -1.4), (-0.18, -1.36)], [(0.18, -1.4), (0.2, -1.36)]],  # diaeresis
    "\u0327": [[(0.0, 0.0), (0.05, 0.2), (0.2, 0.3), (0.05, 0.45), (-0.15, 0.42)]],  # cedilla
}
_COMPOSED = {
    "á": "a\u0301", "à": "a\u0300", "â": "a\u0302", "ã": "a\u0303", "é": "e\u0301", "ê": "e\u0302",
    "í": "ı\u0301", "ó": "o\u0301", "ô": "o\u0302", "õ": "o\u0303", "ú": "u\u0301", "ü": "u\u0308",
    "ç": "c\u0327", "Á": "A\u0301", "À": "A\u0300", "Â": "A\u0302", "Ã": "A\u0303", "É": "E\u0301",
    "Ê": "E\u0302", "Í": "I\u0301", "Ó": "O\u0301", "Ô": "O\u0302", "Õ": "O\u0303", "Ú": "U\u0301",
    "Ç": "C\u0327",
}


def _add_accents(font: Font, only: str = "") -> None:
    for c, seq in _COMPOSED.items():
        if c in font.glyphs or (only and c != only):
            continue
        base = seq[0]
        if base == "ı":  # dotless i: the i without its dot
            strokes, adv = font.glyphs["i"]
            strokes = [s for s in strokes if np.ptp(s[:, 0]) + np.ptp(s[:, 1]) > 0.25] or strokes
        else:
            strokes, adv = font.glyphs[base]
        allp = np.concatenate(strokes)
        cx = float((allp[:, 0].min() + allp[:, 0].max()) / 2)
        top = float(allp[:, 1].min())
        lift = 0.0 if base.islower() or seq[1] == "\u0327" else top + 1.0
        acc = [np.array([(cx + x, y + lift) for x, y in st], dtype=np.float32) for st in _ACCENTS[seq[1]]]
        font.glyphs[c] = (list(strokes) + acc, adv)


_cache: list[Font] | None = None


def fonts() -> list[Font]:
    global _cache
    if _cache is None:
        fs = [_hershey(n) for n in HERSHEY] + [_ems(n) for n in EMS]
        for f in fs:
            _add_accents(f)
        from gfonts import load

        fs += load()
        _cache = fs
    return _cache


if __name__ == "__main__":
    for f in fonts():
        a = np.concatenate(f.glyphs["a"][0])
        print(f"{f.name:22} glyphs={len(f.glyphs):4} cursive={f.cursive!s:5} a.y=[{a[:,1].min():.2f},{a[:,1].max():.2f}]")
