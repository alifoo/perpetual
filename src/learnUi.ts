import type { DockWindow } from "./dock";
import type { Mark } from "./editor";
import {
  type ConceptState,
  type ConceptView,
  currentEcosystem,
  dismiss,
  dropLink,
  dropReviewItem,
  type EcosystemView,
  ecosystemNames,
  ecosystemView,
  isDismissed,
  learnStatus,
  noteKnowledge,
  reviewing,
  reviewOf,
} from "./knowledge";
import { aiEnabled } from "./ai";
import { settings } from "./settings";

/** What the windows and the sidebar pane can do to the app. */
export type LearnActions = {
  openConcept: (c: ConceptView, newTab: boolean) => void;
  /** Replaces the first occurrence of `phrase` in the open note. */
  replace: (phrase: string, text: string) => void;
  /** Adds a block at the end of the open note. */
  append: (text: string) => void;
  openSettings: () => void;
  hideMap: () => void;
};

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

const button = (label: string, run: () => void, primary = false) => {
  const b = el("button", primary ? "mod-cta" : "", label);
  b.onclick = (e) => {
    e.stopPropagation();
    run();
  };
  return b;
};

const row = (...kids: HTMLElement[]) => {
  const r = el("div", "dock-actions");
  r.append(...kids);
  return r;
};

const progress = (share: number) => {
  const p = el("div", "learn-progress");
  const f = el("div", "learn-progress-fill");
  f.style.width = `${Math.round(Math.max(0, Math.min(1, share)) * 100)}%`;
  p.append(f);
  return p;
};

const STATE_LABEL: Record<ConceptState, string> = {
  writing: "writing now",
  mastered: "mastered",
  forgetting: "forgetting",
  approaching: "approaching",
  fog: "not yet",
};

/** Finds a concept's name (or alias) in the note, as written there. */
function phraseIn(text: string, c: ConceptView): string | undefined {
  const lower = text.toLowerCase();
  for (const n of [c.name, ...c.aliases]) {
    if (n.length < 3) continue;
    const at = lower.indexOf(n.toLowerCase());
    if (at >= 0) return text.slice(at, at + n.length);
  }
  return undefined;
}

// ---------- The ecosystem map ----------

const ROW_H = 40;
const MAP_W = 316;
const MAX_PER_ROW = 4;
const CHAR_W = 5.6;

/** The skill tree: foundations at the bottom, what is ahead at the top, fog above that. */
export function mapSvg(view: EcosystemView, onConcept: (c: ConceptView, newTab: boolean) => void): HTMLElement {
  const shown = view.concepts.filter((c) => c.state !== "fog");
  const fog = view.concepts.length - shown.length;
  const byKey = new Map(view.concepts.map((c) => [c.key, c]));
  const depth = new Map<string, number>();
  const depthOf = (c: ConceptView, seen = new Set<string>()): number => {
    const known = depth.get(c.key);
    if (known !== undefined) return known;
    if (seen.has(c.key)) return 0;
    seen.add(c.key);
    let d = 0;
    for (const r of c.requires) {
      const rc = byKey.get(r.trim().toLowerCase().replace(/\s+/g, " "));
      if (rc) d = Math.max(d, depthOf(rc, seen) + 1);
    }
    depth.set(c.key, d);
    return d;
  };
  const rows: ConceptView[][] = [];
  const byDepth = new Map<number, ConceptView[]>();
  for (const c of shown) {
    const d = depthOf(c);
    byDepth.set(d, [...(byDepth.get(d) ?? []), c]);
  }
  const fogH = fog ? 26 : 6;
  const pos = new Map<string, { x: number; y: number }>();
  // Each row is ordered by where its prerequisites sit, so edges cross as little as possible.
  const keyOf = (r: string) => r.trim().toLowerCase().replace(/\s+/g, " ");
  const meanX = (c: ConceptView) => {
    const xs = c.requires.map((r) => pos.get(keyOf(r))?.x).filter((x): x is number => x !== undefined);
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : MAP_W / 2;
  };
  const depths = [...byDepth.keys()].sort((a, b) => a - b);
  const placed: { list: ConceptView[] }[] = [];
  for (const d of depths) {
    const list = byDepth.get(d) ?? [];
    for (let i = 0; i < list.length; i += MAX_PER_ROW) {
      const chunk = list.slice(i, i + MAX_PER_ROW);
      placed.push({ list: chunk });
      chunk.sort((x, y) => meanX(x) - meanX(y)).forEach((c, j) => pos.set(c.key, { x: ((j + 1) * MAP_W) / (chunk.length + 1), y: 0 }));
    }
  }
  rows.push(...placed.map((p) => p.list));
  const h = Math.max(rows.length, 1) * ROW_H + fogH + 14;
  rows.forEach((list, i) => {
    const y = h - 26 - i * ROW_H;
    for (const c of list) {
      const p = pos.get(c.key);
      if (p) p.y = y;
    }
  });
  const labelChars = (key: string) => {
    const row = rows.find((r) => r.some((c) => c.key === key));
    return Math.max(6, Math.floor(MAP_W / ((row?.length ?? 1) + 1) / CHAR_W));
  };

  const svgNs = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("viewBox", `0 0 ${MAP_W} ${h}`);
  // Scales with its window, which the person can make wider.
  svg.style.width = "100%";
  svg.style.maxWidth = `${Math.round(MAP_W * 1.25)}px`;
  svg.style.height = "auto";
  svg.style.margin = "0 auto";
  svg.classList.add("eco-map");
  let edges = "";
  for (const c of shown) {
    const p = pos.get(c.key);
    if (!p) continue;
    for (const r of c.requires) {
      const q = pos.get(r.trim().toLowerCase().replace(/\s+/g, " "));
      if (!q) continue;
      const cls = c.state === "writing" ? "edge is-writing" : c.state === "approaching" ? "edge is-approaching" : "edge";
      edges += `<line class="${cls}" x1="${q.x}" y1="${q.y}" x2="${p.x}" y2="${p.y}"/>`;
    }
  }
  svg.innerHTML = `<defs>
    <radialGradient id="eco-glass" cx="38%" cy="30%" r="70%"><stop offset="0" stop-color="var(--graph-node-light)"/><stop offset=".5" stop-color="var(--graph-node)"/><stop offset="1" stop-color="var(--graph-node-dark)"/></radialGradient>
    <radialGradient id="eco-hot" cx="38%" cy="30%" r="70%"><stop offset="0" stop-color="#fff"/><stop offset=".5" stop-color="#ff9f3a"/><stop offset="1" stop-color="#c25e00"/></radialGradient>
    <linearGradient id="eco-fog" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--paper)" stop-opacity=".95"/><stop offset="1" stop-color="var(--paper)" stop-opacity="0"/></linearGradient>
  </defs>${edges}`;
  for (const c of shown) {
    const p = pos.get(c.key);
    if (!p) continue;
    const g = document.createElementNS(svgNs, "g");
    g.classList.add("eco-node", `is-${c.state}`);
    const r = c.state === "writing" ? 9 : 7.5;
    g.innerHTML = `${c.state === "writing" ? `<circle class="halo" cx="${p.x}" cy="${p.y}" r="${r + 7}"/>` : ""}<circle class="dot" cx="${p.x}" cy="${p.y}" r="${r}"/><text x="${p.x}" y="${p.y + r + 12}" text-anchor="middle"></text><title></title>`;
    const max = labelChars(c.key);
    const label = c.name.length > max ? `${c.name.slice(0, max - 1)}…` : c.name;
    (g.querySelector("text") as SVGTextElement).textContent = label;
    (g.querySelector("title") as Element).textContent = `${c.name}: ${STATE_LABEL[c.state]}${c.reason ? `. ${c.reason}` : ""}`;
    g.addEventListener("click", (e) => onConcept(c, e.metaKey || e.ctrlKey));
    svg.append(g);
  }
  if (fog) {
    const f = document.createElementNS(svgNs, "g");
    f.classList.add("eco-fog");
    f.innerHTML = `<rect x="0" y="0" width="${MAP_W}" height="${fogH + 10}" fill="url(#eco-fog)"/><text x="${MAP_W / 2}" y="13" text-anchor="middle"></text>`;
    (f.querySelector("text") as SVGTextElement).textContent = `${fog} more ${fog === 1 ? "concept" : "concepts"} in the fog`;
    svg.append(f);
  }
  const wrap = el("div", "eco-map-wrap");
  wrap.append(svg);
  return wrap;
}

function mapWindow(view: EcosystemView | null, rel: string | null, a: LearnActions): DockWindow {
  const body = el("div", view && aiEnabled() ? "eco-window" : "");
  if (!aiEnabled()) {
    body.append(el("p", "dock-text", "Turn on AI to map what you are learning."), row(button("Open settings", a.openSettings)));
    return { id: "map", title: "Ecosystem", body, onClose: a.hideMap, pinTop: true };
  }
  if (!view) {
    const known = rel ? noteKnowledge(rel) : undefined;
    const busy = learnStatus.busy;
    body.append(el("p", "dock-text", busy ? `${busy}...` : known ? "This note is not part of an ecosystem." : "Once a note has a few sentences, Perpetual reads it after you save and maps what you are learning."));
    return { id: "map", title: "Ecosystem", body, onClose: a.hideMap, pinTop: true };
  }
  const head = el("div", "eco-head");
  const line = el("div", "eco-head-line");
  line.append(el("strong", "", view.name), el("span", "eco-level", `Level ${view.level}`));
  head.append(line, progress(view.total ? view.mastered / view.total : 0), el("div", "eco-count", `${view.mastered} of ${view.total} concepts mastered`));
  body.append(head);
  if (!view.mapped) body.append(el("p", "dock-text eco-pending", learnStatus.busy?.startsWith("Mapping") ? "Drawing the map of the field..." : "The map of the field appears after a few notes."));
  body.append(mapSvg(view, a.openConcept));
  return { id: "map", title: "Ecosystem map", badge: `${view.mastered}/${view.total}`, body, onClose: a.hideMap, pinTop: true };
}

// ---------- Windows for the open note ----------

export function noteWindows(rel: string | null, text: string, a: LearnActions): DockWindow[] {
  const out: DockWindow[] = [];
  const eco = currentEcosystem(rel);
  const view = eco ? ecosystemView(eco, rel) : null;
  if (settings.showMap) out.push(mapWindow(view, rel, a));
  if (!rel) return out;

  if (reviewing(rel)) out.push({ id: "reviewing", title: "Reviewing", pinTop: true, body: el("p", "dock-text", "Reading the note for mistakes...") });

  const rv = reviewOf(rel);
  for (const [i, item] of (rv?.items ?? []).entries()) {
    if (!text.includes(item.phrase)) continue;
    const body = el("div");
    if (item.kind === "correction") {
      const change = el("div", "dock-change");
      change.append(el("s", "", item.phrase), el("span", "", item.replacement));
      body.append(change, el("p", "dock-text muted", item.text), row(button("Accept", () => {
        a.replace(item.phrase, item.replacement);
        dropReviewItem(rel, item);
      }, true), button("Ignore", () => dropReviewItem(rel, item))));
      out.push({ id: `fix:${i}:${item.phrase}`, title: "Correction", tone: "warn", anchor: item.phrase, body, onClose: () => dropReviewItem(rel, item) });
    } else {
      body.append(el("p", "dock-text", item.text), row(button("Answer in the note", () => {
        a.append(`> [!question] ${item.text}\n> `);
        dropReviewItem(rel, item);
      }), button("Ignore", () => dropReviewItem(rel, item))));
      out.push({ id: `ask:${i}`, title: "Check yourself", tone: "question", anchor: item.phrase, body, onClose: () => dropReviewItem(rel, item) });
    }
  }

  const k = noteKnowledge(rel);
  for (const link of (k?.links ?? []).slice(0, 2)) {
    const key = `link:${rel}:${link.phrase}`;
    if (isDismissed(key) || !text.includes(link.phrase)) continue;
    const body = el("div");
    const target = el("p", "dock-text");
    target.append(`"${link.phrase}" `, el("span", "muted", "to "), el("strong", "", link.target));
    body.append(target, el("p", "dock-text muted", link.reason), row(button("Link", () => {
      const same = link.phrase.trim().toLowerCase() === link.target.trim().toLowerCase();
      a.replace(link.phrase, same ? `[[${link.target}]]` : `[[${link.target}|${link.phrase}]]`);
      dropLink(rel, link);
    }, true), button("Ignore", () => dismiss(key))));
    out.push({ id: key, title: "Link", tone: "accent", anchor: link.phrase, body, onClose: () => dismiss(key) });
  }

  if (view) {
    const near = view.concepts
      .filter((c) => c.state === "approaching" && !isDismissed(`near:${view.key}:${c.key}`))
      .sort((x, y) => y.closeness - x.closeness)
      .slice(0, 2);
    near.forEach((c, i) => {
      const key = `near:${view.key}:${c.key}`;
      const body = el("div");
      body.append(progress(c.closeness));
      if (c.reason) body.append(el("p", "dock-text", c.reason));
      body.append(row(button(c.note ? "Open note" : "Open as note", () => a.openConcept(c, false), true), button("Later", () => dismiss(key))));
      out.push({
        id: key,
        title: `Approaching: ${c.name}`,
        badge: `${Math.round(c.closeness * 100)}%`,
        tone: "approach",
        anchor: phraseIn(text, c),
        body,
        collapsed: i > 0,
        onClose: () => dismiss(key),
      });
    });
  }
  return out;
}

/** Underlines in the editor for the passages the windows point at. */
export function marksFor(text: string, windows: DockWindow[]): Mark[] {
  const marks: Mark[] = [];
  for (const w of windows) {
    if (!w.anchor) continue;
    const at = text.indexOf(w.anchor);
    if (at < 0) continue;
    marks.push({ from: at, to: at + w.anchor.length, cls: `cm-learn-mark tone-${w.tone ?? "accent"}` });
  }
  return marks;
}

// ---------- The sidebar pane ----------

let paneEco: string | null = null;

export function renderEcosystemPane(pane: HTMLElement, rel: string | null, a: LearnActions) {
  pane.replaceChildren();
  const names = ecosystemNames();
  const current = currentEcosystem(rel);
  if (!paneEco || !names.includes(paneEco)) paneEco = current ?? names[0] ?? null;
  if (!aiEnabled()) {
    const empty = el("div", "pane-empty", "Turn on AI to map what you are learning.");
    empty.append(button("Open settings", a.openSettings));
    pane.append(empty);
    return;
  }
  if (!paneEco) {
    pane.append(el("div", "pane-empty", "No ecosystem yet. Write a note about something you are learning, and save it."));
    return;
  }
  const head = el("div", "eco-pane-head");
  const select = el("select", "dropdown");
  for (const n of names) select.append(new Option(n, n, false, n === paneEco));
  select.onchange = () => {
    paneEco = select.value;
    renderEcosystemPane(pane, rel, a);
  };
  const view = ecosystemView(paneEco, rel);
  head.append(select, el("div", "eco-count", `Level ${view.level}, ${view.mastered} of ${view.total} mastered`), progress(view.total ? view.mastered / view.total : 0));
  pane.append(head);
  const list = el("div", "eco-pane-list");
  const groups: [ConceptState, string][] = [
    ["writing", "Writing"],
    ["approaching", "Approaching"],
    ["forgetting", "Forgetting"],
    ["mastered", "Mastered"],
  ];
  for (const [state, label] of groups) {
    const items = view.concepts.filter((c) => c.state === state).sort((x, y) => (state === "approaching" ? y.closeness - x.closeness : x.name.localeCompare(y.name)));
    if (!items.length) continue;
    list.append(el("div", "eco-pane-group", label));
    for (const c of items) {
      const item = el("div", "tree-item eco-item");
      item.append(el("span", `state-dot is-${c.state}`), el("span", "tree-item-inner", c.name));
      if (state === "approaching") item.append(el("span", "tree-item-folder", `${Math.round(c.closeness * 100)}%`));
      item.title = c.reason || STATE_LABEL[c.state];
      item.onclick = (e) => a.openConcept(c, e.metaKey || e.ctrlKey);
      list.append(item);
    }
  }
  const fog = view.concepts.filter((c) => c.state === "fog").length;
  if (fog) list.append(el("div", "eco-pane-fog", `${fog} more ${fog === 1 ? "concept" : "concepts"} in the fog.`));
  pane.append(list);
}
