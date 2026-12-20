import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import { vault, type VaultFile } from "../vault";

type GNode = SimulationNodeDatum & { id: string; file: VaultFile; degree: number; r: number };
type GLink = SimulationLinkDatum<GNode>;

/** Posições guardadas entre aberturas, para o grafo não recomeçar do zero. */
const positions = new Map<string, { x: number; y: number }>();
const camera = { x: 0, y: 0, k: 1, set: false, root: null as string | null };

export function renderGraph(container: HTMLElement, open: (path: string, newTab: boolean) => void, signal: AbortSignal) {
  const wrap = document.createElement("div");
  wrap.className = "graph-view";
  const canvas = document.createElement("canvas");
  wrap.append(canvas);
  container.append(wrap);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  if (camera.root !== vault.root) {
    camera.root = vault.root;
    camera.set = false;
    positions.clear();
  }
  const notes = vault.files.filter((f) => f.ext === "md");
  if (!notes.length) {
    wrap.innerHTML = '<div class="view-error">Abra uma pasta com notas para ver o grafo.</div>';
    return;
  }
  const byRel = new Map<string, GNode>();
  const nodes: GNode[] = notes.map((file) => {
    const p = positions.get(file.rel);
    const n: GNode = { id: file.rel, file, degree: 0, r: 3, x: p?.x, y: p?.y };
    byRel.set(file.rel, n);
    return n;
  });
  const links: GLink[] = [];
  for (const f of notes) {
    for (const rel of f.links) {
      const target = byRel.get(rel);
      const source = byRel.get(f.rel);
      if (!target || !source || target === source) continue;
      links.push({ source, target });
      source.degree++;
      target.degree++;
    }
  }
  for (const n of nodes) n.r = 3 + Math.sqrt(n.degree) * 1.7;
  const neighbors = new Map<GNode, Set<GNode>>();
  for (const l of links) {
    const s = l.source as GNode;
    const t = l.target as GNode;
    if (!neighbors.has(s)) neighbors.set(s, new Set());
    if (!neighbors.has(t)) neighbors.set(t, new Set());
    neighbors.get(s)?.add(t);
    neighbors.get(t)?.add(s);
  }

  const hasPositions = nodes.some((n) => n.x !== undefined);
  const sim = forceSimulation(nodes)
    .force("link", forceLink<GNode, GLink>(links).distance(70).strength(0.5))
    .force("charge", forceManyBody<GNode>().strength(-140).distanceMax(500))
    .force("x", forceX(0).strength(0.05))
    .force("y", forceY(0).strength(0.05))
    .force("collide", forceCollide<GNode>((n) => n.r + 4))
    .stop();
  // Assenta o grafo antes do primeiro desenho, para ele não nascer embolado no centro.
  if (!hasPositions) sim.tick(nodes.length > 1500 ? 60 : 300);
  sim.alpha(hasPositions ? 0.3 : 0.05).on("tick", () => draw()).restart();
  signal.addEventListener("abort", () => {
    sim.stop();
    for (const n of nodes) if (n.x != null && n.y != null) positions.set(n.id, { x: n.x, y: n.y });
  });

  const css = getComputedStyle(document.body);
  const color = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const C = {
    node: color("--graph-node", "#999"),
    focus: color("--interactive-accent", "#8a5cf5"),
    line: color("--graph-line", "#444"),
    text: color("--text-normal", "#ddd"),
    tag: color("--graph-node-unresolved", "#666"),
  };

  let W = 0;
  let H = 0;
  const dpr = window.devicePixelRatio || 1;
  const resize = () => {
    W = wrap.clientWidth;
    H = wrap.clientHeight;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    if (!camera.set && W > 0) {
      fit();
      camera.set = true;
    }
    draw();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(wrap);
  signal.addEventListener("abort", () => ro.disconnect());

  let hover: GNode | null = null;

  /** Enquadra todas as notas na tela, com folga. */
  function fit() {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const n of nodes) {
      x0 = Math.min(x0, n.x ?? 0);
      y0 = Math.min(y0, n.y ?? 0);
      x1 = Math.max(x1, n.x ?? 0);
      y1 = Math.max(y1, n.y ?? 0);
    }
    const k = Math.min(1.6, Math.max(0.05, Math.min((W - 160) / Math.max(1, x1 - x0), (H - 160) / Math.max(1, y1 - y0))));
    camera.k = k;
    camera.x = W / 2 - ((x0 + x1) / 2) * k;
    camera.y = H / 2 - ((y0 + y1) / 2) * k;
  }

  function draw() {
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.translate(camera.x, camera.y);
    ctx.scale(camera.k, camera.k);
    const near = hover ? neighbors.get(hover) : null;
    const dim = (n: GNode) => hover !== null && n !== hover && !near?.has(n);

    ctx.lineWidth = 1 / camera.k;
    for (const l of links) {
      const s = l.source as GNode;
      const t = l.target as GNode;
      const lit = hover && (s === hover || t === hover);
      ctx.strokeStyle = lit ? C.focus : C.line;
      ctx.globalAlpha = hover && !lit ? 0.15 : lit ? 0.9 : 0.6;
      ctx.beginPath();
      ctx.moveTo(s.x ?? 0, s.y ?? 0);
      ctx.lineTo(t.x ?? 0, t.y ?? 0);
      ctx.stroke();
    }
    for (const n of nodes) {
      ctx.globalAlpha = dim(n) ? 0.2 : 1;
      ctx.fillStyle = n === hover ? C.focus : C.node;
      ctx.beginPath();
      ctx.arc(n.x ?? 0, n.y ?? 0, n.r, 0, Math.PI * 2);
      ctx.fill();
    }
    // Nomes: perto do zoom de leitura para todos, sempre para o ponto em foco e vizinhos.
    const labelAlpha = Math.min(1, Math.max(0, (camera.k - 0.45) / 0.4));
    ctx.font = `${12 / camera.k}px ${css.getPropertyValue("--font-interface").trim() || "sans-serif"}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const n of nodes) {
      const focus = n === hover || near?.has(n);
      const a = focus ? 1 : hover ? labelAlpha * 0.2 : labelAlpha;
      if (a <= 0.02) continue;
      ctx.globalAlpha = a;
      ctx.fillStyle = C.text;
      ctx.fillText(n.file.basename, n.x ?? 0, (n.y ?? 0) + n.r + 4 / camera.k);
    }
    ctx.globalAlpha = 1;
  }

  const toWorld = (cx: number, cy: number) => {
    const r = canvas.getBoundingClientRect();
    return { x: (cx - r.left - camera.x) / camera.k, y: (cy - r.top - camera.y) / camera.k };
  };
  const pick = (cx: number, cy: number) => {
    const p = toWorld(cx, cy);
    let best: GNode | null = null;
    let bestD = Infinity;
    for (const n of nodes) {
      const d = Math.hypot((n.x ?? 0) - p.x, (n.y ?? 0) - p.y);
      if (d < Math.max(n.r + 3, 8 / camera.k) && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best;
  };

  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > 0) {
        const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002));
        const k = Math.min(6, Math.max(0.05, camera.k * factor));
        camera.x = mx - ((mx - camera.x) * k) / camera.k;
        camera.y = my - ((my - camera.y) * k) / camera.k;
        camera.k = k;
      }
      draw();
    },
    { passive: false, signal },
  );

  let drag: { node: GNode | null; x: number; y: number; moved: boolean } | null = null;
  canvas.addEventListener(
    "pointerdown",
    (e) => {
      const node = pick(e.clientX, e.clientY);
      drag = { node, x: e.clientX, y: e.clientY, moved: false };
      canvas.setPointerCapture(e.pointerId);
      if (node) {
        node.fx = node.x;
        node.fy = node.y;
        sim.alphaTarget(0.2).restart();
      }
    },
    { signal },
  );
  canvas.addEventListener(
    "pointermove",
    (e) => {
      if (!drag) {
        const h = pick(e.clientX, e.clientY);
        if (h !== hover) {
          hover = h;
          canvas.style.cursor = h ? "pointer" : "default";
          draw();
        }
        return;
      }
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      if (drag.node) {
        const p = toWorld(e.clientX, e.clientY);
        drag.node.fx = p.x;
        drag.node.fy = p.y;
      } else {
        camera.x += dx;
        camera.y += dy;
        drag.x = e.clientX;
        drag.y = e.clientY;
        draw();
      }
    },
    { signal },
  );
  canvas.addEventListener(
    "pointerup",
    (e) => {
      if (!drag) return;
      const { node, moved } = drag;
      drag = null;
      if (node) {
        node.fx = null;
        node.fy = null;
        sim.alphaTarget(0);
        if (!moved) open(node.file.path, e.metaKey || e.ctrlKey);
      }
    },
    { signal },
  );
  canvas.addEventListener(
    "dblclick",
    () => {
      fit();
      draw();
    },
    { signal },
  );
  canvas.addEventListener(
    "pointerleave",
    () => {
      if (hover && !drag) {
        hover = null;
        draw();
      }
    },
    { signal },
  );
}
