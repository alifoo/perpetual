import type { Katex } from "./math";
import { loadKatex } from "./math";
import { baselineOf, ROW_H, TOP } from "./inkPage";

/**
 * Equations on the ink page. The canvas can't draw them, so KaTeX does, in a layer over it; the
 * layout asks here how much room each one takes, in page units.
 */

type Size = { w: number; h: number; base: number };
/** An equation and where it goes: `size` is its line's, bigger in a heading. */
export type Equation = { tex: string; block: boolean; x: number; row: number; rows: number; size: number };

let katex: Katex | null = null;
let loading: Promise<void> | null = null;
const sizes = new Map<string, Size | null>();

/** Whether the room of every equation of a note is known. Until then the page isn't laid out. */
export const mathReady = (doc: string) => katex !== null || !doc.includes("$");

export function loadMath(): Promise<void> {
  loading ??= loadKatex().then(async (k) => {
    // An equation measured before its letters are loaded would get the wrong room.
    await Promise.all([...document.fonts].filter((f) => f.family.includes("KaTeX")).map((f) => f.load().catch(() => null)));
    katex = k;
  });
  return loading;
}

function draw(tex: string, block: boolean): HTMLElement | null {
  const el = document.createElement("span");
  el.className = "ink-equation";
  try {
    katex?.render(tex, el, { displayMode: block, throwOnError: true, strict: "ignore" });
  } catch {
    return null;
  }
  return el;
}

/** The room an equation takes, or null for one that isn't valid: it stays as it was typed. */
export function mathSize(tex: string, block: boolean): Size | null {
  if (!katex) return null;
  const key = `${block ? "$$" : "$"}${tex}`;
  let size = sizes.get(key);
  if (size === undefined) {
    const el = draw(tex, block);
    size = null;
    if (el) {
      const line = document.createElement("span");
      line.className = "ink-equation-base";
      const probe = document.createElement("div");
      probe.className = "ink-equations is-probe";
      el.append(line);
      probe.append(el);
      document.body.append(probe);
      const b = el.getBoundingClientRect();
      size = { w: b.width, h: b.height, base: line.getBoundingClientRect().bottom - b.top };
      probe.remove();
    }
    sizes.set(key, size);
  }
  return size;
}

/** The layer over the page. `show` puts the note's equations where the layout wants them. */
export function equationLayer(): { el: HTMLElement; show: (all: Equation[], k: number) => void } {
  const layer = document.createElement("div");
  layer.className = "ink-equations";
  let last = "";
  return {
    el: layer,
    show(all, k) {
      const now = JSON.stringify([k, all]);
      if (now === last) return;
      last = now;
      layer.replaceChildren(
        ...all.flatMap(({ tex, block, x, row, rows, size }) => {
          const el = draw(tex, block);
          const room = mathSize(tex, block);
          if (!el || !room) return [];
          const y = block ? TOP + row * ROW_H + (rows * ROW_H - room.h * size) / 2 : baselineOf(row) - room.base * size;
          el.style.transform = `translate(${x * k}px, ${y * k}px) scale(${k * size})`;
          return [el];
        }),
      );
    },
  };
}
