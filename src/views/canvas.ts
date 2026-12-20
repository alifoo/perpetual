import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { fileName, kindOf } from "../kinds";
import { renderMarkdown } from "../markdown";
import { resolveLink, splitFrontmatter, vault } from "../vault";

type Side = "top" | "right" | "bottom" | "left";
type CNode = {
  id: string;
  type: "text" | "file" | "link" | "group";
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  text?: string;
  file?: string;
  url?: string;
  label?: string;
};
type CEdge = {
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: Side;
  toSide?: Side;
  fromEnd?: "none" | "arrow";
  toEnd?: "none" | "arrow";
  color?: string;
  label?: string;
};

/** As seis cores prontas do JSON Canvas, nos tons do Obsidian. */
const PRESET: Record<string, string> = {
  "1": "#e93147",
  "2": "#ec7500",
  "3": "#e0ac00",
  "4": "#08b94e",
  "5": "#00bfbc",
  "6": "#7852ee",
};
const colorOf = (c?: string) => (c ? (PRESET[c] ?? c) : null);

const SVG = "http://www.w3.org/2000/svg";

/** Canvas só para leitura: arrastar move, pinça ou ⌘ + rolagem dá zoom. */
export function renderCanvas(
  container: HTMLElement,
  text: string,
  path: string,
  open: (path: string, newTab: boolean) => void,
  signal: AbortSignal,
) {
  let data: { nodes?: CNode[]; edges?: CEdge[] };
  try {
    data = JSON.parse(text || "{}");
  } catch (e) {
    container.innerHTML = `<div class="view-error">Este canvas não é um JSON válido: ${String(e)}<br>⌘E abre o texto para corrigir.</div>`;
    return;
  }
  const nodes = data.nodes ?? [];
  const edges = data.edges ?? [];

  const wrap = document.createElement("div");
  wrap.className = "canvas-wrapper";
  const board = document.createElement("div");
  board.className = "canvas-board";
  const svg = document.createElementNS(SVG, "svg");
  svg.classList.add("canvas-edges");
  svg.setAttribute("width", "1");
  svg.setAttribute("height", "1");
  svg.innerHTML =
    '<defs><marker id="canvas-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="context-stroke"/></marker></defs>';
  board.append(svg);
  wrap.append(board);
  container.append(wrap);

  const byId = new Map(nodes.map((n) => [n.id, n]));

  for (const n of nodes) {
    const el = document.createElement("div");
    el.className = `canvas-node canvas-node-${n.type}`;
    Object.assign(el.style, { left: `${n.x}px`, top: `${n.y}px`, width: `${n.width}px`, height: `${n.height}px` });
    const color = colorOf(n.color);
    if (color) el.style.setProperty("--canvas-color", color);
    if (n.type === "group") {
      if (n.label) {
        const label = document.createElement("div");
        label.className = "canvas-group-label";
        label.textContent = n.label;
        el.append(label);
      }
    } else {
      const body = document.createElement("div");
      body.className = "canvas-node-content";
      el.append(body);
      if (n.type === "text") body.append(renderMarkdown(n.text ?? "", path));
      else if (n.type === "link") {
        body.innerHTML = '<div class="canvas-link"></div>';
        const a = document.createElement("a");
        a.href = "#";
        a.className = "external-link";
        a.textContent = n.url ?? "";
        a.onclick = (e) => {
          e.preventDefault();
          if (n.url) openUrl(n.url);
        };
        body.firstElementChild?.append(a);
      } else if (n.type === "file") fileNode(body, n.file ?? "");
    }
    board.append(el);
  }

  function fileNode(body: HTMLElement, rel: string) {
    const file = vault.byRel.get(rel) ?? resolveLink(rel, null);
    const title = document.createElement("a");
    title.className = "canvas-file-title internal-link";
    title.href = "#";
    title.textContent = file?.basename ?? fileName(rel);
    title.onclick = (e) => {
      e.preventDefault();
      if (file) open(file.path, e.metaKey || e.ctrlKey);
    };
    body.append(title);
    if (!file) return;
    const kind = kindOf(file.path);
    if (kind === "image") {
      const img = document.createElement("img");
      img.src = convertFileSrc(file.path);
      body.classList.add("is-image");
      body.append(img);
    } else if (kind === "markdown" && file.content != null) {
      body.append(renderMarkdown(splitFrontmatter(file.content).body, file.path));
    }
  }

  const anchor = (n: CNode, side: Side) => {
    if (side === "top") return [n.x + n.width / 2, n.y];
    if (side === "bottom") return [n.x + n.width / 2, n.y + n.height];
    if (side === "left") return [n.x, n.y + n.height / 2];
    return [n.x + n.width, n.y + n.height / 2];
  };
  const guessSide = (a: CNode, b: CNode): Side => {
    const dx = b.x + b.width / 2 - (a.x + a.width / 2);
    const dy = b.y + b.height / 2 - (a.y + a.height / 2);
    return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "bottom" : "top";
  };
  const normal: Record<Side, [number, number]> = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };

  for (const e of edges) {
    const a = byId.get(e.fromNode);
    const b = byId.get(e.toNode);
    if (!a || !b) continue;
    const fs = e.fromSide ?? guessSide(a, b);
    const ts = e.toSide ?? guessSide(b, a);
    const [x1 = 0, y1 = 0] = anchor(a, fs);
    const [x2 = 0, y2 = 0] = anchor(b, ts);
    const k = Math.max(40, Math.hypot(x2 - x1, y2 - y1) * 0.4);
    const c1 = [x1 + normal[fs][0] * k, y1 + normal[fs][1] * k];
    const c2 = [x2 + normal[ts][0] * k, y2 + normal[ts][1] * k];
    const p = document.createElementNS(SVG, "path");
    p.setAttribute("d", `M${x1} ${y1} C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${x2} ${y2}`);
    p.classList.add("canvas-edge");
    const color = colorOf(e.color);
    if (color) p.style.stroke = color;
    if ((e.toEnd ?? "arrow") === "arrow") p.setAttribute("marker-end", "url(#canvas-arrow)");
    if ((e.fromEnd ?? "none") === "arrow") p.setAttribute("marker-start", "url(#canvas-arrow)");
    svg.append(p);
    if (e.label) {
      // Ponto do meio da curva de Bézier, onde fica o rótulo.
      const t = 0.5;
      const bx = (1 - t) ** 3 * x1 + 3 * (1 - t) ** 2 * t * (c1[0] ?? 0) + 3 * (1 - t) * t ** 2 * (c2[0] ?? 0) + t ** 3 * x2;
      const by = (1 - t) ** 3 * y1 + 3 * (1 - t) ** 2 * t * (c1[1] ?? 0) + 3 * (1 - t) * t ** 2 * (c2[1] ?? 0) + t ** 3 * y2;
      const label = document.createElement("div");
      label.className = "canvas-edge-label";
      label.textContent = e.label;
      Object.assign(label.style, { left: `${bx}px`, top: `${by}px` });
      board.append(label);
    }
  }

  // Câmera: deslocamento e zoom aplicados ao quadro inteiro.
  let tx = 0;
  let ty = 0;
  let scale = 1;
  const apply = () => {
    board.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    wrap.style.setProperty("--canvas-scale", String(scale));
  };
  const fit = () => {
    if (!nodes.length) return apply();
    const minX = Math.min(...nodes.map((n) => n.x));
    const minY = Math.min(...nodes.map((n) => n.y));
    const maxX = Math.max(...nodes.map((n) => n.x + n.width));
    const maxY = Math.max(...nodes.map((n) => n.y + n.height));
    const W = wrap.clientWidth || 800;
    const H = wrap.clientHeight || 600;
    scale = Math.min(1, (W - 80) / (maxX - minX), (H - 80) / (maxY - minY));
    tx = (W - (maxX - minX) * scale) / 2 - minX * scale;
    ty = (H - (maxY - minY) * scale) / 2 - minY * scale;
    apply();
  };
  requestAnimationFrame(fit);

  wrap.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const r = wrap.getBoundingClientRect();
        const mx = e.clientX - r.left;
        const my = e.clientY - r.top;
        const next = Math.min(4, Math.max(0.1, scale * Math.exp(-e.deltaY * 0.01)));
        tx = mx - ((mx - tx) * next) / scale;
        ty = my - ((my - ty) * next) / scale;
        scale = next;
      } else {
        tx -= e.deltaX;
        ty -= e.deltaY;
      }
      apply();
    },
    { passive: false, signal },
  );
  let drag: { x: number; y: number } | null = null;
  wrap.addEventListener(
    "pointerdown",
    (e) => {
      if ((e.target as HTMLElement).closest(".canvas-node-content, a")) return;
      drag = { x: e.clientX - tx, y: e.clientY - ty };
      wrap.setPointerCapture(e.pointerId);
      wrap.classList.add("is-dragging");
    },
    { signal },
  );
  wrap.addEventListener(
    "pointermove",
    (e) => {
      if (!drag) return;
      tx = e.clientX - drag.x;
      ty = e.clientY - drag.y;
      apply();
    },
    { signal },
  );
  wrap.addEventListener(
    "pointerup",
    () => {
      drag = null;
      wrap.classList.remove("is-dragging");
    },
    { signal },
  );
  wrap.addEventListener("dblclick", (e) => !(e.target as HTMLElement).closest(".canvas-node") && fit(), { signal });
}
