"""Train the recognizer on synthetic lines generated on the fly.

  .venv/bin/python train.py --steps 60000 --out runs/v1

Lines are written with fonts and with letters and pieces of words people wrote; a few are
people's own words (hands.py). Validation has four sets: sentences left out of the training text in the training
fonts and in the styles the model never sees (HELD_OUT), and words people wrote that no training
line has (hands.HELD_WORDS), and new sentences in the letters of people the training never sees,
the one that counts most. The weights measured and kept are a running average of the last steps'.
"""

from __future__ import annotations

import argparse
import json
import math
import pickle
import time
from pathlib import Path

import numpy as np
import torch
from torch.utils.data import DataLoader, IterableDataset

from features import features
from glyphs import fonts
from model import HTR, export
from hands import DATA, HELD_WORDS
from synth import CHARSET, OF_FORMULAS, SYMBOLS, Corpus, by_people, encode, people_line, render, skip

# Handwriting styles the model never trains on, to measure how it reads a new hand.
HELD_OUT = (
    "EMSFelix", "annieuseyourtelescope", "bpmfiansui", "condiment", "drsugiyama", "gamjaflower", "handlee", "kavivanar",
    "longcang", "meaculpa", "neucha", "patrickhand", "sacramento", "slacksideone", "tangerine",
)


def uneven(strokes: list[np.ndarray], rng: np.random.Generator) -> list[np.ndarray]:
    """Letters a little wider, taller or higher here than there: no two of a hand are the same."""
    def wave(steepest: float):
        long, start = rng.uniform(0.35, 1.6, 2), rng.uniform(0, 6.3, 2)  # in rows; a letter takes about 0.2
        high = rng.uniform(0, steepest, 2) / 2
        return lambda x: sum(h * np.sin(6.283 * x / l + s) for h, l, s in zip(high, long, start)), long, high
    (wide, long, high), (tall, *_), (up, *_) = wave(1.0), wave(0.16), wave(0.03)
    # The slope of the shift is how much wider: at most a fifth.
    shift = 0.2 * float(long.min()) / 6.283 / max(float(high.sum()), 0.5)
    return [np.column_stack([s[:, 0] + shift * wide(s[:, 0]), s[:, 1] * (1 + tall(s[:, 0])) + up(s[:, 0])]).astype(np.float32) for s in strokes]


def hide(f: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """A few short stretches of the pen's path blanked, so a letter is known by all its parts."""
    f = f.copy()
    for _ in range(int(rng.integers(1, 2 + len(f) // 150))):
        n = int(rng.integers(3, 11))
        a = int(rng.integers(0, max(1, len(f) - n)))
        # Never where a stroke starts: a dot is all in one, and the lift of the pen parts letters.
        if not f[a : a + n, 3].any() and a > 0:
            f[a : a + n] = 0
    return f


class Lines(IterableDataset):
    def __init__(self, batch: int, seed: int) -> None:
        self.batch = batch
        self.seed = seed

    def __iter__(self):
        info = torch.utils.data.get_worker_info()
        wid = info.id if info else 0
        rng = np.random.default_rng(self.seed * 1000 + wid)
        corpus = Corpus(self.seed * 1000 + wid)
        while True:
            pool: list[tuple[np.ndarray, list[int]]] = []
            while len(pool) < self.batch * 8:
                kind = rng.random()
                if kind < 0.04:
                    text, strokes = people_line(rng)
                elif kind < 0.15:
                    text, strokes = by_people(None, rng, HELD_OUT)
                elif kind < 0.32:
                    text = corpus.symbols()
                    strokes = by_people(text, rng, HELD_OUT) if kind < 0.27 else render(text, rng, exclude=HELD_OUT)
                else:
                    text = corpus.sample()
                    strokes = by_people(text, rng, HELD_OUT) if kind < 0.76 else render(text, rng, exclude=HELD_OUT)
                if rng.random() < 0.15:
                    strokes = skip(strokes, rng)
                if rng.random() < 0.5:
                    strokes = uneven(strokes, rng)
                f = features(strokes)
                if rng.random() < 0.4:
                    f = hide(f, rng)
                y = encode(text)
                if len(y) == 0 or len(f) < 4 or int(HTR.out_len(torch.tensor(len(f)))) < 2 * len(y) + 1:
                    continue
                pool.append((f, y))
            pool.sort(key=lambda p: len(p[0]))
            # Batches by a budget of points, not of lines, so long lines come in smaller batches.
            batches, cur = [], []
            for p in pool:
                if cur and (len(cur) + 1) * len(p[0]) > self.batch * 330:
                    batches.append(cur)
                    cur = []
                cur.append(p)
            if cur:
                batches.append(cur)
            rng.shuffle(batches)
            for b in batches:
                yield collate([p[0] for p in b], [p[1] for p in b])


def collate(xs: list[np.ndarray], ys: list[list[int]]):
    n = torch.tensor([len(x) for x in xs])
    x = torch.zeros(len(xs), int(n.max()), 4)
    for i, f in enumerate(xs):
        x[i, : len(f)] = torch.from_numpy(f)
    yl = torch.tensor([len(y) for y in ys])
    y = torch.tensor([c for t in ys for c in t])
    return x, n, y, yl


def val_set(seed: int, n: int, held_out: bool) -> list[tuple[np.ndarray, str]]:
    rng = np.random.default_rng(seed)
    corpus = Corpus(seed, held=True)
    fs = fonts()
    out = []
    while len(out) < n:
        text = corpus.sample()
        if held_out:
            pool = [f for f in fs if f.name in HELD_OUT]
            st = render(text, rng, font=pool[len(out) % len(pool)])
        else:
            st = render(text, rng, exclude=HELD_OUT)
        out.append((features(st), text))
    return out


def people_set(n: int) -> list[tuple[np.ndarray, str]]:
    words = pickle.loads((DATA / "didi" / "words.pkl").read_bytes())
    held = [(features(s), label) for split, _, label, s in words if split == "valid" and label in HELD_WORDS]
    return held[: n]


def hand_set(n: int) -> list[tuple[np.ndarray, str]]:
    """New sentences and terms, written with the letters of people the training never sees."""
    rng, corpus, out = np.random.default_rng(9004), Corpus(9004, held=True), []
    while len(out) < n:
        text = corpus.sample()
        out.append((features(by_people(text, rng, HELD_OUT, split="valid")), text))
    return out


def symbol_set(per: int) -> list[tuple[np.ndarray, str]]:
    """Each symbol between two words, drawn by people whose drawings no training sees."""
    rng, corpus = np.random.default_rng(9003), Corpus(9003, held=True)
    out = []
    for c in SYMBOLS:
        for _ in range(per):
            a, b = (corpus._span(corpus.r.choice(corpus.sentences["pt"]).split(), 1, 1) for _ in range(2))
            text = f"{a} {c} {b}"
            while c in OF_FORMULAS and c not in (text := corpus._formula()[:32]):
                pass
            out.append((features(by_people(text, rng, HELD_OUT, split="test")), text))
    return out


def symbols_read(texts: list[str], read: list[str], plain: list[str]) -> tuple[float, int, dict[str, float]]:
    """How many of the symbols are read, how many are seen in text that has none, and the worst ones."""
    hits: dict[str, list[bool]] = {}
    for text, got in zip(texts, read):
        for c in set(text) & set(SYMBOLS):
            hits.setdefault(c, []).append(c in got)
    each = {c: sum(h) / len(h) for c, h in hits.items()}
    return sum(each.values()) / len(each), sum(x in SYMBOLS for t in plain for x in t), dict(sorted(each.items(), key=lambda x: x[1])[:10])


def greedy(lp: torch.Tensor) -> str:
    ids = lp.argmax(-1).tolist()
    out, prev = [], 0
    for i in ids:
        if i != prev and i != 0:
            out.append(CHARSET[i - 1])
        prev = i
    return "".join(out)


def edit(a: str, b: str) -> int:
    d = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        prev, d[0] = d[0], i
        for j, cb in enumerate(b, 1):
            prev, d[j] = d[j], min(d[j] + 1, d[j - 1] + 1, prev + (ca != cb))
    return d[-1]


@torch.no_grad()
def read_all(model: HTR, fs: list[np.ndarray], device) -> list[str]:
    """The reading of each line, letter by letter, lines of near equal length together."""
    model.eval()
    out = [""] * len(fs)
    order = sorted(range(len(fs)), key=lambda i: len(fs[i]))
    for k in range(0, len(order), 24):
        ids = order[k : k + 24]
        x, n, _, _ = collate([fs[i] for i in ids], [[1]] * len(ids))
        lp = model(x.to(device)).cpu()
        for i, row, m in zip(ids, lp, HTR.out_len(n)):
            out[i] = greedy(row[:m])
    model.train()
    return out


def cer(texts: list[str], read: list[str]) -> float:
    return round(sum(map(edit, read, texts)) / max(1, sum(map(len, texts))), 4)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--steps", type=int, default=60000)
    ap.add_argument("--batch", type=int, default=48)
    ap.add_argument("--lr", type=float, default=1.5e-3)
    ap.add_argument("--workers", type=int, default=5)
    ap.add_argument("--out", default="runs/v1")
    ap.add_argument("--resume", default="")
    ap.add_argument("--init", default="", help="start from these weights, with a fresh schedule")
    ap.add_argument("--eval-every", type=int, default=2000)
    ap.add_argument("--seed", type=int, default=1, help="which lines are written; give each training its own")
    args = ap.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    device = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
    model = HTR().to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0.01)
    start = 0
    kept = HTR().to(device)  # the running average of the weights
    if args.resume:
        ck = torch.load(args.resume, map_location="cpu")
        model.load_state_dict(ck["model"])
        opt.load_state_dict(ck["opt"])
        start = ck["step"]
    if args.init:
        model.load_state_dict(torch.load(args.init, map_location="cpu")["kept"])
    kept.load_state_dict(ck["kept"] if args.resume else model.state_dict())

    def lr_at(s: int) -> float:
        warm = 1000
        if s < warm:
            return args.lr * (s + 1) / warm
        p = (s - warm) / max(1, args.steps - warm)
        return args.lr * (0.03 + 0.97 * 0.5 * (1 + math.cos(math.pi * min(1.0, p))))

    ctc = torch.nn.CTCLoss(blank=0, zero_infinity=True)
    loader = DataLoader(Lines(args.batch, seed=args.seed * 1_000_000 + start), batch_size=None, num_workers=args.workers,
                        persistent_workers=True, prefetch_factor=4)
    sets = {
        "cer_seen": val_set(9001, 200, held_out=False), "cer_new_font": val_set(9002, 300, held_out=True),
        "cer_people": people_set(600), "cer_hand": hand_set(500), "symbols": symbol_set(6),
    }
    log = open(out / "log.jsonl", "a")
    best = 1e9
    t0 = time.time()
    run_loss = 0.0
    step = start
    for x, n, y, yl in loader:
        if step >= args.steps:
            break
        for g in opt.param_groups:
            g["lr"] = lr_at(step)
        lp = model(x.to(device), n)
        loss = ctc(lp.transpose(0, 1).cpu(), y, HTR.out_len(n), yl)
        run_loss += loss.item()
        # A little doubt kept: the word search needs the second likeliest letter too.
        loss = loss - 0.02 * -(lp.exp() * lp).sum(-1).mean().cpu()
        opt.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step()
        with torch.no_grad():
            torch._foreach_lerp_(list(kept.parameters()), list(model.parameters()), 1 - min(0.9995, (1 + step) / (20 + step)))
        step += 1
        if step % 200 == 0:
            rec = {"step": step, "loss": run_loss / 200, "lr": lr_at(step), "sec": round(time.time() - t0)}
            print(json.dumps(rec), flush=True)
            log.write(json.dumps(rec) + "\n")
            log.flush()
            run_loss = 0.0
            if device.type == "mps":
                torch.mps.empty_cache()
        if step % args.eval_every == 0 or step == args.steps:
            texts = {k: [t for _, t in v] for k, v in sets.items()}
            read = {k: read_all(kept, [f for f, _ in v], device) for k, v in sets.items()}
            rec = {"step": step, **{k: cer(texts[k], read[k]) for k in sets if k != "symbols"}}
            none = [r for t, r in zip(texts["cer_hand"] + texts["cer_people"], read["cer_hand"] + read["cer_people"]) if not set(t) & set(SYMBOLS)]
            signs, false, worst = symbols_read(texts["symbols"], read["symbols"], none)
            shown = [p for k in ("cer_hand", "cer_people") for p in list(zip(texts[k], read[k]))[:4]]
            rec |= {"symbols": round(signs, 3), "false_symbols": false, "worst": worst, "examples": shown}
            print(json.dumps(rec, ensure_ascii=False), flush=True)
            log.write(json.dumps(rec, ensure_ascii=False) + "\n")
            log.flush()
            ck = {"model": model.state_dict(), "kept": kept.state_dict(), "opt": opt.state_dict(), "step": step}
            torch.save(ck, out / "last.pt")
            score = 2 * rec["cer_hand"] + 0.5 * rec["cer_people"] + rec["cer_new_font"] + 0.2 * (1 - signs)
            if score < best:
                best = score
                torch.save(ck, out / "best.pt")
                m = HTR()
                m.load_state_dict({k: v.cpu() for k, v in kept.state_dict().items()})
                export(m, str(out / "htr.onnx"))


if __name__ == "__main__":
    main()
