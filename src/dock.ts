import { icon } from "./icons";

/**
 * The windows that go with a note, laid out like a small window manager in one of two modes.
 *
 * Free: the windows float over the right side of the sheet. Each one scrolls with the text and
 * stops at the height of the passage that called it; one that would land on another is pushed
 * down. Its corner resizes it.
 *
 * Auto stack: the sheet takes the left and the windows stack in a column on the right, which
 * stays on screen while the note scrolls. The divider between them sets the column's width, and
 * a window's lower edge sets its height.
 *
 * In both, dragging a window by its title bar drops it on the desk, floating; a double click on
 * the title bar puts it back.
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
  detached?: { x: number; y: number };
  closed?: boolean;
  size?: { w?: number; h?: number };
};

const GAP = 12;
const FIRST_TOP = 6;
const STACK_KEY = "perpetual.stackWidth";
const STACK_MIN = 260;
const WIN_MIN_W = 240;
const WIN_MAX_W = 640;
const WIN_MIN_H = 90;

export function createDock(locate: AnchorLocator, getMode: () => LayoutMode) {
  let mode: LayoutMode = getMode();
  let stackWidth = Number(localStorage.getItem(STACK_KEY)) || 340;
  const memory = new Map<string, Memory>();
  let row: HTMLElement | null = null;
  let paper: HTMLElement | null = null;
  let col: HTMLElement | null = null;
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
      if (!m.detached) return;
      delete m.detached;
      el.classList.remove("is-detached");
      col?.append(el);
      schedule();
    };
    bar.onpointerdown = (e) => {
      if ((e.target as HTMLElement).closest("button") || !row) return;
      e.preventDefault();
      const box = el.getBoundingClientRect();
      const dx = e.clientX - box.left;
      const dy = e.clientY - box.top;
      let moved = false;
      const move = (ev: PointerEvent) => {
        if (!row) return;
        if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
        if (!moved) {
          moved = true;
          el.classList.add("is-detached");
          row.append(el);
        }
        const rr = row.getBoundingClientRect();
        m.detached = { x: ev.clientX - rr.left - dx, y: ev.clientY - rr.top - dy };
        el.style.left = `${m.detached.x}px`;
        el.style.top = `${m.detached.y}px`;
        drawLines();
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        if (moved) schedule();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    };
    return el;
  }

  function applySize(el: HTMLElement, m: Memory) {
    const floating = mode === "free" || !!m.detached;
    el.style.width = floating && m.size?.w ? `${m.size.w}px` : "";
    el.style.height = m.size?.h ? `${m.size.h}px` : "";
    el.classList.toggle("is-sized", !!m.size?.h);
  }

  /**
   * The resize corner: width and height while floating, height in the stack. A window docked in
   * free mode hangs from the right edge, so its corner is the lower left one and grows leftward.
   */
  function startResize(e: PointerEvent, el: HTMLElement, id: string) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const m = mem(id);
    const start = el.getBoundingClientRect();
    const floating = mode === "free" || !!m.detached;
    const towardLeft = mode === "free" && !m.detached;
    document.body.classList.add(floating ? (towardLeft ? "is-resizing-win-l" : "is-resizing-win") : "is-resizing-win-v");
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - e.clientX) * (towardLeft ? -1 : 1);
      m.size = {
        w: floating ? Math.round(Math.min(WIN_MAX_W, Math.max(WIN_MIN_W, start.width + dx))) : m.size?.w,
        h: Math.round(Math.max(WIN_MIN_H, start.height + ev.clientY - e.clientY)),
      };
      applySize(el, m);
      schedule();
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("is-resizing-win", "is-resizing-win-l", "is-resizing-win-v");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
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
    if (mode === "stack") {
      // The column stays on screen while the note scrolls, so it is as tall as the visible desk.
      const scroller = row.closest<HTMLElement>(".view-content");
      if (scroller) col.style.maxHeight = `${scroller.clientHeight - 24}px`;
      for (const w of wins) {
        const el = els.get(w.id);
        if (!el) continue;
        const m = mem(w.id);
        if (m.detached) {
          el.style.left = `${m.detached.x}px`;
          el.style.top = `${m.detached.y}px`;
        } else el.style.top = el.style.left = "";
      }
      drawLines();
      return;
    }
    col.style.maxHeight = "";
    const paperTop = paper.getBoundingClientRect().top;
    const docked = wins
      .map((w) => ({ w, el: els.get(w.id) }))
      .filter((x): x is { w: DockWindow; el: HTMLElement } => !!x.el && !mem(x.w.id).detached)
      .map((x) => {
        const rect = x.w.anchor ? locate(x.w.anchor) : null;
        return { ...x, want: rect ? rect.top - paperTop - 6 : x.w.pinTop ? FIRST_TOP - 1 : Number.MAX_SAFE_INTEGER };
      })
      .sort((a, b) => a.want - b.want);
    let bottom = 0;
    for (const d of docked) {
      const want = d.want === Number.MAX_SAFE_INTEGER ? 0 : d.want;
      const top = Math.max(want, bottom ? bottom + GAP : FIRST_TOP);
      d.el.style.top = `${top}px`;
      bottom = top + d.el.offsetHeight;
    }
    col.style.height = `${bottom + 40}px`;
    for (const w of wins) {
      const m = mem(w.id);
      const el = els.get(w.id);
      if (el && m.detached) {
        el.style.left = `${m.detached.x}px`;
        el.style.top = `${m.detached.y}px`;
      }
    }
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
      if (!el || !w.anchor || mem(w.id).detached) continue;
      const a = locate(w.anchor);
      if (!a) continue;
      const b = el.getBoundingClientRect();
      const x1 = a.right - rr.left + 2;
      const y1 = a.top + a.height / 2 - rr.top;
      const x2 = b.left - rr.left;
      const y2 = b.top + 13 - rr.top;
      // The windows float over the text, so a line would strike through it: drawn only while pointing at the window.
      if (hovered !== w.id || x2 - x1 < 12) continue;
      const mid = (x2 - x1) * 0.5;
      paths.push(`<circle cx="${x1}" cy="${y1}" r="2.5"/><path d="M${x1} ${y1} C ${x1 + mid} ${y1}, ${x2 - mid} ${y2}, ${x2} ${y2}"/>`);
    }
    lines.innerHTML = paths.join("");
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(layout);
  }

  function render() {
    if (!col || !row) return;
    for (const [id, el] of els) {
      if (!wins.some((w) => w.id === id)) {
        el.remove();
        els.delete(id);
      }
    }
    for (const w of wins) {
      const m = mem(w.id);
      if (m.closed) continue;
      const old = els.get(w.id);
      const el = build(w);
      if (m.detached) {
        el.classList.add("is-detached");
        if (old) old.replaceWith(el);
        else row.append(el);
      } else if (old && old.parentElement === col) old.replaceWith(el);
      else {
        old?.remove();
        col.append(el);
      }
      els.set(w.id, el);
    }
    schedule();
  }

  return {
    /** Attaches to a freshly rendered note: `row` holds the sheet and the dock column. */
    mount(r: HTMLElement, p: HTMLElement, key: string) {
      observer?.disconnect();
      row = r;
      paper = p;
      mode = getMode();
      if (key !== noteKey) {
        for (const [id, m] of memory) if (m.closed || m.detached) memory.delete(id);
        noteKey = key;
      }
      col = document.createElement("div");
      col.className = `dock-col${mode === "stack" ? " is-stack" : ""}`;
      lines = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      lines.classList.add("dock-lines");
      row.classList.toggle("is-stack", mode === "stack");
      row.style.setProperty("--stack-w", `${stackWidth}px`);
      if (mode === "stack") row.append(makeDivider());
      row.append(col, lines);
      els.clear();
      observer = new ResizeObserver(schedule);
      observer.observe(paper);
      render();
    },
    unmount() {
      observer?.disconnect();
      observer = null;
      row = paper = col = null;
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
