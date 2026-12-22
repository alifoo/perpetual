// The floating action belt: dragged by its grip (or any spot that is not a button) anywhere over the
// workspace, and kept there across launches. Double-clicking the grip puts it back at the bottom center.

const KEY = "perpetual.belt";
const MARGIN = 8;

/** Where the belt sits, as fractions of the free room in the workspace (0 = left/top, 1 = right/bottom). */
type Spot = { x: number; y: number };

export function makeBeltMovable(belt: HTMLElement, area: HTMLElement): void {
  let spot = load();

  const place = () => {
    if (!spot) {
      belt.style.left = belt.style.top = "";
      belt.classList.remove("is-placed");
      return;
    }
    const roomX = Math.max(0, area.clientWidth - belt.offsetWidth - MARGIN * 2);
    const roomY = Math.max(0, area.clientHeight - belt.offsetHeight - MARGIN * 2);
    belt.classList.add("is-placed");
    belt.style.left = `${MARGIN + roomX * spot.x}px`;
    belt.style.top = `${MARGIN + roomY * spot.y}px`;
  };

  belt.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const box = area.getBoundingClientRect();
    const start = belt.getBoundingClientRect();
    const dx = e.clientX - start.left;
    const dy = e.clientY - start.top;
    belt.classList.add("is-dragging");

    const move = (ev: PointerEvent) => {
      const roomX = Math.max(1, box.width - belt.offsetWidth - MARGIN * 2);
      const roomY = Math.max(1, box.height - belt.offsetHeight - MARGIN * 2);
      spot = {
        x: clamp((ev.clientX - dx - box.left - MARGIN) / roomX),
        y: clamp((ev.clientY - dy - box.top - MARGIN) / roomY),
      };
      place();
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      belt.classList.remove("is-dragging");
      if (spot) localStorage.setItem(KEY, JSON.stringify(spot));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end, { once: true });
    window.addEventListener("pointercancel", end, { once: true });
  });

  belt.querySelector(".belt-grip")?.addEventListener("dblclick", () => {
    spot = null;
    localStorage.removeItem(KEY);
    place();
  });

  // Also when the belt itself changes size: some of its buttons can be turned off.
  const sizes = new ResizeObserver(place);
  sizes.observe(area);
  sizes.observe(belt);
  place();
}

const clamp = (n: number) => Math.min(1, Math.max(0, n));

function load(): Spot | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as Spot | null;
    return s && Number.isFinite(s.x) && Number.isFinite(s.y) ? { x: clamp(s.x), y: clamp(s.y) } : null;
  } catch {
    return null;
  }
}
