"""Averages the weights of two trainings, one started from the other: often better than either.

  .venv/bin/python mix.py runs/v7/last.pt runs/v8/last.pt 0.7 runs/v78      # 0.7 of the second
"""

from __future__ import annotations

import sys
from pathlib import Path

import torch

from model import HTR, export


def mix(a: str, b: str, share: float, out: Path) -> None:
    x, y = (torch.load(p, map_location="cpu")["kept"] for p in (a, b))
    kept = {k: x[k] * (1 - share) + y[k] * share for k in x}
    model = HTR()
    model.load_state_dict(kept)
    out.mkdir(parents=True, exist_ok=True)
    export(model, str(out / "htr.onnx"))
    torch.save({"kept": kept}, out / "last.pt")


if __name__ == "__main__":
    mix(sys.argv[1], sys.argv[2], float(sys.argv[3]), Path(sys.argv[4]))
