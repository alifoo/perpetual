"""Train the recognizer on synthetic lines generated on the fly.

  .venv/bin/python train.py --steps 60000 --out runs/v1

Lines are written with fonts, with letters people wrote, and some are people's own words
(hands.py). Validation has three sets: sentences left out of the training text in the training
fonts and in the styles the model never sees (HELD_OUT), and words people wrote that no training
line has (hands.HELD_WORDS), the one that counts most.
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
from model import HTR, N_OUT, export
from hands import DATA, HELD_WORDS
from synth import CHARSET, SYMBOLS, Corpus, by_people, encode, people_line, render

# Handwriting styles the model never trains on, to measure how it reads a new hand.
HELD_OUT = (
    "EMSFelix", "annieuseyourtelescope", "bpmfiansui", "condiment", "drsugiyama", "gamjaflower", "handlee", "kavivanar",
    "longcang", "meaculpa", "neucha", "patrickhand", "sacramento", "slacksideone", "tangerine",
)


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
                if kind < 0.18:
                    text, strokes = people_line(rng)
                elif kind < 0.36:
                    text = corpus.symbols()
                    strokes = by_people(text, rng, HELD_OUT) if kind < 0.29 else render(text, rng, exclude=HELD_OUT)
                else:
                    text = corpus.sample()
                    strokes = by_people(text, rng, HELD_OUT) if kind < 0.71 else render(text, rng, exclude=HELD_OUT)
                f = features(strokes)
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


def symbol_set(per: int) -> list[tuple[np.ndarray, str]]:
    """Each symbol between two words, drawn by people whose drawings no training sees."""
    rng, corpus = np.random.default_rng(9003), Corpus(9003, held=True)
    out = []
    for c in SYMBOLS:
        for _ in range(per):
            a, b = (corpus._span(corpus.r.choice(corpus.sentences["pt"]).split(), 1, 1) for _ in range(2))
            text = f"{a} {c} {b}"
            out.append((features(by_people(text, rng, HELD_OUT, split="test")), text))
    return out


@torch.no_grad()
def symbols_read(model: HTR, data, plain, device) -> tuple[float, int, dict[str, float]]:
    """How many of the symbols are read, how many are seen in plain text, and the worst ones."""
    model.eval()
    read = lambda f: greedy(model(torch.from_numpy(f)[None].to(device))[0].cpu())
    hits: dict[str, list[bool]] = {}
    for f, text in data:
        c = next(x for x in text if x in SYMBOLS)
        hits.setdefault(c, []).append(c in read(f))
    false = sum(sum(x in SYMBOLS for x in read(f)) for f, _ in plain)
    model.train()
    each = {c: sum(h) / len(h) for c, h in hits.items()}
    return sum(each.values()) / len(each), false, dict(sorted(each.items(), key=lambda x: x[1])[:10])


def grow(ck: dict, model: HTR) -> dict:
    """A checkpoint with fewer characters, given room for the new ones at the end."""
    weights, own = ck["model"], model.state_dict()
    old = weights["head.bias"].shape[0]
    if old == N_OUT:
        return ck
    order = list(dict(model.named_parameters()))
    for name in ("head.weight", "head.bias"):
        full = own[name].cpu().clone()
        full[:old] = weights[name]
        # Unlikely until learned, so what it already reads is not disturbed.
        full[old:] = full[old:] * 0.1 if name == "head.weight" else -6.0
        weights[name] = full
        state = ck["opt"]["state"][order.index(name)]
        for k in ("exp_avg", "exp_avg_sq"):
            state[k] = torch.cat([state[k], torch.zeros(N_OUT - old, *state[k].shape[1:])])
    return ck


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
def evaluate(model: HTR, data, device) -> tuple[float, list[tuple[str, str]]]:
    model.eval()
    errs = chars = 0
    shown = []
    for f, text in data:
        lp = model(torch.from_numpy(f)[None].to(device))[0].cpu()
        hyp = greedy(lp)
        errs += edit(hyp, text)
        chars += len(text)
        if len(shown) < 6:
            shown.append((text, hyp))
    model.train()
    return errs / max(1, chars), shown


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
    args = ap.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    device = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
    model = HTR().to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0.01)
    start = 0
    if args.resume:
        ck = grow(torch.load(args.resume, map_location="cpu"), model)
        model.load_state_dict(ck["model"])
        opt.load_state_dict(ck["opt"])
        start = ck["step"]
    if args.init:
        model.load_state_dict(torch.load(args.init, map_location="cpu")["model"])

    def lr_at(s: int) -> float:
        warm = 1000
        if s < warm:
            return args.lr * (s + 1) / warm
        p = (s - warm) / max(1, args.steps - warm)
        return args.lr * (0.03 + 0.97 * 0.5 * (1 + math.cos(math.pi * min(1.0, p))))

    ctc = torch.nn.CTCLoss(blank=0, zero_infinity=True)
    loader = DataLoader(Lines(args.batch, seed=1 + start), batch_size=None, num_workers=args.workers,
                        persistent_workers=True, prefetch_factor=4)
    val_seen = val_set(9001, 300, held_out=False)
    val_new = val_set(9002, 300, held_out=True)
    val_people = people_set(800)
    val_symbols = symbol_set(6)
    print(json.dumps({"people_before": round(evaluate(model, val_people, device)[0], 4), "words": len(val_people)}), flush=True)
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
        opt.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step()
        run_loss += loss.item()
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
            cer_seen, ex = evaluate(model, val_seen, device)
            cer_new, ex2 = evaluate(model, val_new, device)
            cer_people, ex3 = evaluate(model, val_people, device)
            signs, false, worst = symbols_read(model, val_symbols, val_new + val_people[:400], device)
            rec = {"step": step, "cer_seen": round(cer_seen, 4), "cer_new_font": round(cer_new, 4),
                   "cer_people": round(cer_people, 4),
                   "symbols": round(signs, 3), "false_symbols": false, "worst": worst, "examples": ex[:2] + ex2[:2] + ex3[:4]}
            print(json.dumps(rec, ensure_ascii=False), flush=True)
            log.write(json.dumps(rec, ensure_ascii=False) + "\n")
            log.flush()
            ck = {"model": model.state_dict(), "opt": opt.state_dict(), "step": step}
            torch.save(ck, out / "last.pt")
            score = cer_people + cer_new + 0.2 * (1 - signs)
            if score < best:
                best = score
                torch.save(ck, out / "best.pt")
                m = HTR()
                m.load_state_dict({k: v.cpu() for k, v in model.state_dict().items()})
                export(m, str(out / "htr.onnx"))


if __name__ == "__main__":
    main()
