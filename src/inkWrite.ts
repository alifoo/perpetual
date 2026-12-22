import "@fontsource-variable/caveat";
import "@fontsource/kalam/400.css";
import "@fontsource/patrick-hand";
import { lineWidth } from "./brush";
import { handFont, handStyle, pickGlyph as learnedGlyph } from "./hand";
import { type Equation, mathSize } from "./inkMath";
import { INK, PAGE_W, ROW_H, STRIDE } from "./inkPage";
import { inlineMath } from "./math";

/**
 * Whether the note is drawn with the person's learned letters and style. Off: the note is drawn in
 * the chosen font alone, because the letters cut from real writing are not yet reliable (a cursive
 * "m" can be stored as an "n"). Learning still collects them in the background.
 */
const DRAW_LEARNED = false;
const pickGlyph = (c: string, off: number) => (DRAW_LEARNED ? learnedGlyph(c, off) : null);

/**
 * Writes a note by hand on the ink page: the markdown read as lines of text, laid out on the
 * ruled rows, and each letter drawn in the person's own handwriting when it has been learned
 * (hand.ts), or else in one of three handwriting fonts bent toward their size and slant.
 *
 * What the person wrote by hand is not redrawn: it stays as their strokes, a box the layout
 * flows around. When text typed above pushes into it, the box moves down or right with it.
 */

export { baselineOf, INK, PAGE_W, ROW_H, STRIDE, TOP } from "./inkPage";
export const LEFT = 44;
export const RIGHT = PAGE_W - 40;
const INDENT = 26;

export const FONTS = [
  { label: "Caveat", family: "Caveat Variable", hint: "Loose and joined" },
  { label: "Kalam", family: "Kalam", hint: "Notebook" },
  { label: "Patrick Hand", family: "Patrick Hand", hint: "Print" },
];

// ---------- Strokes ----------

const width = lineWidth;

export function drawStroke(ctx: CanvasRenderingContext2D, pts: number[], color: string, k: number) {
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (pts.length <= STRIDE) {
    ctx.beginPath();
    ctx.arc(pts[0] ?? 0, pts[1] ?? 0, width(pts[2] ?? 0.5, k) / 2 + 0.4, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  for (let i = STRIDE; i < pts.length; i += STRIDE) {
    ctx.beginPath();
    ctx.lineWidth = width(((pts[i + 2] ?? 0.5) + (pts[i - STRIDE + 2] ?? 0.5)) / 2, k);
    const px = pts[i - STRIDE] ?? 0;
    const py = pts[i - STRIDE + 1] ?? 0;
    const x = pts[i] ?? 0;
    const y = pts[i + 1] ?? 0;
    if (i >= 2 * STRIDE) {
      // Through the midpoints, so the line is smooth rather than a polygon.
      ctx.moveTo(((pts[i - 2 * STRIDE] ?? 0) + px) / 2, ((pts[i - 2 * STRIDE + 1] ?? 0) + py) / 2);
      ctx.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
      if (i + STRIDE >= pts.length) ctx.lineTo(x, y);
    } else {
      ctx.moveTo(px, py);
      ctx.lineTo((px + x) / 2, (py + y) / 2);
    }
    ctx.stroke();
  }
}

// ---------- Fonts ----------

const measure = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
const xhCache = new Map<string, number>();
const widthCache = new Map<string, number>();

/** The x-height of a font as a share of its size. */
function fontXh(family: string): number {
  let r = xhCache.get(family);
  if (r === undefined) {
    measure.font = `100px "${family}"`;
    r = measure.measureText("x").actualBoundingBoxAscent / 100 || 0.45;
    xhCache.set(family, r);
  }
  return r;
}

/** Advance of a character at a font size of 1. */
function fontWidth(family: string, c: string): number {
  const key = `${family}\u0000${c}`;
  let w = widthCache.get(key);
  if (w === undefined) {
    measure.font = `100px "${family}"`;
    w = measure.measureText(c).width / 100;
    widthCache.set(key, w);
  }
  return w;
}

let fontsLoading: Promise<void> | null = null;
export function loadFonts(): Promise<void> {
  fontsLoading ??= Promise.all(FONTS.map((f) => document.fonts.load(`40px "${f.family}"`, "aãçé")))
    .then(() => {
      xhCache.clear();
      widthCache.clear();
    })
    .catch(() => {});
  return fontsLoading;
}

// ---------- The pen ----------

export type Pen = { X: number; slant: number; gap: number; space: number; family: string; xr: number };

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The hand the page writes with now: the chosen font at first, moving toward the person's size,
 * slant and spacing as more of their writing is learned (all of it after four lines).
 */
export function currentPen(): Pen {
  const style = DRAW_LEARNED ? handStyle() : null;
  const t = style ? Math.min(1, style.n / 4) : 0;
  const family = (FONTS[handFont()] ?? FONTS[0])?.family ?? "Kalam";
  return {
    X: lerp(17, clamp(style?.xh ?? 17, 10, 30), t),
    slant: clamp(style?.slant ?? 0, -0.5, 0.5) * t,
    gap: clamp(style?.gap ?? 0.12, -0.2, 0.8),
    space: lerp(0.95, clamp(style?.space ?? 0.95, 0.4, 2.5), t),
    family,
    xr: fontXh(family),
  };
}

/** A steady pseudo-random number in -1..1 for a place in the note, so a redraw looks the same. */
const jitter = (n: number) => {
  const s = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
};

/** A character of the page and its place in the note, or a whole equation, which ends at `to`. */
export type VChar = { c: string; off: number; math?: { tex: string; block: boolean; to: number } };
const endOf = (ch: VChar | undefined) => ch?.math?.to ?? (ch?.off ?? 0) + 1;

/**
 * The space a letter takes. Between two of the person's letters it is their own spacing; next
 * to a font letter, a font-like gap, since font letters carry their spacing in their width.
 */
function advance(pen: Pen, ch: VChar, next: VChar | undefined, size: number): number {
  if (ch.math) return (mathSize(ch.math.tex, ch.math.block)?.w ?? 0) * size;
  const Xs = pen.X * size;
  const g = pickGlyph(ch.c, ch.off);
  if (g) return (g.adv + (next && pickGlyph(next.c, next.off) ? pen.gap : FONT_GAP)) * Xs;
  return fontWidth(pen.family, ch.c) * (Xs / pen.xr);
}
const FONT_GAP = 0.1;

export const wordWidth = (pen: Pen, chars: VChar[], size: number) => chars.reduce((w, ch, i) => w + advance(pen, ch, chars[i + 1], size), 0);
const spaceWidth = (pen: Pen, size: number) => pen.space * pen.X * size;

export function drawWord(ctx: CanvasRenderingContext2D, pen: Pen, chars: VChar[], x: number, base: number, size: number) {
  const Xs = pen.X * size;
  chars.forEach((ch, i) => {
    if (ch.math) {
      x += advance(pen, ch, chars[i + 1], size);
      return;
    }
    const j = jitter(ch.off);
    const g = pickGlyph(ch.c, ch.off);
    if (g) {
      for (const s of g.strokes) {
        const pts: number[] = [];
        for (let i = 0; i < s.length; i += 3) pts.push(x + (s[i] ?? 0) * Xs, base + ((s[i + 1] ?? 0) + j * 0.03) * Xs, s[i + 2] ?? 0.5, 0);
        drawStroke(ctx, pts, INK, size);
      }
      x += advance(pen, ch, chars[i + 1], size);
      return;
    }
    const px = (Xs / pen.xr) * (1 + j * 0.03);
    ctx.save();
    ctx.translate(x, base + j * 0.04 * Xs);
    if (pen.slant) ctx.transform(1, 0, -pen.slant, 1, 0, 0);
    ctx.font = `${px}px "${pen.family}"`;
    ctx.fillStyle = INK;
    ctx.fillText(ch.c, 0, 0);
    ctx.restore();
    x += advance(pen, ch, chars[i + 1], size);
  });
}

/** The equations on the page, for the layer over the canvas. */
export function equationsOf(items: Placed[], pen: Pen): Equation[] {
  return items.flatMap((it) => {
    if (it.kind !== "word") return [];
    let x = it.x;
    return it.chars.flatMap((ch, i) => {
      const at = x;
      x += advance(pen, ch, it.chars[i + 1], it.size);
      return ch.math ? [{ tex: ch.math.tex, block: ch.math.block, x: at, row: it.row, rows: it.rows, size: it.size }] : [];
    });
  });
}

// ---------- Reading the markdown ----------

type Line = { from: number; to: number; chars: VChar[]; size: number; indent: number; blank: boolean; embed?: string };

/** A line that only shows an SVG file: where a drawing is. */
const EMBED_LINE = /^\s*!\[\[([^\]|#]+\.svg)(?:\|[^\]]*)?\]\]\s*$/i;

/** The SVG files a note shows on lines of their own, and where those lines are. */
export function embedLines(doc: string): { name: string; from: number; to: number }[] {
  return readLines(doc).lines.flatMap((l) => (l.embed ? [{ name: l.embed, from: l.from, to: l.to }] : []));
}

const LIST_ITEM = /^\s*([-*+]|\d{1,9}[.)])\s/;

/**
 * The line of the list item that line `n` of the note continues, or -1. In Markdown a line right
 * below an item is part of it, unless it starts something else (an item, a heading, a quote).
 */
export function itemContinued(lines: readonly string[], n: number): number {
  const starts = (l: string) => !l.trim() || /^\s*(#{1,6}\s|>|```|~~~|\$\$|!\[\[)/.test(l);
  const text = lines[n] ?? "";
  if (starts(text) || LIST_ITEM.test(text)) return -1;
  for (let i = n - 1; i >= 0 && !starts(lines[i] ?? ""); i--) if (LIST_ITEM.test(lines[i] ?? "")) return i;
  return -1;
}

const HEADING_SIZE = [1.5, 1.3, 1.15, 1.08, 1.04, 1];

/** The visible characters of one markdown line, each with its place in the note. */
function inline(text: string, base: number, out: VChar[]) {
  let i = 0;
  const push = (from: number, to: number) => {
    for (let k = from; k < to; k++) out.push({ c: text[k] ?? "", off: base + k });
  };
  while (i < text.length) {
    const rest = text.slice(i);
    let m: RegExpMatchArray | null;
    if ((m = rest.match(/^!\[\[[^\]]*\]\]/)) || (m = rest.match(/^!\[[^\]]*\]\([^)]*\)/)) || (m = rest.match(/^<\/?[a-zA-Z][^>]*>/))) {
      i += m[0].length;
    } else if ((m = rest.match(/^\[\[([^\]|#]*)(#[^\]|]*)?(\|([^\]]*))?\]\]/))) {
      const alias = m[4];
      const start = alias !== undefined ? i + m[0].length - 2 - alias.length : i + 2;
      push(start, start + (alias ?? m[1] ?? "").length);
      i += m[0].length;
    } else if ((m = rest.match(/^\[([^\]]+)\]\([^)]*\)/))) {
      push(i + 1, i + 1 + (m[1] ?? "").length);
      i += m[0].length;
    } else if (rest[0] === "`" && (m = rest.match(/^`([^`]+)`/))) {
      push(i + 1, i + m[0].length - 1);
      i += m[0].length;
    } else if ((m = rest.match(/^(\*\*|__|~~|==|`|\*)/))) {
      i += m[0].length;
    } else if (rest[0] === "$" && !/[\p{L}\p{N}\\$]/u.test(text[i - 1] ?? "")) {
      const eq = inlineMath(rest);
      if (eq && mathSize(eq.tex, false)) {
        out.push({ c: "", off: base + i, math: { tex: eq.tex, block: false, to: base + i + eq.raw.length } });
        i += eq.raw.length;
      } else {
        push(i, i + 1);
        i++;
      }
    } else {
      push(i, i + 1);
      i++;
    }
  }
}

/** The equation between `$$` that starts on line `k`, on that line alone or down to a later one. */
function blockMath(raw: string[], k: number): { tex: string; lines: number } | null {
  if (!/^ {0,3}\$\$/.test(raw[k] ?? "")) return null;
  let text = "";
  for (let n = k; n < raw.length; n++) {
    text += `${n > k ? "\n" : ""}${raw[n]}`;
    const m = /^ {0,3}\$\$([\s\S]+?)\$\$[ \t]*$/.exec(text);
    if (m) return { tex: (m[1] ?? "").trim(), lines: n - k + 1 };
    if (n > k && /\$\$/.test(raw[n] ?? "")) return null;
  }
  return null;
}

function readLines(doc: string): { lines: Line[]; bodyStart: number } {
  const lines: Line[] = [];
  let off = 0;
  let bodyStart = 0;
  const raw = doc.split("\n");
  let k = 0;
  if (raw[0] === "---") {
    const end = raw.indexOf("---", 1);
    if (end > 0) {
      for (; k <= end; k++) off += (raw[k] ?? "").length + 1;
      bodyStart = Math.min(off, doc.length);
    }
  }
  let fence = false;
  for (; k < raw.length; k++) {
    const text = raw[k] ?? "";
    const from = off;
    off += text.length + 1;
    const line: Line = { from, to: from + text.length, chars: [], size: 1, indent: 0, blank: false };
    if (/^\s*(```|~~~)/.test(text)) {
      fence = !fence;
      continue;
    }
    if (fence) {
      for (let i = 0; i < text.length; i++) line.chars.push({ c: text[i] ?? "", off: from + i });
      lines.push(line);
      continue;
    }
    const eq = blockMath(raw, k);
    if (eq && mathSize(eq.tex, true)) {
      for (let n = 1; n < eq.lines; n++) off += (raw[++k] ?? "").length + 1;
      line.to = off - 1;
      line.chars.push({ c: "", off: from, math: { tex: eq.tex, block: true, to: line.to } });
      lines.push(line);
      continue;
    }
    const embed = EMBED_LINE.exec(text)?.[1];
    if (embed) {
      lines.push({ ...line, embed });
      continue;
    }
    if (!text.trim() || /^\s*(\*\*\*|---|___)\s*$/.test(text)) {
      line.blank = true;
      lines.push(line);
      continue;
    }
    let i = 0;
    const lead = text.match(/^\s*/)?.[0].length ?? 0;
    line.indent = Math.floor(lead / 2);
    i = lead;
    let m: RegExpMatchArray | null;
    while ((m = text.slice(i).match(/^>\s?/))) {
      line.indent++;
      i += m[0].length;
    }
    if ((m = text.slice(i).match(/^\[![\w-]+\][-+]?\s*/))) i += m[0].length;
    if ((m = text.slice(i).match(/^(#{1,6})\s+/))) {
      line.size = HEADING_SIZE[(m[1]?.length ?? 1) - 1] ?? 1;
      i += m[0].length;
    } else if ((m = text.slice(i).match(/^[-*+]\s+(\[[ xX]\]\s+)?/))) {
      line.chars.push({ c: "•", off: from + i }, { c: " ", off: from + i + 1 });
      i += m[0].length;
    }
    inline(text.slice(i), from + i, line.chars);
    lines.push(line);
  }
  return { lines, bodyStart };
}

// ---------- Layout ----------

/** What the person wrote by hand: where its text is in the note and where its strokes are. */
export type Box = { id: string; from: number; to: number; row: number; x0: number; x1: number };

/** Rows and width something takes on the page. */
export type Area = { row: number; rows: number; x0: number; x1: number };
/**
 * A drawing in the layout: how many rows below the text before it it starts (null when the page
 * never had it), its size, and the area of each of its strokes, rows counted from its first.
 */
export type DrawBox = { gap: number | null; rows: number; x0: number; x1: number; parts: Area[] };

export type Placed =
  | { kind: "drawing"; line: number; row: number; rows: number; x: number; w: number; name: string; end: number; gap: number }
  | { kind: "word"; line: number; row: number; rows: number; x: number; w: number; size: number; chars: VChar[]; end: number }
  | { kind: "box"; line: number; row: number; x: number; w: number; id: string; end: number; dx: number; dy: number };

export type Layout = { items: Placed[]; lines: { to: number; lastRow: number }[]; rows: number; bodyStart: number };

const lastRowOf = (it: Placed) => (it.kind === "box" ? it.row : it.row + it.rows - 1);
/** An equation on lines of its own, where nothing else can be written. */
const isBlock = (it: Placed) => it.kind === "word" && !!it.chars[0]?.math?.block;

/** What the page shows where a drawing's strokes are, or would be. */
export const inTheWay = (items: Placed[], parts: Area[]) =>
  items.filter((it) => parts.some((p) => lastRowOf(it) >= p.row && it.row < p.row + p.rows && it.x < p.x1 && it.x + it.w > p.x0));

/** The last row with something on it, or -1. */
const bottomOf = (items: Placed[]) => items.reduce((m, it) => Math.max(m, lastRowOf(it)), -1);

export function layoutPage(doc: string, boxes: Box[], pen: Pen, drawings: Map<string, DrawBox>): Layout {
  const { lines, bodyStart } = readLines(doc);
  const items: Placed[] = [];
  const lineInfo: Layout["lines"] = [];
  let row = 0;
  /** The row right below the last thing on the page, whatever blank lines follow it in the note. */
  let below = 0;
  let blankBefore = true;
  for (const line of lines) {
    if (line.blank) {
      if (!blankBefore) row++;
      blankBefore = true;
      lineInfo.push({ to: line.to, lastRow: row - 1 });
      continue;
    }
    const li = lineInfo.length;
    const d = line.embed ? drawings.get(line.embed) : undefined;
    if (d && line.embed) {
      // As far below the text before it as it was drawn, even beside it, or on the first row
      // from there where it touches nothing.
      const above = bottomOf(items);
      let at = d.gap === null ? row : Math.max(0, above + d.gap);
      while (at < row && inTheWay(items, d.parts.map((p) => ({ ...p, row: p.row + at }))).length) at++;
      items.push({ kind: "drawing", line: li, row: at, rows: d.rows, x: d.x0, w: d.x1 - d.x0, name: line.embed, end: line.to, gap: at - above });
      lineInfo.push({ to: line.to, lastRow: at + d.rows - 1 });
      row = Math.max(row, at + d.rows);
      below = row;
      // The blank line the note needs after a drawing takes no row: writing right below it stays there.
      blankBefore = true;
      continue;
    }
    const here = boxes.filter((b) => b.from >= line.from && b.to <= line.to).sort((a, b) => a.from - b.from);
    const left = LEFT + line.indent * INDENT;
    let x = left;
    let any = false;
    const space = spaceWidth(pen, line.size);
    const word = (chars: VChar[]) => {
      if (!chars.length) return;
      const w = wordWidth(pen, chars, line.size);
      if (any && x + w > RIGHT && x > left) {
        row++;
        x = left;
      }
      const eq = chars[0]?.math?.block ? mathSize(chars[0].math.tex, true) : null;
      const rows = eq ? Math.max(1, Math.ceil((eq.h - 12) / ROW_H)) : 1;
      if (eq) x = Math.max(LEFT, (PAGE_W - w) / 2);
      items.push({ kind: "word", line: li, row, rows, x, w, size: line.size, chars, end: endOf(chars[chars.length - 1]) });
      row += rows - 1;
      x += w + space;
      any = true;
    };
    const box = (b: Box) => {
      const w = b.x1 - b.x0;
      let at = { row: b.row, x: b.x0 };
      // What was written right below the text stays there, even with a blank line between them in the note.
      if (!any && b.row < row) at = { row: b.row >= below ? b.row : row, x: b.x0 };
      else if (any && (b.row < row || (b.row === row && b.x0 < x - 2))) {
        if (x + w > RIGHT) {
          row++;
          x = left;
        }
        at = { row, x };
      }
      row = at.row;
      items.push({ kind: "box", line: li, row, x: at.x, w, id: b.id, end: b.to, dx: at.x - b.x0, dy: (at.row - b.row) * ROW_H });
      x = at.x + w + space;
      any = true;
    };
    let chars: VChar[] = [];
    let bi = 0;
    for (const ch of line.chars) {
      while (bi < here.length && (here[bi]?.from ?? 0) <= ch.off) {
        word(chars);
        chars = [];
        const b = here[bi++];
        if (b) box(b);
      }
      const inBox = here.some((b) => endOf(ch) > b.from && ch.off < b.to);
      if (inBox) continue;
      if (ch.c === " " || ch.c === "\t") {
        word(chars);
        chars = [];
      } else chars.push(ch);
    }
    word(chars);
    while (bi < here.length) {
      const b = here[bi++];
      if (b) box(b);
    }
    lineInfo.push({ to: line.to, lastRow: row });
    if (any) {
      row++;
      below = row;
      blankBefore = false;
    }
  }
  return { items, lines: lineInfo, rows: row, bodyStart };
}

/**
 * Where text written by hand at (row, x) goes in the note: after whatever the page shows just
 * before that spot, on the same line when it is on the same row, as a new line or paragraph
 * when it is below.
 */
export function insertionFor(layout: Layout, row: number, x: number): { at: number; before: string; after: string } {
  const { items } = layout;
  let prev = -1;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it && (it.row < row || (it.row === row && it.x < x))) prev = i;
  }
  const next = items[prev + 1];
  const gap = (a: number, b: number) => (b - a <= 0 ? " " : b - a === 1 ? "\n" : "\n\n");
  if (prev < 0) return { at: layout.bodyStart, before: "", after: next ? gap(row, next.row) : "" };
  const p = items[prev];
  if (!p) return { at: layout.bodyStart, before: "", after: "" };
  if (p.kind === "drawing" || isBlock(p)) return { at: p.end, before: "\n\n", after: "" };
  if (p.row === row) return { at: p.end, before: " ", after: "" };
  const lastOfLine = !next || next.line !== p.line;
  if (!lastOfLine) return { at: p.end, before: " ", after: "" };
  const line = layout.lines[p.line];
  return { at: line?.to ?? p.end, before: gap(line?.lastRow ?? p.row, row), after: "" };
}

/**
 * Where a drawing made on `rows` rows from `row` goes in the note: a paragraph of its own, after
 * what is above it and beside it, so that nothing already there has to move.
 */
export function drawingInsertion(
  layout: Layout,
  doc: string,
  d: { name: string; row: number; rows: number },
): { at: number; before: string; after: string; line: number; gap: number } {
  const items = layout.items.filter((it) => it.kind !== "drawing" || it.name !== d.name);
  let line = -1;
  for (const it of items) if (it.row < d.row + d.rows) line = Math.max(line, it.line);
  const at = layout.lines[line]?.to ?? layout.bodyStart;
  const rest = doc.slice(at);
  const after = !rest.trim() || rest.startsWith("\n\n") ? "" : rest.startsWith("\n") ? "\n" : "\n\n";
  return { at, before: line < 0 ? "" : "\n\n", after, line, gap: d.row - bottomOf(items.filter((it) => it.line <= line)) };
}

/** How far below what is before `line` in the note a row is. */
export const gapUnder = (items: Placed[], line: number, row: number) => row - bottomOf(items.filter((it) => it.line < line));

/**
 * How far below the text before it each drawing starts, once `own` is where it is now and the
 * ones in `gone` are not there: every other drawing stays on the row it was on.
 */
export function heldGaps(before: Placed[], own: { name: string; line: number; row: number; rows: number } | null, gone: string[] = []): Map<string, number> {
  const was = before.find((it) => it.kind === "drawing" && it.name === own?.name);
  const rest = before.filter((it) => it.kind !== "drawing" || (it.name !== own?.name && !gone.includes(it.name)));
  const out = new Map<string, number>();
  for (const it of rest) {
    if (it.kind !== "drawing") continue;
    const above = rest.filter((o) => o.line < it.line);
    let bottom = bottomOf(above);
    if (own && own.line < it.line) {
      // Text between them moves with the drawing that grew, and this one with the text.
      const text = above.some((o) => o.kind !== "drawing" && o.line > own.line);
      bottom = Math.max(bottom, text && was ? lastRowOf(was) : own.row + own.rows - 1);
    }
    out.set(it.name, it.row - bottom);
  }
  return out;
}
