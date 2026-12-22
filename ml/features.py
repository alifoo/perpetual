"""Strokes to model input. src-tauri/src/htr.rs implements the same steps; keep the two equal
(fixtures in tests/features.json are checked by both).

Input: strokes in row units (the row height is 1), y relative to the row's baseline, y down,
in the order they were written. Output: (n, 4) float32 rows of
  [dx / STEP, dy / STEP, y * 3, pen], pen = 1 on the first point of every stroke after the first.
"""

from __future__ import annotations

import numpy as np

STEP = 0.03
VERSION = 1


def resample(stroke: np.ndarray, step: float = STEP) -> np.ndarray:
    """Points every `step` along the path, first and last kept."""
    if len(stroke) < 2:
        return stroke[:1].astype(np.float32)
    seg = np.linalg.norm(np.diff(stroke, axis=0), axis=1)
    total = float(seg.sum())
    if total < step:
        return np.stack([stroke[0], stroke[-1]]).astype(np.float32) if total > 1e-6 else stroke[:1].astype(np.float32)
    cum = np.concatenate([[0.0], np.cumsum(seg)])
    n = int(total // step)
    at = np.arange(n + 1, dtype=np.float64) * step
    if total - at[-1] > step * 0.25:
        at = np.append(at, total)
    x = np.interp(at, cum, stroke[:, 0])
    y = np.interp(at, cum, stroke[:, 1])
    return np.column_stack([x, y]).astype(np.float32)


def features(strokes: list[np.ndarray]) -> np.ndarray:
    rows: list[list[float]] = []
    prev = None
    for si, st in enumerate(strokes):
        pts = resample(np.asarray(st, dtype=np.float64))
        for pi, (x, y) in enumerate(pts):
            if prev is None:
                dx = dy = 0.0
            else:
                dx, dy = float(x - prev[0]), float(y - prev[1])
            pen = 1.0 if (pi == 0 and si > 0) else 0.0
            rows.append([dx / STEP, dy / STEP, float(y) * 3.0, pen])
            prev = (x, y)
    if not rows:
        return np.zeros((0, 4), dtype=np.float32)
    f = np.asarray(rows, dtype=np.float32)
    np.clip(f[:, :2], -60, 60, out=f[:, :2])
    return f
