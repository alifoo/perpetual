import { invoke } from "@tauri-apps/api/core";

/**
 * The person's handwriting, learned from what they write on the ink page.
 *
 * Each line they write comes back from the recognizer as text, with a box per word. The strokes
 * of each word are split into letters: strokes that overlap from left to right make one letter,
 * and dots and accents join the letter under them. Joined (cursive) writing has fewer pieces than
 * letters; those pieces are cut where the line runs lowest between letters, which is where cursive
 * joins. Each letter is kept scaled to the height of an "x", so it can be drawn at any size.
 *
 * Besides the letters, each line gives the size, the slant and the spacing of the hand. The page
 * writes with these (inkWrite.ts), so a note typed in Markdown looks more like the person's own
 * writing the more they write. The hand belongs to the person, not to a vault: one file for all.
 */

/** A letter as the person writes it: strokes of [u, v, pressure] in x-heights from its left and the baseline. */
export type Glyph = { key: string; c: string; adv: number; strokes: number[][]; at: number; cut?: boolean };
type Style = { key: string; xh: number; slant: number; gap: number; space: number; at: number };
type Hand = { version: 1; font: number; glyphs: Glyph[]; styles: Style[] };

const KEEP_PER_CHAR = 10;
const KEEP_STYLES = 60;

let hand: Hand = { version: 1, font: 1, glyphs: [], styles: [] };
let byChar = new Map<string, Glyph[]>();
let saveTimer = 0;
const listeners = new Set<() => void>();

export const onHandChange = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const changed = () => {
  byChar = new Map();
  for (const g of hand.glyphs) {
    const list = byChar.get(g.c) ?? [];
    list.push(g);
    byChar.set(g.c, list);
  }
  // Letters cut out of joined writing only when there is no cleanly separated one.
  for (const [c, list] of byChar) {
    const clean = list.filter((g) => !g.cut);
    if (clean.length) byChar.set(c, clean);
  }
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void invoke("hand_save", { data: JSON.stringify(hand) }).catch(() => {}), 800);
  for (const fn of listeners) fn();
};

let loaded: Promise<void> | null = null;
export function loadHand(): Promise<void> {
  loaded ??= invoke<string | null>("hand_load")
    .then((raw) => {
      const saved = raw ? (JSON.parse(raw) as Hand) : null;
      if (saved?.version === 1) hand = saved;
    })
    .catch(() => {})
    .then(() => {
      byChar = new Map();
      changed();
    });
  return loaded;
}

export const handFont = () => hand.font;
export function setHandFont(i: number) {
  hand.font = i;
  changed();
}

export function forgetHand() {
  hand = { version: 1, font: hand.font, glyphs: [], styles: [] };
  changed();
}

/** How much has been learned: letters known, and lines read. */
export function handStats() {
  return { letters: byChar.size, lines: hand.styles.length };
}

/** One of the person's versions of a letter, the same one each time for the same place in the note. */
export function pickGlyph(c: string, seed: number): Glyph | null {
  const list = byChar.get(c);
  if (!list?.length) return null;
  return list[Math.abs(Math.floor(seed * 2654435761)) % list.length] ?? null;
}

const median = (xs: number[]) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] ?? NaN) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
};

/** The person's size, slant and spacing, from the lines read so far (n of them). */
export function handStyle(): { xh: number; slant: number; gap: number; space: number; n: number } | null {
  const st = hand.styles;
  if (!st.length) return null;
  return {
    xh: median(st.map((s) => s.xh)),
    slant: median(st.map((s) => s.slant)),
    gap: median(st.map((s) => s.gap).filter(Number.isFinite)) || 0.12,
    space: median(st.map((s) => s.space).filter(Number.isFinite)) || 0.95,
    n: st.length,
  };
}

// ---------- Learning ----------

const STRIDE = 4;
type Piece = { pts: number[]; x0: number; x1: number; y0: number; y1: number; cx: number; small: boolean };

function piece(pts: number[]): Piece {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < pts.length; i += STRIDE) {
    const x = pts[i] ?? 0;
    const y = pts[i + 1] ?? 0;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  return { pts, x0, x1, y0, y1, cx: (x0 + x1) / 2, small: x1 - x0 < 9 && y1 - y0 < 9 };
}

type Comp = { x0: number; x1: number; parts: Piece[] };

/**
 * Pieces that overlap from left to right, merged: one per printed letter. A thin stroke that
 * touches the piece before it joins it too: the stem of an a, d or q against its bowl.
 */
function components(pieces: Piece[]): Comp[] {
  const comps: Comp[] = [];
  const thin = (x0: number, x1: number, h: number) => x1 - x0 < 0.3 * h;
  for (const p of [...pieces].sort((a, b) => a.x0 - b.x0)) {
    const last = comps[comps.length - 1];
    const lastC = last ? (last.x0 + last.x1) / 2 : 0;
    const lastH = last ? Math.max(...last.parts.map((q) => q.y1 - q.y0)) : 0;
    const overlap = last ? Math.min(last.x1, p.x1) - Math.max(last.x0, p.x0) : -Infinity;
    const narrow = last ? Math.min(last.x1 - last.x0, p.x1 - p.x0) : 0;
    const touching = overlap > -1.5 && (thin(p.x0, p.x1, p.y1 - p.y0) || (last ? thin(last.x0, last.x1, lastH) : false));
    if (last && ((p.cx >= last.x0 && p.cx <= last.x1) || (lastC >= p.x0 && lastC <= p.x1) || overlap > 0.3 * narrow || touching)) {
      last.parts.push(p);
      last.x0 = Math.min(last.x0, p.x0);
      last.x1 = Math.max(last.x1, p.x1);
    } else comps.push({ x0: p.x0, x1: p.x1, parts: [p] });
  }
  return comps;
}

/** Cuts a joined piece into `k` letters, at the lowest point near each even division. */
function cutComp(comp: Comp, k: number): Piece[][] {
  const w = comp.x1 - comp.x0;
  const cuts: number[] = [];
  const all = comp.parts.flatMap((p) => {
    const xs: [number, number][] = [];
    for (let i = 0; i < p.pts.length; i += STRIDE) xs.push([p.pts[i] ?? 0, p.pts[i + 1] ?? 0]);
    return xs;
  });
  for (let j = 1; j < k; j++) {
    const target = comp.x0 + (w * j) / k;
    const near = all.filter(([x]) => Math.abs(x - target) < (w / k) * 0.3);
    const low = near.reduce<[number, number] | null>((m, p) => (!m || p[1] > m[1] ? p : m), null);
    cuts.push(low ? low[0] : target);
  }
  const slotOf = (x: number) => {
    let s = 0;
    while (s < cuts.length && x > (cuts[s] ?? Infinity)) s++;
    return s;
  };
  const slots: Piece[][] = Array.from({ length: k }, () => []);
  for (const p of comp.parts) {
    if (p.small) {
      slots[slotOf(p.cx)]?.push(p);
      continue;
    }
    let run: number[] = [];
    let slot = -1;
    for (let i = 0; i < p.pts.length; i += STRIDE) {
      const pt = p.pts.slice(i, i + STRIDE);
      const s = slotOf(pt[0] ?? 0);
      if (s !== slot && run.length) {
        slots[slot]?.push(piece([...run, ...pt]));
        run = [];
      }
      slot = s;
      run.push(...pt);
    }
    if (run.length) slots[slot]?.push(piece(run));
  }
  return slots;
}

/** Number of letters each joined piece holds: one each, the rest to the widest per letter. */
function share(comps: Comp[], n: number): number[] {
  const k = comps.map(() => 1);
  for (let left = n - comps.length; left > 0; left--) {
    let best = 0;
    comps.forEach((c, i) => {
      const b = comps[best];
      if (b && (c.x1 - c.x0) / (k[i] ?? 1) > (b.x1 - b.x0) / (k[best] ?? 1)) best = i;
    });
    k[best] = (k[best] ?? 1) + 1;
  }
  return k;
}

type Sample = { c: string; word: number; parts: Piece[]; x0: number; x1: number; y0: number; y1: number; cut: boolean };

/**
 * Learns from one line written by hand: `text` as read, its strokes in page units, and the
 * recognizer's box for each word when it gave one. `key` names the line, so reading it again
 * replaces what it taught before.
 */
export function learnLine(key: string, text: string, strokes: number[][], wordBoxes: { x0: number; x1: number }[] | null) {
  const words = text.split(" ").filter(Boolean);
  const pieces = strokes.filter((s) => s.length).map(piece);
  const big = pieces.filter((p) => !p.small);
  const small = pieces.filter((p) => p.small);
  if (!words.length || !big.length) return;

  // Strokes of each word: by the recognizer's word boxes, or else by the widest gaps.
  const perWord: Piece[][] = words.map(() => []);
  if (wordBoxes && wordBoxes.length === words.length) {
    for (const p of big) {
      let best = 0;
      let dist = Infinity;
      wordBoxes.forEach((b, i) => {
        const d = p.cx < b.x0 ? b.x0 - p.cx : p.cx > b.x1 ? p.cx - b.x1 : 0;
        if (d < dist) {
          dist = d;
          best = i;
        }
      });
      perWord[best]?.push(p);
    }
  } else {
    const comps = components(big);
    if (comps.length < words.length) return;
    const gaps = comps.slice(1).map((c, i) => ({ i, g: c.x0 - (comps[i]?.x1 ?? 0) }));
    const breaks = new Set(gaps.sort((a, b) => b.g - a.g).slice(0, words.length - 1).map((g) => g.i));
    let w = 0;
    comps.forEach((c, i) => {
      perWord[w]?.push(...c.parts);
      if (breaks.has(i)) w++;
    });
  }

  const samples: Sample[] = [];
  const allComps: { word: number; comp: Comp }[] = [];
  const wordComps = perWord.map((ps, wi) => {
    const comps = components(ps);
    for (const comp of comps) allComps.push({ word: wi, comp });
    return comps;
  });
  // Dots and accents join the letter under them, or the nearest one.
  for (const d of small) {
    let best: Comp | null = null;
    let dist = Infinity;
    for (const { comp } of allComps) {
      const dd = d.cx < comp.x0 ? comp.x0 - d.cx : d.cx > comp.x1 ? d.cx - comp.x1 : 0;
      if (dd < dist) {
        dist = dd;
        best = comp;
      }
    }
    best?.parts.push(d);
  }
  wordComps.forEach((comps, wi) => {
    const letters = [...(words[wi] ?? "")];
    if (!comps.length || comps.length > letters.length) return;
    const groups: { parts: Piece[]; cut: boolean }[] = [];
    if (comps.length === letters.length) for (const c of comps) groups.push({ parts: c.parts, cut: false });
    else {
      const k = share(comps, letters.length);
      comps.forEach((c, i) => {
        const n = k[i] ?? 1;
        if (n === 1) groups.push({ parts: c.parts, cut: false });
        else for (const parts of cutComp(c, n)) groups.push({ parts, cut: true });
      });
    }
    groups.forEach((g, li) => {
      const ps = g.parts.filter((p) => p.pts.length);
      if (!ps.length) return;
      samples.push({
        c: letters[li] ?? "",
        word: wi,
        parts: ps,
        x0: Math.min(...ps.map((p) => p.x0)),
        x1: Math.max(...ps.map((p) => p.x1)),
        y0: Math.min(...ps.map((p) => p.y0)),
        y1: Math.max(...ps.map((p) => p.y1)),
        cut: g.cut,
      });
    });
  });
  if (!samples.length) return;

  // Baseline and x-height, from the letters that sit between the two.
  const xl = samples.filter((s) => "acemnorsuvwxz".includes(s.c));
  let base: number;
  let xh: number;
  if (xl.length) {
    base = median(xl.map((s) => s.y1));
    xh = median(xl.map((s) => s.y1 - s.y0));
  } else {
    base = median(samples.filter((s) => !"gjpqy,;".includes(s.c)).map((s) => s.y1));
    xh = median(samples.map((s) => s.y1 - s.y0)) * 0.55;
  }
  if (!Number.isFinite(base) || !Number.isFinite(xh) || xh < 5 || xh > 60) return;

  const now = Date.now();
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const glyphs: Glyph[] = samples.map((s, i) => ({
    key: `${key}:${i}`,
    c: s.c,
    adv: Math.max(0.15, (s.x1 - s.x0) / xh),
    at: now,
    ...(s.cut ? { cut: true } : {}),
    strokes: s.parts.map((p) => {
      const out: number[] = [];
      for (let j = 0; j < p.pts.length; j += STRIDE) out.push(r3(((p.pts[j] ?? 0) - s.x0) / xh), r3(((p.pts[j + 1] ?? 0) - base) / xh), p.pts[j + 2] ?? 0.5);
      return out;
    }),
  }));

  // Slant: how far steep lines lean right as they rise, weighted by length.
  const leans: { lean: number; len: number }[] = [];
  for (const p of big)
    for (let i = STRIDE; i < p.pts.length; i += STRIDE) {
      const dx = (p.pts[i] ?? 0) - (p.pts[i - STRIDE] ?? 0);
      const dy = (p.pts[i + 1] ?? 0) - (p.pts[i - STRIDE + 1] ?? 0);
      if (Math.abs(dy) > 2 * Math.abs(dx) && Math.abs(dy) > 0.8) leans.push({ lean: -dx / dy, len: Math.abs(dy) });
    }
  leans.sort((a, b) => a.lean - b.lean);
  const total = leans.reduce((t, l) => t + l.len, 0);
  let acc = 0;
  const slant = leans.find((l) => (acc += l.len) >= total / 2)?.lean ?? 0;

  const gaps: number[] = [];
  const spaces: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (!a || !b) continue;
    (a.word === b.word ? gaps : spaces).push((b.x0 - a.x1) / xh);
  }

  hand.glyphs = hand.glyphs.filter((g) => !g.key.startsWith(`${key}:`)).concat(glyphs);
  const counts = new Map<string, number>();
  hand.glyphs = hand.glyphs
    .sort((a, b) => b.at - a.at)
    .filter((g) => {
      const n = (counts.get(g.c) ?? 0) + 1;
      counts.set(g.c, n);
      return n <= KEEP_PER_CHAR;
    });
  hand.styles = hand.styles
    .filter((s) => s.key !== key)
    .concat({ key, xh, slant, gap: median(gaps), space: median(spaces), at: now })
    .slice(-KEEP_STYLES);
  changed();
}
