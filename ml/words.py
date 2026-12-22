"""The words the reader prefers, from Tatoeba's sentences (CC BY 2.0 FR, https://tatoeba.org), two
files per language: `words-*.txt` has `word<TAB>times seen`, most common first; `pairs-*.txt` has
which words follow which, line N for the Nth word: `next times next times ...`, words by number.
`words-names.txt` has the names and terms of `terms.txt` that neither language has.

  .venv/bin/python words.py          # data/tatoeba/{por,eng}.tsv.bz2 -> ../src-tauri/resources/
  .venv/bin/python words.py names    # only words-names.txt, after a change in terms.txt

One sentence in 50 is kept out of the counts and goes to `data/tatoeba/held-*.txt`, the modern
text `decode_eval.py` measures on; the others go to `data/tatoeba/train-*.txt`.
"""

from __future__ import annotations

import bz2
import re
import sys
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from synth import _clean

HERE = Path(__file__).parent
DATA = HERE / "data" / "tatoeba"
OUT = HERE.parent / "src-tauri" / "resources"
KEEP = 60_000
PAIR_SEEN = {"pt": 3, "en": 5}
WORD = re.compile(r"[^\W\d_]+(?:['-][^\W\d_]+)*")
LETTERS = set("abcdefghijklmnopqrstuvwxyzáàâãéêíóôõúüç'-")


def build(args: tuple[str, str]) -> str:
    code, lang = args
    n: Counter[str] = Counter()
    seen: set[str] = set()
    with bz2.open(DATA / f"{code}.tsv.bz2", "rt") as src, open(DATA / f"train-{lang}.txt", "w") as train, open(DATA / f"held-{lang}.txt", "w") as held:
        for line in src:
            text = _clean(line.rstrip("\n").split("\t")[2]).strip()
            if not text or text in seen:
                continue
            seen.add(text)
            if len(seen) % 50 == 0:
                held.write(text + "\n")
                continue
            train.write(text + "\n")
            n.update(WORD.findall(text.lower()))
    # Seen once is as often a typo or a foreign name as a word.
    kept = [(w, c) for w, c in n.most_common(KEEP) if c > 1 and set(w) <= LETTERS]
    (OUT / f"words-{lang}.txt").write_text("".join(f"{w}\t{c}\n" for w, c in kept))
    number = {w: i for i, (w, _) in enumerate(kept)}
    pairs: Counter[tuple[int, int]] = Counter()
    with open(DATA / f"train-{lang}.txt") as train:
        for line in train:
            # A comma or a full stop ends what a word says about the next.
            for part in re.split(r"[^\w\s'-]+", line.lower()):
                ids = [number.get(w) for w in WORD.findall(part)]
                pairs.update((a, b) for a, b in zip(ids, ids[1:]) if a is not None and b is not None)
    after: list[list[str]] = [[] for _ in kept]
    for (a, b), c in sorted(pairs.items()):
        if c >= PAIR_SEEN[lang]:
            after[a].append(f"{b} {c}")
    while after and not after[-1]:
        after.pop()
    (OUT / f"pairs-{lang}.txt").write_text("".join(" ".join(a) + "\n" for a in after))
    return f"{lang}: {len(seen)} sentences, {len(n)} words, {len(kept)} kept, rarest seen {kept[-1][1]}x"


def names() -> str:
    known = {l.split("\t")[0] for lang in ("pt", "en") for l in (OUT / f"words-{lang}.txt").read_text().splitlines()}
    lines = [l for l in (HERE / "terms.txt").read_text().splitlines() if l[:1] != "#"]
    # As they are written, TypeScript and mRNA; the first way when there are two.
    new = {w.lower(): w for l in reversed(lines) for w in reversed(WORD.findall(l)) if len(w) > 1 and set(w.lower()) <= LETTERS and w.lower() not in known}
    (OUT / "words-names.txt").write_text("".join(f"{new[w]}\n" for w in sorted(new)))
    return f"names: {len(new)}"


if __name__ == "__main__":
    if sys.argv[1:] != ["names"]:
        with ProcessPoolExecutor(2) as ex:
            for line in ex.map(build, [("por", "pt"), ("eng", "en")]):
                print(line)
    print(names())
