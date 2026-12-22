import { invoke } from "@tauri-apps/api/core";
import type { EditorState, TransactionSpec } from "@codemirror/state";
import { icon } from "./icons";
import { fingersOn, fingerWrites } from "./inkTouch";
import { isIos, keys } from "./keys";
import { lateSave, onSaveAll } from "./saves";
import { inkEffects, inkRanges } from "./editor";
import { forgetHand, handFont, handStats, learnLine, loadHand, onHandChange, setHandFont } from "./hand";
import { equationLayer, loadMath, mathReady } from "./inkMath";
import {
  type Box,
  FONTS,
  INK,
  type Layout,
  PAGE_W,
  type Placed,
  ROW_H,
  STRIDE,
  TOP,
  baselineOf,
  currentPen,
  drawStroke,
  drawWord,
  drawingInsertion,
  embedLines,
  equationsOf,
  gapUnder,
  heldGaps,
  insertionFor,
  inTheWay,
  itemContinued,
  layoutPage,
  loadFonts,
} from "./inkWrite";
import { showMenu } from "./ui";
import { noteNames, teachWords } from "./ownWords";
import { openTeach } from "./inkTeach";
import { feltStroke } from "./inkTouches";
import { type Bounds, boundsOf, isHead, looksDrawn, near, rowsOf, runsOf, shapeOf, strokeOf, surrounded } from "./inkDraw";
import { type Drawing, type DrawingFiles, Drawings, type DrawnStroke } from "./inkDrawings";
import { brush, finishStroke, PenPath, setBrush, speedPressure, Stabilizer, unstep } from "./brush";

/**
 * The ink page: a white ruled sheet to write on with a mouse or a pen tablet, beside the note
 * or in its place. Each row of the ruling is one line of text. After every stroke the row is
 * read by Perpetual's own handwriting model (htr.rs), which reads the pen's path on every
 * system, and its text replaces what that row wrote in the note before, so the words fill in
 * letter by letter. The model decides where words break. What came from handwriting is
 * underlined in blue in the note. On macOS, `localStorage["perpetual.inkEngine"] = "vision"`
 * reads with Apple Vision instead (ink.rs), to compare the two.
 *
 * The rest of the note is written on the page too, by hand (inkWrite.ts): in one of three
 * handwriting fonts at first, and more and more in the person's own letters as the page learns
 * them from what they write (hand.ts). When the person edits a handwritten stretch in the note,
 * that stretch is theirs: their strokes give way to the note's text, written like the rest, and
 * new strokes on the same row start a new stretch.
 *
 * The strokes are kept with the text they became: what the page learns the handwriting from.
 *
 * What is drawn and not written (inkDraw.ts tells them apart by shape) goes to a drawing: an SVG
 * file beside the note, embedded where it was drawn (inkDrawings.ts). Two kinds of line stay with
 * the text: an arrow in a line of writing is read as "→", and what is drawn over text, such as a
 * circle around a word, stays on that word and moves with it. Holding the pen still at the
 * end of a line, an arrow or a shape straightens it. The bar offers to switch the last thing made
 * between text and drawing, for when the page took it for the other.
 */

export type InkMode = "off" | "ink" | "split";

/** Rendered for Apple Vision at this many pixels per page unit. */
const READ_SCALE = 2;

/** Which recognizer reads the rows: Perpetual's own model, or Apple Vision to compare (macOS). */
const ENGINE: "own" | "vision" = localStorage.getItem("perpetual.inkEngine") === "vision" ? "vision" : "own";

/**
 * One stroke, pen down to pen up. `pts` is flat, four numbers a point: x and y in page units,
 * pressure 0 to 1, and milliseconds since the stroke began. `at` is when it began (epoch ms).
 * `pts` is what the brush drew; `pen` is where the pen went, which is what gets read (strokes
 * from before it was kept have only `pts`). A `mark` is a line on the text, such as an underline:
 * it stays on the page and is not read.
 */
type Stroke = { id: string; seg: string; row: number; at?: number; pts: number[]; pen?: number[]; mark?: boolean };
/** A stretch written by hand: its row, its text, where it is in the note, and its words on the page. */
type Seg = {
  id: string;
  row: number;
  text: string;
  from?: number;
  to?: number;
  detached?: boolean;
  words?: { x0: number; x1: number }[] | null;
  /**
   * Set when the strokes are not text but lie on typed text: the word's left on the page. `text`
   * is then the word, which the strokes follow.
   */
  on?: number;
  /** The dot or box the line starts with on the page, which the note has as "- " or "- [ ] ". */
  bullet?: string;
  /** Set when the blank line before it in the note was put there to end a list (see leaveList). */
  apart?: boolean;
};

/** A dot or a box drawn before a line, as Markdown writes a list and its tasks. */
const LISTS: Record<string, string> = { "•": "- ", "☐": "- [ ] ", "☑": "- [x] ", "☒": "- [x] " };
/** `gaps`: for each drawing of the note, by file name, how many rows below the text before it it starts. */
type InkNote = { strokes: Stroke[]; segs: Seg[]; gaps?: Record<string, number> };
type Store = { version: 2; notes: Record<string, InkNote> };

let store: Store = { version: 2, notes: {} };
let storeRoot: string | null = null;

export async function loadInk(root: string | null) {
  await save.now();
  storeRoot = root;
  store = { version: 2, notes: {} };
  if (!root) return;
  try {
    const raw = await invoke<string | null>("ink_load", { root });
    const saved = raw ? (JSON.parse(raw) as Store) : null;
    if (saved?.version === 2) store = saved;
  } catch {
    store = { version: 2, notes: {} };
  }
}

const save = lateSave(600, () => (storeRoot ? invoke("ink_save", { root: storeRoot, data: JSON.stringify(store) }) : Promise.resolve()));
const persist = () => save.soon();

const noteOf = (rel: string): InkNote => (store.notes[rel] ??= { strokes: [], segs: [] });

/** Follows renamed notes and folders. */
export function moveInk(moves: Map<string, string>) {
  let changed = false;
  for (const [from, to] of moves) {
    const n = store.notes[from];
    if (!n) continue;
    store.notes[to] = n;
    delete store.notes[from];
    changed = true;
  }
  if (changed) persist();
}

/** Remembers where the handwritten stretches are, so they are underlined again next time. */
export function captureInk(rel: string, state: EditorState) {
  const n = store.notes[rel];
  if (!n) return;
  const ranges = new Map(inkRanges(state).map((r) => [r.id, r]));
  for (const s of n.segs) {
    const r = ranges.get(s.id);
    // The word a mark lies on may have been corrected: the mark stays on it.
    if (r && s.on !== undefined) s.text = state.doc.sliceString(r.from, r.to);
    if (r && state.doc.sliceString(r.from, r.to) === s.text) {
      s.from = r.from;
      s.to = r.to;
    } else if (s.text) {
      s.detached = true;
      delete s.from;
      delete s.to;
    }
  }
  persist();
}

/** Whether anything of the note was written or drawn by hand. */
export const hasInk = (rel: string) => {
  const n = store.notes[rel];
  return !!n && (n.strokes.length > 0 || Object.keys(n.gaps ?? {}).length > 0);
};

/** The effects that underline a note's handwritten stretches when it is opened. */
export function inkMarksFor(rel: string, state: EditorState): TransactionSpec | null {
  const n = store.notes[rel];
  if (!n?.segs.length) return null;
  const doc = state.doc.toString();
  const effects = [];
  for (const s of n.segs) {
    if (s.detached || !s.text) continue;
    let from = s.from ?? -1;
    if (from < 0 || doc.slice(from, from + s.text.length) !== s.text) from = s.text.length >= 2 ? doc.indexOf(s.text) : -1;
    if (from < 0) {
      s.detached = true;
      continue;
    }
    effects.push(inkEffects.set.of({ id: s.id, from, to: from + s.text.length, own: s.on !== undefined }));
  }
  return effects.length ? { effects } : null;
}

/** The handwritten stretches still as written, for underlining the reading view. */
export const inkTexts = (rel: string) =>
  (store.notes[rel]?.segs ?? [])
    .filter((s) => !s.detached && s.on === undefined)
    // The reading view shows a list's mark as a bullet, outside the text.
    .map((s) => s.text.replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s+/, ""))
    .filter((t) => t.length >= 2);

/** Underlines the handwritten stretches in rendered HTML (reading view). */
export function markInkInHtml(root: HTMLElement, texts: string[]) {
  for (const text of texts) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const at = node.data.indexOf(text);
      if (at < 0 || node.parentElement?.closest(".ink-mark")) continue;
      const mid = node.splitText(at);
      mid.splitText(text.length);
      const span = document.createElement("span");
      span.className = "ink-mark";
      mid.replaceWith(span);
      span.append(mid);
      break;
    }
  }
}

// ---------- Recognition ----------

type Reading = { text: string; chars: { i: number; x: number; w: number }[] };

/** Each word's left and right on the page, from the recognizer's boxes; null when one is missing. */
function wordBoxes(r: Reading, ox: number, scale: number): { x0: number; x1: number }[] | null {
  const out: { x0: number; x1: number }[] = [];
  const chars = [...r.text];
  let i = 0;
  while (i < chars.length) {
    if (/\s/.test(chars[i] ?? " ")) {
      i++;
      continue;
    }
    const start = i;
    while (i < chars.length && !/\s/.test(chars[i] ?? " ")) i++;
    const boxes = r.chars.filter((b) => b.i >= start && b.i < i);
    if (!boxes.length) return null;
    out.push({
      x0: ox + Math.min(...boxes.map((b) => b.x)) / scale,
      x1: ox + Math.max(...boxes.map((b) => b.x + b.w)) / scale,
    });
  }
  return out;
}

/** Open ink pages, to write a note again on them when it changes. */
const pages = new Set<() => void>();

/** How many times bigger than the screen the page is, the same for every note until the app closes. */
let zoom = 1;
const MAX_ZOOM = 4;
export function inkNoteChanged() {
  for (const redo of pages) redo();
}

let warm: Promise<unknown> | null = null;
let warmDone = false;

/**
 * Loads the recognizer as soon as the page opens, before anyone writes. Perpetual's model loads
 * in milliseconds. Vision's first recognition after the computer starts takes up to half a
 * minute, and only a real image of a word warms it (a tiny blank one is refused before loading).
 */
function warmUp(): Promise<unknown> {
  if (!warm && ENGINE === "own") {
    warm = invoke("ink_read_warm")
      .catch(() => null)
      .then(() => {
        warmDone = true;
      });
  }
  if (!warm) {
    const c = document.createElement("canvas");
    c.width = 320;
    c.height = 110;
    const ctx = c.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = "#111";
      ctx.font = "italic 64px Georgia, serif";
      ctx.fillText("notes", 24, 76);
    }
    warm = invoke("ink_recognize", { pngBase64: c.toDataURL("image/png"), languages: ["pt-BR", "en-US"], words: [] })
      .catch(() => null)
      .then(() => {
        warmDone = true;
      });
  }
  return warm;
}

/** The strokes as a black-on-white image for the recognizer, and the page point at its top left. */
function renderForReading(strokes: Stroke[]): { png: string; ox: number; oy: number } | null {
  if (!strokes.length) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const s of strokes)
    for (let i = 0; i < s.pts.length; i += STRIDE) {
      const x = s.pts[i] ?? 0;
      const y = s.pts[i + 1] ?? 0;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  const pad = 18;
  const c = document.createElement("canvas");
  c.width = Math.ceil((x1 - x0 + pad * 2) * READ_SCALE);
  c.height = Math.ceil((Math.max(y1 - y0, ROW_H * 0.6) + pad * 2) * READ_SCALE);
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.setTransform(READ_SCALE, 0, 0, READ_SCALE, (pad - x0) * READ_SCALE, (pad - y0) * READ_SCALE);
  // Recognition reads an even line: hairline ends and light touches are thickened, so the brush's
  // look never changes what the page reads.
  for (const s of strokes) drawStroke(ctx, s.pts.map((v, i) => (i % STRIDE === 2 ? Math.max(v, 0.45) : v)), "#111", 1);
  return { png: c.toDataURL("image/png"), ox: x0 - pad, oy: y0 - pad };
}

// ---------- The page ----------

export type InkHost = {
  /** The note's editor state now. */
  state: () => EditorState | null;
  /** Applies a change to the note, in the editor when it is on screen. */
  apply: (spec: TransactionSpec) => void;
  /** The language the note is written in ("Portuguese", "English"), when known. */
  language: () => string | undefined;
  /** The note's drawings, files beside it. */
  drawings: DrawingFiles;
};

let uid = 0;
const newId = () => `${Date.now().toString(36)}${(++uid).toString(36)}`;

const spanX = (pts: number[]) => {
  let x0 = Infinity;
  let x1 = -Infinity;
  for (let i = 0; i < pts.length; i += STRIDE) {
    x0 = Math.min(x0, pts[i] ?? 0);
    x1 = Math.max(x1, pts[i] ?? 0);
  }
  return [x0, x1] as const;
};

/**
 * A shaky handwritten loop drawn through the brush, so the settings can be judged before writing.
 * The tremor is fixed (a seeded wobble), so the sample changes only with the settings.
 */
function drawSample(c: HTMLCanvasElement, b: ReturnType<typeof brush>) {
  const g = c.getContext("2d");
  if (!g) return;
  const scale = c.width / 220;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.setTransform(scale, 0, 0, scale, 0, 0);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
  const stab = new Stabilizer(b.stabilize);
  const raw: number[] = [];
  const n = 150;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const x = 14 + t * 190 + Math.sin(t * Math.PI * 6) * 9;
    const y = 30 - Math.cos(t * Math.PI * 6) * 14 + t * 2;
    const [sx, sy] = stab.push(x + rnd() * 1.6, y + rnd() * 1.6);
    const speed = Math.abs(Math.cos(t * Math.PI * 6));
    raw.push(sx, sy, b.pressure ? 0.25 + 0.6 * (1 - speed) * (0.6 + 0.4 * Math.sin(t * Math.PI)) : 0.5, i * 8);
  }
  for (const [x, y] of stab.flush()) raw.push(x, y, raw[raw.length - 2] ?? 0.5, n * 8);
  drawStroke(g, finishStroke(raw, b), INK, 1);
}

export function createInkPage(rel: string, host: InkHost): { el: HTMLElement; destroy: () => void } {
  const note = noteOf(rel);
  const el = document.createElement("div");
  el.className = "markdown-sizer paper ink-sheet";
  const bar = document.createElement("div");
  bar.className = "ink-bar";
  const tool = (name: string, title: string, iconName: Parameters<typeof icon>[0]) => {
    const b = document.createElement("button");
    b.className = `ink-tool is-${name}`;
    b.title = title;
    b.innerHTML = icon(iconName);
    bar.append(b);
    return b;
  };
  const penBtn = tool("pen", "Pen", "pencil");
  const drawBtn = tool("draw", "Draw: nothing is read as text. Hold the pen still at the end to straighten a shape", "shapes");
  const eraseBtn = tool("eraser", "Eraser: touch a stroke to remove it", "eraser");
  const undoBtn = tool("undo", keys("Undo the last stroke (⌘Z)"), "undo");
  const brushBtn = tool("brush", "Brush: stabilization and pressure", "brush");
  brushBtn.onclick = () => openBrushPanel(brushBtn);
  const fingerBtn = tool("finger", "", "hand");
  fingerBtn.hidden = navigator.maxTouchPoints === 0;
  const fontBtns = FONTS.map((f, i) => {
    const b = document.createElement("button");
    b.className = "ink-font";
    b.textContent = "Aa";
    b.style.fontFamily = `"${f.family}"`;
    b.title = `Write the note in ${f.label} (${f.hint.toLowerCase()}) until the page knows your letters`;
    b.onclick = () => setHandFont(i);
    if (i === 0) b.classList.add("is-first");
    bar.append(b);
    return b;
  });
  const status = document.createElement("span");
  status.className = "ink-status";
  const handBtn = document.createElement("button");
  handBtn.className = "ink-hand";
  handBtn.title = "The page collects your letters, size and slant from what you write, to write the note in your hand later";
  handBtn.onclick = () => {
    const b = handBtn.getBoundingClientRect();
    showMenu(b.left, b.bottom + 4, [
      { label: "Teach the page your handwriting", run: openTeach },
      { label: "Forget my handwriting", danger: true, run: forgetHand },
    ]);
  };
  const flipBtn = document.createElement("button");
  flipBtn.className = "ink-flip";
  flipBtn.hidden = true;
  bar.append(status, flipBtn, handBtn);
  const surface = document.createElement("div");
  surface.className = "ink-surface";
  const canvas = document.createElement("canvas");
  canvas.className = "ink-canvas";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "Handwriting page");
  const equations = equationLayer();
  surface.append(canvas, equations.el);
  el.append(bar, surface);
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;

  /** The brush settings, under the brush button, with a sample line that redraws as they change. */
  function openBrushPanel(anchor: HTMLElement) {
    document.querySelector(".ink-brush-panel")?.remove();
    const panel = document.createElement("div");
    panel.className = "ink-brush-panel";
    panel.innerHTML = `
      <canvas class="ink-brush-sample" width="440" height="110"></canvas>
      <label class="ink-brush-row"><span>Stabilization</span><b class="ink-brush-value"></b></label>
      <input type="range" min="0" max="10" step="1" class="ink-brush-range">
      <label class="ink-brush-check"><input type="checkbox" data-k="pressure"><span>Thinner where you press lighter</span></label>
      <label class="ink-brush-check"><input type="checkbox" data-k="taper"><span>Tapered ends</span></label>`;
    const sample = panel.querySelector("canvas") as HTMLCanvasElement;
    const range = panel.querySelector(".ink-brush-range") as HTMLInputElement;
    const value = panel.querySelector(".ink-brush-value") as HTMLElement;
    const sync = () => {
      const b = brush();
      range.value = String(b.stabilize);
      value.textContent = b.stabilize === 0 ? "Off" : String(b.stabilize);
      for (const c of panel.querySelectorAll<HTMLInputElement>("input[type=checkbox]")) c.checked = !!b[c.dataset.k as "pressure" | "taper"];
      drawSample(sample, b);
    };
    range.oninput = () => {
      setBrush({ stabilize: Number(range.value) });
      sync();
    };
    for (const c of panel.querySelectorAll<HTMLInputElement>("input[type=checkbox]"))
      c.onchange = () => {
        setBrush({ [c.dataset.k as string]: c.checked });
        sync();
      };
    document.body.append(panel);
    const r = anchor.getBoundingClientRect();
    panel.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - panel.offsetWidth - 8))}px`;
    panel.style.top = `${r.bottom + 6}px`;
    sync();
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key !== "Escape" : panel.contains(e.target as Node) || anchor.contains(e.target as Node)) return;
      panel.remove();
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", close, true);
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", close, true);
  }

  const syncBar = () => {
    fontBtns.forEach((b, i) => b.classList.toggle("is-on", i === handFont()));
    fingerBtn.classList.toggle("is-on", fingerWrites());
    fingerBtn.title = fingerWrites() ? "Your finger writes, two fingers scroll" : "Your finger scrolls, only the pen writes";
    const { letters } = handStats();
    handBtn.textContent = letters ? `Your hand: ${letters} ${letters === 1 ? "letter" : "letters"}` : "Learning your hand";
  };

  let using: "pen" | "draw" | "erase" = "pen";
  const setTool = (t: typeof using) => {
    using = t;
    penBtn.classList.toggle("is-on", t === "pen");
    drawBtn.classList.toggle("is-on", t === "draw");
    eraseBtn.classList.toggle("is-on", t === "erase");
    canvas.classList.toggle("is-erasing", t === "erase");
  };
  penBtn.onclick = () => setTool("pen");
  drawBtn.onclick = () => setTool("draw");
  eraseBtn.onclick = () => setTool("erase");
  setTool("pen");

  const say = (text: string) => (status.textContent = text);
  /** Offers to switch the last thing made between text and drawing. */
  const offer = (label: string, run: () => void) => {
    flipBtn.hidden = false;
    flipBtn.textContent = label;
    flipBtn.onclick = () => {
      flipBtn.hidden = true;
      run();
    };
  };
  const LOADING = "Loading handwriting recognition, the first time takes a moment...";
  if (!warmDone) say(LOADING);
  void warmUp().then(() => status.textContent === LOADING && say(""));

  // ---------- Layout: the note written on the page ----------

  /** CSS pixels per page unit. */
  let k = 1;
  /** With zoom, how much of the page is off the screen to the left, in screen pixels. */
  let panX = 0;
  let rows = 12;
  let layout: Layout | null = null;
  /** Segments whose strokes are on the page: written and still in the note, or still being read. */
  let visible = new Set<string>();
  /** The drawings on the page, by file name. */
  let shown = new Map<string, Drawing>();
  const drawings = new Drawings(
    host.drawings,
    (note.gaps ??= {}),
    () => schedule(),
    (e) => say(String(e)),
  );
  const drawBoxes = (doc: string) => {
    shown = drawings.shown(embedLines(doc).map((l) => l.name));
    return new Map(
      [...shown.values()].map((d) => {
        const { x0, x1 } = boundsOf(d.strokes.map((s) => s.pts));
        const parts = areasOf(d.strokes).map((p) => ({ ...p, row: p.row - d.row }));
        return [d.name, { gap: drawings.gap(d.name), rows: d.rows, x0, x1, parts }] as const;
      }),
    );
  };
  const areasOf = (strokes: { pts: number[] }[]) =>
    strokes.map(({ pts }) => {
      const b = boundsOf([pts]);
      return { ...rowsOf(b), x0: b.x0, x1: b.x1 };
    });
  const layoutNow = (state: EditorState) => {
    const doc = state.doc.toString();
    return layoutPage(doc, boxesFor(state).boxes, currentPen(), drawBoxes(doc));
  };

  function boxesFor(state: EditorState): { boxes: Box[]; live: Set<string> } {
    const ranges = inkRanges(state);
    const boxes: Box[] = [];
    const live = new Set<string>();
    for (const seg of note.segs) {
      if (seg.detached) continue;
      if (seg.on !== undefined) {
        if (ranges.some((x) => x.id === seg.id)) live.add(seg.id);
        continue;
      }
      if (!seg.text) {
        live.add(seg.id);
        continue;
      }
      const r = ranges.find((x) => x.id === seg.id && !x.own);
      if (!r || state.doc.sliceString(r.from, r.to) !== seg.text) continue;
      let x0 = Infinity;
      let x1 = -Infinity;
      for (const s of note.strokes)
        if (s.seg === seg.id && !s.mark) {
          const [a, b] = spanX(s.pts);
          x0 = Math.min(x0, a);
          x1 = Math.max(x1, b);
        }
      if (!Number.isFinite(x0)) continue;
      boxes.push({ id: seg.id, from: r.from, to: r.to, row: seg.row, x0, x1 });
      live.add(seg.id);
    }
    return { boxes, live };
  }

  /** Moves a handwritten stretch that the text before it pushed into. */
  function moveSeg(id: string, dx: number, dy: number) {
    const seg = note.segs.find((s) => s.id === id);
    if (!seg) return;
    const dr = Math.round(dy / ROW_H);
    seg.row += dr;
    if (seg.words) seg.words = seg.words.map((w) => ({ x0: w.x0 + dx, x1: w.x1 + dx }));
    for (const s of note.strokes) {
      if (s.seg !== id) continue;
      s.row += dr;
      for (const pts of s.pen ? [s.pts, s.pen] : [s.pts])
        for (let i = 0; i < pts.length; i += STRIDE) {
          pts[i] = Math.round(((pts[i] ?? 0) + dx) * 10) / 10;
          pts[i + 1] = Math.round(((pts[i + 1] ?? 0) + dy) * 10) / 10;
        }
    }
  }

  function relayout() {
    const state = host.state();
    if (!state || !el.isConnected) return;
    if (!mathReady(state.doc.toString())) {
      void loadMath().then(schedule, (e) => say(String(e)));
      return;
    }
    layout = layoutNow(state);
    visible = boxesFor(state).live;
    let moved = false;
    for (const it of layout.items) {
      const d = it.kind === "drawing" ? shown.get(it.name) : undefined;
      if (!d || it.kind !== "drawing" || (it.row === d.row && it.gap === drawings.gap(d.name))) continue;
      drawings.move(d, it.row);
      drawings.setGap(d.name, it.gap);
      moved = true;
    }
    for (const r of inkRanges(state)) {
      const seg = note.segs.find((s) => s.id === r.id);
      if (seg?.on === undefined) continue;
      const word = layout.items.find((it) => it.kind === "word" && it.chars.some((c) => c.off >= r.from && c.off < r.to));
      if (!word || (word.row === seg.row && Math.abs(word.x - seg.on) < 0.5)) continue;
      const dx = word.x - seg.on;
      seg.on = word.x;
      moveSeg(seg.id, dx, (word.row - seg.row) * ROW_H);
      moved = true;
    }
    for (const it of layout.items)
      if (it.kind === "box" && (it.dx || it.dy)) {
        moveSeg(it.id, it.dx, it.dy);
        moved = true;
      }
    if (moved) persist();
    syncBar();
    fit();
    equations.show(equationsOf(layout.items, currentPen()), k);
    redraw();
  }

  let scheduled = 0;
  const schedule = () => {
    if (scheduled) return;
    scheduled = requestAnimationFrame(() => {
      scheduled = 0;
      relayout();
    });
  };
  pages.add(schedule);
  const offHand = onHandChange(schedule);
  const offSave = onSaveAll(() => drawings.flush());
  void Promise.all([loadFonts(), loadHand()]).then(schedule);

  /**
   * The canvas covers only the visible part of the page (it sticks under the bar as the view
   * scrolls); the page's full height is the height of the surface behind it.
   */
  function fit() {
    const seen = el.clientWidth;
    if (!seen) return;
    const w = seen * zoom;
    panX = Math.min(Math.max(0, panX), w - seen);
    surface.style.width = `${w}px`;
    surface.style.marginLeft = `${-panX}px`;
    canvas.style.width = `${seen}px`;
    canvas.style.marginLeft = `${panX}px`;
    k = w / PAGE_W;
    const lastStroke = Math.max(0, ...note.strokes.map((s) => s.row), ...[...shown.values()].map((d) => d.row + d.rows - 1));
    const view = window.innerHeight;
    rows = Math.max((layout?.rows ?? 0) + 6, lastStroke + 6, Math.ceil(view / (ROW_H * k)));
    const h = (TOP + rows * ROW_H) * k;
    surface.style.height = `${h}px`;
    const ch = Math.min(h, view);
    canvas.style.height = `${ch}px`;
    const dpr = window.devicePixelRatio || 1;
    const bw = Math.round(seen * dpr);
    const bh = Math.round(ch * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
  }

  /** Page units from the top of the page to the top of the canvas. */
  const viewTop = () => (canvas.getBoundingClientRect().top - surface.getBoundingClientRect().top) / k;
  const toPageSpace = () => {
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(k * dpr, 0, 0, k * dpr, -panX * dpr, -viewTop() * k * dpr);
  };

  /** Two fingers on the page: `by` times bigger around a point of the screen, and moved with them. */
  function movePage(dx: number, dy: number, by: number, x: number, y: number) {
    const view = el.closest(".view-content");
    const old = zoom;
    zoom = Math.min(MAX_ZOOM, Math.max(1, zoom * by));
    const grew = zoom / old;
    const at = x - el.getBoundingClientRect().left;
    const down = y - surface.getBoundingClientRect().top;
    panX = (panX + at) * grew - at - dx;
    fit();
    if (grew !== 1 && layout) equations.show(equationsOf(layout.items, currentPen()), k);
    view?.scrollBy(0, down * (grew - 1) - dy);
    redraw();
  }

  function redraw() {
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    toPageSpace();
    const top = viewTop();
    const bottom = top + canvas.height / dpr / k;
    ctx.strokeStyle = "rgba(40, 90, 170, 0.13)";
    ctx.lineWidth = 1 / k;
    for (let r = 1; r <= rows; r++) {
      const y = TOP + r * ROW_H;
      if (y < top - 2 || y > bottom + 2) continue;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(PAGE_W, y);
      ctx.stroke();
    }
    if (layout) {
      const pen = currentPen();
      for (const it of layout.items) {
        if (it.kind !== "word") continue;
        const base = baselineOf(it.row);
        if (base + ROW_H < top || base - ROW_H * 2 > bottom) continue;
        drawWord(ctx, pen, it.chars, it.x, base, it.size);
      }
    }
    for (const s of note.strokes) {
      if (!visible.has(s.seg)) continue;
      if (TOP + (s.row + 2) * ROW_H < top || TOP + (s.row - 1) * ROW_H > bottom) continue;
      drawStroke(ctx, s.pts, INK, 1);
    }
    for (const d of shown.values()) {
      if (TOP + (d.row + d.rows + 1) * ROW_H < top || TOP + (d.row - 1) * ROW_H > bottom) continue;
      for (const s of d.strokes) drawStroke(ctx, s.pts, INK, 1);
    }
    if (current) drawStroke(ctx, current, INK, 1);
  }

  const toPage = (e: PointerEvent) => {
    const b = surface.getBoundingClientRect();
    if (Math.abs(b.width / PAGE_W - k) > 0.001) {
      fit();
      redraw();
    }
    return [(e.clientX - b.left) / k, (e.clientY - b.top) / k];
  };
  // A pen's own pressure when it has one; otherwise speed stands in, smoothed so the width
  // swells and thins gradually instead of jumping with every uneven mouse event.
  let simulated = 0.6;
  let lastMove: { x: number; y: number; t: number } | null = null;
  const pressure = (e: PointerEvent, x: number, y: number) => {
    if (!pen.pressure) return 0.5;
    if (e.pointerType === "pen" && e.pressure > 0) return e.pressure;
    if (lastMove) {
      const dt = Math.max(1, e.timeStamp - lastMove.t);
      const speed = Math.hypot(x - lastMove.x, y - lastMove.y) / dt;
      simulated += (speedPressure(speed) - simulated) * 0.18;
    }
    lastMove = { x, y, t: e.timeStamp };
    return simulated;
  };
  const rowOf = (pts: number[]) => {
    let sum = 0;
    let n = 0;
    for (let i = 1; i < pts.length; i += STRIDE) {
      sum += pts[i] ?? 0;
      n++;
    }
    return Math.max(0, Math.floor((sum / Math.max(1, n) - TOP) / ROW_H));
  };

  // ---------- Recognition and the note ----------

  const pending = new Map<string, boolean>();
  const running = new Set<string>();
  const learnTimers = new Map<string, number>();

  /** Once the person has stopped writing on a stretch for a moment, it is a whole line: learns from it. */
  function learnSoon(seg: Seg) {
    clearTimeout(learnTimers.get(seg.id));
    learnTimers.set(
      seg.id,
      window.setTimeout(() => {
        if (running.has(seg.id) || seg.detached || !seg.text || !visible.has(seg.id)) return;
        leaveList(seg);
        const strokes = note.strokes.filter((s) => s.seg === seg.id && !s.mark).map((s) => s.pts);
        if (!seg.bullet) {
          learnLine(`${rel}#${seg.id}`, seg.text, strokes, seg.words ?? null);
          return;
        }
        // The dot or box before the line is not one of its letters.
        const [dot, first] = seg.words ?? [];
        if (!dot || !first) return;
        const edge = (dot.x1 + first.x0) / 2;
        const letters = strokes.filter((pts) => {
          const [x0, x1] = spanX(pts);
          return (x0 + x1) / 2 > edge;
        });
        learnLine(`${rel}#${seg.id}`, seg.text.replace(/^- (\[[ x]\] )?/, ""), letters, seg.words?.slice(1) ?? null);
      }, 1500),
    );
  }

  function recognize(seg: Seg) {
    if (running.has(seg.id)) {
      pending.set(seg.id, true);
      return;
    }
    running.add(seg.id);
    const strokes = note.strokes.filter((s) => s.seg === seg.id && !s.mark);
    const lang = host.language();
    const languages = lang === "English" ? ["en-US", "pt-BR"] : ["pt-BR", "en-US"];
    const done = () => {
      running.delete(seg.id);
      if (pending.get(seg.id)) {
        pending.delete(seg.id);
        recognize(seg);
      }
    };
    if (!strokes.length) {
      place(seg, "");
      done();
      return;
    }
    say(warmDone ? "Reading..." : LOADING);
    const readRow = (some: Stroke[]): Promise<{ r: Reading; ox: number; scale: number } | null> => {
      if (ENGINE === "own")
        return teachWords()
          .then(() => invoke<Reading>("ink_read", { strokes: some.map((s) => s.pen ?? s.pts), baseline: baselineOf(seg.row), rowH: ROW_H }))
          .then((r) => ({ r, ox: 0, scale: 1 }));
      const image = renderForReading(some);
      if (!image) return Promise.resolve(null);
      return invoke<Reading>("ink_recognize", { pngBase64: image.png, languages, words: noteNames() }).then((r) => ({ r, ox: image.ox, scale: READ_SCALE }));
    };
    void warmUp()
      .then(() => readRow(strokes))
      .then(
        (got) => {
          if (!got) return;
          const clean = got.r.text.replace(/\s+/g, " ").trim();
          if (clean || !strokes.length) place(seg, clean);
          seg.words = clean ? wordBoxes(got.r, got.ox, got.scale) : null;
          say(clean ? `“${clean}”` : "");
          if (clean) learnSoon(seg);
          if (clean && using === "pen") offer("Keep as a drawing", () => toDrawing(seg));
        },
        (e) => say(String(e)),
      )
      .finally(done);
  }

  /** The person edited or deleted the stretch: it is theirs now, no longer underlined or rewritten. */
  function detach(seg: Seg) {
    seg.detached = true;
    const state = host.state();
    const r = state ? inkRanges(state).find((x) => x.id === seg.id) : undefined;
    host.apply({ effects: r ? inkEffects.set.of({ ...r, own: true }) : inkEffects.drop.of(seg.id) });
    persist();
    schedule();
  }

  /** Writes a segment's text into the note: in place of its old text, or where its strokes sit among the note's lines. */
  function place(seg: Seg, read: string) {
    const state = host.state();
    if (!state || seg.detached) return;
    let text = read;
    /** Writes the line's dot or box as a list, when the stretch starts its line in the note. */
    const asList = (startsLine: boolean) => {
      const m = /^([•☐☑☒])\s+(?=\S)/.exec(read);
      seg.bullet = startsLine ? m?.[1] : undefined;
      if (m && startsLine) text = (LISTS[m[1] ?? ""] ?? "") + read.slice(m[0].length);
    };
    const ranges = inkRanges(state);
    const mine = ranges.find((r) => r.id === seg.id && !r.own);
    if (mine) {
      if (state.doc.sliceString(mine.from, mine.to) !== seg.text) {
        detach(seg);
        return;
      }
      asList(mine.from === state.doc.lineAt(mine.from).from);
      if (!text) {
        // Every stroke of the stretch is gone: so is its text, with the break before it.
        const before = state.doc.sliceString(Math.max(0, mine.from - 2), mine.from);
        const cut = before.endsWith("\n\n") ? 2 : before.endsWith("\n") || before.endsWith(" ") ? 1 : 0;
        host.apply({ changes: { from: mine.from - cut, to: mine.to, insert: "" }, effects: inkEffects.drop.of(seg.id) });
      } else if (text !== seg.text) {
        host.apply({ changes: { from: mine.from, to: mine.to, insert: text }, effects: inkEffects.set.of({ id: seg.id, from: mine.from, to: mine.from + text.length }) });
      }
      seg.text = text;
      persist();
      schedule();
      return;
    }
    if (seg.text) {
      // Its text was deleted in the note: the note wins.
      detach(seg);
      return;
    }
    if (!text) return;
    const fresh = layoutNow(state);
    let x0 = Infinity;
    for (const s of note.strokes) if (s.seg === seg.id) x0 = Math.min(x0, spanX(s.pts)[0]);
    const ins = insertionFor(fresh, seg.row, Number.isFinite(x0) ? x0 : 0);
    const start = ins.at + ins.before.length;
    asList(ins.before ? ins.before.endsWith("\n") : ins.at === state.doc.lineAt(ins.at).from);
    host.apply({
      changes: { from: ins.at, insert: ins.before + text + ins.after },
      effects: inkEffects.set.of({ id: seg.id, from: start, to: start + text.length }),
    });
    seg.text = text;
    persist();
    schedule();
  }

  /**
   * Ends a list where the page ends it. A line written under a dot or a box, at the same margin,
   * is a new paragraph, so the note needs a blank line before it; one that starts further right,
   * under the item's text, goes on with the item.
   */
  function leaveList(seg: Seg) {
    const state = host.state();
    const mine = state && inkRanges(state).find((r) => r.id === seg.id && !r.own);
    if (!state || !mine) return;
    const doc = state.doc.toString().split("\n");
    const { items, lines } = layoutNow(state);
    const first = (n: number) => {
      const to = state.doc.line(n + 1).to;
      return items.find((it) => lines[it.line]?.to === to);
    };
    const apart = (n: number) => {
      const item = itemContinued(doc, n);
      const [dot, text] = [item < 0 ? undefined : first(item), first(n)];
      if (!dot || !text) return false;
      const words = dot.kind === "box" ? note.segs.find((s) => s.id === dot.id)?.words : null;
      return text.x < (words?.[0] ? words[0].x1 : dot.x + (dot.kind === "word" ? dot.w : ROW_H / 2));
    };
    const at = state.doc.lineAt(mine.from).number - 1;
    if (seg.bullet && seg.apart) {
      // The dot came after the letters: the line is one more item of the list above.
      seg.apart = undefined;
      const blank = at > 0 && !doc[at - 1]?.trim() ? state.doc.line(at) : null;
      if (blank) host.apply({ changes: { from: blank.from, to: blank.to + 1 } });
      return;
    }
    // The line itself, and the one that was already below a new item.
    const cuts = (seg.bullet ? [at, at + 1] : [at]).filter((n) => n < doc.length && apart(n));
    if (!cuts.length) return;
    for (const n of cuts) {
      const id = first(n);
      const own = id?.kind === "box" ? note.segs.find((s) => s.id === id.id) : undefined;
      if (own) own.apart = true;
    }
    host.apply({ changes: cuts.map((n) => ({ from: state.doc.line(n + 1).from, insert: "\n" })) });
    persist();
  }

  /** The stretch a new stroke on `row` belongs to: the row's current one, unless the note took it over. */
  function segFor(row: number): Seg {
    const state = host.state();
    const ranges = state ? inkRanges(state) : [];
    const current = [...note.segs].reverse().find((s) => s.row === row && !s.detached && s.on === undefined);
    if (current) {
      const r = ranges.find((x) => x.id === current.id);
      const intact = !current.text || (r && state?.doc.sliceString(r.from, r.to) === current.text);
      if (intact) return current;
      detach(current);
    }
    const seg: Seg = { id: newId(), row, text: "" };
    note.segs.push(seg);
    return seg;
  }

  let timers = new Map<string, number>();
  const soon = (seg: Seg) => {
    clearTimeout(timers.get(seg.id));
    clearTimeout(learnTimers.get(seg.id));
    timers.set(seg.id, window.setTimeout(() => recognize(seg), 120));
  };

  /** The last stroke, to keep dots, crossings and letters with tails in the stretch being written. */
  let last: { seg: string; row: number; at: number; x0: number; x1: number } | null = null;

  /**
   * The row a stroke belongs to. Mostly where its middle sits, but a stroke made right after
   * another and close to it, within a row of height, stays on that stroke's row: the dot of an
   * i, the bar of a t, the tail of a g.
   */
  function rowFor(pts: number[]): number {
    const row = rowOf(pts);
    if (!last || row === last.row || Date.now() - last.at > 2500) return row;
    let sum = 0;
    let n = 0;
    for (let i = 1; i < pts.length; i += STRIDE) {
      sum += pts[i] ?? 0;
      n++;
    }
    const mid = sum / Math.max(1, n);
    const lastMid = TOP + (last.row + 0.5) * ROW_H;
    const [x0, x1] = spanX(pts);
    const near = x0 < last.x1 + ROW_H * 1.6 && x1 > last.x0 - ROW_H * 0.6;
    return near && Math.abs(mid - lastMid) < ROW_H * 0.95 ? last.row : row;
  }

  // ---------- Drawings ----------

  /** The stroke that last went to a drawing, to keep the head with its arrow. */
  let lastDrawn = 0;

  /**
   * The drawing a stroke goes to, or null when it is writing. A drawn stroke joins one it comes
   * near; writing joins only one it is inside of, or whose rows it is on, so that a line written
   * under a drawing is still text.
   */
  function drawingFor(pts: number[], drawn: boolean): Drawing | "new" | null {
    return drawingsAt(pts, drawn)[0] ?? (drawn ? "new" : null);
  }

  /** Every drawing a stroke comes near or shares rows with: an arrow from one to another meets both. */
  function drawingsAt(pts: number[], drawn: boolean): Drawing[] {
    const b = boundsOf([pts]);
    const row = rowOf(pts);
    const pad = drawn ? ROW_H * 0.9 : Date.now() - lastDrawn < 2000 ? ROW_H * 0.35 : 0;
    // The row being written stays a row of text, even beside a drawing.
    const writing = !drawn && last?.row === row && Date.now() - last.at < 4000;
    return [...shown.values()].filter((d) => {
      const own = boundsOf(d.strokes.map((s) => s.pts));
      const shared = Math.min(b.y1, own.y1) - Math.max(b.y0, own.y0);
      return near(b, own, pad) || (!writing && row >= d.row && row < d.row + d.rows) || (drawn && shared > Math.min(b.y1 - b.y0, own.y1 - own.y0) * 0.25);
    });
  }

  /** A nearly level line over or under what is written on its row: an underline, not a drawing. */
  function marksText(pts: number[]): Seg | null {
    const b = boundsOf([pts]);
    if (b.y1 - b.y0 > ROW_H * 0.35) return null;
    const row = rowOf(pts);
    for (const seg of note.segs) {
      if (!visible.has(seg.id) || (seg.row !== row && seg.row !== row - 1)) continue;
      const own = note.strokes.filter((s) => s.seg === seg.id && !s.mark).map((s) => s.pts);
      if (!own.length) continue;
      const t = boundsOf(own);
      if (Math.min(b.x1, t.x1) - Math.max(b.x0, t.x0) > (b.x1 - b.x0) * 0.6 && b.y0 < t.y1 + ROW_H * 0.35 && b.y1 > t.y0) return seg;
    }
    return null;
  }

  const strokesOf = (id: string) => note.strokes.filter((s) => s.seg === id && !s.mark).map((s) => s.pts);

  /** Whether lines close around a handwritten stretch. */
  function encloses(lines: number[][], id: string): boolean {
    const own = strokesOf(id);
    const inside = own.filter((pts) => {
      const b = boundsOf([pts]);
      return surrounded((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, lines);
    });
    return own.length > 0 && inside.length >= own.length * 0.8;
  }

  function arrowMeets(seg: Seg, b: Bounds): boolean {
    if (!/[→←↔⇒⇐⇔—]/.test(seg.text) || seg.text.split(/[\s→←↔⇒⇐⇔—]+/).filter(Boolean).length > 3) return false;
    const own = strokesOf(seg.id);
    return runsOf(own).some((run) => run.arrow && near(boundsOf(run.strokes.map((i) => own[i] ?? [])), b, ROW_H * 0.4));
  }

  /** An arrow drawn in a line of writing: a character of that line, not a drawing. */
  function inLine(pts: number[]): boolean {
    const b = boundsOf([pts]);
    const [w, h] = [b.x1 - b.x0, b.y1 - b.y0];
    if (w > ROW_H * 5 || !((h < ROW_H * 0.6 && w > h * 2.2) || runsOf([pts])[0]?.arrow)) return false;
    const row = rowFor(pts);
    const beside = (x0: number, x1: number) => x0 < b.x1 + ROW_H * 3 && x1 > b.x0 - ROW_H * 3;
    if (layout?.items.some((it) => it.kind !== "drawing" && it.row === row && beside(it.x, it.x + it.w))) return true;
    // Writing the page has not read yet.
    return note.segs.some((seg) => {
      if (seg.row !== row || seg.on !== undefined || !visible.has(seg.id)) return false;
      const own = strokesOf(seg.id);
      if (!own.length) return false;
      const t = boundsOf(own);
      return beside(t.x0, t.x1);
    });
  }

  /** The second of two level lines, one by the other: the lines of ⇒, not an underline. */
  function secondLine(pts: number[]): boolean {
    const last = note.strokes[note.strokes.length - 1];
    if (!last || last.mark || startedAt - (last.at ?? 0) > 4000) return false;
    const a = boundsOf([last.pts]);
    const b = boundsOf([pts]);
    const apart = Math.abs(a.y0 + a.y1 - b.y0 - b.y1) / 2;
    const both = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
    return apart < ROW_H * 0.45 && both > Math.max(a.x1 - a.x0, b.x1 - b.x0) * 0.7 && [last.pts, pts].every((p) => runsOf([p])[0]?.arrow === "—");
  }

  /** Whether all there is in a drawing is one arrow that would fit in a line of text. */
  function onlyAnArrow(d: Drawing): boolean {
    const pts = d.strokes.map((s) => s.pts);
    const b = boundsOf(pts);
    const runs = runsOf(pts);
    return d.rows === 1 && b.x1 - b.x0 < ROW_H * 5 && runs.length === 1 && /[→←↔⇒⇐⇔]/.test(runs[0]?.arrow ?? "");
  }

  // ---------- Marks on text ----------

  /** The mark made last, to keep the head of an arrow with it. */
  let lastMark: { seg: string; pts: number[]; at: number } | null = null;

  type Written = Extract<Placed, { kind: "word" | "box" }>;
  const written = (it: Placed): it is Written => it.kind !== "drawing";

  /** The words a stroke runs over, under or through, and whether it does so for most of its length. */
  function textUnder(pts: number[], drawn: boolean): { it: Written; along: boolean } | null {
    const state = host.state();
    if (!state) return null;
    const items = layoutNow(state).items.filter(written);
    const b = boundsOf([pts]);
    const on = (it: Written, x: number, y: number) => {
      const size = it.kind === "word" ? it.size : 1;
      const base = baselineOf(it.row);
      return x > it.x - 6 && x < it.x + it.w + 6 && y > base - 26 * size && y < base + 14 * size;
    };
    if (!drawn) {
      // A small mark on a typed word: a tick, a ring around a letter, a line through a short word.
      const it = items.find((w) => w.kind === "word" && on(w, (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2));
      return it ? { it, along: true } : null;
    }
    const n = pts.length / STRIDE;
    let over = 0;
    for (let i = 0; i < pts.length; i += STRIDE) if (items.some((it) => on(it, pts[i] ?? 0, pts[i + 1] ?? 0))) over++;
    const along = over > n * 0.5;
    const near = items.filter((it) => it.x < b.x1 + 6 && it.x + it.w > b.x0 - 6);
    const way = along ? near : inTheWay(near, areasOf([{ pts }])).filter(written);
    // Handwriting it closes around goes into the drawing with it.
    const left = way.filter((it) => !(it.kind === "box" && encloses([pts], it.id)));
    const away = (it: Written) => {
      const x = it.x + it.w / 2;
      const y = baselineOf(it.row) - 8;
      if (surrounded(x, y, [pts])) return 0;
      let d = Infinity;
      for (let i = 0; i < pts.length; i += STRIDE) {
        const px = pts[i] ?? 0;
        d = Math.min(d, Math.hypot(px - Math.max(it.x, Math.min(it.x + it.w, px)), (pts[i + 1] ?? 0) - y));
      }
      return d;
    };
    const it = left.map((w) => ({ w, d: away(w) })).sort((p, q) => p.d - q.d)[0]?.w;
    return it ? { it, along } : null;
  }

  /** Leaves a stroke on the text it was drawn on, which it follows from now on. */
  function markOn(stroke: DrawnStroke, it: Written) {
    const state = host.state();
    let seg = it.kind === "box" ? note.segs.find((s) => s.id === it.id) : note.segs.find((s) => s.on !== undefined && visible.has(s.id) && s.row === it.row && Math.abs(s.on - it.x) < 0.5);
    if (!seg && state && it.kind === "word") {
      const from = it.chars[0]?.off ?? 0;
      const to = it.end;
      seg = { id: newId(), row: it.row, text: state.doc.sliceString(from, to), on: it.x };
      note.segs.push(seg);
      host.apply({ effects: inkEffects.set.of({ id: seg.id, from, to, own: true }) });
    }
    if (seg) mark(stroke, seg);
  }

  function mark(stroke: DrawnStroke, seg: Seg) {
    note.strokes.push({ ...stroke, seg: seg.id, row: seg.row, mark: true });
    visible.add(seg.id);
    lastMark = { seg: seg.id, pts: stroke.pts, at: Date.now() };
    persist();
    redraw();
    if (using !== "pen") return;
    say("Kept on the text");
    offer("Make it a drawing", () => {
      const own = note.strokes.filter((s) => s.id === stroke.id);
      if (!own.length) return;
      note.strokes = note.strokes.filter((s) => s.id !== stroke.id);
      dropEmptyMarks();
      draw("new", [stroke]);
    });
  }

  /** Forgets the typed words nothing is drawn on any more. */
  function dropEmptyMarks() {
    for (const seg of note.segs) {
      if (seg.on === undefined || seg.detached || note.strokes.some((s) => s.seg === seg.id)) continue;
      seg.detached = true;
      visible.delete(seg.id);
      host.apply({ effects: inkEffects.drop.of(seg.id) });
    }
  }

  /**
   * Puts strokes in a drawing, a new one when there is none yet, embedded in the note where they
   * are. The drawings in `joined`, which the strokes now connect to it, become part of it.
   */
  function draw(into: Drawing | "new", strokes: DrawnStroke[], joined: Drawing[] = []) {
    const state = host.state();
    if (!state || !strokes.length) return;
    let d: Drawing;
    if (into === "new") {
      const doc = state.doc.toString();
      const fresh = layoutNow(state);
      d = drawings.create(strokes);
      const ins = drawingInsertion(fresh, doc, d);
      hold(heldGaps(fresh.items, { ...d, line: ins.line + 0.5 }));
      drawings.setGap(d.name, ins.gap);
      host.apply({ changes: { from: ins.at, insert: `${ins.before}![[${d.name}]]${ins.after}` } });
      shown.set(d.name, d);
    } else {
      d = into;
      const fresh = layoutNow(state);
      for (const o of joined) {
        drawings.join(d, o);
        shown.delete(o.name);
      }
      drawings.add(d, strokes);
      settle(d, fresh, state, joined);
    }
    lastDrawn = Date.now();
    const lines = d.strokes.map((s) => s.pts);
    const added = boundsOf(strokes.map((s) => s.pts));
    for (const seg of note.segs) {
      if (!visible.has(seg.id) || seg.on !== undefined) continue;
      // Words it now closes around, written before their box was drawn, are part of it. So is a
      // short label whose arrow now points to it.
      if (encloses(lines, seg.id) || arrowMeets(seg, added)) drawings.add(d, takeText(seg));
    }
    persist();
    if (d.row + d.rows + 4 >= rows) fit();
    redraw();
    schedule();
  }

  const hold = (gaps: Map<string, number>) => {
    for (const [name, gap] of gaps) drawings.setGap(name, gap);
  };

  /**
   * The note after a drawing grew, and took in the ones in `joined`. Beside the lines after it,
   * without touching them, it goes after them in the note: before them it would push them down.
   */
  function settle(d: Drawing, before: Layout, state: EditorState, joined: Drawing[]) {
    const doc = state.doc.toString();
    const own = before.items.find((it) => it.kind === "drawing" && it.name === d.name);
    if (!own) return;
    const gone = joined.map((o) => o.name);
    const rest = before.items.filter((it) => it.kind !== "drawing" || (it !== own && !gone.includes(it.name)));
    const embeds = embedLines(doc);
    const changes: { from: number; to?: number; insert: string }[] = embeds.filter((l) => gone.includes(l.name)).map((l) => ({ ...lineCut(doc, l), insert: "" }));
    const ins = drawingInsertion({ ...before, items: rest }, doc, d);
    const line = embeds.find((l) => l.name === d.name);
    const moves = !!line && ins.line > own.line && !inTheWay(rest, areasOf(d.strokes)).length;
    hold(heldGaps(before.items, { ...d, line: moves ? ins.line + 0.5 : own.line }, gone));
    if (moves) {
      drawings.setGap(d.name, ins.gap);
      changes.push({ ...lineCut(doc, line), insert: "" }, { from: ins.at, insert: `${ins.before}![[${d.name}]]${ins.after}` });
    } else if (gone.length) drawings.setGap(d.name, gapUnder(rest, own.line, d.row));
    if (changes.length) host.apply({ changes });
    if (!gone.length) return;
    // What they held is written in the drawing they joined before their files go.
    void drawings.flush();
    for (const o of joined) drawings.drop(o);
  }

  /** A drawing's line with the blank line before it, or after it when it is the first. */
  function lineCut(doc: string, line: { from: number; to: number }): { from: number; to: number } {
    const before = doc.slice(0, line.from);
    if (before.endsWith("\n\n")) return { from: line.from - 2, to: line.to };
    if (before.endsWith("\n") && before.trim()) return { from: line.from - 1, to: line.to };
    const breaks = /^\n{0,2}/.exec(doc.slice(line.to))?.[0].length ?? 0;
    return { from: line.from, to: line.to + breaks };
  }

  /** Takes a stretch off the page and out of the note, and returns its strokes. */
  function takeText(seg: Seg): DrawnStroke[] {
    const own = note.strokes.filter((s) => s.seg === seg.id);
    note.strokes = note.strokes.filter((s) => s.seg !== seg.id);
    clearTimeout(timers.get(seg.id));
    clearTimeout(learnTimers.get(seg.id));
    if (seg.text) place(seg, "");
    seg.detached = true;
    visible.delete(seg.id);
    if (last?.seg === seg.id) last = null;
    return own.map((s) => ({ id: s.id, at: s.at ?? 0, pts: s.pts, ...(s.pen ? { pen: s.pen } : {}) }));
  }

  function toDrawing(seg: Seg) {
    if (!visible.has(seg.id)) return;
    const strokes = takeText(seg);
    say("");
    draw("new", strokes);
    offer("Read as text", () => toText(strokes.map((s) => s.id)));
  }

  /** Reads strokes of a drawing as text. Lines that no letter has stay on the row, unread. */
  function toText(ids: string[]) {
    const set = new Set(ids);
    for (const d of [...shown.values()]) {
      const strokes = takeOut(d, set);
      last = null;
      const inArrow = new Set(runsOf(strokes.map((s) => s.pts)).flatMap((run) => (run.arrow ? run.strokes : [])));
      strokes.forEach((s, i) => write(s, !inArrow.has(i) && looksDrawn(s.pen ?? s.pts)));
    }
    persist();
    redraw();
    schedule();
  }

  /** Takes strokes out of a drawing, and the drawing out of the note when none is left. */
  function takeOut(d: Drawing, ids: Set<string>): DrawnStroke[] {
    const state = host.state();
    const before = state && d.strokes.some((s) => ids.has(s.id)) ? layoutNow(state).items : [];
    const out = drawings.take(d, ids);
    const own = before.find((it) => it.kind === "drawing" && it.name === d.name);
    if (own) hold(d.strokes.length ? heldGaps(before, { ...d, line: own.line }) : heldGaps(before, null, [d.name]));
    if (out.length && !d.strokes.length) dropDrawing(d);
    return out;
  }

  function dropDrawing(d: Drawing) {
    shown.delete(d.name);
    const state = host.state();
    const doc = state?.doc.toString() ?? "";
    const line = embedLines(doc).find((l) => l.name === d.name);
    if (line) host.apply({ changes: { ...lineCut(doc, line), insert: "" } });
    drawings.drop(d);
  }

  /** A finished stroke: to a drawing or to the text of its row. */
  function addStroke(pts: number[], path: number[], shape = false) {
    const stroke: DrawnStroke = { id: newId(), at: startedAt, pts, pen: path };
    const drawn = shape || using === "draw" || looksDrawn(path.length ? path : pts);
    if (drawn && using === "pen" && secondLine(pts)) {
      write(stroke, false);
      return;
    }
    const marked = drawn && !shape && using === "pen" ? marksText(pts) : null;
    if (marked) {
      mark(stroke, marked);
      return;
    }
    const before = lastMark && Date.now() - lastMark.at < 2500 && isHead(lastMark.pts, pts) ? note.segs.find((s) => s.id === lastMark?.seg) : undefined;
    if (before && visible.has(before.id)) {
      const line = lastMark?.pts ?? pts;
      mark(stroke, before);
      // The other wing of the head goes by the same line.
      if (lastMark) lastMark.pts = line;
      return;
    }
    const under = textUnder(pts, drawn);
    if (under?.along) {
      markOn(stroke, under.it);
      return;
    }
    const into = drawingFor(pts, drawn);
    if (!into || (into === "new" && using === "pen" && inLine(pts))) {
      write(stroke, false);
      return;
    }
    // As a drawing it would have to move out of the way of the text it was drawn around.
    if (into === "new" && under) {
      markOn(stroke, under.it);
      return;
    }
    // An arrow with nothing beside it was taken for a drawing; writing after it makes it the
    // start of a line.
    if (into !== "new" && !drawn && using === "pen" && onlyAnArrow(into)) {
      const a = boundsOf(into.strokes.map((s) => s.pts));
      const b = boundsOf([pts]);
      if ((b.x0 > a.x1 - ROW_H * 0.1 || b.x1 < a.x0 + ROW_H * 0.1) && Math.abs(a.y0 + a.y1 - b.y0 - b.y1) < ROW_H * 1.4) {
        toText(into.strokes.map((s) => s.id));
        write(stroke, false);
        return;
      }
    }
    const strokes = [stroke];
    draw(into, strokes, into === "new" ? [] : drawingsAt(pts, drawn).filter((d) => d !== into));
    if (using === "pen") {
      say("Kept as a drawing");
      offer("Read as text", () => toText(strokes.map((s) => s.id)));
    }
  }

  function write(stroke: DrawnStroke, mark: boolean) {
    const { pts } = stroke;
    const row = rowFor(pts);
    const seg = segFor(row);
    const [x0, x1] = spanX(pts);
    last = { seg: seg.id, row, at: Date.now(), x0, x1 };
    note.strokes.push({ ...stroke, seg: seg.id, row, ...(mark ? { mark } : {}) });
    visible.add(seg.id);
    persist();
    if (row + 4 >= rows) fit();
    redraw();
    soon(seg);
  }

  function removeStrokes(ids: Set<string>) {
    if (!ids.size) return;
    // What the switch would act on may be what was just removed.
    flipBtn.hidden = true;
    for (const d of [...shown.values()]) takeOut(d, ids);
    const touched = new Set(note.strokes.filter((s) => ids.has(s.id)).map((s) => s.seg));
    note.strokes = note.strokes.filter((s) => !ids.has(s.id));
    redraw();
    persist();
    dropEmptyMarks();
    for (const id of touched) {
      const seg = note.segs.find((s) => s.id === id);
      if (seg && seg.on === undefined) soon(seg);
    }
  }

  undoBtn.onclick = () => {
    const drawn = [...shown.values()].flatMap((d) => d.strokes).filter((s) => s.at);
    const all = [...note.strokes.filter((s) => visible.has(s.seg)), ...drawn];
    const latest = all.reduce<{ id: string; at?: number } | null>((m, s) => (m && (m.at ?? 0) > (s.at ?? 0) ? m : s), null);
    if (latest) removeStrokes(new Set([latest.id]));
  };

  // ---------- Pointer ----------

  let current: number[] | null = null;
  let stab = new Stabilizer(0);
  let path = new PenPath();
  let pen = brush();
  let startedAt = 0;
  let startStamp = 0;
  let erasingNow = false;

  const eraseAt = (x: number, y: number) => {
    const r = 10;
    const hit = new Set<string>();
    for (const s of [...note.strokes.filter((t) => visible.has(t.seg)), ...[...shown.values()].flatMap((d) => d.strokes)]) {
      for (let i = 0; i < s.pts.length; i += STRIDE)
        if (Math.hypot((s.pts[i] ?? 0) - x, (s.pts[i + 1] ?? 0) - y) < r) {
          hit.add(s.id);
          break;
        }
    }
    removeStrokes(hit);
  };

  /**
   * Holding the pen still at the end of a shape straightens it. A hand never holds a pen perfectly
   * still, so it counts as still while it stays within a few units of where it stopped.
   */
  const HOLD_MS = 450;
  let held = { x: 0, y: 0, timer: 0 };
  let straight = false;
  const holdAt = (x: number, y: number) => {
    if (straight || Math.hypot(x - held.x, y - held.y) < 3) return;
    clearTimeout(held.timer);
    held = { x, y, timer: window.setTimeout(straighten, HOLD_MS) };
  };
  function straighten() {
    if (!current || (using === "pen" && !looksDrawn(path.pts))) return;
    const shape = shapeOf(path.pts);
    if (!shape) return;
    const presses = current.filter((_, i) => i % STRIDE === 2).sort((a, b) => a - b);
    current = strokeOf(shape, presses[presses.length >> 1] ?? 0.5, current[current.length - 1] ?? 0);
    straight = true;
    redraw();
  }

  /** The pointer that is writing or erasing now. */
  let writer: number | null = null;
  let down: [number, number] = [0, 0];
  const fingers = fingersOn({
    sheet: el,
    canvas,
    writing: () => writer !== null,
    drop() {
      if (writer !== null && canvas.hasPointerCapture(writer)) canvas.releasePointerCapture(writer);
      writer = null;
      erasingNow = false;
      current = null;
      clearTimeout(held.timer);
      redraw();
    },
    move: movePage,
    moved() {
      // Almost the whole page is the whole page.
      if (zoom < 1.08) movePage(0, 0, 1 / zoom, 0, 0);
    },
    changed: syncBar,
  });
  fingerBtn.onclick = fingers.toggle;
  canvas.addEventListener("pointerdown", (e) => {
    if (fingers.scrolls(e)) return;
    // The button on a pen's side (2) erases, as its other end does (5).
    const penErases = e.pointerType === "pen" && (e.buttons & (2 | 32)) !== 0;
    if (e.button !== 0 && e.button !== 5 && !penErases) return;
    // One pointer at a time: a palm or a nudged mouse must not join the pen's stroke.
    if (writer !== null && writer !== e.pointerId) return;
    writer = e.pointerId;
    down = [e.clientX, e.clientY];
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const [x, y] = toPage(e);
    erasingNow = using === "erase" || e.button === 5 || penErases;
    if (erasingNow) {
      eraseAt(x ?? 0, y ?? 0);
      return;
    }
    startedAt = Date.now();
    startStamp = e.timeStamp;
    pen = brush();
    stab = new Stabilizer(pen.stabilize);
    simulated = 0.6;
    lastMove = null;
    stab.push(x ?? 0, y ?? 0);
    current = [x ?? 0, y ?? 0, pressure(e, x ?? 0, y ?? 0), 0];
    path = new PenPath();
    path.add(x ?? 0, y ?? 0, current[2] ?? 0.5, 0);
    straight = false;
    held = { x: -1e9, y: 0, timer: 0 };
    toPageSpace();
    drawStroke(ctx, current, INK, 1);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (e.pointerId !== writer) return;
    if (erasingNow && e.buttons) {
      const [x, y] = toPage(e);
      eraseAt(x ?? 0, y ?? 0);
      return;
    }
    if (!current || straight) return;
    const [hx, hy] = toPage(e);
    holdAt(hx ?? 0, hy ?? 0);
    extend(e);
  });
  /** Takes the stroke to where the pointer is now, through where it was since the last event. */
  function extend(e: PointerEvent) {
    if (!current || straight) return;
    const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [e];
    for (const ev of events.length ? events : [e]) {
      const [rx, ry] = toPage(ev);
      const p = pressure(ev, rx ?? 0, ry ?? 0);
      path.add(rx ?? 0, ry ?? 0, p, ev.timeStamp - startStamp);
      const [x, y] = stab.push(rx ?? 0, ry ?? 0);
      const lx = current[current.length - STRIDE] ?? 0;
      const ly = current[current.length - STRIDE + 1] ?? 0;
      if (Math.hypot(x - lx, y - ly) < 0.6) continue;
      current.push(
        Math.round(x * 10) / 10,
        Math.round(y * 10) / 10,
        Math.round(p * 100) / 100,
        Math.max(0, Math.round(ev.timeStamp - startStamp)),
      );
    }
    toPageSpace();
    drawStroke(ctx, current.slice(-4 * STRIDE), INK, 1);
  }
  const end = (e: PointerEvent) => {
    if (e.pointerId !== writer) return;
    // A busy device may tell of the last stretch only here, where the finger left.
    const [ux, uy] = toPage(e);
    const [lx, ly] = path.pts.slice(-STRIDE);
    if (e.type === "pointerup" && Math.hypot((ux ?? 0) - (lx ?? 0), (uy ?? 0) - (ly ?? 0)) > 1) extend(e);
    writer = null;
    erasingNow = false;
    clearTimeout(held.timer);
    if (!current) return;
    const pts = current;
    current = null;
    if (straight) {
      // Two lists, because moving a stroke moves both.
      addStroke(pts, [...pts], true);
      return;
    }
    const t = pts[pts.length - 1] ?? 0;
    const p = pts[pts.length - 2] ?? 0.5;
    for (const [x, y] of stab.flush()) pts.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10, p, t);
    if (!isIos) {
      addStroke(finishStroke(pts, pen), path.pts);
      return;
    }
    const read = unstep(path.pts, 1 / k);
    addStroke(finishStroke(pts, pen), read);
    const b = surface.getBoundingClientRect();
    const scale = k;
    void feltStroke(down, [e.clientX, e.clientY]).then((felt) => {
      if (!felt) return;
      const finer = new PenPath();
      felt.forEach(([fx, fy, ms], i) => {
        const press = read[Math.floor((i / felt.length) * (read.length / STRIDE)) * STRIDE + 2] ?? 0.5;
        finer.add((fx - b.left) / scale, (fy - b.top) / scale, press, ms);
      });
      // The screen's own pixels still show in it. The stroke on the page holds this same list.
      read.splice(0, read.length, ...unstep(finer.pts, 1 / devicePixelRatio / scale));
    });
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  canvas.addEventListener("lostpointercapture", end);

  const onKey = (e: KeyboardEvent) => {
    if (!el.isConnected) return;
    const editing = (e.target as HTMLElement | null)?.closest(".cm-editor, input, textarea, [contenteditable]");
    if (editing) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
      e.preventDefault();
      undoBtn.click();
    } else if (e.key === "e" && !e.metaKey && !e.ctrlKey) setTool(using === "erase" ? "pen" : "erase");
    else if (e.key === "d" && !e.metaKey && !e.ctrlKey) setTool(using === "draw" ? "pen" : "draw");
  };
  window.addEventListener("keydown", onKey);
  let scrollFrame = 0;
  const onScroll = () => {
    if (scrollFrame || !el.isConnected) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      redraw();
    });
  };
  document.addEventListener("scroll", onScroll, true);
  // A change of width lays the page out again; the height follows the writing.
  let seenW = 0;
  const ro = new ResizeObserver(() => {
    const w = el.clientWidth;
    if (Math.abs(w - seenW) < 1) return;
    seenW = w;
    schedule();
  });
  ro.observe(el);
  schedule();
  // Stretches left unread (the app closed, or reading failed) are read again when the page opens.
  for (const seg of note.segs) if (!seg.text && !seg.detached && note.strokes.some((st) => st.seg === seg.id)) soon(seg);

  return {
    el,
    destroy() {
      ro.disconnect();
      clearTimeout(held.timer);
      fingers.stop();
      void drawings.flush();
      offSave();
      pages.delete(schedule);
      offHand();
      cancelAnimationFrame(scheduled);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("scroll", onScroll, true);
      for (const t of timers.values()) clearTimeout(t);
      for (const t of learnTimers.values()) clearTimeout(t);
      timers = new Map();
    },
  };
}
