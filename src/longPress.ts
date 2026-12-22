/**
 * A long press with a finger or a pen opens what a right click does. The web page of a tablet only
 * tells of a long press on a link, an image or text, and the app's lists are none of these.
 */

const HOLD_MS = 500;
/** How far a finger that stays put may slide. */
const SLIDE = 10;

export function longPressMenus(where: string) {
  let timer = 0;
  let from = { x: 0, y: 0 };
  let opened = false;
  const stop = () => clearTimeout(timer);
  const inside = (e: Event) => (e.target instanceof Element && e.target.closest(where) ? e.target : null);

  document.addEventListener(
    "pointerdown",
    (e) => {
      stop();
      opened = false;
      const target = inside(e);
      if (!target || e.pointerType === "mouse" || !e.isPrimary) return;
      from = { x: e.clientX, y: e.clientY };
      timer = window.setTimeout(() => {
        opened = true;
        target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: from.x, clientY: from.y }));
      }, HOLD_MS);
    },
    true,
  );
  document.addEventListener("pointermove", (e) => Math.hypot(e.clientX - from.x, e.clientY - from.y) > SLIDE && stop(), true);
  for (const type of ["pointerup", "pointercancel", "scroll"]) document.addEventListener(type, stop, true);
  // Lifting the finger is not a touch on what is under it.
  document.addEventListener(
    "click",
    (e) => {
      if (!opened) return;
      opened = false;
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
  // Where the page does tell of it, the menu opens once.
  document.addEventListener(
    "contextmenu",
    (e) => {
      if (!e.isTrusted || !inside(e)) return;
      stop();
      if (opened) {
        e.preventDefault();
        e.stopPropagation();
      }
      opened = true;
    },
    true,
  );
}
