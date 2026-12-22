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

import hands
import letters
from glyphs import _COMPOSED, Font, _add_accents, fonts

TEXT_DIR = Path(__file__).parent / "data" / "text"
TATOEBA = Path(__file__).parent / "data" / "tatoeba"
WORDS = Path(__file__).parent.parent / "src-tauri" / "resources"

CHARSET = (
    " abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    "áàâãéêíóôõúüçÁÀÂÃÉÊÍÓÔÕÚÇ"
    ".,;:!?'\"-()/%&+=*#@$<>[]_"
    "→←↔↑↓⇒⇔✓☐☑☒★♥⚡•°²³×÷±≈≠≤≥≡~∞√∑∏∫∂∇∝∈∅∀∃∴∵αβγδεθλμπρστφψωΔΩ£€§{}"
)
SYMBOLS = CHARSET[CHARSET.index("→") :]
# Signs that only mean something in a formula. Next to words, α is not ∝ and ε is not ∈.
OF_FORMULAS = "≡∏∂∇∝∈∅∀∃"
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
        self.held = held
        self.sentences: dict[str, list[str]] = {}
        for lang in ("pt", "en"):
            lines = (TATOEBA / f"{'held' if held else 'train'}-{lang}.txt").read_text().splitlines()
            # Enough for the whole training without holding two million strings in every worker.
            self.sentences[lang] = self.r.sample(lines, min(len(lines), 250_000))
        self.books: list[str] = []
        if not held:
            for p in sorted(TEXT_DIR.glob("*.txt")):
                self.books.extend(_clean(_gutenberg_body(p.read_text(errors="ignore"))).split())
        self.terms = [t.strip() for l in (Path(__file__).parent / "terms.txt").read_text().splitlines() if l[:1] != "#" for t in l.split(",") if t.strip()]
        # Which letters follow each pair of letters, to make up words that look like words.
        self.after: dict[str, list[str]] = {}
        for lang in ("pt", "en"):
            for w in " ".join(self.sentences[lang][:12_000]).split():
                w = "  " + re.sub(r"[^\w]", "", w).lower() + " "
                for i in range(len(w) - 2):
                    self.after.setdefault(w[i : i + 2], []).append(w[i + 2])
        # Every word of the lists the reader has, but those that measure how a new word is read.
        self.words: list[str] = []
        if not held:
            new = {w.lower().strip("?") for text in hands.HELD_WORDS for w in text.split()}
            for lang in ("pt", "en"):
                self.words += [w for l in (WORDS / f"words-{lang}.txt").read_text().splitlines() if len(w := l.split("\t")[0]) > 2 and w not in new]
        extra = Path(__file__).parent / "notes.txt"
        self.notes = [l.strip() for l in extra.read_text().splitlines() if l.strip()] if extra.exists() else []

    def _formula(self) -> str:
        r = self.r
        n = lambda: r.choice([str(r.randint(0, 9)), str(r.randint(10, 999)), f"{r.randint(0, 99)},{r.randint(0, 99)}"])
        # Letters next to signs that look like them: x and ×, v and √, E and ∈, o and °.
        v = lambda: r.choice(["x", "y", "a", "b", "c", "n", "k", "t", "v", "m", "E", "F", "A", "V", "T", "R", "p", "q", "u", "w", *"αβγδεθλμπρστφψωΔΩ"])
        t = lambda: r.choice([n, v, v, lambda: n() + v(), lambda: r.choice("Δ∂∇") + v(), lambda: v() + r.choice("²³"), lambda: "√" + n()])()
        rel = lambda: r.choice("===≈≠≤≥<>≡∝→⇒⇔~")
        k = r.random()
        if k < 0.35:
            s = f"{t()} {rel()} {t()}"
        elif k < 0.6:
            s = f"{t()} {r.choice('+-×÷±×/')} {t()} {rel()} {t()}"
        elif k < 0.7:
            s = f"{n()} {r.choice('×÷±+-')} {n()}"
        elif k < 0.8:
            s = n() + r.choice(["°", "°C", " °C", " m²", " cm²", " m³", "²", "³", " μm", " Ω", " km²"])
        elif k < 0.87:
            s = f"{v()} ∈ {r.choice(['A', 'R', 'N', 'B', '∅', '{' + n() + ', ' + n() + '}'])}"
        elif k < 0.94:
            s = f"{r.choice('∑∏∫∑∫')} {t()} {r.choice('+-=')} {t()}"
        else:
            s = f"{r.choice('∀∃∴∵∇∂')} {t()} {rel()} {t()}"
        return s.replace(" ", "") if r.random() < 0.35 else s

    def symbols(self) -> str:
        """Text with the signs people put in their notes."""
        r = self.r
        k = r.random()
        if k < 0.35:
            return self._formula()[:32]
        words = self._span(r.choice(self.sentences["pt" if r.random() < 0.6 else "en"]).split(), 1, 5).strip(".").split()
        if k < 0.55:  # a list, or a line marked at its start
            return " ".join([r.choice("→→✓✓☐☐☐☑☑☒★★••••♥⚡∴⇒"), *words])[:44].strip()
        if k < 0.8:  # one thing leads to another
            i = r.randint(1, len(words))
            words.insert(i, r.choice("→→→→←↔↑↓⇒⇒⇔≠≈~+=×"))
            if i == len(words) - 1:
                words.append(self._token())
        else:  # any of them anywhere, so none is rare
            for _ in range(r.randint(1, 3)):
                words.insert(r.randint(0, len(words)), r.choice([c for c in SYMBOLS if c not in OF_FORMULAS]))
        return " ".join(words)[:44].strip()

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

    def _number(self) -> str:
        """A short number, an hour or a date, to stand beside others: the space is all that parts them."""
        r = self.r
        return r.choice([
            lambda: str(r.randint(0, 9)), lambda: str(r.randint(0, 10 ** r.randint(1, 5))), lambda: f"{r.randint(0, 23)}h{r.randint(0, 59):02d}",
            lambda: f"{r.randint(1, 31):02d}/{r.randint(1, 12):02d}", lambda: f"{r.randint(1, 100)}%", lambda: f"{r.randint(1, 999)},{r.randint(0, 99):02d}",
        ])()

    def _figure(self) -> str:
        """Prices, phones, measures, times: a number as people write it, with its dots and brackets."""
        r = self.r
        n, two = r.randint, lambda a=0, b=99: f"{r.randint(a, b):02d}"
        big = lambda: f"{n(1, 999)}.{n(0, 999):03d}" + (f".{n(0, 999):03d}" if r.random() < 0.12 else "")
        phone = lambda: r.choice([f"9{n(1000, 9999)}-{n(1000, 9999)}", f"{n(2000, 5999)}-{n(1000, 9999)}"])
        price = lambda: r.choice([f"{big()},{two()}", f"{n(1, 999)},{two()}", big(), str(n(1, 9999))])
        return r.choice([
            lambda: f"R$ {price()}", lambda: f"R$ {big()},{two()}", lambda: f"R${price()}", lambda: f"US$ {n(1, 99)},{n(0, 999):03d}.{two()}",
            lambda: f"{r.choice('$€£')}{r.choice(['', ' '])}{n(1, 999)}{r.choice(['', '.' + two(), ',' + two()])}",
            big, big, lambda: f"{n(0, 99)}.{n(0, 99)}", lambda: f"{n(0, 12)}.{n(0, 20)}.{n(0, 20)}",
            lambda: f"({n(11, 99)}) {phone()}", lambda: f"({n(11, 99)}) {phone()}", lambda: f"({n(11, 99)}){phone()}", phone, lambda: f"+55 {n(11, 99)} {phone()}",
            lambda: f"{n(10000, 99999)}-{n(100, 999)}", lambda: f"{n(100, 999)}.{n(100, 999)}.{n(100, 999)}-{two()}",
            lambda: f"{n(1, 24)}x", lambda: f"{n(1, 24)}x {n(5, 2000)}", lambda: f"{n(2, 24)}x de R$ {price()}", lambda: f"{n(1, 9)},{n(1, 9)}x",
            lambda: f"{n(0, 23)}:{two(0, 59)}", lambda: f"{n(0, 23)}h", lambda: f"{n(0, 12)}h-{n(13, 23)}h", lambda: f"{n(1, 90)}min", lambda: f"das {n(0, 12)}h às {n(13, 23)}h{two(0, 59)}",
            lambda: f"{n(0, 50)}-{n(51, 200)}", lambda: f"{n(1, 9)}/{n(2, 10)}", lambda: f"{n(2000, 2030)}/{n(2000, 2030)}", lambda: f"{n(1990, 2030)}-{two(1, 12)}-{two(1, 31)}",
            lambda: f"{two(1, 31)}/{two(1, 12)}/{two()}", lambda: f"{two(1, 31)}.{two(1, 12)}.{n(1990, 2030)}",
            lambda: f"{r.choice('+-')}{n(0, 99)}{r.choice(['', ',' + str(n(0, 9))])}%", lambda: f"{n(0, 99)},{n(0, 9)}%", lambda: f"{n(1, 100)}% de {r.choice([big(), str(n(10, 9999))])}",
            lambda: f"{n(1, 999)}{r.choice(['', ' '])}{r.choice('kg g mg km m cm mm ml L GB MB kWh W V s ms'.split())}", lambda: f"{n(0, 99)},{n(0, 9)} {r.choice('kg km m cm ml L GB'.split())}",
            lambda: f"{n(0, 999)} {r.choice('+-')} {n(0, 999)} = {n(0, 1999)}", lambda: f"({n(1, 2030)})", lambda: f"({n(1, 100)}%)", lambda: f"#{n(1, 9999)}", lambda: f"p. {n(1, 900)}", lambda: f"[{n(1, 99)}]",
        ])()

    def _punctuated(self, s: str) -> str:
        """A phrase as notes have it: numbered, with something in brackets, or a name, a colon and its value."""
        r, words = self.r, s.split()
        k = r.random()
        if k < 0.3:
            return r.choice([f"{r.randint(1, 30)}. ", f"{r.randint(1, 30)}) ", f"{r.choice('abcdefgh')}) ", "- ", "- ", "* ", f"({r.randint(1, 20)}) "]) + s
        if k < 0.5:
            return f"{' '.join(words[:3]).strip('.,:;')}: {self._figure() if r.random() < 0.7 else self._term()}"
        a = r.randrange(len(words))
        b = r.randint(a, min(len(words) - 1, a + 2))
        words[a], words[b] = "(" + words[a], words[b].rstrip(".,;:") + ")" + r.choice(["", "", "", ".", ",", ":"])
        return " ".join(words)

    def _made_up(self) -> str:
        """A word that does not exist but could: the names and terms no list has."""
        while True:
            w = "  "
            while len(w) < 14:
                c = self.r.choice(self.after[w[-2:]])
                if c == " ":
                    break
                w += c
            if len(w) > 4:
                return w.strip()

    def _rare(self) -> str:
        """Words picked as if all were as common, so the ink says which it is and not the language."""
        r = self.r
        some = [r.choice(self.words) if r.random() < 0.8 else self._made_up() for _ in range(r.randint(1, 4))]
        k = r.random()
        if k < 0.3:
            some[0] = some[0].capitalize()
        elif k < 0.4:
            some = [w.capitalize() for w in some]
        elif k < 0.5:
            some = [w.upper() for w in some]
        return " ".join(some)

    def _acronym(self) -> str:
        """An acronym and the short word after it: only the space parts them ("QXB e", "API da")."""
        r = self.r
        a = "".join(r.choice("ABCDEFGHIJKLMNOPQRSTUVWXYZ") for _ in range(r.randint(2, 5)))
        short = r.choice("e é a o as os da do de em no na ou um com por sem and or of to in is it at by on for the".split())
        rest = self._span(r.choice(self.sentences["pt" if r.random() < 0.6 else "en"]).split(), 1, 3)
        return " ".join(w for w in (self._made_up() if r.random() < 0.3 else "", a, short, r.choice([rest, rest, self._acronym()[:12] if r.random() < 0.3 else rest])) if w)

    def _term(self) -> str:
        """A name, an acronym, a product: what the reader cannot guess from the language."""
        r = self.r
        k = r.random()
        if k < 0.4:
            return r.choice(self.terms)
        if k < 0.7:
            w = self._made_up()
            return w.capitalize() if r.random() < 0.6 else w
        if k < 0.82:
            return "".join(r.choice("ABCDEFGHIJKLMNOPQRSTUVWXYZ") for _ in range(r.randint(2, 5))) + (str(r.randint(1, 99)) if r.random() < 0.15 else "")
        a, b = self._made_up(), self._made_up()
        return r.choice([
            lambda: a.capitalize() + b.capitalize(), lambda: f"{a}.com", lambda: f"@{a}", lambda: f"#{a}", lambda: f"{a}_{b}"[:16],
            lambda: f"v{r.randint(0, 9)}.{r.randint(0, 20)}", lambda: f"{a}-{b}"[:18], lambda: f"{r.choice(self.terms)} {r.randint(1, 20)}",
            lambda: f"({a})", lambda: f'"{a}"', lambda: f"{a}/{b}"[:18], lambda: f"{a[:6]}...", lambda: f"R$ {r.randint(1, 9999)}",
        ])()

    def sample(self) -> str:
        if not self.held and self.r.random() < 0.22:
            return (self._rare() if self.r.random() < 0.8 else self._acronym())[:48].strip()
        r = self.r.random()
        if r < 0.58:
            s = self._span(self.r.choice(self.sentences["pt" if r < 0.36 else "en"]).split(), 1, 7)
        elif r < 0.66 and self.books:
            s = self._span(self.books, 1, 7)
        elif r < 0.86:
            words = self._span(self.r.choice(self.sentences["pt" if r < 0.8 else "en"]).split(), 1, 4).split()
            for _ in range(self.r.randint(1, 2)):
                words.insert(self.r.randint(0, len(words)), self._term() if self.held or self.r.random() < 0.7 else self._figure())
            s = " ".join(words)
        elif self.held or self.r.random() < 0.5:
            s = " ".join(self._token() for _ in range(self.r.randint(1, 4)))
        else:
            s = " ".join((self._figure if self.r.random() < 0.7 else self._number)() for _ in range(self.r.randint(1, 4)))
        # The held-out text stays as it was, so one training compares with another.
        if not self.held and self.r.random() < 0.1:
            s = self._punctuated(s)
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


def hands_signs(split: str) -> dict:
    return hands.signs(split)


SAME_SHAPE = frozenset("CMNOSUVWXZ")  # capitals many people write as the small letter, only bigger


class PeopleGlyphs(dict):
    """Letters people wrote: each time one is asked for, another of its writer's, or of the hands
    most like it, or of anyone's. Figures are all of one person. A mark on a letter its writer never
    wrote is drawn on the letter by _add_accents."""

    def __init__(self, own: dict, near: list[dict], figures: dict, other: dict, pool: dict, rng: np.random.Generator, split: str = "train") -> None:
        super().__init__()
        self.written: list[hands.Piece] = []  # words that can be cut, of its writer and of the hands like it
        self.signs = hands_signs("train" if split == "train" else "test")
        self.own, self.near, self.figures, self.other, self.pool, self.rng = own, near, figures, other, pool, rng
        self.training = split == "train"
        # Many people write U, C or W as a bigger u, c or w: only the size tells them apart.
        self.enlarges = self.training and rng.random() < 0.35

    def __contains__(self, c: object) -> bool:
        return any(c in d for d in (self.own, self.other, self.signs, self.pool)) or (c in _COMPOSED and _base(str(c)) in self.pool)

    def cut(self, text: str) -> list:
        """`text` in letters and, where someone wrote two or more of them in a row, those as they
        wrote them: its writer or a hand like it, or now and then anyone."""
        if not self.written:
            return list(text)
        out, i = [], 0
        while i < len(text):
            found = []
            if self.rng.random() < 0.85:
                for n in range(min(5, len(text) - i), 1, -1):
                    run = text[i : i + n]
                    if not (run.isascii() and run.isalpha()):
                        continue
                    found = [(w, a) for w in self.written for a in range(len(w[0]) - n + 1) if w[0].startswith(run, a) and w[2][a] and w[2][a + n]]
                    if not found and self.rng.random() < 0.3:
                        found = hands.cuts().get(run, [])
                    if found and self.rng.random() < 0.75:
                        break
                    found = []
            if found:
                word, a = found[self.rng.integers(len(found))]
                out.append(hands.piece(word, a, a + n))
                i += n
            else:
                out.append(text[i])
                i += 1
        return out

    def _one_of(self, some: list) -> tuple[list[np.ndarray], float]:
        return some[self.rng.integers(len(some))]

    def _enlarged(self, c: str) -> tuple[list[np.ndarray], float]:
        strokes, advance = self._any(c.lower())
        # To the height of a capital, whatever the size this one was written at.
        k = self.rng.uniform(1.35, 1.65) / max(0.6, -min(float(s[:, 1].min()) for s in strokes))
        wide = k * self.rng.uniform(0.75, 1.05)
        return [(s * [wide, k]).astype(np.float32) for s in strokes], (advance - 0.25) * wide + 0.25

    def _any(self, c: str) -> tuple[list[np.ndarray], float]:
        if self.training:
            if self.enlarges and c in SAME_SHAPE and self.rng.random() < 0.8:
                return self._enlarged(c)
            # Letters from thousands of other people, who drew them one by one.
            if c in self.pool and c.isalpha() and self.rng.random() < (0.3 if c.isupper() else 0.12):
                return self._one_of(self.pool[c])
        own, near = self.own.get(c), [g for h in self.near for g in h.get(c, ())]
        # A whole hand has only two of each letter, so some come from the hands like it.
        if own and not (near and len(own) < 3 and self.rng.random() < 0.3):
            return self._one_of(own)
        if c.isdigit():
            return self._one_of(self.figures[c])
        if c in self.other and (not near or (c.isupper() and self.rng.random() < 0.5)):
            return self._one_of(self.other[c])
        return self._one_of(near or self.pool[c])

    def get(self, c, default=None):
        if c in self.signs and not (c in self.other and self.rng.random() < 0.5):
            return self._one_of(self.signs[c])
        if c in self.pool or c in self.own or (c in self.other and self.rng.random() < 0.7):
            return self._any(c)
        if c not in _COMPOSED or _base(c) not in self.pool:
            return default
        base = _base(c)
        one = Font("letter", {base: self._any(base)}, False)
        _add_accents(one, only=c)
        return one.glyphs[c]


def _base(c: str) -> str:
    return unicodedata.normalize("NFD", c)[0] if c else c


def by_people(text: str | None, rng: np.random.Generator, exclude: tuple[str, ...] = (), split: str = "train"):
    """`text` written with letters people wrote: one hand's, and those of the hands most like it.
    With no text, new words made of the pieces of theirs: (text, strokes)."""
    data = hands.load(split)
    which, style = hands.styles(split)
    whole, whole_style = letters.load()["whole"][split], hands.whole_styles(split)
    figures = letters.load()["figures"][split]
    if rng.random() < 0.3:
        k = int(rng.integers(len(whole)))
        own, mine, other = whole[k], whole_style[k], whole[k]
    else:
        k = int(rng.integers(len(which)))
        own, mine = data["hands"][which[k]]["letters"], style[k]
        close = np.argsort(((whole_style - mine) ** 2).sum(1))[: max(3, len(whole) // 3)]
        other = whole[close[rng.integers(len(close))]]
    like = np.argpartition(((style - mine) ** 2).sum(1), 30)[:30]
    near = [data["hands"][which[i]]["letters"] for i in like]
    digits = other if rng.random() < 0.4 else figures[rng.integers(len(figures))]
    glyphs = PeopleGlyphs(own, near, digits, other, data["pool"], rng, split)
    if split == "train" and (text is None or rng.random() < 0.7):
        glyphs.written = [w for i in like for w in hands.pieces().get(int(which[i]), ())]
    if text is None:
        text = _spliced([w[0] for w in glyphs.written], rng)
        return text, render(text, rng, font=Font("people", glyphs, cursive=bool(rng.random() < 0.5)), exclude=exclude, people=True)
    return render(text, rng, font=Font("people", glyphs, cursive=bool(rng.random() < 0.5)), exclude=exclude, people=True)


def _spliced(texts: list[str], rng: np.random.Generator) -> str:
    """The start of one word and the end of another, one to three times: "evalver", "Mobank"."""
    words = [w for t in texts for w in t.split() if w.isascii() and w.isalpha() and len(w) > 2] or ["word"]
    out = []
    for _ in range(int(rng.integers(1, 4))):
        a, b = (words[rng.integers(len(words))] for _ in range(2))
        out.append(a[: rng.integers(1, len(a))] + (b.upper() if a.isupper() and len(a) > 1 else b.lower())[rng.integers(1, len(b)) :])
    return " ".join(out)


def skip(strokes: list[np.ndarray], rng: np.random.Generator) -> list[np.ndarray]:
    """The pen loses the page now and then, and one stroke becomes two."""
    out = []
    for s in strokes:
        if len(s) > 8 and rng.random() < 0.08:
            k = int(rng.integers(3, len(s) - 3))
            out += [s[:k], s[k + int(rng.integers(0, 2)) :]]
        else:
            out.append(s)
    return out


def people_line(rng: np.random.Generator) -> tuple[str, list[np.ndarray]]:
    """Up to four words exactly as one person wrote them, side by side: (text, strokes)."""
    data = hands.load()
    while True:
        words = data["hands"][rng.integers(len(data["hands"]))]["words"]
        if words:
            break
    texts, out, x = [], [], 0.0
    for i in rng.permutation(len(words))[: rng.integers(1, 5)]:
        text, strokes = words[i]
        if len(" ".join([*texts, text])) > 40:
            break
        texts.append(text)
        out += [s + np.array([x, 0], dtype=np.float32) for s in strokes]
        x = max(float(s[:, 0].max()) for s in out) + rng.uniform(0.1, 0.32)
    k, slant = rng.uniform(0.12, 0.31) / hands.XH, rng.normal(0.0, 0.1)
    turn, base = np.deg2rad(rng.normal(0, 1.5)), rng.normal(0.0, 0.06)
    wide = k * rng.normal(1.0, 0.08)
    c, s = np.cos(turn), np.sin(turn)
    done = []
    for st in out:
        px, py = st[:, 0] * wide - slant * st[:, 1] * k, st[:, 1] * k
        done.append(np.column_stack([c * px - s * py, s * px + c * py + base]).astype(np.float32))
    return " ".join(texts), done


def render(text: str, rng: np.random.Generator, font: Font | None = None, exclude: tuple[str, ...] = (), people: bool = False) -> list[np.ndarray]:
    """The strokes of `text` written on one row, in writing order."""
    fs = [f for f in fonts() if f.name not in exclude]
    if font is None:
        # Cursive fonts are what people mostly write; weight them up.
        w = np.array([3.0 if f.cursive else 1.0 for f in fs])
        font = fs[rng.choice(len(fs), p=w / w.sum())]
    xh = rng.uniform(0.12, 0.31)  # x-height in rows
    slant = rng.normal(0.12, 0.15)  # shear: x += -slant * y
    spacing = rng.uniform(0.75, 1.08)
    space = rng.uniform(0.5, 1.1)
    join = font.cursive and rng.random() < 0.85
    wob = rng.uniform(0.0, 0.06)
    late_dots = rng.random() < 0.6
    mix = rng.random() < 0.3
    if people:
        # A person's letters already wobble, lean and vary: only a little is added.
        wob, slant, mix, spacing = wob * 0.3, rng.normal(0.0, 0.12), False, rng.uniform(0.88, 1.15)
        space = rng.uniform(0.9, 1.8)

    x = 0.0
    words: list[list[np.ndarray]] = [[]]
    signs: set[int] = set()  # strokes of symbols, never joined to the letters beside them
    for c in font.glyphs.cut(text) if isinstance(font.glyphs, PeopleGlyphs) else text:
        if c == " ":
            adv = font.glyphs.get(" ", ([], 0.8))[1]
            x += adv * space * spacing
            if words[-1]:
                words.append([])
            continue
        sign = isinstance(c, str) and c in SYMBOLS
        g = font.glyphs.get(c) if isinstance(c, str) else c
        drawn = hands.signs().get(c) if sign and not people else None
        if drawn and (g is None or rng.random() < 0.8):
            g = drawn[rng.integers(len(drawn))]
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
        if sign:
            signs.update(id(q) for q in placed)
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
            if id(st) in signs:
                main.append(st)
                continue
            small = ext < 0.45 and len(main) > 0
            if late_dots and small:
                later.append(st)
                continue
            if join and main and id(main[-1]) not in signs and np.linalg.norm(main[-1][-1] - st[0]) < 0.4:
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
