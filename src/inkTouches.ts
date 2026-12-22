/** The stroke just written as the iPhone felt it, which is finer than what it tells the page. */

import { invoke } from "@tauri-apps/api/core";

type Point = [number, number];

/**
 * The points of the newest stroke that starts and ends where the page saw this one do, in the
 * page's own pixels: x, y and milliseconds from its start. None when no stroke fits.
 */
export async function feltStroke(from: Point, to: Point): Promise<[number, number, number][] | null> {
  const strokes = await invoke<number[][]>("ink_touches").catch(() => []);
  const near = (s: number[], i: number, p: Point) => Math.hypot((s[i] ?? 1e9) - p[0], (s[i + 1] ?? 1e9) - p[1]) < 2;
  const s = strokes.reverse().find((t) => t.length >= 3 && near(t, 0, from) && near(t, t.length - 3, to));
  if (!s) return null;
  const out: [number, number, number][] = [];
  for (let i = 0; i + 2 < s.length; i += 3) out.push([s[i] ?? 0, s[i + 1] ?? 0, (s[i + 2] ?? 0) - (s[2] ?? 0)]);
  return out;
}
