// The sheet's width and window state. By default it fills the desk, with the docked windows floating over it.
// Dragging either edge narrows it, kept centered and remembered across notes and launches; double-clicking an
// edge, or dragging it all the way out, makes it full again.
//
// A small bar at the sheet's top left works like a window's: minimize folds the sheet into a strip with the
// note's title, reading width narrows it to a comfortable line length, and full screen takes the whole desk
// edge to edge, with no margin, border or shadow. The state is remembered like the width.
import { icon } from "./icons";

const KEY = "perpetual.sheetWidth";
const STATE_KEY = "perpetual.sheetState";
const MIN = 420;
const READING = 760;

type SheetState = "normal" | "min" | "full";
let width: number | null = load();
let state: SheetState = loadState();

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
  const full = state === "full";
  sheet.classList.toggle("is-sized", width !== null && !full);
  sheet.style.flexBasis = width === null || full ? "" : `${width}px`;
  sheet.classList.toggle("is-min", state === "min");
  sheet.classList.toggle("is-full", full);
  sheet.closest(".markdown-reading-view, .markdown-source-view")?.classList.toggle("has-full-sheet", full);
  const bar = sheet.querySelector<HTMLElement>(".sheet-controls");
  if (bar) paintControls(bar);
}

/** The window bar: minimize, reading width, full screen. `title` names the note in the folded strip. */
export function addSheetControls(sheet: HTMLElement, title: string, onChange: () => void): void {
  const bar = document.createElement("div");
  bar.className = "sheet-controls";
  const button = (cls: string, run: () => void) => {
    const b = document.createElement("button");
    b.className = `sheet-control ${cls}`;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      run();
      saveState();
      save();
      apply(sheet);
      onChange();
    });
    return b;
  };
  bar.append(
    button("is-min-toggle", () => (state = state === "min" ? "normal" : "min")),
    button("is-width-toggle", () => {
      if (state === "full") state = "normal";
      width = width === null ? READING : null;
    }),
    button("is-full-toggle", () => (state = state === "full" ? "normal" : "full")),
  );
  const strip = document.createElement("div");
  strip.className = "sheet-strip";
  strip.textContent = title;
  strip.title = "Click to open the sheet again";
  strip.addEventListener("click", () => {
    state = "normal";
    saveState();
    apply(sheet);
    onChange();
  });
  sheet.prepend(bar, strip);
  apply(sheet);
}

function paintControls(bar: HTMLElement) {
  const [min, wide, full] = [...bar.children] as HTMLButtonElement[];
  if (!min || !wide || !full) return;
  min.innerHTML = icon("minus");
  min.title = state === "min" ? "Open the sheet" : "Minimize";
  wide.innerHTML = icon(width === null ? "readingWidth" : "fullWidth");
  wide.title = width === null ? "Reading width" : "Fill the desk";
  full.innerHTML = icon(state === "full" ? "shrink" : "expand");
  full.title = state === "full" ? "Leave full screen" : "Full screen, edge to edge";
  full.classList.toggle("is-on", state === "full");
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

function saveState() {
  if (state === "normal") localStorage.removeItem(STATE_KEY);
  else localStorage.setItem(STATE_KEY, state);
}

function loadState(): SheetState {
  const s = localStorage.getItem(STATE_KEY);
  return s === "min" || s === "full" ? s : "normal";
}

function load(): number | null {
  const n = Number(localStorage.getItem(KEY));
  return Number.isFinite(n) && n >= MIN ? n : null;
}
