/**
 * How the pen feels on the ink page, like the stabilizer and pressure settings of a drawing app.
 *
 * - Stabilization: while drawing, each point drawn is a weighted average of the pen's recent
 *   positions, so hand tremor is averaged out; stronger means steadier lines that trail the pen a
 *   little, and the line catches up when the pen lifts. After the stroke, it is resampled and
 *   smoothed once more.
 * - Pressure: a lighter touch draws a thinner line. Without a pressure-sensitive pen (a mouse or
 *   a trackpad), speed stands in for it, as with a fountain pen: fast lines come out thinner.
 * - Tapered ends: the line thins as it starts and as it lifts.
 *
 * Strokes are stored as they are drawn after this, so recognition and the learned handwriting
 * see the same line the person sees.
 */

export type Brush = { stabilize: number; pressure: boolean; taper: boolean };

const KEY = "perpetual.inkBrush";
const DEFAULT: Brush = { stabilize: 4, pressure: true, taper: true };

export function brush(): Brush {
  try {
    return { ...DEFAULT, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Brush>) };
  } catch {
    return { ...DEFAULT };
  }
}

export function setBrush(patch: Partial<Brush>) {
  localStorage.setItem(KEY, JSON.stringify({ ...brush(), ...patch }));
}

/** Line width for a pressure from 0 to 1: a hairline with a light touch, about six times wider pressed hard. */
export const lineWidth = (p: number, k: number) => (0.45 + 3.9 * Math.max(0, p) ** 1.3) * k;

/**
 * Where the pen really went, in the same flat points as the drawn stroke. The page draws the
 * stabilized stroke and reads this one: smoothing rounds the corners that tell small letters apart.
 */
export class PenPath {
  readonly pts: number[] = [];

  add(x: number, y: number, pressure: number, ms: number) {
    const n = this.pts.length;
    if (n && Math.hypot(x - (this.pts[n - STRIDE] ?? 0), y - (this.pts[n - STRIDE + 1] ?? 0)) < 0.5) return;
    this.pts.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(pressure * 100) / 100, Math.max(0, Math.round(ms)));
  }
}

/**
 * An iPhone tells where a finger is in whole pixels, so a slow curve arrives as a staircase, which
 * reads as other letters. This halves the steps between points a pixel or so apart and leaves the
 * ones further apart, which a quick finger makes, as they are. `pixel` is one pixel in page units.
 */
export function unstep(pts: number[], pixel: number): number[] {
  const out = [...pts];
  const at = (i: number) => pts[i] ?? 0;
  const far = (i: number) => Math.hypot(at(i) - at(i - STRIDE), at(i + 1) - at(i - STRIDE + 1)) / pixel;
  for (let i = STRIDE; i + STRIDE < pts.length; i += STRIDE) {
    const w = Math.max(0, Math.min(1, 2.2 - Math.max(far(i), far(i + STRIDE)))) / 2;
    for (const c of [i, i + 1]) out[c] = Math.round((at(c) + ((at(c - STRIDE) + at(c + STRIDE)) / 2 - at(c)) * w) * 10) / 10;
  }
  return out;
}

/** The real-time stabilizer of one stroke. Strength 0 passes the pen through untouched. */
export class Stabilizer {
  private recent: [number, number][] = [];
  private readonly size: number;
  private readonly sigma: number;

  constructor(strength: number) {
    this.size = Math.round(Math.max(0, Math.min(10, strength)) * 2.2);
    this.sigma = Math.max(1, this.size / 2);
  }

  /** The point to draw for a new pen position. */
  push(x: number, y: number): [number, number] {
    this.recent.push([x, y]);
    if (this.recent.length > this.size + 1) this.recent.shift();
    return this.average();
  }

  /** Points that bring the line to where the pen lifted. */
  flush(): [number, number][] {
    const last = this.recent[this.recent.length - 1];
    if (!last || !this.size) return [];
    const out: [number, number][] = [];
    for (let i = 0; i < this.size; i++) out.push(this.push(last[0], last[1]));
    return out;
  }

  private average(): [number, number] {
    let sx = 0;
    let sy = 0;
    let sw = 0;
    const n = this.recent.length;
    for (let i = 0; i < n; i++) {
      const age = n - 1 - i;
      const w = Math.exp(-(age * age) / (2 * this.sigma * this.sigma));
      const p = this.recent[i];
      if (!p) continue;
      sx += p[0] * w;
      sy += p[1] * w;
      sw += w;
    }
    return [sx / sw, sy / sw];
  }
}

/** Pressure from speed (page units per millisecond), for pens and mice that give none. */
export const speedPressure = (speed: number) => Math.min(0.9, Math.max(0.15, 0.95 - speed * 1.3));

const STRIDE = 4;

/**
 * The finished stroke: resampled evenly, smoothed by the stabilizer's strength, and thinned at
 * both ends. `pts` holds four numbers a point: x, y, pressure, milliseconds.
 */
export function finishStroke(pts: number[], b: Brush): number[] {
  const n = pts.length / STRIDE;
  if (n < 3) return pts;
  // Even spacing, so smoothing and tapering act by length and not by how fast the pen moved.
  const step = 1.2;
  const out: number[] = [pts[0] ?? 0, pts[1] ?? 0, pts[2] ?? 0.5, pts[3] ?? 0];
  let carry = 0;
  for (let i = STRIDE; i < pts.length; i += STRIDE) {
    const ax = pts[i - STRIDE] ?? 0;
    const ay = pts[i - STRIDE + 1] ?? 0;
    const bx = pts[i] ?? 0;
    const by = pts[i + 1] ?? 0;
    const seg = Math.hypot(bx - ax, by - ay);
    let d = step - carry;
    while (d <= seg) {
      const t = d / seg;
      for (let c = 0; c < STRIDE; c++) out.push((pts[i - STRIDE + c] ?? 0) + ((pts[i + c] ?? 0) - (pts[i - STRIDE + c] ?? 0)) * t);
      d += step;
    }
    carry = seg - (d - step);
  }
  for (let c = 0; c < STRIDE; c++) out.push(pts[pts.length - STRIDE + c] ?? 0);
  const m = out.length / STRIDE;
  if (m < 3) return pts;

  const passes = b.stabilize > 0 ? 1 + Math.floor(b.stabilize / 3) : 0;
  for (let pass = 0; pass < passes; pass++) {
    const prev = out.slice();
    for (let i = 1; i < m - 1; i++)
      for (const c of [0, 1, 2]) out[i * STRIDE + c] = ((prev[(i - 1) * STRIDE + c] ?? 0) + 2 * (prev[i * STRIDE + c] ?? 0) + (prev[(i + 1) * STRIDE + c] ?? 0)) / 4;
  }

  if (b.taper) {
    const length = (m - 1) * step;
    const ramp = Math.min(7, length * 0.3);
    const ease = (v: number) => {
      const t = Math.min(1, Math.max(0, v));
      return t * t * (3 - 2 * t);
    };
    for (let i = 0; i < m; i++) {
      const fromStart = i * step;
      const toEnd = (m - 1 - i) * step;
      const f = Math.min(0.35 + 0.65 * ease(fromStart / ramp), 0.25 + 0.75 * ease(toEnd / ramp));
      out[i * STRIDE + 2] = (out[i * STRIDE + 2] ?? 0.5) * f;
    }
  }
  return out.map((v, i) => (i % STRIDE === 2 ? Math.round(v * 100) / 100 : i % STRIDE === 3 ? Math.round(v) : Math.round(v * 10) / 10));
}
