import "@fontsource-variable/geist-mono";
import "@fontsource/instrument-serif/400.css";
import "@fontsource/instrument-serif/400-italic.css";
import type { EditorState } from "@codemirror/state";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { message, open } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { createEditor, type Lang } from "./editor";
import { icon, type IconName } from "./icons";
import { ALL_EXT, baseName, extOf, fileName, isText, joinPath, type Kind, kindOf, parentDir, relTo } from "./kinds";
import { headingsOf, renderMarkdown } from "./markdown";
import { createSearch } from "./search";
import { applyAppearance, openSettings, saveSettings, settings } from "./settings";
import { openSwitcher } from "./switcher";
import { createTree } from "./tree";
import { promptText, showMenu } from "./ui";
import { backlinksOf, loadVault, onVaultChange, resolveLink, updateNote, vault } from "./vault";
import { renderBase } from "./views/base";
import { renderCanvas } from "./views/canvas";
import { renderGraph } from "./views/graph";
import { renderMedia } from "./views/media";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const isMac = navigator.userAgent.includes("Mac");
document.documentElement.classList.add(isMac ? "mod-macos" : "mod-other");

for (const el of document.querySelectorAll<HTMLElement>("[data-icon]")) el.innerHTML = icon(el.dataset.icon as IconName);

// ---------- Abas ----------

type Nav = { path: string | null; special: "graph" | null };
type Tab = {
  id: number;
  nav: Nav;
  kind: Kind | null;
  state: EditorState | null;
  saved: string;
  mode: "read" | "edit";
  back: Nav[];
  fwd: Nav[];
  scroll: number;
  loadedAt: number;
};

let seq = 0;
const makeTab = (): Tab => ({
  id: ++seq,
  nav: { path: null, special: null },
  kind: null,
  state: null,
  saved: "",
  mode: "read",
  back: [],
  fwd: [],
  scroll: 0,
  loadedAt: 0,
});
let tabs: Tab[] = [makeTab()];
let active: Tab = tabs[0] as Tab;
let viewAbort: AbortController | null = null;
/**
 * A aba cujo estado está carregado no editor agora. Só dela se copia o estado do editor:
 * logo ao abrir o app o editor está vazio, e copiar dele para outra aba gravaria o arquivo vazio.
 */
let editorOwner: Tab | null = null;
let saveTimer = 0;
let pendingSave: Tab | null = null;

const content = $("content");
const editorHost = document.createElement("div");
editorHost.className = "cm-host";
const editor = createEditor(editorHost, onEdit);

const langOf = (k: Kind | null): Lang => (k === "canvas" ? "json" : k === "base" ? "yaml" : "markdown");
// onEdit guarda o estado do editor na aba a cada mudança, então tab.state está sempre em dia.
const textOf = (t: Tab) => t.state?.doc.toString() ?? "";
const isDirty = (t: Tab) => isText(t.kind) && t.state !== null && textOf(t) !== t.saved;

function tabTitle(t: Tab): string {
  if (t.nav.special === "graph") return "Grafo";
  if (!t.nav.path) return "Nova aba";
  return extOf(t.nav.path) === "md" ? baseName(t.nav.path) : fileName(t.nav.path);
}

async function loadNav(tab: Tab, nav: Nav) {
  if (tab === editorOwner) editorOwner = null;
  const kind = nav.path ? kindOf(nav.path) : null;
  let text = "";
  if (nav.path && isText(kind)) text = await invoke<string>("read_file", { path: nav.path });
  tab.nav = nav;
  tab.kind = kind;
  tab.scroll = 0;
  tab.saved = text;
  tab.loadedAt = Date.now();
  tab.state = isText(kind) ? editor.makeState(text, langOf(kind)) : null;
  tab.mode = kind === "markdown" ? settings.defaultMode : "read";
}

/** Abre um destino na aba atual (com histórico) ou numa nova. */
async function navigate(nav: Nav, opts: { newTab?: boolean; push?: boolean } = {}) {
  const { newTab = false, push = true } = opts;
  if (!newTab) {
    const existing = tabs.find((t) => t !== active && t.nav.path === nav.path && t.nav.special === nav.special);
    if (existing && (nav.path || nav.special)) return activate(existing);
    if (active.nav.path === nav.path && active.nav.special === nav.special && (nav.path || nav.special)) return;
  }
  await flushSave(active);
  const tab = newTab ? makeTab() : active;
  const prev = { ...tab.nav };
  try {
    await loadNav(tab, nav);
  } catch (e) {
    await message(String(e), { title: "folha", kind: "error" });
    return;
  }
  if (newTab) tabs.splice(tabs.indexOf(active) + 1, 0, tab);
  else if (push && (prev.path || prev.special)) {
    tab.back.push(prev);
    tab.fwd = [];
  }
  activate(tab, true);
}

async function openPath(path: string, newTab = false) {
  if (!vault.root || !relTo(vault.root, path)) {
    const root = (await invoke<string | null>("vault_root", { path })) ?? parentDir(path);
    await setRoot(root);
  }
  await navigate({ path, special: null }, { newTab });
}

async function goHistory(dir: "back" | "fwd") {
  const from = dir === "back" ? active.back : active.fwd;
  const to = dir === "back" ? active.fwd : active.back;
  const nav = from.pop();
  if (!nav) return;
  await flushSave(active);
  const cur = { ...active.nav };
  try {
    await loadNav(active, nav);
  } catch (e) {
    await message(String(e), { title: "folha", kind: "error" });
    return;
  }
  to.push(cur);
  activate(active, true);
}

/** Copia o estado do editor para a aba, só se for ela que está no editor. */
function pullFromEditor(tab: Tab) {
  if (tab === editorOwner && tab.state) tab.state = editor.state;
}

function stash() {
  pullFromEditor(active);
  active.scroll = content.scrollTop;
}

function activate(tab: Tab, fresh = false) {
  if (tab !== active) stash();
  active = tab;
  renderTabs();
  renderView(fresh);
  void tree.setActive(tab.nav.path);
  saveWorkspace();
}

async function closeTab(tab: Tab) {
  await flushSave(tab);
  const i = tabs.indexOf(tab);
  tabs = tabs.filter((t) => t !== tab);
  if (!tabs.length) tabs = [makeTab()];
  if (tab === active) {
    active = tabs[Math.min(i, tabs.length - 1)] as Tab;
    renderTabs();
    renderView();
    void tree.setActive(active.nav.path);
  } else renderTabs();
  saveWorkspace();
}

function renderTabs() {
  const bar = $("tabs");
  bar.style.setProperty("--tab-count", String(tabs.length));
  bar.replaceChildren(
    ...tabs.map((t) => {
      const el = document.createElement("div");
      el.className = `workspace-tab-header${t === active ? " is-active" : ""}`;
      el.innerHTML = `<div class="workspace-tab-header-inner">${t.nav.special === "graph" ? icon("graph", "tab-icon") : ""}<div class="workspace-tab-header-inner-title"></div><div class="workspace-tab-header-status">${
        isDirty(t) ? '<span class="dirty-dot"></span>' : ""
      }</div><div class="workspace-tab-header-inner-close-button" title="Fechar (⌘W)">${icon("x")}</div></div>`;
      (el.querySelector(".workspace-tab-header-inner-title") as HTMLElement).textContent = tabTitle(t);
      el.title = t.nav.path ?? tabTitle(t);
      el.onmousedown = (e) => {
        if (e.button === 1) {
          e.preventDefault();
          void closeTab(t);
        }
      };
      el.onclick = (e) => {
        if ((e.target as HTMLElement).closest(".workspace-tab-header-inner-close-button")) void closeTab(t);
        else if (t !== active) activate(t);
      };
      return el;
    }),
  );
  bar.querySelector(".is-active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  const title = tabTitle(active);
  getCurrentWindow().setTitle(vault.root ? `${title} - ${fileName(vault.root)} - folha` : `${title} - folha`);
}

// ---------- Conteúdo da aba ----------

function inlineTitle(tab: Tab): HTMLElement {
  const el = document.createElement("div");
  el.className = "inline-title";
  el.contentEditable = "plaintext-only";
  el.spellcheck = false;
  const path = tab.nav.path ?? "";
  const original = baseName(path);
  el.textContent = original;
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === "Escape") {
      e.preventDefault();
      if (e.key === "Escape") el.textContent = original;
      el.blur();
      if (e.key === "Enter" && tab.mode === "edit") editor.focus();
    }
  });
  el.addEventListener("blur", () => {
    const name = (el.textContent ?? "").trim();
    if (!name || name === original) {
      el.textContent = original;
      return;
    }
    void renamePath(path, name).catch(async (err) => {
      el.textContent = original;
      await message(String(err), { title: "folha", kind: "error" });
    });
  });
  return el;
}

function renderView(fresh = false) {
  viewAbort?.abort();
  viewAbort = new AbortController();
  const signal = viewAbort.signal;
  const tab = active;
  content.replaceChildren();
  content.className = "view-content";

  ($("nav-back") as HTMLButtonElement).disabled = !tab.back.length;
  ($("nav-forward") as HTMLButtonElement).disabled = !tab.fwd.length;
  renderBreadcrumb(tab);
  const toggle = $("mode-toggle");
  toggle.hidden = !isText(tab.kind);
  toggle.innerHTML = icon(tab.mode === "edit" ? "book" : "pencil");
  toggle.title = tab.mode === "edit" ? "Ver como leitura (⌘E)" : "Editar (⌘E)";
  $("more").hidden = !tab.nav.path;

  if (tab.nav.special === "graph") {
    content.classList.add("is-graph");
    renderGraph(content, (p, n) => void openPath(p, n), signal);
  } else if (!tab.nav.path) {
    renderEmpty();
  } else if (isText(tab.kind) && tab.mode === "edit") {
    const view = document.createElement("div");
    view.className = `markdown-source-view${tab.kind === "markdown" ? "" : " is-code"}`;
    const sizer = document.createElement("div");
    sizer.className = "markdown-sizer";
    if (tab.kind === "markdown") sizer.append(inlineTitle(tab));
    sizer.append(editorHost);
    view.append(sizer);
    content.append(view);
    if (tab.state) {
      editor.setState(tab.state);
      editorOwner = tab;
    }
    if (fresh) requestAnimationFrame(() => editor.focus());
  } else if (tab.kind === "markdown") {
    const view = document.createElement("div");
    view.className = "markdown-reading-view";
    const sizer = document.createElement("div");
    sizer.className = "markdown-sizer";
    sizer.append(inlineTitle(tab), renderMarkdown(textOf(tab), tab.nav.path));
    view.append(sizer);
    content.append(view);
  } else if (tab.kind === "canvas") {
    content.classList.add("is-canvas");
    renderCanvas(content, textOf(tab), tab.nav.path, (p, n) => void openPath(p, n), signal);
  } else if (tab.kind === "base") {
    renderBase(content, textOf(tab), tab.nav.path, (p, n) => void openPath(p, n));
  } else if (tab.kind === "pdf") {
    const path = tab.nav.path;
    // pdf.js é grande: só carrega quando um PDF abre.
    void import("./views/pdf").then((m) => {
      if (!signal.aborted) void m.renderPdf(content, path, signal);
    });
  } else if (tab.kind) {
    renderMedia(content, tab.nav.path, tab.kind);
  }
  if (!fresh) requestAnimationFrame(() => (content.scrollTop = tab.scroll));
  else content.scrollTop = 0;
  renderStatus();
  renderRight();
}

function renderBreadcrumb(tab: Tab) {
  const bc = $("breadcrumb");
  bc.replaceChildren();
  const rel = tab.nav.path ? relTo(vault.root, tab.nav.path) : null;
  const folders = rel ? rel.split("/").slice(0, -1) : [];
  for (const f of folders) {
    const s = document.createElement("span");
    s.className = "view-header-breadcrumb";
    s.textContent = f;
    bc.append(s, Object.assign(document.createElement("span"), { className: "view-header-breadcrumb-separator", textContent: "/" }));
  }
  const t = document.createElement("span");
  t.className = "view-header-title";
  t.textContent = tabTitle(tab);
  bc.append(t);
}

function renderEmpty() {
  const wrap = document.createElement("div");
  wrap.className = "empty-state";
  const actions: [string, string, () => void][] = vault.root
    ? [
        ["Criar nota", "⌘N", () => void newNote()],
        ["Ir para arquivo", "⌘O", () => switcher()],
        ["Ver o grafo", "⌘G", () => void navigate({ path: null, special: "graph" })],
        ["Fechar", "⌘W", () => void closeTab(active)],
      ]
    : [["Abrir pasta como cofre", "⌘⇧O", () => void openVaultDialog()]];
  wrap.innerHTML = `<div class="empty-state-container"><div class="empty-state-title">${vault.root ? "Nenhum arquivo aberto" : "Nenhum cofre aberto"}</div><div class="empty-state-action-list"></div></div>`;
  const list = wrap.querySelector(".empty-state-action-list") as HTMLElement;
  for (const [label, key, run] of actions) {
    const a = document.createElement("div");
    a.className = "empty-state-action";
    a.textContent = `${label} (${key})`;
    a.onclick = run;
    list.append(a);
  }
  content.append(wrap);
}

function renderStatus() {
  const bar = $("status");
  bar.replaceChildren();
  const tab = active;
  if (tab.kind !== "markdown" || !tab.nav.path) return;
  const text = textOf(tab);
  const words = (text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length;
  const rel = relTo(vault.root, tab.nav.path);
  const back = rel ? backlinksOf(rel).length : 0;
  const item = (s: string) => Object.assign(document.createElement("div"), { className: "status-bar-item", textContent: s });
  bar.append(
    item(`${back} ${back === 1 ? "link de entrada" : "links de entrada"}`),
    item(`${words} ${words === 1 ? "palavra" : "palavras"}`),
    item(`${text.length} caracteres`),
  );
}

// ---------- Painel direito ----------

let rightPane: "outline" | "backlinks" | "graph" = "outline";
let rightAbort: AbortController | null = null;

function renderRight() {
  const right = $("right");
  if (right.hidden) return;
  for (const b of right.querySelectorAll<HTMLElement>("[data-right]")) b.classList.toggle("is-active", b.dataset.right === rightPane);
  const box = $("right-content");
  rightAbort?.abort();
  rightAbort = new AbortController();
  box.replaceChildren();
  box.classList.toggle("is-graph", rightPane === "graph");
  const title = document.createElement("div");
  title.className = "side-dock-title";
  box.append(title);
  const tab = active;
  if (rightPane === "graph") {
    title.textContent = "Grafo local";
    const rel = tab.kind === "markdown" && tab.nav.path ? relTo(vault.root, tab.nav.path) : null;
    if (!rel) {
      box.append(Object.assign(document.createElement("div"), { className: "pane-empty", textContent: "Abra uma nota do cofre." }));
      return;
    }
    const holder = document.createElement("div");
    holder.className = "local-graph";
    box.append(holder);
    renderGraph(holder, (p, n) => void openPath(p, n), rightAbort.signal, { center: rel });
  } else if (rightPane === "outline") {
    title.textContent = "Estrutura";
    const hs = tab.kind === "markdown" ? headingsOf(textOf(tab)) : [];
    if (!hs.length) box.append(Object.assign(document.createElement("div"), { className: "pane-empty", textContent: "Sem títulos." }));
    const seen = new Map<string, number>();
    for (const h of hs) {
      const n = seen.get(h.text) ?? 0;
      seen.set(h.text, n + 1);
      const el = document.createElement("div");
      el.className = "tree-item outline-item";
      el.style.setProperty("--depth", String(h.level - 1));
      el.textContent = h.text;
      el.onclick = () => {
        if (tab.mode === "edit") editor.goToLine(h.line);
        else [...content.querySelectorAll<HTMLElement>("[data-heading]")].filter((x) => x.dataset.heading === h.text)[n]?.scrollIntoView({ block: "start" });
      };
      box.append(el);
    }
  } else {
    title.textContent = "Links de entrada";
    const rel = tab.nav.path ? relTo(vault.root, tab.nav.path) : null;
    const list = rel ? backlinksOf(rel) : [];
    if (!list.length) box.append(Object.assign(document.createElement("div"), { className: "pane-empty", textContent: "Nenhuma nota aponta para esta." }));
    for (const f of list) {
      const el = document.createElement("div");
      el.className = "tree-item";
      el.innerHTML = '<span class="tree-item-inner"></span><span class="tree-item-folder"></span>';
      (el.firstElementChild as HTMLElement).textContent = f.basename;
      (el.lastElementChild as HTMLElement).textContent = f.folder;
      el.onclick = (e) => void openPath(f.path, e.metaKey || e.ctrlKey);
      box.append(el);
    }
  }
}

// ---------- Salvar (automático, como no Obsidian) ----------

function onEdit() {
  const tab = editorOwner;
  if (!tab) return;
  pullFromEditor(tab);
  clearTimeout(saveTimer);
  if (pendingSave && pendingSave !== tab) void save(pendingSave);
  pendingSave = tab;
  saveTimer = window.setTimeout(() => {
    pendingSave = null;
    void save(tab);
  }, 700);
  renderTabs();
  renderStatus();
}

async function save(tab: Tab) {
  if (!tab.nav.path || !tab.state || !isText(tab.kind)) return;
  pullFromEditor(tab);
  const text = tab.state.doc.toString();
  if (text === tab.saved) return;
  try {
    await invoke("write_file", { path: tab.nav.path, contents: text });
    tab.saved = text;
    tab.loadedAt = Date.now();
    updateNote(tab.nav.path, text);
    renderTabs();
  } catch (e) {
    await message(String(e), { title: "folha", kind: "error" });
  }
}

async function flushSave(tab: Tab) {
  clearTimeout(saveTimer);
  const pending = pendingSave;
  pendingSave = null;
  if (pending && pending !== tab) await save(pending);
  await save(tab);
}

function toggleMode() {
  if (!isText(active.kind)) return;
  stash();
  active.mode = active.mode === "edit" ? "read" : "edit";
  renderView(active.mode === "edit");
}

// ---------- Arquivos: criar, renomear ----------

async function uniquePath(dir: string, base: string, ext: string) {
  for (let i = 0; ; i++) {
    const p = joinPath(dir, `${base}${i ? ` ${i}` : ""}${ext ? `.${ext}` : ""}`);
    if (!(await invoke<boolean>("exists", { path: p }))) return p;
  }
}

async function newNote(dir = vault.root, name?: string) {
  if (!dir) return openVaultDialog();
  const path = name ? joinPath(dir, `${name}.md`) : await uniquePath(dir, "Sem título", "md");
  if (!(await invoke<boolean>("exists", { path }))) await invoke("create_file", { path, contents: "" });
  await loadVault(vault.root);
  await tree.refresh();
  await navigate({ path, special: null }, { newTab: !name && !!active.nav.path });
  active.mode = "edit";
  renderView(true);
  if (!name) {
    // Como no Obsidian: a nota nova abre com o título selecionado para renomear.
    const t = content.querySelector<HTMLElement>(".inline-title");
    if (t) {
      t.focus();
      const r = document.createRange();
      r.selectNodeContents(t);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(r);
    }
  }
}

async function newFolder(dir = vault.root) {
  if (!dir) return;
  const name = await promptText("Nova pasta", "", "Nome da pasta");
  if (!name) return;
  await invoke("create_dir", { path: joinPath(dir, name) });
  await tree.refresh();
}

async function renamePath(from: string, newBase: string) {
  if (/[\\/:]/.test(newBase)) throw new Error("O nome não pode ter / \\ ou :");
  const ext = kindOf(from) ? extOf(from) : "";
  const to = joinPath(parentDir(from), ext ? `${newBase}.${ext}` : newBase);
  if (to === from) return;
  for (const t of tabs) if (t.nav.path === from) await flushSave(t);
  await invoke("rename_path", { from, to });
  const fix = (n: Nav) => {
    if (n.path === from) n.path = to;
    else if (n.path?.startsWith(`${from}/`) || n.path?.startsWith(`${from}\\`)) n.path = to + n.path.slice(from.length);
  };
  for (const t of tabs) {
    fix(t.nav);
    t.back.forEach(fix);
    t.fwd.forEach(fix);
  }
  await loadVault(vault.root);
  await tree.setActive(active.nav.path);
  renderTabs();
  renderBreadcrumb(active);
  saveWorkspace();
}

async function dailyNote() {
  const d = new Date();
  const name = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  await newNote(vault.root, name);
}

// ---------- Cofre ----------

const tree = createTree($("tree"), {
  open: (p, n) => void openPath(p, n),
  context: (e, path, isDir) => {
    const reveal = { label: isMac ? "Mostrar no Finder" : "Mostrar na pasta", run: () => void revealItemInDir(path) };
    const items = isDir
      ? [
          { label: "Nova nota", run: () => void newNote(path) },
          { label: "Nova pasta", run: () => void newFolder(path) },
          "separator" as const,
          { label: "Renomear...", run: () => void askRename(path) },
          reveal,
        ]
      : [
          { label: "Abrir em nova aba", run: () => void openPath(path, true) },
          "separator" as const,
          { label: "Renomear...", run: () => void askRename(path) },
          { label: "Copiar caminho", run: () => void navigator.clipboard.writeText(path) },
          reveal,
        ];
    showMenu(e.clientX, e.clientY, items);
  },
});

async function askRename(path: string) {
  const name = await promptText("Renomear", kindOf(path) ? baseName(path) : fileName(path));
  if (!name) return;
  try {
    await renamePath(path, name);
    await tree.refresh();
  } catch (e) {
    await message(String(e), { title: "folha", kind: "error" });
  }
}

function recentVaults(): string[] {
  return JSON.parse(localStorage.getItem("folha.recent") ?? "[]");
}

async function setRoot(dir: string | null) {
  settings.root = dir;
  saveSettings();
  if (dir) localStorage.setItem("folha.recent", JSON.stringify([dir, ...recentVaults().filter((r) => r !== dir)].slice(0, 6)));
  $("vault-name").textContent = dir ? fileName(dir) : "Sem cofre";
  $("tree-empty").hidden = dir !== null;
  await Promise.all([tree.setRoot(dir), loadVault(dir)]);
}

async function openVaultDialog() {
  const dir = await open({ directory: true, multiple: false });
  if (typeof dir !== "string") return;
  await setRoot(dir);
  setLeft(true);
  renderView();
}

async function openFileDialog() {
  const p = await open({ multiple: false, filters: [{ name: "Arquivos do Obsidian", extensions: ALL_EXT }] });
  if (typeof p === "string") await openPath(p);
}

onVaultChange(() => {
  renderStatus();
  renderRight();
  search.refresh();
});

// ---------- Barras laterais ----------

function setLeft(openIt: boolean) {
  settings.leftOpen = openIt;
  saveSettings();
  document.body.classList.toggle("is-left-sidedock-collapsed", !openIt);
}
function setRight(openIt: boolean) {
  settings.rightOpen = openIt;
  saveSettings();
  $("right").hidden = !openIt;
  renderRight();
}
function showPane(name: "files" | "search") {
  setLeft(true);
  $("pane-files").hidden = name !== "files";
  $("pane-search").hidden = name !== "search";
  for (const b of document.querySelectorAll<HTMLElement>("[data-pane]")) b.classList.toggle("is-active", b.dataset.pane === name);
  if (name === "search") search.focus();
}

const search = createSearch($("pane-search"), (p, n) => void openPath(p, n));

document.documentElement.style.setProperty("--left-width", `${settings.leftWidth}px`);
$("left-resize").addEventListener("pointerdown", (e) => {
  const startX = e.clientX;
  const startW = settings.leftWidth;
  const move = (ev: PointerEvent) => {
    settings.leftWidth = Math.min(520, Math.max(200, startW + ev.clientX - startX));
    document.documentElement.style.setProperty("--left-width", `${settings.leftWidth}px`);
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    saveSettings();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up, { once: true });
});

// ---------- Botões ----------

const switcher = () => {
  if (!vault.root) return void openVaultDialog();
  openSwitcher({ open: (p, n) => void openPath(p, n), create: (name) => void newNote(vault.root, name) });
};
const onClick = (id: string, fn: (e: MouseEvent) => void) => $(id).addEventListener("click", fn);

onClick("toggle-left", () => setLeft(!settings.leftOpen));
onClick("toggle-right", () => setRight(!settings.rightOpen));
onClick("new-tab", () => {
  stash();
  const t = makeTab();
  tabs.splice(tabs.indexOf(active) + 1, 0, t);
  activate(t);
});
onClick("ribbon-switcher", switcher);
onClick("ribbon-graph", () => void navigate({ path: null, special: "graph" }));
onClick("ribbon-daily", () => void dailyNote());
onClick("ribbon-open", () => void openFileDialog());
onClick("new-note", () => void newNote());
onClick("new-folder", () => void newFolder());
onClick("sort", () => void tree.toggleSort());
onClick("collapse", () => void tree.collapseAll());
onClick("open-vault", () => void openVaultDialog());
onClick("help", () => openSettings(refreshAll, "atalhos"));
onClick("open-settings", () => openSettings(refreshAll));
onClick("nav-back", () => void goHistory("back"));
onClick("nav-forward", () => void goHistory("fwd"));
onClick("mode-toggle", toggleMode);
onClick("vault-switch", (e) => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const others = recentVaults().filter((v) => v !== vault.root);
  showMenu(r.left, r.top - 8 - 30 * (others.length + 1), [
    ...others.map((v) => ({ label: fileName(v), run: () => void setRoot(v).then(() => renderView()) })),
    { label: "Abrir pasta como cofre...", run: () => void openVaultDialog() },
  ]);
});
onClick("more", (e) => {
  const path = active.nav.path;
  if (!path) return;
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  showMenu(r.right - 220, r.bottom + 4, [
    ...(isText(active.kind) ? [{ label: active.mode === "edit" ? "Ver como leitura" : "Editar", run: toggleMode }] : []),
    { label: "Renomear...", run: () => void askRename(path) },
    { label: "Copiar caminho", run: () => void navigator.clipboard.writeText(path) },
    { label: isMac ? "Mostrar no Finder" : "Mostrar na pasta", run: () => void revealItemInDir(path) },
    "separator",
    { label: "Fechar aba", run: () => void closeTab(active) },
  ]);
});
for (const b of document.querySelectorAll<HTMLElement>("[data-pane]")) b.onclick = () => showPane(b.dataset.pane as "files" | "search");
for (const b of document.querySelectorAll<HTMLElement>("[data-right]"))
  b.onclick = () => {
    rightPane = b.dataset.right as typeof rightPane;
    renderRight();
  };
$("tree-filter").addEventListener("input", (e) => void tree.setFilter((e.target as HTMLInputElement).value));

// Links dentro das notas, canvas e bases.
content.addEventListener("click", (e) => {
  const a = (e.target as HTMLElement).closest("a");
  if (!a) return;
  const href = a.getAttribute("href") ?? "";
  if (a.classList.contains("internal-link") && a.dataset.href !== undefined) {
    e.preventDefault();
    const target = a.dataset.href ?? "";
    const from = active.nav.path ? relTo(vault.root, active.nav.path) : null;
    const heading = a.dataset.heading;
    if (!target && heading) {
      [...content.querySelectorAll<HTMLElement>("[data-heading]")].find((h) => h.dataset.heading === heading)?.scrollIntoView();
      return;
    }
    const file = resolveLink(target, from);
    if (file) void openPath(file.path, e.metaKey || e.ctrlKey);
    else if (vault.root && target) void newNote(vault.root, target.replace(/\.md$/, ""));
    return;
  }
  if (/^(https?:|mailto:)/i.test(href)) {
    e.preventDefault();
    void openUrl(href);
  } else if (href.startsWith("#")) e.preventDefault();
});

// ---------- Atalhos ----------

window.addEventListener(
  "keydown",
  (e) => {
    if (document.querySelector(".modal-container")) return;
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const key = e.key.toLowerCase();
    const run = (fn: () => unknown) => {
      e.preventDefault();
      e.stopPropagation();
      fn();
    };
    if (e.ctrlKey && key === "tab") {
      const i = tabs.indexOf(active);
      return run(() => activate(tabs[(i + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length] as Tab));
    }
    if (!mod) return;
    if (e.altKey && key === "arrowleft") return run(() => goHistory("back"));
    if (e.altKey && key === "arrowright") return run(() => goHistory("fwd"));
    if (key === "o" && e.shiftKey) run(openVaultDialog);
    else if (key === "o") run(switcher);
    else if (key === "f" && e.shiftKey) run(() => showPane("search"));
    else if (key === "n") run(() => newNote());
    else if (key === "t") run(() => $("new-tab").click());
    else if (key === "w") run(() => closeTab(active));
    else if (key === "s") run(() => flushSave(active));
    else if (key === "e") run(toggleMode);
    else if (key === "g") run(() => navigate({ path: null, special: "graph" }));
    else if (key === ",") run(() => openSettings(refreshAll));
  },
  true,
);

function refreshAll() {
  applyAppearance();
  renderView();
}

// ---------- Janela ----------

getCurrentWebview().onDragDropEvent((event) => {
  if (event.payload.type !== "drop") return;
  const file = event.payload.paths.find((p) => kindOf(p));
  if (file) void openPath(file, true);
});

getCurrentWindow().onCloseRequested(async () => {
  for (const t of tabs) await flushSave(t);
});

// Voltar ao app relê o cofre: notas mudadas por fora aparecem sem reabrir.
let focusTimer = 0;
window.addEventListener("focus", () => {
  clearTimeout(focusTimer);
  focusTimer = window.setTimeout(async () => {
    if (!vault.root) return;
    await loadVault(vault.root);
    await tree.refresh();
    const tab = active;
    const rel = tab.nav.path ? relTo(vault.root, tab.nav.path) : null;
    const f = rel ? vault.byRel.get(rel) : null;
    if (f && isText(tab.kind) && !isDirty(tab) && f.mtime > tab.loadedAt + 1000) {
      const mode = tab.mode;
      await loadNav(tab, tab.nav);
      tab.mode = mode;
      renderView();
    }
  }, 200);
});

type SavedWorkspace = { tabs: Nav[]; active: number };
function saveWorkspace() {
  const data: SavedWorkspace = { tabs: tabs.map((t) => t.nav), active: tabs.indexOf(active) };
  localStorage.setItem("folha.workspace", JSON.stringify(data));
}

async function restoreWorkspace() {
  const data = JSON.parse(localStorage.getItem("folha.workspace") ?? "null") as SavedWorkspace | null;
  if (!data?.tabs?.length) return;
  const restored: Tab[] = [];
  for (const nav of data.tabs) {
    if (nav.path && !(await invoke<boolean>("exists", { path: nav.path }))) continue;
    const t = makeTab();
    try {
      await loadNav(t, nav);
      restored.push(t);
    } catch {
      // Arquivo que não abre mais fica de fora.
    }
  }
  if (!restored.length) return;
  tabs = restored;
  active = restored[Math.min(Math.max(data.active, 0), restored.length - 1)] as Tab;
}

// ---------- Início ----------

applyAppearance();
setLeft(settings.leftOpen);
$("right").hidden = !settings.rightOpen;
showPane("files");
await setRoot(settings.root);
await restoreWorkspace();
const initial = await invoke<string | null>("initial_file");
// O arquivo da linha de comando reaproveita a aba se ele já estava aberto, em vez de duplicar.
const reopened = initial ? tabs.find((t) => t.nav.path === initial) : undefined;
if (reopened) activate(reopened, true);
else if (initial) await openPath(initial, !!active.nav.path);
else activate(active, true);
