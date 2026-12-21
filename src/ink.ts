import { invoke } from "@tauri-apps/api/core";
import type { EditorState, TransactionSpec } from "@codemirror/state";
import { icon } from "./icons";
import { inkEffects, inkRanges } from "./editor";

/**
 * The ink page: a white ruled sheet to write on with a mouse or a pen tablet, beside the note
 * or in its place. Each row of the ruling is one line of text. After every stroke the row is
 * read by the system's handwriting recognizer (Apple Vision, ink.rs) and its text replaces what
 * that row wrote in the note before, so the words fill in letter by letter. The recognizer
 * decides where words break. What came from handwriting is underlined in blue in the note.
 *
 * Writing goes one way for now: typing in the note never draws on the page. When the person
 * edits a handwritten stretch, that stretch is theirs: the page stops rewriting it, and new
 * strokes on the same row start a new stretch after it.
 *
 * The strokes are kept with the text they became, which is what learning someone's handwriting
 * will need later.
 */

export type InkMode = "off" | "ink" | "split";

/** Page units: the page is always this wide, and drawn scaled to the width it gets. */
const PAGE_W = 820;
const TOP = 36;
const ROW_H = 56;
/** Rendered for the recognizer at this many pixels per page unit. */
const READ_SCALE = 2;

/**
 * One stroke, pen down to pen up. `pts` is flat, four numbers a point: x and y in page units,
 * pressure 0 to 1, and milliseconds since the stroke began. `at` is when it began (epoch ms).
 */
type Stroke = { id: string; seg: string; row: number; at?: number; pts: number[] };
const STRIDE = 4;
type Seg = { id: string; row: number; text: string; from?: number; to?: number; detached?: boolean };
type InkNote = { strokes: Stroke[]; segs: Seg[] };
type Store = { version: 2; notes: Record<string, InkNote> };

let store: Store = { version: 2, notes: {} };
let storeRoot: string | null = null;
let saveTimer = 0;

export async function loadInk(root: string | null) {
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

function persist() {
  clearTimeout(saveTimer);
  const root = storeRoot;
  if (!root) return;
  saveTimer = window.setTimeout(() => void invoke("ink_save", { root, data: JSON.stringify(store) }).catch(() => {}), 600);
}

const noteOf = (rel: string): InkNote => (store.notes[rel] ??= { strokes: [], segs: [] });
export const hasInk = (rel: string) => (store.notes[rel]?.strokes.length ?? 0) > 0;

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
    effects.push(inkEffects.set.of({ id: s.id, from, to: from + s.text.length }));
  }
  return effects.length ? { effects } : null;
}

/** The handwritten stretches still as written, for underlining the reading view. */
export const inkTexts = (rel: string) => (store.notes[rel]?.segs ?? []).filter((s) => !s.detached && s.text.length >= 2).map((s) => s.text);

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

let warm: Promise<unknown> | null = null;
const BLANK_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR4nGP8////fwYkwMRABAAA//8DAP7Q6U4AAAAASUVORK5CYII=";

/** The first recognition loads the model, which can take a while; do it before anyone writes. */
function warmUp(): Promise<unknown> {
  warm ??= invoke("ink_recognize", { pngBase64: BLANK_PNG, languages: ["pt-BR", "en-US"], words: [] }).catch(() => null);
  return warm;
}

function renderForReading(strokes: Stroke[]): string | null {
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
  for (const s of strokes) drawStroke(ctx, s.pts, "#111", 1);
  return c.toDataURL("image/png");
}

// ---------- Drawing ----------

const width = (p: number, k: number) => (1.4 + 2.2 * p) * k;

function drawStroke(ctx: CanvasRenderingContext2D, pts: number[], color: string, k: number) {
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
      const mx0 = ((pts[i - 2 * STRIDE] ?? 0) + px) / 2;
      const my0 = ((pts[i - 2 * STRIDE + 1] ?? 0) + py) / 2;
      ctx.moveTo(mx0, my0);
      ctx.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
      if (i + STRIDE >= pts.length) ctx.lineTo(x, y);
    } else {
      ctx.moveTo(px, py);
      ctx.lineTo((px + x) / 2, (py + y) / 2);
    }
    ctx.stroke();
  }
}

// ---------- The page ----------

export type InkHost = {
  /** The note's editor state now. */
  state: () => EditorState | null;
  /** Applies a change to the note, in the editor when it is on screen. */
  apply: (spec: TransactionSpec) => void;
  /** Words the recognizer should prefer: names of notes and concepts. */
  words: () => string[];
  /** The language the note is written in ("Portuguese", "English"), when known. */
  language: () => string | undefined;
};

let uid = 0;
const newId = () => `${Date.now().toString(36)}${(++uid).toString(36)}`;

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
  const eraseBtn = tool("eraser", "Eraser: touch a stroke to remove it", "eraser");
  const undoBtn = tool("undo", "Undo the last stroke (⌘Z)", "undo");
  const status = document.createElement("span");
  status.className = "ink-status";
  bar.append(status);
  const canvas = document.createElement("canvas");
  canvas.className = "ink-canvas";
  el.append(bar, canvas);
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;

  let erasing = false;
  const setTool = (erase: boolean) => {
    erasing = erase;
    penBtn.classList.toggle("is-on", !erase);
    eraseBtn.classList.toggle("is-on", erase);
    canvas.classList.toggle("is-erasing", erase);
  };
  penBtn.onclick = () => setTool(false);
  eraseBtn.onclick = () => setTool(true);
  setTool(false);

  let scale = 1;
  let rows = 12;
  const say = (text: string) => (status.textContent = text);
  say(warm ? "" : "Preparing handwriting recognition...");
  void warmUp().then(() => status.textContent === "Preparing handwriting recognition..." && say(""));

  let drawnW = 0;
  let drawnH = 0;
  /** Fits the canvas to its width (one page unit = width / PAGE_W pixels) and redraws. */
  function size() {
    const w = canvas.getBoundingClientRect().width || el.clientWidth;
    if (!w) return;
    scale = w / PAGE_W;
    const lastRow = note.strokes.reduce((m, s) => Math.max(m, s.row), 0);
    const viewRows = Math.ceil((el.parentElement?.clientHeight ?? 800) / (ROW_H * scale));
    rows = Math.max(rows, lastRow + 4, viewRows);
    const h = (TOP + rows * ROW_H) * scale;
    const dpr = window.devicePixelRatio || 1;
    if (w !== drawnW || h !== drawnH) {
      drawnW = w;
      drawnH = h;
      canvas.style.height = `${h}px`;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    redraw();
  }

  function redraw() {
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
    ctx.strokeStyle = "rgba(40, 90, 170, 0.13)";
    ctx.lineWidth = 1 / scale;
    for (let r = 1; r <= rows; r++) {
      const y = TOP + r * ROW_H;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(PAGE_W, y);
      ctx.stroke();
    }
    for (const s of note.strokes) drawStroke(ctx, s.pts, "#1b1f27", 1);
  }

  const toPage = (e: PointerEvent) => {
    const b = canvas.getBoundingClientRect();
    if (Math.abs(b.width - drawnW) > 0.5) size();
    const k = b.width / PAGE_W;
    return [(e.clientX - b.left) / k, (e.clientY - b.top) / k];
  };
  const pressure = (e: PointerEvent) => (e.pointerType === "pen" ? e.pressure || 0.5 : 0.5);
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

  function recognize(seg: Seg) {
    if (running.has(seg.id)) {
      pending.set(seg.id, true);
      return;
    }
    running.add(seg.id);
    const strokes = note.strokes.filter((s) => s.seg === seg.id);
    const png = renderForReading(strokes);
    const lang = host.language();
    const languages = lang === "English" ? ["en-US", "pt-BR"] : ["pt-BR", "en-US"];
    const done = () => {
      running.delete(seg.id);
      if (pending.get(seg.id)) {
        pending.delete(seg.id);
        recognize(seg);
      }
    };
    if (!png) {
      place(seg, "");
      done();
      return;
    }
    say("Reading...");
    void warmUp()
      .then(() => invoke<string>("ink_recognize", { pngBase64: png, languages, words: host.words() }))
      .then(
        (text) => {
          const clean = text.replace(/\s+/g, " ").trim();
          if (clean || !strokes.length) place(seg, clean);
          say(clean ? `“${clean}”` : "");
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
  }

  /** Writes a segment's text into the note, where its row sits among the other rows. */
  function place(seg: Seg, text: string) {
    const state = host.state();
    if (!state || seg.detached) return;
    const ranges = inkRanges(state);
    const mine = ranges.find((r) => r.id === seg.id && !r.own);
    if (mine) {
      if (state.doc.sliceString(mine.from, mine.to) !== seg.text) {
        detach(seg);
        return;
      }
      if (!text) {
        // Every stroke of the row is gone: so is its text, with the break before it.
        const before = state.doc.sliceString(Math.max(0, mine.from - 2), mine.from);
        const cut = before.endsWith("\n\n") ? 2 : before.endsWith("\n") || before.endsWith(" ") ? 1 : 0;
        host.apply({ changes: { from: mine.from - cut, to: mine.to, insert: "" }, effects: inkEffects.drop.of(seg.id) });
      } else if (text !== seg.text) {
        host.apply({ changes: { from: mine.from, to: mine.to, insert: text }, effects: inkEffects.set.of({ id: seg.id, from: mine.from, to: mine.from + text.length }) });
      }
      seg.text = text;
      persist();
      return;
    }
    if (seg.text) {
      // Its text was deleted in the note: the note wins.
      detach(seg);
      return;
    }
    if (!text) return;
    const placed = note.segs
      .map((s, i) => ({ s, i, r: ranges.find((x) => x.id === s.id) }))
      .filter((x): x is { s: Seg; i: number; r: { id: string; from: number; to: number } } => !!x.r && x.s !== seg);
    const before = placed.filter((x) => x.s.row <= seg.row).sort((a, b) => a.s.row - b.s.row || a.i - b.i).pop();
    const after = placed.filter((x) => x.s.row > seg.row).sort((a, b) => a.s.row - b.s.row || a.i - b.i)[0];
    let at: number;
    let insert: string;
    let start: number;
    if (before) {
      const sep = before.s.row === seg.row ? " " : seg.row - before.s.row === 1 ? "\n" : "\n\n";
      at = before.r.to;
      insert = sep + text;
      start = at + sep.length;
    } else if (after) {
      const sep = after.s.row - seg.row === 1 ? "\n" : "\n\n";
      at = after.r.from;
      insert = text + sep;
      start = at;
    } else {
      const doc = state.doc.toString();
      const sep = !doc.trim() ? "" : doc.endsWith("\n\n") ? "" : doc.endsWith("\n") ? "\n" : "\n\n";
      at = doc.length;
      insert = sep + text;
      start = at + sep.length;
    }
    host.apply({ changes: { from: at, insert }, effects: inkEffects.set.of({ id: seg.id, from: start, to: start + text.length }) });
    seg.text = text;
    persist();
  }

  /** The stretch a new stroke on `row` belongs to: the row's current one, unless the note took it over. */
  function segFor(row: number): Seg {
    const state = host.state();
    const ranges = state ? inkRanges(state) : [];
    const current = [...note.segs].reverse().find((s) => s.row === row && !s.detached);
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
    timers.set(seg.id, window.setTimeout(() => recognize(seg), 120));
  };

  /** The last stroke, to keep dots, crossings and letters with tails in the stretch being written. */
  let last: { seg: string; row: number; at: number; x0: number; x1: number } | null = null;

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

  function addStroke(pts: number[]) {
    const row = rowFor(pts);
    const seg = segFor(row);
    const [x0, x1] = spanX(pts);
    last = { seg: seg.id, row, at: Date.now(), x0, x1 };
    note.strokes.push({ id: newId(), seg: seg.id, row, at: startedAt, pts });
    persist();
    if (row + 3 >= rows) size();
    soon(seg);
  }

  function removeStrokes(ids: Set<string>) {
    if (!ids.size) return;
    const touched = new Set(note.strokes.filter((s) => ids.has(s.id)).map((s) => s.seg));
    note.strokes = note.strokes.filter((s) => !ids.has(s.id));
    redraw();
    persist();
    for (const id of touched) {
      const seg = note.segs.find((s) => s.id === id);
      if (seg) soon(seg);
    }
  }

  undoBtn.onclick = () => {
    const last = note.strokes[note.strokes.length - 1];
    if (last) removeStrokes(new Set([last.id]));
  };

  // ---------- Pointer ----------

  let current: number[] | null = null;
  let startedAt = 0;
  let startStamp = 0;
  let penSeen = false;
  let erasingNow = false;

  const eraseAt = (x: number, y: number) => {
    const r = 10;
    const hit = new Set<string>();
    for (const s of note.strokes)
      for (let i = 0; i < s.pts.length; i += STRIDE)
        if (Math.hypot((s.pts[i] ?? 0) - x, (s.pts[i + 1] ?? 0) - y) < r) {
          hit.add(s.id);
          break;
        }
    removeStrokes(hit);
  };

  canvas.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "pen") penSeen = true;
    if (e.pointerType === "touch" && penSeen) return;
    if (e.button !== 0 && e.button !== 5) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const [x, y] = toPage(e);
    erasingNow = erasing || e.button === 5 || (e.buttons & 32) !== 0;
    if (erasingNow) {
      eraseAt(x ?? 0, y ?? 0);
      return;
    }
    startedAt = Date.now();
    startStamp = e.timeStamp;
    current = [x ?? 0, y ?? 0, pressure(e), 0];
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
    drawStroke(ctx, current, "#1b1f27", 1);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (erasingNow && e.buttons) {
      const [x, y] = toPage(e);
      eraseAt(x ?? 0, y ?? 0);
      return;
    }
    if (!current) return;
    const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [e];
    for (const ev of events.length ? events : [e]) {
      const [x, y] = toPage(ev);
      const lx = current[current.length - STRIDE] ?? 0;
      const ly = current[current.length - STRIDE + 1] ?? 0;
      if (Math.hypot((x ?? 0) - lx, (y ?? 0) - ly) < 0.6) continue;
      current.push(
        Math.round((x ?? 0) * 10) / 10,
        Math.round((y ?? 0) * 10) / 10,
        Math.round(pressure(ev) * 100) / 100,
        Math.max(0, Math.round(ev.timeStamp - startStamp)),
      );
    }
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
    drawStroke(ctx, current.slice(-4 * STRIDE), "#1b1f27", 1);
  });
  const end = () => {
    erasingNow = false;
    if (!current) return;
    const pts = current;
    current = null;
    redraw();
    addStroke(pts);
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);

  const onKey = (e: KeyboardEvent) => {
    if (!el.isConnected) return;
    const editing = (e.target as HTMLElement | null)?.closest(".cm-editor, input, textarea, [contenteditable]");
    if (editing) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
      e.preventDefault();
      undoBtn.click();
    } else if (e.key === "e" && !e.metaKey && !e.ctrlKey) setTool(!erasing);
  };
  window.addEventListener("keydown", onKey);
  // Only a change of width redraws: the height follows the writing, not the other way round.
  let seenW = 0;
  const ro = new ResizeObserver(() => {
    const w = canvas.getBoundingClientRect().width;
    if (Math.abs(w - seenW) < 0.5) return;
    seenW = w;
    requestAnimationFrame(size);
  });
  ro.observe(canvas);
  requestAnimationFrame(size);

  return {
    el,
    destroy() {
      ro.disconnect();
      window.removeEventListener("keydown", onKey);
      for (const t of timers.values()) clearTimeout(t);
      timers = new Map();
    },
  };
}
