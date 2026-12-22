/**
 * Fingers on the ink page. With a pen about, the pen writes and a finger scrolls the page; without
 * one, a finger writes and two fingers scroll. The page's bar has a button to choose.
 */

const KEY = "perpetual.finger";
type Finger = "writes" | "scrolls";

const chosen = () => localStorage.getItem(KEY) as Finger | null;
export const fingerWrites = () => chosen() !== "scrolls";
const choose = (f: Finger) => localStorage.setItem(KEY, f);

/** How long after the pen leaves a hand resting on the page still does nothing. */
const REST_MS = 600;

type Page = {
  /** The whole sheet: a hand rests anywhere on it. */
  sheet: HTMLElement;
  canvas: HTMLElement;
  /** Whether a pointer is writing or erasing. */
  writing: () => boolean;
  /** Lets go of the stroke a first finger began, when a second one shows it was not writing. */
  drop: () => void;
  changed: () => void;
};

export function fingersOn({ sheet, canvas, writing, drop, changed }: Page) {
  let penNear = false;
  let rest = 0;
  const update = () => {
    sheet.style.touchAction = penNear ? "none" : "";
    canvas.style.touchAction = fingerWrites() || penNear ? "none" : "pan-y";
  };
  const penHere = (e: PointerEvent) => {
    if (e.pointerType !== "pen") return;
    clearTimeout(rest);
    if (chosen() === null) {
      choose("scrolls");
      changed();
    }
    if (penNear) return;
    penNear = true;
    update();
  };
  const penGone = (e: PointerEvent) => {
    if (e.pointerType !== "pen") return;
    clearTimeout(rest);
    rest = window.setTimeout(() => {
      penNear = false;
      update();
    }, REST_MS);
  };
  for (const type of ["pointerenter", "pointerdown", "pointermove"] as const) canvas.addEventListener(type, penHere);
  for (const type of ["pointerleave", "pointerup", "pointercancel"] as const) canvas.addEventListener(type, penGone);

  // Two fingers scroll even where one writes. The browser would do it only by leaving `touch-action`
  // open, and then it would also take the first finger's stroke.
  let panAt: number | null = null;
  const middle = (e: TouchEvent) => [...e.touches].reduce((sum, t) => sum + t.clientY, 0) / e.touches.length;
  const start = (e: TouchEvent) => {
    // A pen that does not hover is only known by its first touch, too late for `touch-action`.
    const onCanvas = e.target === canvas;
    if ((onCanvas && fingerWrites()) || penNear || writing()) {
      // The buttons of the bar still answer a touch.
      if (!(e.target as HTMLElement).closest("button")) e.preventDefault();
    }
    if (onCanvas && e.touches.length === 2 && fingerWrites() && !penNear) {
      drop();
      panAt = middle(e);
    }
  };
  const move = (e: TouchEvent) => {
    if (panAt === null || e.touches.length < 2) return;
    const y = middle(e);
    canvas.closest(".view-content")?.scrollBy(0, panAt - y);
    panAt = y;
  };
  const stop = (e: TouchEvent) => {
    if (!e.touches.length) panAt = null;
  };
  sheet.addEventListener("touchstart", start, { passive: false });
  canvas.addEventListener("touchmove", move, { passive: true });
  canvas.addEventListener("touchend", stop);
  canvas.addEventListener("touchcancel", stop);
  // A long press is a pen held still at the end of a shape, not a call for a menu.
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  update();
  return {
    /** Whether this touch is for scrolling: a hand beside the pen, or a second finger. */
    scrolls: (e: PointerEvent) => e.pointerType === "touch" && (!fingerWrites() || penNear || panAt !== null),
    toggle() {
      choose(fingerWrites() ? "scrolls" : "writes");
      update();
      changed();
    },
    stop: () => clearTimeout(rest),
  };
}
