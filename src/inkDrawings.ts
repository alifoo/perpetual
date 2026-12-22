import { lineWidth } from "./brush";
import { boundsOf, fromSvg, rowsOf, toSvg } from "./inkDraw";
import { ROW_H, STRIDE } from "./inkPage";

/**
 * The drawings of an open ink page. Each one is an SVG file beside the note, shown where the note
 * has `![[its name]]` on a line of its own. The file is the drawing: its strokes are read from it
 * when the page opens and written back as they change, so they sync like any other file. Only how
 * far below the text before it it starts, which the note cannot say, is kept with the page's ink.
 */

/** The drawing files of a note, by file name. */
export type DrawingFiles = {
  read: (name: string) => Promise<string | null>;
  write: (name: string, svg: string) => Promise<void>;
  /** A name no file in the vault has. */
  fresh: () => string;
  remove: (name: string) => Promise<void>;
};

export type DrawnStroke = { id: string; at: number; pts: number[]; pen?: number[] };
export type Drawing = { name: string; row: number; rows: number; strokes: DrawnStroke[] };

export class Drawings {
  private readonly all = new Map<string, Drawing>();
  private readonly asked = new Set<string>();
  private readonly timers = new Map<string, number>();
  /** The last write of each file, for its removal to wait for. */
  private readonly writes = new Map<string, Promise<void>>();
  private readonly files: DrawingFiles;
  private readonly gaps: Record<string, number>;
  private readonly changed: () => void;
  private readonly failed: (e: unknown) => void;

  constructor(files: DrawingFiles, gaps: Record<string, number>, changed: () => void, failed: (e: unknown) => void) {
    this.files = files;
    this.gaps = gaps;
    this.changed = changed;
    this.failed = failed;
  }

  /** The drawings among the files a note shows. Those not read yet are read, and `changed` runs. */
  shown(names: string[]): Map<string, Drawing> {
    const out = new Map<string, Drawing>();
    for (const name of names) {
      const d = this.all.get(name);
      if (d) out.set(name, d);
      else if (!this.asked.has(name)) {
        this.asked.add(name);
        void this.files.read(name).then((svg) => {
          const strokes = svg === null ? null : fromSvg(svg, 0);
          if (!strokes?.length || this.all.has(name)) return;
          this.all.set(name, { name, row: 0, rows: rowsOf(boundsOf(strokes)).rows, strokes: strokes.map((pts, i) => ({ id: `${name}#${i}`, at: 0, pts })) });
          this.changed();
        }, this.failed);
      }
    }
    return out;
  }

  /** Rows from the text before the drawing to its first row, when the page remembers it. */
  gap(name: string): number | null {
    return this.gaps[name] ?? null;
  }

  setGap(name: string, gap: number) {
    this.gaps[name] = gap;
  }

  create(strokes: DrawnStroke[]): Drawing {
    const name = this.files.fresh();
    const d: Drawing = { name, row: 0, rows: 1, strokes: [] };
    this.asked.add(name);
    this.all.set(name, d);
    this.add(d, strokes);
    return d;
  }

  add(d: Drawing, strokes: DrawnStroke[]) {
    d.strokes.push(...strokes);
    this.touch(d);
  }

  /** Takes strokes out of a drawing and returns them. */
  take(d: Drawing, ids: Set<string>): DrawnStroke[] {
    const out = d.strokes.filter((s) => ids.has(s.id));
    d.strokes = d.strokes.filter((s) => !ids.has(s.id));
    if (d.strokes.length) this.touch(d);
    return out;
  }

  /** Moves every stroke of `from` to `into`. What `from` had still to be written is not. */
  join(into: Drawing, from: Drawing) {
    this.stop(from);
    this.add(into, from.strokes);
    from.strokes = [];
  }

  /** The drawing is gone from the note: so is its file. */
  drop(d: Drawing) {
    this.stop(d);
    this.all.delete(d.name);
    delete this.gaps[d.name];
    void (this.writes.get(d.name) ?? Promise.resolve()).then(() => this.files.remove(d.name)).catch(this.failed);
  }

  /** Moves a drawing to the row the page gives it. */
  move(d: Drawing, row: number) {
    const dy = (row - d.row) * ROW_H;
    for (const s of d.strokes)
      for (const pts of s.pen ? [s.pts, s.pen] : [s.pts]) for (let i = 1; i < pts.length; i += STRIDE) pts[i] = Math.round(((pts[i] ?? 0) + dy) * 10) / 10;
    d.row = row;
  }

  /** Writes at once what is waiting to be written. */
  async flush() {
    for (const [name, t] of this.timers) {
      clearTimeout(t);
      const d = this.all.get(name);
      if (d) this.write(d);
    }
    this.timers.clear();
    await Promise.all(this.writes.values());
  }

  private stop(d: Drawing) {
    clearTimeout(this.timers.get(d.name));
    this.timers.delete(d.name);
  }

  private touch(d: Drawing) {
    const { row, rows } = rowsOf(boundsOf(d.strokes.map((s) => s.pts)));
    const gap = this.gaps[d.name];
    if (gap !== undefined) this.gaps[d.name] = gap + row - d.row;
    d.row = row;
    d.rows = rows;
    clearTimeout(this.timers.get(d.name));
    this.timers.set(
      d.name,
      window.setTimeout(() => {
        this.timers.delete(d.name);
        this.write(d);
      }, 500),
    );
  }

  private write(d: Drawing) {
    const svg = toSvg(d.strokes.map((s) => s.pts), d.row, (p) => lineWidth(p, 1));
    this.writes.set(d.name, this.files.write(d.name, svg).catch(this.failed));
  }
}
