import { icon } from "./icons";

/**
 * The windows that go with a note, laid out like a small window manager in one of two modes.
 *
 * Free: the windows float over the desk and stay on screen while the note scrolls. They start lined
 * up on the right side; once the person drags one, every window stays exactly where it is and
 * nothing moves it but the person: it does not follow the text, push its neighbours or rearrange
 * itself when another one opens, closes or grows. A double click on a title bar sends that window
 * back to the right side.
 *
 * Auto stack: the sheet takes the left and the windows stack in a column on the right, which
 * stays on screen while the note scrolls. The divider between them sets the column's width, and
 * a window's lower edge sets its height. Dragging a window out of the column leaves it floating;
 * a double click on its title bar puts it back.
 *
 * Every window resizes from its corner (only its height inside the column).
 */

export type LayoutMode = "free" | "stack";

export type DockWindow = {
  id: string;
  title: string;
  /** Small text at the right of the title bar (a percentage, a count). */
  badge?: string;
  tone?: "accent" | "warn" | "approach" | "question";
  /** A passage of the note this window is about. */
  anchor?: string;
  body: HTMLElement | null;
  /** Pinned to the top of the column; other windows without an anchor go after the anchored ones. */
  pinTop?: boolean;
  /** Starts collapsed until the person opens it. */
  collapsed?: boolean;
  /** Closing calls this; without it the window only hides until the note changes. */
  onClose?: () => void;
};

/** Where a passage is on screen, or null when it is not in the note. */
export type AnchorLocator = (phrase: string) => DOMRect | null;

type Memory = {
  collapsed?: boolean;
  /** Where the window floats, from the top left of the visible desk. */
  pos?: { x: number; y: number };
  /** Dragged out of the stacked column. */
  torn?: boolean;
  closed?: boolean;
  size?: { w?: number; h?: number };
};

const GAP = 12;
const EDGE = 14;
const DEFAULT_W = 316;
const STACK_KEY = "perpetual.stackWidth";
const STACK_MIN = 260;
const WIN_MIN_W = 240;
const WIN_MAX_W = 640;
const WIN_MIN_H = 90;
/** How much of a window stays on screen when the desk gets smaller than where it was put. */
const KEEP_VISIBLE = 60;
/** Windows that belong to every note keep their place from one note to the next. */
const KEEPS_PLACE = new Set(["map"]);

export function createDock(locate: AnchorLocator, getMode: () => LayoutMode) {
  let mode: LayoutMode = getMode();
  let stackWidth = Number(localStorage.getItem(STACK_KEY)) || 340;
  const memory = new Map<string, Memory>();
  let row: HTMLElement | null = null;
  let paper: HTMLElement | null = null;
  let col: HTMLElement | null = null;
  /** Holds the floating windows; it sticks to the top of the scrolling desk, so they stay put. */
  let layer: HTMLElement | null = null;
  let lines: SVGSVGElement | null = null;
  let wins: DockWindow[] = [];
  const els = new Map<string, HTMLElement>();
  let frame = 0;
  let observer: ResizeObserver | null = null;
  let noteKey = "";
  let hovered: string | null = null;

  const mem = (id: string) => {
    let m = memory.get(id);
    if (!m) {
      m = {};
      memory.set(id, m);
    }
    return m;
  };
  const floats = (m: Memory) => mode === "free" || !!m.torn;

  /** The layer goes in the scrolling desk once the note is on the page. */
  function attachLayer(): boolean {
    if (!layer || !row) return false;
    if (layer.isConnected) return true;
    const scroller = row.closest<HTMLElement>(".view-content");
    if (!scroller) return false;
    scroller.prepend(layer);
    return true;
  }

  function build(w: DockWindow): HTMLElement {
    const el = document.createElement("section");
    el.className = `dock-win${w.tone ? ` tone-${w.tone}` : ""}`;
    el.dataset.id = w.id;
    const bar = document.createElement("header");
    bar.className = "dock-bar";
    bar.innerHTML = `<button class="dock-collapse" aria-label="Collapse">${icon("chevronDown")}</button><span class="dock-title"></span><span class="dock-badge"></span><button class="dock-close" aria-label="Close">${icon("x")}</button>`;
    (bar.querySelector(".dock-title") as HTMLElement).textContent = w.title;
    (bar.querySelector(".dock-badge") as HTMLElement).textContent = w.badge ?? "";
    el.append(bar);
    if (w.body) {
      w.body.classList.add("dock-body");
      el.append(w.body);
      const grip = document.createElement("div");
      grip.className = "dock-resize";
      grip.onpointerdown = (e) => startResize(e, el, w.id);
      el.append(grip);
    }
    el.onmouseenter = () => {
      hovered = w.id;
      drawLines();
    };
    el.onmouseleave = () => {
      if (hovered === w.id) hovered = null;
      drawLines();
    };
    const m = mem(w.id);
    applySize(el, m);
    const collapsed = m.collapsed ?? !!w.collapsed;
    el.classList.toggle("is-collapsed", collapsed || !w.body);
    (bar.querySelector(".dock-collapse") as HTMLElement).onclick = (e) => {
      e.stopPropagation();
      if (!w.body) return;
      m.collapsed = !el.classList.contains("is-collapsed");
      el.classList.toggle("is-collapsed", m.collapsed);
      schedule();
    };
    (bar.querySelector(".dock-close") as HTMLElement).onclick = (e) => {
      e.stopPropagation();
      if (w.onClose) w.onClose();
      else m.closed = true;
      el.remove();
      els.delete(w.id);
      schedule();
    };
    bar.ondblclick = () => {
      if (mode === "free") {
        delete m.pos;
        schedule();
      } else if (m.torn) {
        m.torn = false;
        delete m.pos;
        el.classList.remove("is-floating");
        el.style.left = el.style.top = "";
        col?.append(el);
        applySize(el, m);
        schedule();
      }
    };
    bar.onpointerdown = (e) => {
      if ((e.target as HTMLElement).closest("button") || !attachLayer() || !layer) return;
      e.preventDefault();
      const box = el.getBoundingClientRect();
      const dx = e.clientX - box.left;
      const dy = e.clientY - box.top;
      let moved = false;
      const move = (ev: PointerEvent) => {
        if (!layer) return;
        if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
        if (!moved) {
          moved = true;
          if (mode === "free") freeze();
          if (!floats(m)) {
            m.torn = true;
            el.classList.add("is-floating");
            layer.append(el);
            applySize(el, m);
            schedule();
          }
        }
        const lr = layer.getBoundingClientRect();
        m.pos = within(el, { x: Math.round(ev.clientX - lr.left - dx), y: Math.round(ev.clientY - lr.top - dy) });
        el.style.left = `${m.pos.x}px`;
        el.style.top = `${m.pos.y}px`;
        drawLines();
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    };
    return el;
  }

  function applySize(el: HTMLElement, m: Memory) {
    const floating = floats(m);
    el.style.width = floating ? `${m.size?.w ?? DEFAULT_W}px` : "";
    el.style.height = m.size?.h ? `${m.size.h}px` : "";
    el.classList.toggle("is-sized", !!m.size?.h);
  }

  /** The resize corner: width and height while floating, height in the stack. */
  function startResize(e: PointerEvent, el: HTMLElement, id: string) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const m = mem(id);
    const start = el.getBoundingClientRect();
    const floating = floats(m);
    document.body.classList.add(floating ? "is-resizing-win" : "is-resizing-win-v");
    const move = (ev: PointerEvent) => {
      m.size = {
        w: floating ? Math.round(Math.min(WIN_MAX_W, Math.max(WIN_MIN_W, start.width + ev.clientX - e.clientX))) : m.size?.w,
        h: Math.round(Math.max(WIN_MIN_H, start.height + ev.clientY - e.clientY)),
      };
      applySize(el, m);
      if (!floating) schedule();
      else drawLines();
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("is-resizing-win", "is-resizing-win-v");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  /**
   * Free mode. Until the person moves a window, the windows line up on the right side of the desk.
   * The first drag freezes every window where it is; from then on nothing moves by itself. A window
   * that opens later goes to the right side, below the windows already there.
   */
  function layoutFloating() {
    if (!layer) return;
    const deskW = layer.clientWidth;
    const deskH = layer.parentElement?.clientHeight ?? window.innerHeight;
    const loose: HTMLElement[] = [];
    for (const w of orderForStack()) {
      const el = els.get(w.id);
      if (!el || el.parentElement !== layer) continue;
      const m = mem(w.id);
      if (m.pos) show(el, m);
      else loose.push(el);
    }
    let y = GAP;
    for (const [id, other] of els) {
      if (!memory.get(id)?.pos || other.parentElement !== layer) continue;
      if (other.offsetLeft + other.offsetWidth > deskW - DEFAULT_W - EDGE) y = Math.max(y, other.offsetTop + other.offsetHeight + GAP);
    }
    if (y > deskH - 120) y = GAP;
    for (const el of loose) {
      el.style.left = `${Math.max(EDGE, deskW - (el.offsetWidth || DEFAULT_W) - EDGE)}px`;
      el.style.top = `${y}px`;
      y += el.offsetHeight + GAP;
    }
  }

  /** Keeps every floating window where it is now. */
  function freeze() {
    layoutFloating();
    for (const [id, el] of els) {
      const m = memory.get(id);
      if (m && !m.pos && el.parentElement === layer) m.pos = { x: el.offsetLeft, y: el.offsetTop };
    }
  }

  /** Puts a floating window at its place, kept within reach when the desk got smaller. */
  function show(el: HTMLElement, m: Memory) {
    if (!layer || !m.pos) return;
    const { x, y } = within(el, m.pos);
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
  }

  /** A place kept within reach: part of the window and its whole title bar stay on the desk. */
  function within(el: HTMLElement, pos: { x: number; y: number }) {
    const deskW = layer?.clientWidth ?? window.innerWidth;
    const deskH = layer?.parentElement?.clientHeight ?? window.innerHeight;
    return {
      x: Math.min(Math.max(pos.x, KEEP_VISIBLE - el.offsetWidth), Math.max(0, deskW - KEEP_VISIBLE)),
      y: Math.min(Math.max(pos.y, 0), Math.max(0, deskH - 30)),
    };
  }

  /** The divider between the sheet and the stacked column. */
  function makeDivider(): HTMLElement {
    const d = document.createElement("div");
    d.className = "stack-divider";
    d.title = "Drag to resize. Double-click to reset.";
    d.ondblclick = () => {
      stackWidth = 340;
      localStorage.removeItem(STACK_KEY);
      row?.style.setProperty("--stack-w", `${stackWidth}px`);
      schedule();
    };
    d.onpointerdown = (e) => {
      if (e.button !== 0 || !row) return;
      e.preventDefault();
      document.body.classList.add("is-resizing-stack");
      const move = (ev: PointerEvent) => {
        if (!row) return;
        const box = row.getBoundingClientRect();
        stackWidth = Math.round(Math.min(box.width * 0.6, Math.max(STACK_MIN, box.right - ev.clientX - 6)));
        row.style.setProperty("--stack-w", `${stackWidth}px`);
        schedule();
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        document.body.classList.remove("is-resizing-stack");
        localStorage.setItem(STACK_KEY, String(stackWidth));
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    };
    return d;
  }

  function layout() {
    frame = 0;
    if (!row || !paper || !col) return;
    // The note is put on the page after the windows are built: try again on the next frame.
    if (!attachLayer()) {
      schedule();
      return;
    }
    if (mode === "stack") {
      // The column stays on screen while the note scrolls, so it is as tall as the visible desk.
      const scroller = row.closest<HTMLElement>(".view-content");
      if (scroller) col.style.maxHeight = `${scroller.clientHeight - 24}px`;
    }
    layoutFloating();
    drawLines();
  }

  function drawLines() {
    if (!row || !lines) return;
    const rr = row.getBoundingClientRect();
    lines.setAttribute("width", String(row.scrollWidth));
    lines.setAttribute("height", String(row.scrollHeight));
    const paths: string[] = [];
    for (const w of wins) {
      const el = els.get(w.id);
      // The windows sit over the text, so a line would strike through it: drawn only while pointing at the window.
      if (!el || !w.anchor || hovered !== w.id) continue;
      const a = locate(w.anchor);
      if (!a) continue;
      const b = el.getBoundingClientRect();
      const toRight = b.left >= a.right;
      const x1 = (toRight ? a.right + 2 : a.left - 2) - rr.left;
      const y1 = a.top + a.height / 2 - rr.top;
      const x2 = (toRight ? b.left : b.right) - rr.left;
      const y2 = b.top + 13 - rr.top;
      if (Math.abs(x2 - x1) < 12) continue;
      const mid = (x2 - x1) * 0.5;
      paths.push(`<circle cx="${x1}" cy="${y1}" r="2.5"/><path d="M${x1} ${y1} C ${x1 + mid} ${y1}, ${x2 - mid} ${y2}, ${x2} ${y2}"/>`);
    }
    lines.innerHTML = paths.join("");
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(layout);
  }

  function render() {
    if (!col || !row || !layer) return;
    for (const [id, el] of els) {
      if (!wins.some((w) => w.id === id)) {
        el.remove();
        els.delete(id);
      }
    }
    // In the order of their passages, so the column and a new set of floating windows read top to bottom.
    const ordered = orderForStack();
    for (const w of ordered) {
      const m = mem(w.id);
      if (m.closed) continue;
      const old = els.get(w.id);
      const el = build(w);
      const home = floats(m) ? layer : col;
      el.classList.toggle("is-floating", floats(m));
      if (old && old.parentElement === home) old.replaceWith(el);
      else {
        old?.remove();
        home.append(el);
      }
      els.set(w.id, el);
      observer?.observe(el);
    }
    schedule();
  }

  /** The stacked column's order: pinned first, then by where their passage is, then the rest. */
  function orderForStack(): DockWindow[] {
    const top = paper?.getBoundingClientRect().top ?? 0;
    return wins
      .map((w) => {
        const rect = w.anchor ? locate(w.anchor) : null;
        return { w, at: w.pinTop ? -1 : rect ? rect.top - top : Number.MAX_SAFE_INTEGER };
      })
      .sort((a, b) => a.at - b.at)
      .map((x) => x.w);
  }

  return {
    /** Attaches to a freshly rendered note: `row` holds the sheet and the stacked column. */
    mount(r: HTMLElement, p: HTMLElement, key: string) {
      observer?.disconnect();
      row = r;
      paper = p;
      mode = getMode();
      if (key !== noteKey) {
        for (const [id, m] of memory) {
          if (m.closed) memory.delete(id);
          else if (!KEEPS_PLACE.has(id)) {
            delete m.pos;
            delete m.torn;
          }
        }
        noteKey = key;
      }
      col = document.createElement("div");
      col.className = `dock-col${mode === "stack" ? " is-stack" : ""}`;
      layer = document.createElement("div");
      layer.className = "dock-layer";
      lines = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      lines.classList.add("dock-lines");
      row.classList.toggle("is-stack", mode === "stack");
      row.style.setProperty("--stack-w", `${stackWidth}px`);
      if (mode === "stack") row.append(makeDivider(), col);
      row.append(lines);
      els.clear();
      observer = new ResizeObserver(schedule);
      observer.observe(paper);
      render();
    },
    unmount() {
      observer?.disconnect();
      observer = null;
      layer?.remove();
      row = paper = col = layer = null;
      lines = null;
      els.clear();
    },
    set(next: DockWindow[]) {
      wins = next;
      render();
    },
    relayout: schedule,
    /** Opens a window again after the person closed it. */
    reopen(id: string) {
      const m = memory.get(id);
      if (m) m.closed = false;
      render();
    },
  };
}

export type Dock = ReturnType<typeof createDock>;
