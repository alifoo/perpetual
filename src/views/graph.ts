import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import { icon } from "../icons";
import { kindOf } from "../kinds";
import { resolveLink, vault, type VaultFile } from "../vault";

/** As mesmas opções do grafo do Obsidian, com os mesmos intervalos. */
type GraphSettings = {
  search: string;
  tags: boolean;
  attachments: boolean;
  existingOnly: boolean;
  orphans: boolean;
  arrows: boolean;
  textFade: number;
  nodeSize: number;
  linkThickness: number;
  centerForce: number;
  repelForce: number;
  linkForce: number;
  linkDistance: number;
  depth: number;
};

const DEFAULTS: GraphSettings = {
  search: "",
  tags: false,
  attachments: false,
  existingOnly: true,
  orphans: true,
  arrows: false,
  textFade: 0,
  nodeSize: 1,
  linkThickness: 1,
  centerForce: 0.5,
  repelForce: 10,
  linkForce: 1,
  linkDistance: 250,
  depth: 1,
};

const storeKey = (local: boolean) => (local ? "folha.graph.local" : "folha.graph");
const loadSettings = (local: boolean): GraphSettings => ({
  ...DEFAULTS,
  ...(local ? { linkDistance: 150 } : {}),
  ...JSON.parse(localStorage.getItem(storeKey(local)) ?? "{}"),
});

type NodeKind = "note" | "attachment" | "tag" | "unresolved";
type GNode = SimulationNodeDatum & { id: string; label: string; kind: NodeKind; file: VaultFile | null; degree: number; r: number };
type GLink = SimulationLinkDatum<GNode> & { source: GNode; target: GNode };

/** Posições guardadas entre aberturas, para o grafo não recomeçar do zero. */
const positions = new Map<string, { x: number; y: number }>();
const globalCamera = { x: 0, y: 0, k: 1, set: false, root: null as string | null };

function buildModel(s: GraphSettings, center: string | null) {
  const q = s.search.trim().toLowerCase();
  const matches = (f: VaultFile) => !q || f.rel.toLowerCase().includes(q);
  const nodes = new Map<string, GNode>();
  const add = (id: string, kind: NodeKind, label: string, file: VaultFile | null) => {
    let n = nodes.get(id);
    if (!n) {
      const p = positions.get(id);
      n = { id, kind, label, file, degree: 0, r: 0, x: p?.x, y: p?.y };
      nodes.set(id, n);
    }
    return n;
  };
  const edges = new Map<string, GLink>();
  const link = (a: GNode, b: GNode) => {
    if (a === b) return;
    const key = `${a.id}\u0000${b.id}`;
    if (!edges.has(key) && !edges.has(`${b.id}\u0000${a.id}`)) edges.set(key, { source: a, target: b });
  };

  const notes = vault.files.filter((f) => f.ext === "md" && (matches(f) || f.rel === center));
  for (const f of notes) add(f.rel, "note", f.basename, f);
  if (s.attachments)
    for (const f of vault.files) if (f.ext !== "md" && kindOf(f.path) && matches(f)) add(f.rel, "attachment", f.name, f);

  for (const f of notes) {
    const from = nodes.get(f.rel);
    if (!from) continue;
    for (const rel of f.links) {
      const to = nodes.get(rel);
      if (to) link(from, to);
    }
    if (!s.existingOnly)
      for (const raw of f.rawLinks) {
        if (resolveLink(raw, f.rel)) continue;
        link(from, add(`?${raw.toLowerCase()}`, "unresolved", raw, null));
      }
    if (s.tags) for (const t of f.tags) link(from, add(`#${t}`, "tag", `#${t}`, null));
  }

  let list = [...nodes.values()];
  let links = [...edges.values()];

  if (center) {
    // Grafo local: só o que está a até `depth` passos da nota aberta.
    const adj = new Map<GNode, GNode[]>();
    for (const l of links) {
      adj.set(l.source, [...(adj.get(l.source) ?? []), l.target]);
      adj.set(l.target, [...(adj.get(l.target) ?? []), l.source]);
    }
    const start = nodes.get(center);
    const keep = new Set<GNode>(start ? [start] : []);
    let frontier = start ? [start] : [];
    for (let d = 0; d < s.depth; d++) {
      const next: GNode[] = [];
      for (const n of frontier)
        for (const m of adj.get(n) ?? [])
          if (!keep.has(m)) {
            keep.add(m);
            next.push(m);
          }
      frontier = next;
    }
    list = list.filter((n) => keep.has(n));
    links = links.filter((l) => keep.has(l.source) && keep.has(l.target));
  }

  for (const l of links) {
    l.source.degree++;
    l.target.degree++;
  }
  if (!s.orphans && !center) list = list.filter((n) => n.degree > 0);
  return { nodes: list, links, center: center ? (nodes.get(center) ?? null) : null };
}

export type GraphOptions = { center?: string | null };

export function renderGraph(
  container: HTMLElement,
  open: (path: string, newTab: boolean) => void,
  signal: AbortSignal,
  opts: GraphOptions = {},
) {
  const local = opts.center !== undefined;
  const s = loadSettings(local);
  const save = () => localStorage.setItem(storeKey(local), JSON.stringify(s));

  const wrap = document.createElement("div");
  wrap.className = `graph-view${local ? " is-local" : ""}`;
  const canvas = document.createElement("canvas");
  wrap.append(canvas);
  container.append(wrap);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  if (!local && globalCamera.root !== vault.root) {
    globalCamera.root = vault.root;
    globalCamera.set = false;
    positions.clear();
  }
  const camera = local ? { x: 0, y: 0, k: 1, set: false, root: null } : globalCamera;

  const css = getComputedStyle(document.body);
  const color = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const C = {
    node: color("--graph-node", "#888"),
    nodeLight: color("--graph-node-light", "#fff"),
    nodeDark: color("--graph-node-dark", "#444"),
    focus: color("--graph-node-focused", "#000"),
    faint: color("--graph-node-unresolved", "#bbb"),
    line: color("--graph-line", "#ccc"),
    lineFocus: color("--graph-line-focused", "#000"),
    text: color("--graph-text", "#222"),
    font: color("--font-interface", "monospace"),
  };

  let model = buildModel(s, opts.center ?? null);
  let neighbors = new Map<GNode, Set<GNode>>();
  let sim: Simulation<GNode, GLink> | null = null;
  let hover: GNode | null = null;
  let W = 0;
  let H = 0;
  const dpr = window.devicePixelRatio || 1;

  const radius = (n: GNode) => (n.kind === "tag" ? 3.5 : 3) * s.nodeSize * (1 + Math.sqrt(n.degree) * 0.45);

  function storePositions() {
    for (const n of model.nodes) if (n.x != null && n.y != null) positions.set(n.id, { x: n.x, y: n.y });
  }

  function applyForces() {
    if (!sim) return;
    sim
      .force("link", forceLink<GNode, GLink>(model.links).distance(s.linkDistance * 0.45).strength(s.linkForce * 0.5))
      .force("charge", forceManyBody<GNode>().strength(-s.repelForce * 32).distanceMax(900))
      .force("x", forceX(0).strength(s.centerForce * 0.14))
      .force("y", forceY(0).strength(s.centerForce * 0.14))
      .force("collide", forceCollide<GNode>((n) => n.r + 3));
  }

  function start() {
    sim?.stop();
    neighbors = new Map();
    for (const l of model.links) {
      if (!neighbors.has(l.source)) neighbors.set(l.source, new Set());
      if (!neighbors.has(l.target)) neighbors.set(l.target, new Set());
      neighbors.get(l.source)?.add(l.target);
      neighbors.get(l.target)?.add(l.source);
    }
    for (const n of model.nodes) n.r = radius(n);
    if (model.center) {
      model.center.fx = 0;
      model.center.fy = 0;
    }
    // Contado antes de criar a simulação: o d3 dá posição inicial a todo ponto que não tem.
    const fresh = model.nodes.filter((n) => n.x === undefined).length;
    sim = forceSimulation(model.nodes).stop();
    applyForces();
    // Assenta o grafo antes do primeiro desenho, para ele não nascer embolado no centro.
    if (fresh > model.nodes.length / 3) sim.tick(model.nodes.length > 1500 ? 60 : 300);
    sim.alpha(fresh ? 0.3 : 0.08).on("tick", draw).restart();
  }

  function rebuild() {
    storePositions();
    model = buildModel(s, opts.center ?? null);
    hover = null;
    start();
    draw();
  }

  /** Enquadra todas as notas na tela, com folga. */
  function fit() {
    if (!model.nodes.length || !W) return;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const n of model.nodes) {
      x0 = Math.min(x0, (n.x ?? 0) - n.r);
      y0 = Math.min(y0, (n.y ?? 0) - n.r);
      x1 = Math.max(x1, (n.x ?? 0) + n.r);
      y1 = Math.max(y1, (n.y ?? 0) + n.r);
    }
    // Folga para os nomes embaixo e dos lados dos pontos da borda.
    const pad = Math.min(local ? 90 : 200, W * 0.22);
    const k = Math.min(local ? 1.4 : 1.2, Math.max(0.05, Math.min((W - pad) / Math.max(1, x1 - x0), (H - pad) / Math.max(1, y1 - y0))));
    camera.k = k;
    camera.x = W / 2 - ((x0 + x1) / 2) * k;
    camera.y = H / 2 - ((y0 + y1) / 2) * k;
  }

  function draw() {
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!model.nodes.length) {
      ctx.fillStyle = C.faint;
      ctx.font = `13px ${C.font}`;
      ctx.textAlign = "center";
      ctx.fillText(local ? "Sem links nesta nota." : "Nenhuma nota com esses filtros.", W / 2, H / 2);
      return;
    }
    ctx.translate(camera.x, camera.y);
    ctx.scale(camera.k, camera.k);
    const k = camera.k;
    const near = hover ? neighbors.get(hover) : null;
    const lit = (n: GNode) => !hover || n === hover || !!near?.has(n);

    // Linhas
    const lw = s.linkThickness / k;
    for (const l of model.links) {
      const on = hover !== null && (l.source === hover || l.target === hover);
      ctx.strokeStyle = on ? C.lineFocus : C.line;
      ctx.globalAlpha = hover && !on ? 0.2 : 1;
      ctx.lineWidth = on ? lw * 1.6 : lw;
      const sx = l.source.x ?? 0;
      const sy = l.source.y ?? 0;
      const tx = l.target.x ?? 0;
      const ty = l.target.y ?? 0;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      if (s.arrows) {
        const ang = Math.atan2(ty - sy, tx - sx);
        const ex = tx - Math.cos(ang) * (l.target.r + 1.5 / k);
        const ey = ty - Math.sin(ang) * (l.target.r + 1.5 / k);
        const size = (4 + s.linkThickness * 2) / k;
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - Math.cos(ang - 0.45) * size, ey - Math.sin(ang - 0.45) * size);
        ctx.lineTo(ex - Math.cos(ang + 0.45) * size, ey - Math.sin(ang + 0.45) * size);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Pontos: a forma diz o tipo (nota cheia, tag vazada, anexo quadrado, link sem arquivo cinza).
    // Notas e anexos são de vidro: brilho em cima à esquerda, cor no meio, borda mais escura.
    // Acima de 1500 pontos o vidro sai, para o desenho não pesar.
    const glassy = model.nodes.length <= 1500;
    for (const n of model.nodes) {
      const x = n.x ?? 0;
      const y = n.y ?? 0;
      ctx.globalAlpha = lit(n) ? 1 : 0.18;
      const focus = n === hover || n === model.center;
      const base = focus ? C.focus : n.kind === "unresolved" ? C.faint : C.node;
      ctx.strokeStyle = base;
      if (glassy && n.kind !== "tag") {
        const g = ctx.createRadialGradient(x - n.r * 0.35, y - n.r * 0.45, n.r * 0.05, x, y, n.r * 1.05);
        g.addColorStop(0, n.kind === "unresolved" || focus ? "#ffffff" : C.nodeLight);
        g.addColorStop(0.5, base);
        g.addColorStop(1, n.kind === "unresolved" ? "#8d8d8d" : focus ? "#c25e00" : C.nodeDark);
        ctx.fillStyle = g;
      } else {
        ctx.fillStyle = base;
      }
      ctx.beginPath();
      if (n.kind === "attachment") {
        ctx.roundRect(x - n.r, y - n.r, n.r * 2, n.r * 2, n.r * 0.35);
        ctx.fill();
      } else if (n.kind === "tag") {
        ctx.lineWidth = Math.max(1.2 / k, n.r * 0.35);
        ctx.arc(x, y, n.r * 0.85, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.arc(x, y, n.r, 0, Math.PI * 2);
        ctx.fill();
      }
      if (n === model.center) {
        ctx.lineWidth = 1.5 / k;
        ctx.beginPath();
        ctx.arc(x, y, n.r + 4 / k, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Nomes: aparecem com o zoom (o "esmaecer" do Obsidian), sempre no ponto em foco e vizinhos.
    const k0 = 0.4 * 2 ** -s.textFade;
    const labelAlpha = Math.min(1, Math.max(0, (k - k0) / (k0 * 0.7)));
    ctx.font = `${11 / k}px ${C.font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const vx0 = -camera.x / k;
    const vy0 = -camera.y / k;
    const vx1 = vx0 + W / k;
    const vy1 = vy0 + H / k;
    for (const n of model.nodes) {
      const x = n.x ?? 0;
      const y = n.y ?? 0;
      if (x < vx0 - 200 || x > vx1 + 200 || y < vy0 - 50 || y > vy1 + 50) continue;
      const focus = n === hover || n === model.center || !!near?.has(n);
      const a = focus ? 1 : hover ? labelAlpha * 0.15 : labelAlpha;
      if (a <= 0.02) continue;
      ctx.globalAlpha = a;
      ctx.fillStyle = n.kind === "unresolved" ? C.faint : C.text;
      ctx.fillText(n.label, x, y + n.r + 4 / k);
    }
    ctx.globalAlpha = 1;
  }

  const resize = () => {
    W = wrap.clientWidth;
    H = wrap.clientHeight;
    canvas.width = Math.max(1, W * dpr);
    canvas.height = Math.max(1, H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    if (!camera.set && W > 0) {
      fit();
      camera.set = true;
    }
    draw();
  };

  start();
  const ro = new ResizeObserver(resize);
  ro.observe(wrap);
  signal.addEventListener("abort", () => {
    ro.disconnect();
    sim?.stop();
    storePositions();
  });

  // ---------- Mouse ----------

  const toWorld = (cx: number, cy: number) => {
    const r = canvas.getBoundingClientRect();
    return { x: (cx - r.left - camera.x) / camera.k, y: (cy - r.top - camera.y) / camera.k };
  };
  const pick = (cx: number, cy: number) => {
    const p = toWorld(cx, cy);
    let best: GNode | null = null;
    let bestD = Infinity;
    for (const n of model.nodes) {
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
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002));
      const k = Math.min(8, Math.max(0.03, camera.k * factor));
      camera.x = mx - ((mx - camera.x) * k) / camera.k;
      camera.y = my - ((my - camera.y) * k) / camera.k;
      camera.k = k;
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
        sim?.alphaTarget(0.25).restart();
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
          canvas.style.cursor = h?.file ? "pointer" : "default";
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
      if (!node) return;
      if (node !== model.center) {
        node.fx = null;
        node.fy = null;
      }
      sim?.alphaTarget(0);
      if (!moved && node.file) open(node.file.path, e.metaKey || e.ctrlKey);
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

  wrap.append(controls());

  // ---------- Painel de opções (canto superior direito, como no Obsidian) ----------

  function controls(): HTMLElement {
    const panel = document.createElement("div");
    const openKey = `${storeKey(local)}.open`;
    panel.className = `graph-controls${localStorage.getItem(openKey) === "1" ? "" : " is-closed"}`;
    const toggle = document.createElement("button");
    toggle.className = "clickable-icon graph-controls-button";
    toggle.title = "Opções do grafo";
    toggle.innerHTML = icon("settings");
    toggle.onclick = () => {
      panel.classList.toggle("is-closed");
      localStorage.setItem(openKey, panel.classList.contains("is-closed") ? "0" : "1");
    };
    const body = document.createElement("div");
    body.className = "graph-controls-body";
    panel.append(toggle, body);

    const section = (title: string, rows: HTMLElement[], closed = false) => {
      const sec = document.createElement("div");
      sec.className = `graph-control-section${closed ? " is-collapsed" : ""}`;
      const head = document.createElement("div");
      head.className = "graph-control-section-header";
      head.innerHTML = `${icon("chevronDown", "collapse-icon")}<span></span>`;
      (head.lastElementChild as HTMLElement).textContent = title;
      head.onclick = () => sec.classList.toggle("is-collapsed");
      const content = document.createElement("div");
      content.className = "graph-control-section-content";
      content.append(...rows);
      sec.append(head, content);
      return sec;
    };
    const row = (label: string, control: HTMLElement) => {
      const r = document.createElement("label");
      r.className = "graph-control-row";
      const t = document.createElement("span");
      t.textContent = label;
      r.append(t, control);
      return r;
    };
    type BoolKey = "tags" | "attachments" | "existingOnly" | "orphans" | "arrows";
    const flag = (label: string, key: BoolKey, after: () => void) => {
      const input = document.createElement("input");
      input.type = "checkbox";
      input.className = "toggle";
      input.checked = s[key];
      input.onchange = () => {
        s[key] = input.checked;
        save();
        after();
      };
      return row(label, input);
    };
    type NumKey = "textFade" | "nodeSize" | "linkThickness" | "centerForce" | "repelForce" | "linkForce" | "linkDistance" | "depth";
    const slider = (label: string, key: NumKey, min: number, max: number, step: number, after: () => void) => {
      const input = document.createElement("input");
      input.type = "range";
      input.className = "slider";
      Object.assign(input, { min: String(min), max: String(max), step: String(step), value: String(s[key]) });
      input.oninput = () => {
        s[key] = Number(input.value);
        save();
        after();
      };
      const r = row(label, input);
      r.classList.add("is-slider");
      return r;
    };
    const reheat = () => {
      applyForces();
      sim?.alpha(0.5).restart();
    };
    const resizeNodes = () => {
      for (const n of model.nodes) n.r = radius(n);
      applyForces();
      sim?.alpha(0.1).restart();
      draw();
    };

    const search = document.createElement("input");
    search.type = "search";
    search.className = "graph-search";
    search.placeholder = "Buscar arquivos...";
    search.spellcheck = false;
    search.value = s.search;
    let timer = 0;
    search.oninput = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        s.search = search.value;
        save();
        rebuild();
      }, 200);
    };
    search.onkeydown = (e) => e.stopPropagation();

    const filters = [
      ...(local ? [slider("Profundidade", "depth", 1, 5, 1, rebuild)] : [search]),
      flag("Tags", "tags", rebuild),
      flag("Anexos", "attachments", rebuild),
      flag("Só arquivos que existem", "existingOnly", rebuild),
      ...(local ? [] : [flag("Órfãos", "orphans", rebuild)]),
    ];
    const display = [
      flag("Setas", "arrows", draw),
      slider("Esmaecer nomes", "textFade", -3, 3, 0.1, draw),
      slider("Tamanho dos pontos", "nodeSize", 0.2, 4, 0.1, resizeNodes),
      slider("Espessura das linhas", "linkThickness", 0.2, 5, 0.1, draw),
    ];
    const forces = [
      slider("Força do centro", "centerForce", 0, 1, 0.01, reheat),
      slider("Repulsão", "repelForce", 0, 20, 0.1, reheat),
      slider("Força dos links", "linkForce", 0, 1, 0.01, reheat),
      slider("Distância dos links", "linkDistance", 30, 500, 1, reheat),
    ];

    const actions = document.createElement("div");
    actions.className = "graph-control-actions";
    const shuffle = document.createElement("button");
    shuffle.textContent = "Reorganizar";
    shuffle.onclick = () => {
      for (const n of model.nodes) {
        if (n === model.center) continue;
        n.x = (Math.random() - 0.5) * 400;
        n.y = (Math.random() - 0.5) * 400;
      }
      positions.clear();
      sim?.alpha(1).restart();
    };
    const reset = document.createElement("button");
    reset.textContent = "Restaurar padrão";
    reset.onclick = () => {
      localStorage.removeItem(storeKey(local));
      Object.assign(s, loadSettings(local));
      panel.replaceWith(controls());
      rebuild();
    };
    actions.append(shuffle, reset);

    body.append(section("Filtros", filters), section("Exibição", display), section("Forças", forces, true), actions);
    return panel;
  }
}
