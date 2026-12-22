import { convertFileSrc } from "@tauri-apps/api/core";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { extOf, joinPath, kindOf, parentDir } from "./kinds";
import { drawMath, mathInMarkdown } from "./math";
import { linkTarget, resolveLink, splitFrontmatter, vault } from "./vault";

marked.setOptions({ gfm: true, breaks: false });
marked.use(mathInMarkdown);

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

type Ctx = { path: string | null; depth: number };

const relOf = (path: string | null) => {
  if (!path || !vault.root) return null;
  const r = vault.root.replace(/\\/g, "/");
  const p = path.replace(/\\/g, "/");
  return p.startsWith(`${r}/`) ? p.slice(r.length + 1) : null;
};

/** Turns ![[embed]] and [[link]] into HTML before marked, outside code blocks. */
function wikilinks(md: string, ctx: Ctx): string {
  const parts = md.split(/(```[\s\S]*?```|`[^`\n]*`)/g);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part;
      return part.replace(/(!?)\[\[([^\]\n]+?)\]\]/g, (_all, bang: string, inner: string) => {
        const [targetPart, ...aliasParts] = inner.split("|");
        const alias = aliasParts.join("|").trim();
        const target = linkTarget(inner);
        const heading = (targetPart ?? "").includes("#") ? (targetPart ?? "").split("#").slice(1).join("#") : "";
        const file = resolveLink(target, relOf(ctx.path));
        if (bang) return embed(target, file?.path ?? null, alias, ctx);
        const label = alias || (heading ? `${target} > ${heading}` : target || heading);
        const cls = file ? "internal-link" : "internal-link is-unresolved";
        return `<a class="${cls}" href="#" data-href="${esc(target || "")}" data-heading="${esc(heading)}">${esc(label)}</a>`;
      });
    })
    .join("");
}

function embed(target: string, path: string | null, alias: string, ctx: Ctx): string {
  if (!path) return `<span class="embed is-unresolved">${esc(target)}</span>`;
  const kind = kindOf(path);
  const src = `data-asset="${esc(path)}"`;
  const size = /^\d+(x\d+)?$/.test(alias) ? ` data-size="${esc(alias)}"` : "";
  if (kind === "image") return `<img ${src}${size} alt="${esc(alias && !size ? alias : target)}">`;
  if (kind === "audio") return `<audio controls ${src}></audio>`;
  if (kind === "video") return `<video controls ${src}></video>`;
  if (kind === "markdown" && ctx.depth < 1) {
    const file = resolveLink(target, relOf(ctx.path));
    const body = file?.content != null ? splitFrontmatter(file.content).body : "";
    const inner = renderHtml(body, { path, depth: ctx.depth + 1 });
    return `<div class="markdown-embed"><div class="markdown-embed-title"><a class="internal-link" href="#" data-href="${esc(target)}">${esc(file?.basename ?? target)}</a></div>${inner}</div>`;
  }
  return `<a class="internal-link" href="#" data-href="${esc(target)}">${esc(alias || target)}</a>`;
}

function propertiesHtml(data: Record<string, unknown>): string {
  const keys = Object.keys(data);
  if (!keys.length) return "";
  const show = (v: unknown): string => {
    if (Array.isArray(v)) return v.map((x) => `<span class="pill">${esc(String(x))}</span>`).join("");
    if (v instanceof Date) return esc(v.toISOString().slice(0, 10));
    if (typeof v === "boolean") return `<input type="checkbox" disabled ${v ? "checked" : ""}>`;
    if (v && typeof v === "object") return esc(JSON.stringify(v));
    return esc(v == null ? "" : String(v));
  };
  const rows = keys
    .map((k) => `<div class="property"><div class="property-key">${esc(k)}</div><div class="property-value">${show(data[k])}</div></div>`)
    .join("");
  return `<div class="metadata-container"><div class="metadata-heading">Propriedades</div>${rows}</div>`;
}

function renderHtml(text: string, ctx: Ctx): string {
  const { data, body } = splitFrontmatter(text);
  const props = ctx.depth === 0 ? propertiesHtml(data) : "";
  const html = marked.parse(wikilinks(body, ctx), { async: false });
  return props + html;
}

const CALLOUT = /^\[!([\w-]+)\]([+-]?)\s*(.*)$/;

/** Markdown with wikilinks and embeds as safe HTML, already wired to the vault's files. */
export function renderMarkdown(text: string, path: string | null): HTMLElement {
  const el = document.createElement("div");
  el.className = "markdown-rendered";
  el.innerHTML = DOMPurify.sanitize(renderHtml(text, { path, depth: 0 }), {
    ADD_ATTR: ["data-href", "data-heading", "data-asset", "data-size", "data-tex", "controls"],
    ADD_TAGS: ["audio", "video"],
  });
  const dir = path ? parentDir(path) : null;

  // Local files only get the file protocol address after sanitizing.
  for (const node of el.querySelectorAll<HTMLElement>("[data-asset]")) {
    const p = node.dataset.asset ?? "";
    // A drawing changes while its note is open: its time of change makes the picture load again.
    const mtime = vault.files.find((f) => f.path === p)?.mtime;
    node.setAttribute("src", extOf(p) === "svg" && mtime ? `${convertFileSrc(p)}?v=${mtime}` : convertFileSrc(p));
    const [w, h] = (node.dataset.size ?? "").split("x");
    if (w) node.style.width = `${w}px`;
    if (h) node.style.height = `${h}px`;
  }
  for (const img of el.querySelectorAll<HTMLImageElement>("img:not([data-asset])")) {
    const src = img.getAttribute("src") ?? "";
    if (dir && src && !/^(https?:|data:)/i.test(src)) {
      let rel = src;
      try {
        rel = decodeURIComponent(src);
      } catch {}
      const viaVault = resolveLink(rel, relOf(path));
      img.src = convertFileSrc(viaVault?.path ?? joinPath(dir, rel));
    }
  }
  // Markdown links to another vault note become internal links.
  for (const a of el.querySelectorAll<HTMLAnchorElement>("a:not(.internal-link)")) {
    const href = a.getAttribute("href") ?? "";
    if (href && !/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith("#")) {
      a.classList.add("internal-link");
      try {
        a.dataset.href = decodeURIComponent(href.split("#")[0] ?? "");
      } catch {
        a.dataset.href = href.split("#")[0] ?? "";
      }
    } else if (/^https?:/i.test(href)) a.classList.add("external-link");
  }
  // Callouts: > [!type] Title
  for (const bq of el.querySelectorAll("blockquote")) {
    const first = bq.firstElementChild;
    if (!first || first.tagName !== "P") continue;
    const firstLine = (first.innerHTML.split("\n")[0] ?? "").trim();
    const m = CALLOUT.exec(firstLine);
    if (!m) continue;
    const type = (m[1] ?? "note").toLowerCase();
    const callout = document.createElement("div");
    callout.className = `callout callout-${type}`;
    const title = document.createElement("div");
    title.className = "callout-title";
    title.innerHTML = m[3] || type.charAt(0).toUpperCase() + type.slice(1);
    const content = document.createElement("div");
    content.className = "callout-content";
    first.innerHTML = first.innerHTML.split("\n").slice(1).join("\n");
    if (!first.textContent?.trim()) first.remove();
    content.append(...Array.from(bq.childNodes));
    callout.append(title, content);
    if (m[2] === "-") callout.classList.add("is-collapsed");
    title.addEventListener("click", () => callout.classList.toggle("is-collapsed"));
    bq.replaceWith(callout);
  }
  // Headings get an anchor for Outline and for [[note#heading]].
  for (const h of el.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")) {
    h.dataset.heading = h.textContent ?? "";
  }
  void drawMath(el);
  return el;
}
