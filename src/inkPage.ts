/** Page units: the page is always this wide, and drawn scaled to the width it gets. */
export const PAGE_W = 820;
export const TOP = 36;
export const ROW_H = 56;
/** Four numbers a point in a stroke: x, y, pressure, milliseconds since the stroke began. */
export const STRIDE = 4;
export const INK = "#1b1f27";

/** Where letters sit on a row: just above its ruled line. */
export const baselineOf = (row: number) => TOP + (row + 1) * ROW_H - 9;
