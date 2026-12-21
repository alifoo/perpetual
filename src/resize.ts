// Resizing a window by any edge or corner, like a desktop window.
//
// `addResizeHandles` puts thin grab areas along the element's edges and corners. Dragging one
// reports the new box (position and size) to `apply`; the west and north edges move the window's
// origin, so the opposite edge stays where it was. A centered window (a dialog) grows on both
// sides, so its west and east edges change only its width.

export type Edge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export type Box = { x: number; y: number; w: number; h: number };

export const ALL_EDGES: Edge[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

type Options = {
  edges?: Edge[];
  min: { w: number; h: number };
  max?: () => { w: number; h: number };
  /** The box when the drag starts. */
  start: () => Box;
  apply: (box: Box, edge: Edge) => void;
  done?: (box: Box) => void;
  /** Grows symmetrically sideways (a dialog centered by its container). */
  centered?: boolean;
  /** Runs before a drag starts; return false to ignore it. */
  begin?: () => boolean | void;
};

const CURSOR: Record<Edge, string> = {
  n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize",
  ne: "nesw-resize", sw: "nesw-resize", nw: "nwse-resize", se: "nwse-resize",
};

export function addResizeHandles(el: HTMLElement, o: Options): void {
  for (const edge of o.edges ?? ALL_EDGES) {
    const h = document.createElement("div");
    h.className = `rz rz-${edge}`;
    h.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || o.begin?.() === false) return;
      e.preventDefault();
      e.stopPropagation();
      const b0 = o.start();
      const max = o.max?.() ?? { w: Infinity, h: Infinity };
      const k = o.centered ? 2 : 1;
      document.body.classList.add("is-resizing-any");
      document.body.style.setProperty("--rz-cursor", CURSOR[edge]);
      let box = b0;
      const move = (ev: PointerEvent) => {
        const dx = ev.clientX - e.clientX;
        const dy = ev.clientY - e.clientY;
        let { x, y, w, h: hh } = b0;
        const clampW = (v: number) => Math.round(Math.min(max.w, Math.max(o.min.w, v)));
        const clampH = (v: number) => Math.round(Math.min(max.h, Math.max(o.min.h, v)));
        if (edge.includes("e")) w = clampW(b0.w + dx * k);
        if (edge.includes("w")) {
          w = clampW(b0.w - dx * k);
          if (!o.centered) x = b0.x + (b0.w - w);
        }
        if (edge.includes("s")) hh = clampH(b0.h + dy);
        if (edge.includes("n")) {
          hh = clampH(b0.h - dy);
          y = b0.y + (b0.h - hh);
        }
        box = { x, y, w, h: hh };
        o.apply(box, edge);
      };
      const end = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
        document.body.classList.remove("is-resizing-any");
        o.done?.(box);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
    });
    el.append(h);
  }
}

/** A dialog the person can resize sideways and downward; its size is remembered under `key`. */
export function resizableDialog(el: HTMLElement, key: string, min: { w: number; h: number }): void {
  const storeKey = `perpetual.size.${key}`;
  const fit = () => ({ w: window.innerWidth - 32, h: window.innerHeight - el.getBoundingClientRect().top - 16 });
  const set = (w: number, h: number) => {
    const m = fit();
    el.style.width = `${Math.min(w, m.w)}px`;
    el.style.height = `${Math.min(h, m.h)}px`;
    el.classList.add("is-sized");
  };
  try {
    const saved = JSON.parse(localStorage.getItem(storeKey) ?? "null") as { w: number; h: number } | null;
    if (saved && saved.w >= min.w && saved.h >= min.h) requestAnimationFrame(() => set(saved.w, saved.h));
  } catch {
    localStorage.removeItem(storeKey);
  }
  addResizeHandles(el, {
    edges: ["e", "w", "s", "se", "sw"],
    centered: true,
    min,
    max: fit,
    start: () => ({ x: 0, y: 0, w: el.offsetWidth, h: el.offsetHeight }),
    apply: (b) => set(b.w, b.h),
    done: (b) => localStorage.setItem(storeKey, JSON.stringify({ w: b.w, h: b.h })),
  });
  el.addEventListener("dblclick", (e) => {
    if (!(e.target as HTMLElement).classList.contains("rz")) return;
    localStorage.removeItem(storeKey);
    el.style.width = el.style.height = "";
    el.classList.remove("is-sized");
  });
}
