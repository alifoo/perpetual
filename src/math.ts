import type { MarkedExtension } from "marked";

/**
 * Equations written in LaTeX: `$x^2$` in a line and `$$...$$` on their own. Marked finds them, so
 * nothing inside is read as markdown, and leaves a place for each; KaTeX, which is large, loads
 * only when a note has one.
 */

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
const place = (tex: string, block: boolean) => `<span class="math${block ? " is-block" : ""}" data-tex="${esc(tex.trim())}">${esc(tex.trim())}</span>`;

const BLOCK = /^\$\$([\s\S]+?)\$\$/;
// Not money: "R$ 5 e R$ 10" and "$5 and $10" are left alone. A space may not come right inside
// the signs, nor a digit right after them.
const INLINE = /^\$(?!\s)((?:\\[\s\S]|[^\\$\n])+?)(?<!\s)\$(?!\d)/;

export const mathInMarkdown: MarkedExtension = {
  extensions: [
    {
      name: "mathBlock",
      level: "block",
      start: (src) => src.match(/(^|\n) {0,3}\$\$/)?.index,
      tokenizer(src) {
        const m = /^ {0,3}\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/.exec(src);
        return m ? { type: "mathBlock", raw: m[0], tex: m[1] ?? "" } : undefined;
      },
      renderer: (t) => `<p>${place(String(t.tex), true)}</p>\n`,
    },
    {
      name: "mathInline",
      level: "inline",
      // A letter before the sign makes it money: R$, US$.
      start: (src) => src.match(/(?<![\p{L}\p{N}\\$])\$/u)?.index,
      tokenizer(src) {
        const block = BLOCK.exec(src);
        const m = block ?? INLINE.exec(src);
        return m ? { type: "mathInline", raw: m[0], tex: m[1] ?? "", block: !!block } : undefined;
      },
      renderer: (t) => place(String(t.tex), !!t.block),
    },
  ],
};

export type Katex = typeof import("katex").default;

export async function loadKatex(): Promise<Katex> {
  const [{ default: katex }] = await Promise.all([import("katex"), import("katex/dist/katex.min.css")]);
  return katex;
}

/** The equation `$...$` that `src` starts with. */
export const inlineMath = (src: string): { raw: string; tex: string } | null => {
  const m = src.startsWith("$$") ? null : INLINE.exec(src);
  return m ? { raw: m[0], tex: (m[1] ?? "").trim() } : null;
};

/** Draws the equations of a rendered note. One that is not valid LaTeX stays as it was typed. */
export async function drawMath(root: HTMLElement) {
  const all = [...root.querySelectorAll<HTMLElement>(".math[data-tex]")];
  if (!all.length) return;
  const katex = await loadKatex();
  for (const el of all) {
    const tex = el.dataset.tex ?? "";
    try {
      katex.render(tex, el, { displayMode: el.classList.contains("is-block"), throwOnError: true, strict: "ignore" });
    } catch (e) {
      el.classList.add("is-wrong");
      el.title = e instanceof Error ? e.message.replace(/^KaTeX parse error: /, "") : "";
      el.textContent = tex;
    }
  }
}
