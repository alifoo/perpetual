import { INK, ROW_H, STRIDE, TOP } from "./inkPage";

/**
 * Drawings on the ink page: telling a drawn stroke from a written one, straightening a shape when
 * the pen is held still at its end, and the SVG file each drawing is kept in.
 *
 * All of it is geometry. Strokes are flat, STRIDE numbers a point: x, y, pressure, milliseconds.
 */

export type Bounds = { x0: number; y0: number; x1: number; y1: number };

export function boundsOf(strokes: number[][]): Bounds {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const pts of strokes)
    for (let i = 0; i < pts.length; i += STRIDE) {
      const x = pts[i] ?? 0;
      const y = pts[i + 1] ?? 0;
      b.x0 = Math.min(b.x0, x);
      b.x1 = Math.max(b.x1, x);
      b.y0 = Math.min(b.y0, y);
      b.y1 = Math.max(b.y1, y);
    }
  return b;
}

type Pt = [number, number];
const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const toPts = (flat: number[]): Pt[] => {
  const out: Pt[] = [];
  for (let i = 0; i < flat.length; i += STRIDE) out.push([flat[i] ?? 0, flat[i + 1] ?? 0]);
  return out;
};

/** Points `step` apart along the line, so what follows measures length and not pen speed. */
function even(pts: Pt[], step: number): Pt[] {
  const first = pts[0];
  if (!first) return [];
  const out: Pt[] = [first];
  let left = step;
  for (let i = 1; i < pts.length; i++) {
    let a = pts[i - 1] as Pt;
    const b = pts[i] as Pt;
    let d = dist(a, b);
    while (d >= left) {
      const t = left / d;
      a = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      out.push(a);
      d = dist(a, b);
      left = step;
    }
    left -= d;
  }
  const end = pts[pts.length - 1] as Pt;
  if (dist(out[out.length - 1] as Pt, end) > step * 0.3) out.push(end);
  return out;
}

const length = (pts: Pt[]) => pts.reduce((sum, p, i) => (i ? sum + dist(pts[i - 1] as Pt, p) : 0), 0);

/**
 * Whether a stroke, by itself, is a drawing and not writing. Writing bends all the time: a letter
 * turns within a fraction of a row. A shape, a line or an arrow is large and bends little for its
 * length. Anything much taller than a row is a drawing too.
 */
export function looksDrawn(flat: number[]): boolean {
  const b = boundsOf([flat]);
  const size = Math.max(b.x1 - b.x0, b.y1 - b.y0) / ROW_H;
  if (size < DRAWN.size) return false;
  if ((b.y1 - b.y0) / ROW_H > DRAWN.tall) return true;
  const pts = even(toPts(flat), ROW_H * 0.12);
  let turn = 0;
  for (let i = 2; i < pts.length; i++) {
    const [a, m, c] = [pts[i - 2] as Pt, pts[i - 1] as Pt, pts[i] as Pt];
    const d = Math.atan2(c[1] - m[1], c[0] - m[0]) - Math.atan2(m[1] - a[1], m[0] - a[0]);
    turn += Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
  }
  return turn / Math.max(1e-6, length(pts) / ROW_H) < DRAWN.bend;
}
/** Sizes in rows, and radians turned per row of line. */
export const DRAWN = { size: 1.25, tall: 1.7, bend: 3 };

/** Whether `a` comes within `pad` of `b`. */
export const near = (a: Bounds, b: Bounds, pad: number) => a.x0 < b.x1 + pad && a.x1 > b.x0 - pad && a.y0 < b.y1 + pad && a.y1 > b.y0 - pad;

/** The rows a drawing takes: a little of it may reach over the row above or below. */
export function rowsOf(b: Bounds): { row: number; rows: number } {
  const row = Math.max(0, Math.floor((b.y0 - TOP) / ROW_H + 0.35));
  return { row, rows: Math.max(1, Math.ceil((b.y1 - TOP) / ROW_H - 0.25) - row) };
}

// ---------- Straightening ----------

/** The corners of a line: the fewest of its points that stay within `eps` of it. */
function corners(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 3) return pts;
  const a = pts[0] as Pt;
  const b = pts[pts.length - 1] as Pt;
  let far = 0;
  let at = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = toSegment(pts[i] as Pt, a, b);
    if (d > far) {
      far = d;
      at = i;
    }
  }
  if (far <= eps) return [a, b];
  return [...corners(pts.slice(0, at + 1), eps).slice(0, -1), ...corners(pts.slice(at), eps)];
}

function toSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return dist(p, [a[0] + dx * t, a[1] + dy * t]);
}

const toOutline = (p: Pt, poly: Pt[]) => Math.min(...poly.slice(1).map((q, i) => toSegment(p, poly[i] as Pt, q)));

/** A nearly level or upright line made so. */
function level([ax, ay]: Pt, [bx, by]: Pt): [Pt, Pt] {
  const w = Math.abs(bx - ax);
  const h = Math.abs(by - ay);
  if (h < w * 0.12) return [[ax, (ay + by) / 2], [bx, (ay + by) / 2]];
  if (w < h * 0.12) return [[(ax + bx) / 2, ay], [(ax + bx) / 2, by]];
  return [[ax, ay], [bx, by]];
}

/** The same for each side of a line with corners. */
function levelAll(c: Pt[]): Pt[] {
  const out = c.map((p): Pt => [p[0], p[1]]);
  const closed = dist(c[0] as Pt, c[c.length - 1] as Pt) < 1;
  for (let i = 1; i < out.length; i++) {
    const a = out[i - 1] as Pt;
    const b = out[i] as Pt;
    const [p, q] = level(a, b);
    out[i - 1] = p;
    out[i] = q;
  }
  if (closed) out[0] = out[out.length - 1] as Pt;
  return out;
}

/** The line without the small hooks a pen leaves as it lands and lifts. */
function unhook(pts: Pt[], size: number): Pt[] {
  const c = corners(pts, size * 0.025);
  if (c.length < 3) return pts;
  const cut = (a: Pt, b: Pt) => dist(a, b) < size * 0.1;
  const from = cut(c[0] as Pt, c[1] as Pt) ? pts.indexOf(c[1] as Pt) : 0;
  const to = cut(c[c.length - 1] as Pt, c[c.length - 2] as Pt) ? pts.indexOf(c[c.length - 2] as Pt) : pts.length - 1;
  return to - from > pts.length * 0.7 ? pts.slice(from, to + 1) : pts;
}

export type Shape = { kind: "line" | "arrow" | "box" | "ellipse" | "polygon"; pts: Pt[] };

/** The clean shape a hand-drawn stroke means, or null when it is none of the known ones. */
export function shapeOf(flat: number[]): Shape | null {
  const b = boundsOf([flat]);
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  const size = Math.hypot(w, h);
  if (size < ROW_H * 0.5) return null;
  const pts = unhook(even(toPts(flat), size / 60), size);
  const first = pts[0] as Pt;
  const last = pts[pts.length - 1] as Pt;
  const total = length(pts);
  const c = corners(pts, size * 0.06);

  if (dist(first, last) > total * 0.88 && c.length === 2) return { kind: "line", pts: level(first, last) };

  // An arrow in one stroke: a line, then the head drawn back from its tip.
  if (c.length >= 4 && c.length <= 6 && dist(first, last) > size * 0.55) {
    const neck = c[1] as Pt;
    const tip = c.slice(1).reduce((far, p) => (dist(first, p) > dist(first, far) ? p : far), neck);
    // A head has a wing on each side of the line; an elbow turns to one side only.
    const side = c.slice(1).map((p) => ((neck[0] - first[0]) * (p[1] - first[1]) - (neck[1] - first[1]) * (p[0] - first[0])) / dist(first, neck));
    const wings = Math.max(...side) > size * 0.03 && Math.min(...side) < -size * 0.03;
    if (wings && dist(first, neck) > size * 0.7 && length(c.slice(1)) < dist(first, neck) * 1.4) {
      const [from, to] = level(first, tip);
      return { kind: "arrow", pts: arrow(from, to) };
    }
  }

  const mean = (d: (p: Pt) => number) => pts.reduce((s, p) => s + d(p), 0) / pts.length / size;
  if (dist(first, last) > total * 0.18 || Math.min(w, h) < size * 0.12) {
    // Straight stretches with corners between them: an elbow, a bracket, a check mark.
    return c.length >= 3 && c.length <= 5 && mean((p) => toOutline(p, c)) < 0.017 ? { kind: "polygon", pts: levelAll(c) } : null;
  }
  const mx = (b.x0 + b.x1) / 2;
  const my = (b.y0 + b.y1) / 2;
  const box: Pt[] = [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1], [b.x0, b.y0]];
  const diamond: Pt[] = [[mx, b.y0], [b.x1, my], [mx, b.y1], [b.x0, my], [mx, b.y0]];
  const ring: Pt[] = [];
  for (let i = 0; i <= 72; i++) ring.push([mx + (w / 2) * Math.cos((i / 72) * 2 * Math.PI), my + (h / 2) * Math.sin((i / 72) * 2 * Math.PI)]);
  const loop = corners([...pts, first], size * 0.08);
  const fits: { shape: Shape; off: number }[] = [
    { shape: { kind: "box", pts: box }, off: mean((p) => toOutline(p, box)) },
    { shape: { kind: "ellipse", pts: ring }, off: mean((p) => toOutline(p, ring)) },
    { shape: { kind: "polygon", pts: diamond }, off: mean((p) => toOutline(p, diamond)) },
  ];
  // Its own corners fit any polygon a little better than a named shape does, so they must win by more.
  const own = [...loop.slice(0, -1), loop[0] as Pt];
  if (own.length === 4 || own.length === 5) fits.push({ shape: { kind: "polygon", pts: levelAll(own) }, off: mean((p) => toOutline(p, own)) * 1.3 + 0.006 });
  const best = fits.sort((p, q) => p.off - q.off)[0];
  return best && best.off < 0.055 ? best.shape : null;
}

function arrow(from: Pt, to: Pt): Pt[] {
  const len = dist(from, to);
  const head = Math.min(ROW_H * 0.36, len * 0.3);
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const wing = (side: number): Pt => [to[0] - head * Math.cos(angle + side * 0.5), to[1] - head * Math.sin(angle + side * 0.5)];
  return [from, to, wing(1), to, wing(-1)];
}

/** A shape as a stroke: the pen's middle pressure all along. */
export function strokeOf(shape: Shape, pressure: number, ms: number): number[] {
  const out: number[] = [];
  shape.pts.forEach((p, i) => {
    // Points close together, because the page rounds the line between far ones.
    const side = i ? even([shape.pts[i - 1] as Pt, p], 2) : [p];
    for (const [x, y] of side) out.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10, pressure, ms);
  });
  return out;
}

// ---------- The file ----------

/** What marks an SVG as a drawing the page can open and change again. */
const MARK = "data-perpetual-ink";

const round = (v: number) => Math.round(v * 10) / 10;

/**
 * A drawing as an SVG any program can show. Each stroke is one path; `data-p` has its pressures,
 * so the page draws it again as it was. `data-page` says where the picture sits on the page: its
 * left edge, and its top edge below the drawing's first row.
 */
export function toSvg(strokes: number[][], row: number, width: (pressure: number) => number): string {
  const b = strokes.length ? boundsOf(strokes) : { x0: 0, y0: 0, x1: 1, y1: 1 };
  const pad = 8;
  const ox = Math.floor(b.x0 - pad);
  const oy = Math.floor(b.y0 - pad);
  const w = Math.ceil(b.x1 + pad) - ox;
  const h = Math.ceil(b.y1 + pad) - oy;
  const paths = strokes.map((flat) => {
    const kept = keep(flat);
    const d = kept.map((i, n) => `${n ? "L" : "M"}${round((flat[i] ?? 0) - ox)} ${round((flat[i + 1] ?? 0) - oy)}`).join("");
    const press = kept.map((i) => Math.round((flat[i + 2] ?? 0.5) * 100));
    const mid = [...press].sort((p, q) => p - q)[press.length >> 1] ?? 50;
    // A dot is a line of no length, which round ends make visible.
    return `<path d="${kept.length === 1 ? `${d}h0` : d}" stroke-width="${round(width(mid / 100))}" data-p="${press.join(" ")}"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" ${MARK}="1" data-page="${ox} ${round(oy - TOP - row * ROW_H)}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<rect width="${w}" height="${h}" fill="#fff"/>
<g fill="none" stroke="${INK}" stroke-linecap="round" stroke-linejoin="round">
${paths.join("\n")}
</g>
</svg>
`;
}

/** The points of a stroke worth keeping: without them the line would move by a third of a unit. */
function keep(flat: number[]): number[] {
  const n = flat.length / STRIDE;
  if (n < 3) return Array.from({ length: n }, (_, i) => i * STRIDE);
  const at = (i: number): Pt => [flat[i * STRIDE] ?? 0, flat[i * STRIDE + 1] ?? 0];
  const kept = new Set([0, n - 1]);
  const todo: [number, number][] = [[0, n - 1]];
  for (let span = todo.pop(); span; span = todo.pop()) {
    const [a, b] = span;
    let far = 0.3;
    let mid = -1;
    for (let i = a + 1; i < b; i++) {
      const d = toSegment(at(i), at(a), at(b));
      if (d > far) {
        far = d;
        mid = i;
      }
    }
    if (mid < 0) continue;
    kept.add(mid);
    todo.push([a, mid], [mid, b]);
  }
  return [...kept].sort((p, q) => p - q).map((i) => i * STRIDE);
}

/** The strokes of a drawing's file, placed as if its first row were `row`; null for any other SVG. */
export function fromSvg(svg: string, row: number): number[][] | null {
  if (!svg.includes(`${MARK}="1"`)) return null;
  const page = /data-page="(-?[\d.]+) (-?[\d.]+)"/.exec(svg);
  if (!page) return null;
  const ox = Number(page[1]);
  const oy = Number(page[2]) + TOP + row * ROW_H;
  const out: number[][] = [];
  for (const m of svg.matchAll(/<path d="([^"]*)"[^>]*data-p="([^"]*)"/g)) {
    const xy = [...(m[1] ?? "").matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((p): Pt => [Number(p[1]) + ox, Number(p[2]) + oy]);
    const press = (m[2] ?? "").split(" ").map((p) => Number(p) / 100);
    const flat: number[] = [];
    xy.forEach((p, i) => {
      const before = xy[i - 1];
      const steps = before ? Math.max(1, Math.ceil(dist(before, p) / 2)) : 1;
      for (let s = before ? 1 : steps; s <= steps; s++) {
        const t = s / steps;
        const from = before ?? p;
        const p0 = press[i - 1] ?? press[i] ?? 0.5;
        flat.push(round(from[0] + (p[0] - from[0]) * t), round(from[1] + (p[1] - from[1]) * t), Math.round((p0 + ((press[i] ?? 0.5) - p0) * t) * 100) / 100, 0);
      }
    });
    if (flat.length) out.push(flat);
  }
  return out;
}

/** Whether the strokes close around a point: each of the four ways out of it meets one of them. */
export function surrounded(x: number, y: number, strokes: number[][]): boolean {
  const met = [false, false, false, false];
  for (const s of strokes)
    for (let i = STRIDE; i < s.length; i += STRIDE) {
      const [ax, ay, bx, by] = [s[i - STRIDE] ?? 0, s[i - STRIDE + 1] ?? 0, s[i] ?? 0, s[i + 1] ?? 0];
      if (ay > y !== by > y) met[ax + ((y - ay) / (by - ay)) * (bx - ax) > x ? 0 : 1] = true;
      if (ax > x !== bx > x) met[ay + ((x - ax) / (bx - ax)) * (by - ay) > y ? 2 : 3] = true;
    }
  return met.every(Boolean);
}

// ---------- Arrows in a line of text ----------

/** A run of strokes in a line: writing to read, or an arrow, which is a character by itself. */
export type Run = { arrow: string | null; strokes: number[] };

/** Which ends of a level line have a head: strokes that open back from the end, above and below. */
function headAt(end: Pt, dir: 1 | -1, shaft: number, strokes: number[][], free: number[]): number[] | null {
  const R = ROW_H;
  const used: number[] = [];
  let up = false;
  let down = false;
  for (const i of free) {
    const pts = toPts(strokes[i] ?? []);
    const b = boundsOf([strokes[i] ?? []]);
    const h = b.y1 - b.y0;
    if (h > R * 0.8 || b.x1 - b.x0 > Math.max(R * 0.65, shaft * 0.5) || h < R * 0.04) continue;
    const a = pts[0] as Pt;
    const z = pts[pts.length - 1] as Pt;
    const tip = pts.reduce((m, p) => ((p[0] - m[0]) * dir > 0 ? p : m), a);
    const out = (tip[0] - end[0]) * dir;
    if (out < -R * 0.2 || out > R * 0.35 || Math.abs(tip[1] - end[1]) > R * 0.25) continue;
    const back = (p: Pt) => (tip[0] - p[0]) * dir;
    // A small closed triangle on the end is a head too.
    if (shaft > R * 0.7 && dist(a, z) < R * 0.12 && h > R * 0.08 && h < R * 0.6 && b.y0 < end[1] && b.y1 > end[1] && Math.max(...pts.map(back)) > h * 0.5) return [i];
    const sides = [a, z].filter((p) => back(p) > R * 0.04 && back(p) > Math.abs(p[1] - tip[1]) * 0.3);
    // Straight wings: a letter beside the line bends.
    if (!sides.length || length(pts) > (dist(a, tip) + dist(tip, z)) * (shaft > R * 0.9 ? 1.3 : 1.15)) continue;
    // One wing alone starts or ends at the tip; both ends open back only when the tip is between them.
    if (sides.length === 1 && Math.min(dist(a, tip), dist(z, tip)) > R * 0.08) continue;
    if (sides.length === 2 && (a[1] - tip[1]) * (z[1] - tip[1]) > 0) continue;
    for (const p of sides) {
      if (p[1] < tip[1] - R * 0.03) up = true;
      if (p[1] > tip[1] + R * 0.03) down = true;
    }
    used.push(i);
  }
  return up && down ? used : null;
}

/** Whether a small stroke is the head, or one wing of it, on either end of a line of any slope. */
export function isHead(line: number[], stroke: number[]): boolean {
  const b = boundsOf([stroke]);
  if (Math.hypot(b.x1 - b.x0, b.y1 - b.y0) > ROW_H * 0.9) return false;
  const l = even(toPts(line), 4);
  const pts = toPts(stroke);
  return [l, [...l].reverse()].some((from) => {
    const end = from[0] as Pt;
    const inner = from[Math.min(from.length - 1, 6)] as Pt;
    const d = dist(end, inner);
    if (d < 1) return false;
    const back = pts.map((p) => ((p[0] - end[0]) * (inner[0] - end[0]) + (p[1] - end[1]) * (inner[1] - end[1])) / d);
    return Math.min(...pts.map((p) => dist(p, end))) < ROW_H * 0.22 && Math.min(...back) > -ROW_H * 0.22 && Math.max(...back) > ROW_H * 0.08;
  });
}

/** The arrow a stroke is by itself, drawn or straightened, when it is level enough to be in a line. */
function levelArrow(flat: number[]): string | null {
  const b = boundsOf([flat]);
  if (b.x1 - b.x0 < ROW_H * 0.6 || b.y1 - b.y0 > ROW_H * 0.8 || b.x1 - b.x0 < (b.y1 - b.y0) * 1.1) return null;
  const s = shapeOf(flat);
  if (s?.kind !== "arrow") return null;
  const [from, to] = [s.pts[0] as Pt, s.pts[1] as Pt];
  if (Math.abs(to[1] - from[1]) > Math.abs(to[0] - from[0]) * 0.35) return null;
  return to[0] > from[0] ? "→" : "←";
}

const isLevel = (flat: number[]) => {
  const b = boundsOf([flat]);
  const w = b.x1 - b.x0;
  const pts = toPts(flat);
  return w > ROW_H * 0.4 && b.y1 - b.y0 < Math.max(ROW_H * 0.08, w * 0.25) && dist(pts[0] as Pt, pts[pts.length - 1] as Pt) > length(pts) * 0.88;
};

/** A line's strokes, in reading order, with the arrows and long dashes in it told from the writing. */
export function runsOf(strokes: number[][]): Run[] {
  const free = new Set(strokes.map((_, i) => i));
  const arrows: { arrow: string; strokes: number[]; x: number }[] = [];
  const found = (arrow: string, ids: number[]) => {
    for (const i of ids) free.delete(i);
    const b = boundsOf(ids.map((i) => strokes[i] ?? []));
    arrows.push({ arrow, strokes: ids, x: (b.x0 + b.x1) / 2 });
  };
  // Two level lines, one under the other, with a head at an end: ⇒.
  const level = strokes.map((s, i) => ({ i, b: boundsOf([s]) })).filter(({ i }) => strokes[i]?.length && isLevel(strokes[i] ?? []));
  for (const { i, b } of level) {
    for (const { i: j, b: c } of level) {
      const w = Math.max(b.x1 - b.x0, c.x1 - c.x0);
      const apart = (c.y0 + c.y1 - b.y0 - b.y1) / 2;
      if (i === j || !free.has(i) || !free.has(j) || apart < ROW_H * 0.05 || apart > Math.min(ROW_H * 0.45, w * 0.6)) continue;
      if (Math.min(b.x1, c.x1) - Math.max(b.x0, c.x0) < w * 0.7) continue;
      const others = [...free].filter((k) => k !== i && k !== j);
      const y = (b.y0 + b.y1 + c.y0 + c.y1) / 4;
      const left = headAt([Math.min(b.x0, c.x0), y], -1, w, strokes, others);
      const right = headAt([Math.max(b.x1, c.x1), y], 1, w, strokes, others);
      // The head of ⇒ is around both lines; the corner of ≥ is above one of them.
      const around = (ids: number[] | null) => {
        const h = ids && boundsOf(ids.map((k) => strokes[k] ?? []));
        return h && h.y0 < (b.y0 + b.y1) / 2 && h.y1 > (c.y0 + c.y1) / 2 ? ids : null;
      };
      const [l, t] = [around(left), around(right)];
      if (l || t) found(l && t ? "⇔" : t ? "⇒" : "⇐", [i, j, ...new Set([...(l ?? []), ...(t ?? [])])]);
    }
  }
  strokes.forEach((s, i) => {
    if (!s.length || !free.has(i)) return;
    const whole = levelArrow(s);
    if (whole) return found(whole, [i]);
    if (!isLevel(s)) return;
    const pts = toPts(s).sort((p, q) => p[0] - q[0]);
    const others = [...free].filter((j) => j !== i);
    const b = boundsOf([s]);
    const w = b.x1 - b.x0;
    const left = headAt(pts[0] as Pt, -1, w, strokes, others);
    const right = headAt(pts[pts.length - 1] as Pt, 1, w, strokes, others);
    const head = new Set([...(left ?? []), ...(right ?? [])]);
    // The bar of a t or of an E has a letter across it; the line of an arrow has nothing.
    const crossed = others.some((j) => {
      const o = boundsOf([strokes[j] ?? []]);
      return !head.has(j) && o.y0 < b.y1 + 2 && o.y1 > b.y0 - 2 && Math.min(o.x1, b.x1) - Math.max(o.x0, b.x0) > Math.min(w * 0.2, (o.x1 - o.x0) * 0.6);
    });
    if (crossed) return;
    if (left || right) found(left && right ? "↔" : right ? "→" : "←", [i, ...head]);
    else if (w > ROW_H * DRAWN.size) found("—", [i]);
  });
  arrows.sort((a, b) => a.x - b.x);
  const runs: Run[] = [];
  const mid = (i: number) => {
    const b = boundsOf([strokes[i] ?? []]);
    return (b.x0 + b.x1) / 2;
  };
  arrows.forEach((a, n) => {
    const from = arrows[n - 1]?.x ?? -Infinity;
    const before = [...free].filter((i) => mid(i) > from && mid(i) <= a.x);
    if (before.length) runs.push({ arrow: null, strokes: before });
    runs.push({ arrow: a.arrow, strokes: a.strokes });
  });
  const rest = [...free].filter((i) => mid(i) > (arrows[arrows.length - 1]?.x ?? -Infinity));
  if (rest.length) runs.push({ arrow: null, strokes: rest });
  return runs;
}
