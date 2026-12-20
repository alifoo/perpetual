// The sheet's width. By default it fills the desk, with the docked windows floating over it. Dragging either edge
// narrows it, kept centered and remembered across notes and launches; double-clicking an edge, or
// dragging it all the way out, makes it full again.

const KEY = "perpetual.sheetWidth";
const MIN = 420;

let width: number | null = load();

export function makeSheetResizable(row: HTMLElement, sheet: HTMLElement): void {
  apply(sheet);
  for (const side of ["left", "right"] as const) {
    const handle = document.createElement("div");
    handle.className = `sheet-handle is-${side}`;
    handle.title = "Drag to resize. Double-click to fill the desk.";
    handle.addEventListener("dblclick", () => {
      width = null;
      save();
      apply(sheet);
    });
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const startW = sheet.getBoundingClientRect().width;
      const max = room(row, sheet);
      document.body.classList.add("is-resizing-sheet");
      const move = (ev: PointerEvent) => {
        const dx = (ev.clientX - startX) * (side === "right" ? 1 : -1);
        const next = Math.round(startW + dx * 2);
        width = next >= max - 6 ? null : Math.max(MIN, next);
        apply(sheet);
      };
      const end = () => {
        window.removeEventListener("pointermove", move);
        document.body.classList.remove("is-resizing-sheet");
        save();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end, { once: true });
      window.addEventListener("pointercancel", end, { once: true });
    });
    sheet.append(handle);
  }
}

function apply(sheet: HTMLElement) {
  sheet.classList.toggle("is-sized", width !== null);
  sheet.style.flexBasis = width === null ? "" : `${width}px`;
}

/** The widest the sheet can be: the row's width less anything laid out beside it (the floating windows are not). */
function room(row: HTMLElement, sheet: HTMLElement): number {
  const others = [...row.children].filter((c) => c !== sheet && c instanceof HTMLElement && getComputedStyle(c).position !== "absolute");
  const used = others.reduce((n, c) => {
    const s = getComputedStyle(c);
    return n + c.getBoundingClientRect().width + parseFloat(s.marginLeft) + parseFloat(s.marginRight);
  }, 0);
  return row.parentElement ? row.parentElement.clientWidth - padX(row.parentElement) - used : Infinity;
}

const padX = (el: HTMLElement) => {
  const s = getComputedStyle(el);
  return parseFloat(s.paddingLeft) + parseFloat(s.paddingRight);
};

function save() {
  if (width === null) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, String(width));
}

function load(): number | null {
  const n = Number(localStorage.getItem(KEY));
  return Number.isFinite(n) && n >= MIN ? n : null;
}
