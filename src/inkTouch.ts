/**
 * Fingers on the ink page. With a pen about, the pen writes and a finger scrolls the page; without
 * one, a finger writes and two fingers scroll and zoom. The page's bar has a button to choose.
 */

const KEY = "perpetual.finger";
type Finger = "writes" | "scrolls";

const chosen = () => localStorage.getItem(KEY) as Finger | null;
export const fingerWrites = () => chosen() !== "scrolls";
const choose = (f: Finger) => localStorage.setItem(KEY, f);

/** Two fingers that scroll are never exactly as far apart: less than this is not a zoom. */
const PINCH = 0.1;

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
  /** Moves the page with two fingers, and makes it `by` times bigger around the point between them. */
  move: (dx: number, dy: number, by: number, x: number, y: number) => void;
  /** The two fingers left the page. */
  moved: () => void;
  changed: () => void;
};

export function fingersOn({ sheet, canvas, writing, drop, move: movePage, moved, changed }: Page) {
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
  type Grip = { x: number; y: number; gap: number };
  let held: (Grip & { from: number; zooms: boolean }) | null = null;
  const grip = (e: TouchEvent): Grip => {
    const [a, b] = [e.touches[0], e.touches[1]] as [Touch, Touch];
    return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, gap: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)) };
  };
  const start = (e: TouchEvent) => {
    // A pen that does not hover is only known by its first touch, too late for `touch-action`.
    const onCanvas = e.target === canvas;
    if ((onCanvas && fingerWrites()) || penNear || writing()) {
      // The buttons of the bar still answer a touch.
      if (!(e.target as HTMLElement).closest("button")) e.preventDefault();
    }
    if (onCanvas && e.touches.length === 2 && fingerWrites() && !penNear) {
      drop();
      const g = grip(e);
      held = { ...g, from: g.gap, zooms: false };
    }
  };
  const move = (e: TouchEvent) => {
    if (!held || e.touches.length < 2) return;
    const g = grip(e);
    const zooms = held.zooms || Math.abs(g.gap / held.from - 1) > PINCH;
    movePage(g.x - held.x, g.y - held.y, zooms && held.zooms ? g.gap / held.gap : 1, g.x, g.y);
    held = { ...g, from: held.from, zooms };
  };
  const stop = (e: TouchEvent) => {
    if (e.touches.length || !held) return;
    held = null;
    moved();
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
    scrolls: (e: PointerEvent) => e.pointerType === "touch" && (!fingerWrites() || penNear || held !== null),
    toggle() {
      choose(fingerWrites() ? "scrolls" : "writes");
      update();
      changed();
    },
    stop: () => clearTimeout(rest),
  };
}
