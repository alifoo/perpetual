import "./storageMigration";
// Bundled so the app looks the same offline: Manrope for the interface, Literata for notes.
import "@fontsource-variable/manrope";
import "@fontsource-variable/literata";
import "@fontsource-variable/literata/wght-italic.css";
import { makeBeltMovable } from "./belt";
import { addSheetControls, makeSheetResizable } from "./sheet";
import type { EditorState } from "@codemirror/state";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, message, open } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { aiEnabled, testAi } from "./ai";
import { createDock } from "./dock";
import { createEditor, type Lang } from "./editor";
import { icon, type IconName } from "./icons";
import { ALL_EXT, baseName, extOf, fileName, isText, joinPath, type Kind, kindOf, parentDir, relTo } from "./kinds";
import { longPressMenus } from "./longPress";
import { phone, phoneBars } from "./phone";
import { renderMarkdown } from "./markdown";
import { drawMath } from "./math";
import { createSearch } from "./search";
import type { DrawingFiles } from "./inkDrawings";
import { captureInk, createInkPage, hasInk, inkMarksFor, inkNoteChanged, inkTexts, type InkMode, loadInk, markInkInHtml, moveInk } from "./ink";
import { createGithubRepo, onSyncChange, startSync, syncInfo, syncNow, syncOn, syncState } from "./sync";
import {
  currentEcosystem,
  ecosystemView,
  aiNoteState,
  learnNote,
  learnStatus,
  noteLanguage,
  learnVault,
  learningOn,
  loadKnowledge,
  moveKnowledge,
  noteStates,
  onKnowledgeChange,
  requestReview,
  reviewing,
} from "./knowledge";
import { type LearnActions, marksFor, noteWindows, renderEcosystemPane } from "./learnUi";
import { applyAppearance, openSettings, type Section, type Settings, saveSettings, settings } from "./settings";
import { openSwitcher } from "./switcher";
import { createTree } from "./tree";
import { closeMenu, promptText, showMenu } from "./ui";
import { backlinksOf, dropFile, loadVault, onVaultChange, resolveLink, updateNote, vault } from "./vault";
import { isIos, isMac, isMobile, keys } from "./keys";
import { movesFor, rewriteLinks } from "./relink";
import { saveAll } from "./saves";
import { checkForUpdate, forgetUpdate, onUpdateChange, restartToUpdate, startUpdates, updateState } from "./update";
import { renderBase } from "./views/base";
import { renderCanvas } from "./views/canvas";
import { renderGraph } from "./views/graph";
import { renderMedia } from "./views/media";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
document.documentElement.classList.add(isMobile ? "mod-mobile" : isMac ? "mod-macos" : "mod-other");
document.documentElement.classList.toggle("mod-ios", isIos);
for (const el of document.querySelectorAll<HTMLElement>("[title]")) el.title = keys(el.title);

for (const el of document.querySelectorAll<HTMLElement>("[data-icon]")) el.innerHTML = icon(el.dataset.icon as IconName);

// ---------- Tabs ----------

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
  /** The handwriting page: hidden, in place of the note, or beside it. */
  ink: InkMode;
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
  ink: "off",
});
let tabs: Tab[] = [makeTab()];
let active: Tab = tabs[0] as Tab;
let viewAbort: AbortController | null = null;
/**
 * The tab whose state is loaded in the editor now. Only its state is copied back from the editor:
 * right after launch the editor is empty, and copying it into another tab would save an empty file.
 */
let editorOwner: Tab | null = null;
let saveTimer = 0;
let pendingSave: Tab | null = null;

const content = $("content");
const editorHost = document.createElement("div");
editorHost.className = "cm-host";
const editor = createEditor(editorHost, onEdit);

const langOf = (k: Kind | null): Lang => (k === "canvas" ? "json" : k === "base" ? "yaml" : "markdown");
// onEdit stores the editor state in the tab on every change, so tab.state is always current.
const textOf = (t: Tab) => t.state?.doc.toString() ?? "";
const isDirty = (t: Tab) => isText(t.kind) && t.state !== null && textOf(t) !== t.saved;

function tabTitle(t: Tab): string {
  if (t.nav.special === "graph") return "Graph";
  if (!t.nav.path) return "New tab";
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
  const rel = kind === "markdown" && nav.path && vault.root ? relTo(vault.root, nav.path) : null;
  const marks = rel && tab.state ? inkMarksFor(rel, tab.state) : null;
  if (marks && tab.state) tab.state = tab.state.update(marks).state;
  if (kind !== "markdown") tab.ink = "off";
  // On a tablet a note written by hand, or with nothing in it, opens as a page to write on.
  else if (isMobile) tab.ink = (rel && hasInk(rel)) || !text.trim() ? "ink" : "off";
}

/** Opens a destination in the current tab (with history) or in a new one. */
async function navigate(nav: Nav, opts: { newTab?: boolean; push?: boolean } = {}) {
  // A phone has no row of tabs: a new one would only be lost behind this one.
  const newTab = !!opts.newTab && !phone.matches;
  const { push = true } = opts;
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
    await message(String(e), { title: "Perpetual", kind: "error" });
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
  if (narrow.matches) setLeft(false);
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
    await message(String(e), { title: "Perpetual", kind: "error" });
    return;
  }
  to.push(cur);
  activate(active, true);
}

/** Copies the editor state into the tab, only when that tab is the one in the editor. */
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
  learnActive();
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
      }</div><div class="workspace-tab-header-inner-close-button" title="${keys("Close (⌘W)")}">${icon("x")}</div></div>`;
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
  if (!isMobile) void getCurrentWindow().setTitle(vault.root ? `${title} - ${fileName(vault.root)} - Perpetual` : `${title} - Perpetual`);
}

// ---------- Tab content ----------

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
      await message(String(err), { title: "Perpetual", kind: "error" });
    });
  });
  return el;
}

function renderView(fresh = false) {
  viewAbort?.abort();
  viewAbort = new AbortController();
  dock.unmount();
  const signal = viewAbort.signal;
  const tab = active;
  content.replaceChildren();
  content.className = "view-content";

  ($("nav-back") as HTMLButtonElement).disabled = !tab.back.length;
  ($("nav-forward") as HTMLButtonElement).disabled = !tab.fwd.length;
  renderBreadcrumb(tab);
  const inkBtn = $("ink-toggle");
  inkBtn.hidden = tab.kind !== "markdown";
  inkBtn.classList.toggle("is-active", tab.ink !== "off");
  const beltInk = $("belt-ink") as HTMLButtonElement;
  beltInk.disabled = tab.kind !== "markdown";
  beltInk.classList.toggle("is-active", tab.ink !== "off");
  const toggle = $("mode-toggle");
  toggle.hidden = !isText(tab.kind) || tab.ink === "ink";
  toggle.innerHTML = icon(tab.mode === "edit" ? "book" : "pencil");
  toggle.title = keys(tab.mode === "edit" ? "Read (⌘E)" : "Edit (⌘E)");
  $("more").hidden = !tab.nav.path;

  if (tab.nav.special === "graph") {
    content.classList.add("is-graph");
    renderGraph(content, (p, n) => void openPath(p, n), signal);
  } else if (!tab.nav.path) {
    renderEmpty();
  } else if (tab.kind === "markdown" && tab.ink === "ink") {
    // The editor is not on screen: the tab's own state is the note from now on.
    if (editorOwner === tab) {
      pullFromEditor(tab);
      editorOwner = null;
    }
    const view = document.createElement("div");
    view.className = "markdown-source-view is-ink-only";
    view.append(paperRow(tab, inkPage(tab, signal), true));
    content.append(view);
  } else if (isText(tab.kind) && tab.mode === "edit") {
    const view = document.createElement("div");
    view.className = `markdown-source-view${tab.kind === "markdown" ? "" : " is-code"}`;
    const sizer = document.createElement("div");
    sizer.className = "markdown-sizer paper";
    if (tab.kind === "markdown") sizer.append(inlineTitle(tab));
    sizer.append(editorHost);
    const row = paperRow(tab, sizer);
    if (tab.ink === "split") {
      row.classList.add("has-ink");
      row.insertBefore(inkPage(tab, signal), sizer.nextSibling);
    }
    view.append(row);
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
    sizer.className = "markdown-sizer paper";
    const rendered = readingOf(tab);
    sizer.append(inlineTitle(tab), rendered);
    const row = paperRow(tab, sizer);
    if (tab.ink === "split") {
      // The editor is not on screen: the tab's own state is what the page writes into.
      if (editorOwner === tab) {
        pullFromEditor(tab);
        editorOwner = null;
      }
      row.classList.add("has-ink");
      row.insertBefore(inkPage(tab, signal), sizer.nextSibling);
      keepReading(tab, rendered, signal);
    }
    view.append(row);
    content.append(view);
  } else if (tab.kind === "canvas") {
    content.classList.add("is-canvas");
    renderCanvas(content, textOf(tab), tab.nav.path, (p, n) => void openPath(p, n), signal);
  } else if (tab.kind === "base") {
    renderBase(content, textOf(tab), tab.nav.path, (p, n) => void openPath(p, n));
  } else if (tab.kind === "pdf") {
    const path = tab.nav.path;
    // pdf.js is large: it loads only when a PDF opens.
    void import("./views/pdf").then((m) => {
      if (!signal.aborted) void m.renderPdf(content, path, signal);
    });
  } else if (tab.kind) {
    renderMedia(content, tab.nav.path, tab.kind);
  }
  if (!fresh) requestAnimationFrame(() => (content.scrollTop = tab.scroll));
  else content.scrollTop = 0;
  renderStatus();
  renderLearn();
}

/** The note as it reads, with what was written by hand underlined. */
function readingOf(tab: Tab): HTMLElement {
  const el = renderMarkdown(textOf(tab), tab.nav.path);
  const rel = vault.root && tab.nav.path ? relTo(vault.root, tab.nav.path) : null;
  if (rel) markInkInHtml(el, inkTexts(rel));
  return el;
}

/** Shows again the note being read beside its page. */
let readAgain = () => {};

/** Keeps the note read beside its page up to date with what is written and drawn there. */
function keepReading(tab: Tab, el: HTMLElement, signal: AbortSignal) {
  let timer = 0;
  let turn = 0;
  const again = async () => {
    const mine = ++turn;
    const next = readingOf(tab);
    // Pictures and equations are ready before they are shown, so nothing blinks or jumps.
    await Promise.all([drawMath(next), ...[...next.querySelectorAll("img")].map((img) => img.decode().catch(() => {}))]);
    if (signal.aborted || mine !== turn) return;
    el.replaceWith(next);
    el = next;
  };
  readAgain = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => void again(), 60);
  };
  signal.addEventListener("abort", () => {
    clearTimeout(timer);
    readAgain = () => {};
  });
}

/** The drawings of a note: SVG files in its folder, named after it. */
function drawingFiles(rel: string): DrawingFiles {
  const root = vault.root ?? "";
  const folder = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/") + 1) : "";
  const pathOf = (name: string) => resolveLink(name, rel)?.path ?? joinPath(root, folder + name);
  const made = new Set<string>();
  return {
    read: (name) => {
      const file = resolveLink(name, rel);
      return file ? invoke<string>("read_file", { path: file.path }) : Promise.resolve(null);
    },
    write: async (name, svg) => {
      const path = pathOf(name);
      await invoke("write_file", { path, contents: svg });
      updateNote(path, svg);
    },
    // A name no other file has anywhere, so that `![[name]]` can only mean this one.
    fresh: () => {
      const base = `${baseName(rel)} drawing`;
      let name = `${base}.svg`;
      for (let n = 2; vault.byName.has(name.toLowerCase()) || made.has(name); n++) name = `${base} ${n}.svg`;
      made.add(name);
      return name;
    },
    remove: async (name) => {
      const file = resolveLink(name, rel);
      if (!file || backlinksOf(file.rel).some((f) => f.rel !== rel)) return;
      await invoke("remove_drawing", { path: file.path });
      dropFile(file.path);
    },
  };
}

/** The handwriting page of a note, writing into the tab's text whether or not the editor shows it. */
function inkPage(tab: Tab, signal: AbortSignal): HTMLElement {
  const rel = vault.root && tab.nav.path ? relTo(vault.root, tab.nav.path) : null;
  if (!rel) return document.createElement("div");
  const page = createInkPage(rel, {
    state: () => (tab === editorOwner ? editor.state : tab.state),
    apply: (spec) => {
      if (tab === editorOwner && editor.view.dom.isConnected) {
        editor.view.dispatch(spec);
        return;
      }
      if (!tab.state) return;
      tab.state = tab.state.update(spec).state;
      scheduleSave(tab);
      readAgain();
    },
    language: () => noteLanguage(rel),
    drawings: drawingFiles(rel),
  });
  signal.addEventListener("abort", () => page.destroy(), { once: true });
  return page.el;
}

function setInk(mode: InkMode) {
  if (active.kind !== "markdown") return;
  stash();
  active.ink = mode;
  saveWorkspace();
  renderView();
}

/** A tablet held upright, or a phone: no room for two pages side by side, nor for the files beside the note. */
const narrow = matchMedia(isMobile ? "(max-width: 900px), (max-height: 500px)" : "not all");
narrow.addEventListener("change", () => {
  if (!narrow.matches) return setLeft(settings.leftOpen);
  setLeft(false);
  if (active.ink === "split") setInk("ink");
});

/** Text only, then handwriting beside the text, then handwriting alone. */
function cycleInk() {
  setInk(active.ink === "off" && !narrow.matches ? "split" : active.ink === "ink" ? "off" : "ink");
}

/** The sheet on the desk, with the column where windows dock to its right edge. */
function paperRow(tab: Tab, sheet: HTMLElement, plain = false): HTMLElement {
  const row = document.createElement("div");
  row.className = "paper-row";
  row.append(sheet);
  if (!plain) {
    makeSheetResizable(row, sheet);
    addSheetControls(sheet, tab.nav.path ? baseName(tab.nav.path) : "", () => dock.relayout());
  }
  // The learning windows would cover the ink page: they come back with the text alone.
  if (tab.kind === "markdown" && tab.nav.path && tab.ink === "off") dock.mount(row, sheet, tab.nav.path);
  return row;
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
        ["Create a note", "⌘N", () => void newNote()],
        ["Go to a file", "⌘O", () => switcher()],
        ["See the graph", "⌘G", () => void navigate({ path: null, special: "graph" })],
        ...(phone.matches ? [] : [["Close", "⌘W", () => void closeTab(active)] as [string, string, () => void]]),
      ]
    : [["Open a folder as vault", "⌘⇧O", () => void openVaultDialog()]];
  wrap.innerHTML = `<div class="empty-state-container"><div class="empty-state-title">${vault.root ? "No file open" : "No vault open"}</div><div class="empty-state-action-list"></div></div>`;
  const list = wrap.querySelector(".empty-state-action-list") as HTMLElement;
  for (const [label, key, run] of actions) {
    const a = document.createElement("div");
    a.className = "empty-state-action";
    a.textContent = isMobile ? label : `${label} (${keys(key)})`;
    a.onclick = run;
    list.append(a);
  }
  content.append(wrap);
}

function renderStatus() {
  const bar = $("status");
  bar.replaceChildren();
  const tab = active;
  if (learnStatus.busy || (learnStatus.error && aiEnabled())) {
    const s = document.createElement("div");
    // Without Claude Code there is nothing wrong to report, only something to choose.
    const missing = !learnStatus.busy && !!learnStatus.error?.startsWith("Could not start Claude Code");
    s.className = `status-bar-item learn-status${learnStatus.busy ? "" : missing ? " is-missing" : " is-error"}`;
    s.textContent = learnStatus.busy ? `${learnStatus.busy}...` : missing ? "Set up AI" : "AI error";
    if (missing) {
      s.title = "Claude Code isn't on this computer. Install it, choose a local model or turn learning off in Settings.";
      s.onclick = () => showSettings("ai");
    } else if (learnStatus.error && !learnStatus.busy) {
      const err = learnStatus.error;
      s.title = err;
      s.onclick = () => void message(err, { title: "Perpetual", kind: "error" });
    }
    bar.append(s);
  }
  if (updateState.ready) {
    const { version, on_quit } = updateState.ready;
    const s = document.createElement("button");
    s.className = "status-bar-item update-status";
    s.textContent = isMobile ? `Update to ${version}` : "Restart to update";
    s.title = `Perpetual ${version} is downloaded. ${on_quit ? "It goes in when you quit, or now if you click." : "Click to install it. Your system may ask for your password."}`;
    s.onclick = () => void restartNow();
    bar.append(s);
  }
  if (tab.kind !== "markdown" || !tab.nav.path) return;
  const text = textOf(tab);
  const words = (text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length;
  const rel = relTo(vault.root, tab.nav.path);
  const back = rel ? backlinksOf(rel).length : 0;
  const item = (s: string) => Object.assign(document.createElement("div"), { className: "status-bar-item", textContent: s });
  if (syncOn()) {
    const s = item(syncState.busy ? "Syncing..." : syncState.error ? "Sync error" : syncState.last ? "Synced" : "Not synced");
    s.classList.add("sync-status");
    s.classList.toggle("is-error", !!syncState.error && !syncState.busy);
    s.title = syncState.error ?? (syncState.last ? `Last sync ${new Date(syncState.last).toLocaleTimeString()}. Click to sync now.` : "Click to sync now.");
    s.onclick = () => void syncNow().then((msg) => syncState.error && void message(msg, { title: "Sync", kind: "error" }));
    bar.append(s);
  }
  const ai = learnStatus.busy ? null : aiNoteState(rel ? vault.byRel.get(rel) : undefined);
  if (ai) bar.append(Object.assign(item(ai.text), { title: ai.title }));
  bar.append(
    item(`${back} ${back === 1 ? "backlink" : "backlinks"}`),
    item(`${words} ${words === 1 ? "word" : "words"}`),
    item(`${text.length} characters`),
  );
}

// ---------- Learning: windows on the sheet, the belt, the pill, the sidebar pane ----------

const dock = createDock(locate, () => (settings.learning ? settings.layout : "free"));
let stateCache = new Map<string, string>();

/** Where a passage of the open note is on screen, in the editor or in the reading view. */
function locate(phrase: string): DOMRect | null {
  const tab = active;
  if (tab === editorOwner && tab.mode === "edit") {
    const v = editor.view;
    const doc = v.state.doc.toString();
    const at = doc.indexOf(phrase);
    if (at < 0) return null;
    const start = v.coordsAtPos(at, 1);
    const end = v.coordsAtPos(Math.min(at + phrase.length, doc.length), -1);
    if (start && end) {
      const right = end.top > start.top + 2 ? v.contentDOM.getBoundingClientRect().right : end.right;
      return new DOMRect(start.left, start.top, Math.max(right - start.left, 4), start.bottom - start.top);
    }
    const block = v.lineBlockAt(at);
    const left = v.contentDOM.getBoundingClientRect().left;
    return new DOMRect(left, v.documentTop + block.top, 60, Math.min(block.height, 24));
  }
  const root = content.querySelector(".markdown-reading-view .markdown-rendered");
  if (!root) return null;
  const plain = phrase.replace(/\[\[([^\]|]*\|)?|\]\]|[*_`]/g, "");
  for (const needle of [phrase, plain, plain.slice(0, 24)]) {
    if (needle.length < 3) continue;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = (n.textContent ?? "").indexOf(needle);
      if (at < 0) continue;
      const r = document.createRange();
      r.setStart(n, at);
      r.setEnd(n, at + needle.length);
      const rects = r.getClientRects();
      const first = rects[0];
      const last = rects[rects.length - 1];
      if (!first || !last) continue;
      return new DOMRect(first.left, first.top, Math.max((last.top > first.top + 2 ? first.right : last.right) - first.left, 4), first.height);
    }
  }
  return null;
}

const activeRel = () => (active.kind === "markdown" && active.nav.path ? relTo(vault.root, active.nav.path) : null);

function replaceInNote(from: number, to: number, insert: string, focusEnd = false) {
  const tab = active;
  if (!tab.state) return;
  if (tab === editorOwner) {
    editor.view.dispatch({ changes: { from, to, insert }, ...(focusEnd ? { selection: { anchor: from + insert.length }, scrollIntoView: true } : {}) });
    if (focusEnd) editor.focus();
  } else {
    tab.state = tab.state.update({ changes: { from, to, insert } }).state;
    void save(tab).then(() => renderView());
  }
}

const learnActions: LearnActions = {
  openConcept: (c, newTab) => {
    if (c.note) return void openPath(c.note.path, newTab);
    const dir = active.nav.path ? parentDir(active.nav.path) : vault.root;
    void newNote(dir, c.name.replace(/[\\/:]/g, "-"));
  },
  replace: (phrase, text) => {
    const at = textOf(active).indexOf(phrase);
    if (at >= 0) replaceInNote(at, at + phrase.length, text);
  },
  append: (text) => {
    const doc = textOf(active);
    const insert = `${doc.endsWith("\n") || !doc ? "" : "\n"}\n${text}`;
    replaceInNote(doc.length, doc.length, insert, true);
  },
  openSettings: () => openSettings(refreshAll, settingsActions, "ai"),
  hideMap: () => toggleMap(false),
};

const settingsActions = {
  testAi,
  learnVault,
  syncNow,
  checkForUpdate,
  updatesChanged: () => void (settings.updates ? checkForUpdate() : forgetUpdate()),
  syncInfo: () => (vault.root ? syncInfo(vault.root) : Promise.resolve(null)),
  createGithubRepo: () => {
    const base = (vault.root ?? "notes").split("/").filter(Boolean).pop() ?? "notes";
    return createGithubRepo(`${base.toLowerCase().replace(/[^a-z0-9._-]+/g, "-")}-notes`);
  },
};
const showSettings = (start?: Section) => openSettings(refreshAll, settingsActions, start);

function toggleLayout(next: Settings["layout"] = settings.layout === "free" ? "stack" : "free") {
  settings.layout = next;
  saveSettings();
  renderView();
}

function toggleMap(on = !settings.showMap) {
  settings.showMap = on;
  saveSettings();
  if (on) dock.reopen("map");
  renderLearn();
}

/** The marks beside the files in the tree: what the open note's ecosystem says about each. */
function setStates(next: typeof stateCache) {
  const changed = next.size !== stateCache.size || [...next].some(([k, v]) => stateCache.get(k) !== v);
  stateCache = next;
  if (!changed) return;
  clearTimeout(treeTimer);
  treeTimer = window.setTimeout(() => void tree.refresh(), 300);
}

let treeTimer = 0;
function renderLearn() {
  const tab = active;
  for (const el of document.querySelectorAll<HTMLElement>("[data-learning]")) el.hidden = !settings.learning;
  if (!settings.learning) {
    $("eco-pill").hidden = true;
    if (!$("pane-ecosystem").hidden) showPane("files");
    setStates(new Map());
    dock.set([]);
    if (tab === editorOwner) editor.setMarks([]);
    return;
  }
  const rel = activeRel();
  const eco = currentEcosystem(rel);
  const pill = $("eco-pill");
  pill.hidden = !eco;
  if (eco) {
    const v = ecosystemView(eco, rel);
    pill.innerHTML = '<span class="eco-pill-dot"></span><span class="eco-pill-name"></span><span class="eco-pill-level"></span>';
    (pill.querySelector(".eco-pill-name") as HTMLElement).textContent = v.name;
    (pill.querySelector(".eco-pill-level") as HTMLElement).textContent = `Level ${v.level}`;
    pill.title = `${v.mastered} of ${v.total} concepts mastered`;
  }
  if (!$("pane-ecosystem").hidden) renderEcosystemPane($("pane-ecosystem"), rel, learnActions);
  $("belt-map").classList.toggle("is-active", settings.showMap);
  const layoutButton = $("belt-layout");
  layoutButton.classList.toggle("is-active", settings.layout === "stack");
  layoutButton.title = keys(settings.layout === "stack" ? "Auto stack: on (⌘⇧L)" : "Auto stack: off (⌘⇧L)");
  const review = $("belt-review") as HTMLButtonElement;
  review.disabled = tab.kind !== "markdown" || !tab.nav.path;
  review.classList.toggle("is-busy", !!rel && reviewing(rel));

  setStates(noteStates(rel));

  if (tab.kind !== "markdown" || !tab.nav.path) return;
  const text = textOf(tab);
  const wins = noteWindows(rel, text, learnActions);
  dock.set(wins);
  if (tab === editorOwner && tab.mode === "edit") editor.setMarks(marksFor(text, wins));
}

function reviewNote() {
  const rel = activeRel();
  if (!rel) return;
  if (!aiEnabled()) return showSettings("ai");
  void flushSave(active).then(() => {
    requestReview(rel, textOf(active));
    renderLearn();
  });
}

/** Reads the open note when it changed since it was last read. */
function learnActive(front = true) {
  const rel = activeRel();
  const f = rel ? vault.byRel.get(rel) : undefined;
  if (f && learningOn()) learnNote(f, front);
}

onKnowledgeChange(() => {
  renderLearn();
  renderStatus();
});

// ---------- Saving (automatic) ----------

function onEdit() {
  const tab = editorOwner;
  if (!tab) return;
  pullFromEditor(tab);
  scheduleSave(tab);
  inkNoteChanged();
}

/** Saves a tab a moment after its last change, and refreshes what depends on its text. */
function scheduleSave(tab: Tab) {
  clearTimeout(saveTimer);
  if (pendingSave && pendingSave !== tab) void save(pendingSave);
  pendingSave = tab;
  saveTimer = window.setTimeout(() => {
    pendingSave = null;
    void save(tab);
  }, 700);
  renderTabs();
  renderStatus();
  dock.relayout();
  clearTimeout(learnTimer);
  learnTimer = window.setTimeout(renderLearn, 600);
}
let learnTimer = 0;

async function save(tab: Tab) {
  if (!tab.nav.path || !tab.state || !isText(tab.kind)) return;
  pullFromEditor(tab);
  const text = tab.state.doc.toString();
  if (text === tab.saved) return;
  try {
    await invoke("write_file", { path: tab.nav.path, contents: text });
    tab.saved = text;
    if (tab.kind === "markdown" && vault.root) {
      const rel = relTo(vault.root, tab.nav.path);
      if (rel) captureInk(rel, tab.state);
    }
    tab.loadedAt = Date.now();
    updateNote(tab.nav.path, text);
    renderTabs();
    if (tab === active) learnActive(false);
  } catch (e) {
    await message(String(e), { title: "Perpetual", kind: "error" });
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

// ---------- Files: create, rename ----------

async function uniquePath(dir: string, base: string, ext: string) {
  for (let i = 0; ; i++) {
    const p = joinPath(dir, `${base}${i ? ` ${i}` : ""}${ext ? `.${ext}` : ""}`);
    if (!(await invoke<boolean>("exists", { path: p }))) return p;
  }
}

async function newNote(dir = vault.root, name?: string) {
  if (!dir) return openVaultDialog();
  const path = name ? joinPath(dir, `${name}.md`) : await uniquePath(dir, "Untitled", "md");
  if (!(await invoke<boolean>("exists", { path }))) await invoke("create_file", { path, contents: "" });
  await loadVault(vault.root);
  await tree.refresh();
  await navigate({ path, special: null }, { newTab: !name && !!active.nav.path });
  active.mode = "edit";
  // On a tablet a new note is a page to write on.
  if (isMobile) active.ink = "ink";
  renderView(!isMobile);
  if (!name && !isMobile) {
    // A new note opens with its title selected, ready to rename.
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
  const name = await promptText("New folder", "", "Folder name");
  if (!name) return;
  await invoke("create_dir", { path: joinPath(dir, name) });
  await tree.refresh();
}

async function renamePath(from: string, newBase: string) {
  if (/[\\/:]/.test(newBase)) throw new Error("The name cannot have / \\ or :");
  const ext = kindOf(from) ? extOf(from) : "";
  const to = joinPath(parentDir(from), ext ? `${newBase}.${ext}` : newBase);
  if (to === from) return;
  for (const t of tabs) await flushSave(t);

  // Links in other notes follow the file. They are worked out before the move,
  // while the index still knows where each link leads.
  const fromRel = relTo(vault.root, from);
  const toRel = relTo(vault.root, to);
  const moves = fromRel && toRel ? movesFor(vault.files.map((f) => f.rel), fromRel, toRel) : new Map<string, string>();
  const relinked: { path: string; text: string }[] = [];
  if (moves.size) {
    const resolve = (target: string, at: string) => resolveLink(target, at)?.rel ?? null;
    for (const f of vault.files) {
      if (f.content == null || f.ext !== "md") continue;
      const text = rewriteLinks(f.content, f.rel, moves, resolve);
      if (text === f.content) continue;
      const path = f.path === from ? to : f.path.startsWith(from) && moves.has(f.rel) ? to + f.path.slice(from.length) : f.path;
      relinked.push({ path, text });
    }
  }

  await invoke("rename_path", { from, to });
  for (const r of relinked) await invoke("write_file", { path: r.path, contents: r.text });
  moveKnowledge(moves);
  moveInk(moves);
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
  // Open notes whose links were rewritten show the new text.
  const rewritten = new Set(relinked.map((r) => r.path));
  for (const t of tabs) {
    if (!t.nav.path || !rewritten.has(t.nav.path)) continue;
    const mode = t.mode;
    await loadNav(t, t.nav);
    t.mode = mode;
  }
  await tree.setActive(active.nav.path);
  renderTabs();
  if (active.nav.path && rewritten.has(active.nav.path)) renderView();
  else renderBreadcrumb(active);
  saveWorkspace();
}

async function dailyNote() {
  const d = new Date();
  const name = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  await newNote(vault.root, name);
}

// ---------- Vault ----------

/** What a file's menu says about where it is on the disk. A tablet shows no folders. */
const onDisk = (path: string) =>
  isMobile
    ? []
    : [
        { label: "Copy path", run: () => void navigator.clipboard.writeText(path) },
        { label: isMac ? "Reveal in Finder" : "Show in folder", run: () => void revealItemInDir(path) },
      ];

const tree = createTree($("tree"), {
  open: (p, n) => void openPath(p, n),
  context: (e, path, isDir) => {
    const reveal = onDisk(path);
    const remove = isMobile ? [{ label: "Delete...", danger: true, run: () => void askDelete(path) }] : [];
    const items = isDir
      ? [
          { label: "New note", run: () => void newNote(path) },
          { label: "New folder", run: () => void newFolder(path) },
          "separator" as const,
          { label: "Rename...", run: () => void askRename(path) },
          ...reveal.slice(1),
          ...remove,
        ]
      : [
          ...(phone.matches ? [] : [{ label: "Open in new tab", run: () => void openPath(path, true) }, "separator" as const]),
          { label: "Rename...", run: () => void askRename(path) },
          ...reveal,
          ...remove,
        ];
    showMenu(e.clientX, e.clientY, items);
  },
  state: (path) => {
    const rel = relTo(vault.root, path);
    return rel ? stateCache.get(rel) : undefined;
  },
});

async function askRename(path: string) {
  const name = await promptText("Rename", kindOf(path) ? baseName(path) : fileName(path));
  if (!name) return;
  try {
    await renamePath(path, name);
    await tree.refresh();
  } catch (e) {
    await message(String(e), { title: "Perpetual", kind: "error" });
  }
}

/** On a tablet nothing else deletes files: a note or folder goes to .trash, which no list shows. */
async function askDelete(path: string) {
  const kind = kindOf(path);
  const name = kind ? baseName(path) : fileName(path);
  const sure = await ask(`Delete “${name}”? There is no way to bring it back on this tablet yet.`, { title: "Delete", kind: "warning", okLabel: "Delete", cancelLabel: "Cancel" });
  if (!sure || !vault.root) return;
  const gone = (p: string | null) => p === path || !!p?.startsWith(`${path}/`);
  try {
    for (const t of tabs.filter((t) => gone(t.nav.path))) await closeTab(t);
    for (const t of tabs) {
      t.back = t.back.filter((n) => !gone(n.path));
      t.fwd = t.fwd.filter((n) => !gone(n.path));
    }
    const trash = joinPath(vault.root, ".trash");
    if (!(await invoke<boolean>("exists", { path: trash }))) await invoke("create_dir", { path: trash });
    const to = await uniquePath(trash, name, kind ? extOf(path) : "");
    const [from, into] = [relTo(vault.root, path), relTo(vault.root, to)];
    const moves = from && into ? movesFor(vault.files.map((f) => f.rel), from, into) : new Map<string, string>();
    await invoke("rename_path", { from: path, to });
    // A new note with the same name must not find the strokes of this one.
    moveKnowledge(moves);
    moveInk(moves);
    await loadVault(vault.root);
    await tree.refresh();
    renderBreadcrumb(active);
  } catch (e) {
    await message(String(e), { title: "Perpetual", kind: "error" });
  }
}

function recentVaults(): string[] {
  return JSON.parse(localStorage.getItem("perpetual.recent") ?? "[]");
}

async function setRoot(dir: string | null) {
  settings.root = dir;
  saveSettings();
  if (dir) localStorage.setItem("perpetual.recent", JSON.stringify([dir, ...recentVaults().filter((r) => r !== dir)].slice(0, 6)));
  $("vault-name").textContent = dir ? fileName(dir) : "No vault";
  $("tree-empty").hidden = dir !== null;
  await Promise.all([tree.setRoot(dir), loadVault(dir), loadKnowledge(dir), loadInk(dir)]);
}

async function openVaultDialog() {
  const dir = await open({ directory: true, multiple: false });
  if (typeof dir !== "string") return;
  await setRoot(dir);
  setLeft(true);
  renderView();
}

async function openFileDialog() {
  const p = await open({ multiple: false, filters: [{ name: "Notes and files", extensions: ALL_EXT }] });
  if (typeof p === "string") await openPath(p);
}

onVaultChange(() => {
  readAgain();
  renderStatus();
  renderLearn();
  search.refresh();
});

// ---------- Sidebar ----------

const filesShown = () => !document.body.classList.contains("is-left-sidedock-collapsed");
function setLeft(openIt: boolean) {
  // Upright, the files come and go over the note: the choice kept is the one made lying down.
  if (!narrow.matches) {
    settings.leftOpen = openIt;
    saveSettings();
  }
  document.body.classList.toggle("is-left-sidedock-collapsed", !openIt);
}
// Upright, the files cover the note: a touch beside them puts them away and does nothing else. With
// a menu open over them, it only closes the menu.
let onlyMenu = false;
for (const type of ["pointerdown", "click"] as const)
  document.querySelector(".workspace-main")?.addEventListener(
    type,
    (e) => {
      if (!narrow.matches || !filesShown()) return;
      e.preventDefault();
      e.stopPropagation();
      if (type === "pointerdown") onlyMenu = closeMenu();
      else if (!onlyMenu) setLeft(false);
    },
    { capture: true },
  );
type PaneName = "files" | "ecosystem" | "search";
function showPane(name: PaneName) {
  setLeft(true);
  $("pane-files").hidden = name !== "files";
  $("pane-ecosystem").hidden = name !== "ecosystem";
  $("pane-search").hidden = name !== "search";
  for (const b of document.querySelectorAll<HTMLElement>("[data-pane]")) b.classList.toggle("is-active", b.dataset.pane === name);
  if (name === "search") search.focus();
  if (name === "ecosystem") renderEcosystemPane($("pane-ecosystem"), activeRel(), learnActions);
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

// ---------- Buttons ----------

const switcher = () => {
  if (!vault.root) return void openVaultDialog();
  openSwitcher({ open: (p, n) => void openPath(p, n), create: (name) => void newNote(vault.root, name) });
};
const onClick = (id: string, fn: (e: MouseEvent) => void) => $(id).addEventListener("click", fn);

onClick("toggle-left", () => setLeft(!filesShown()));
onClick("new-tab", () => {
  stash();
  const t = makeTab();
  tabs.splice(tabs.indexOf(active) + 1, 0, t);
  activate(t);
});
makeBeltMovable(document.querySelector<HTMLElement>(".belt")!, document.querySelector<HTMLElement>(".workspace-main")!);
onClick("belt-new", () => void newNote());
onClick("belt-open", switcher);
onClick("belt-ink", () => cycleInk());
onClick("belt-map", () => toggleMap());
onClick("belt-layout", () => toggleLayout());
onClick("belt-graph", () => void navigate({ path: null, special: "graph" }));
onClick("belt-review", reviewNote);
onClick("eco-pill", () => showPane("ecosystem"));
onClick("daily", () => void dailyNote());
onClick("new-note", () => void newNote());
onClick("new-folder", () => void newFolder());
onClick("sort", () => void tree.toggleSort());
onClick("collapse", () => void tree.collapseAll());
onClick("open-vault", () => void openVaultDialog());
onClick("help", () => showSettings("shortcuts"));
onClick("open-settings", () => showSettings());
onClick("nav-back", () => void goHistory("back"));
onClick("nav-forward", () => void goHistory("fwd"));
onClick("mode-toggle", toggleMode);
onClick("ink-toggle", () => {
  const b = $("ink-toggle").getBoundingClientRect();
  const mark = (m: InkMode, label: string) => ({ label: `${active.ink === m ? "✓ " : "    "}${label}`, run: () => setInk(m) });
  showMenu(b.left, b.bottom + 4, [mark("off", "Text"), ...(narrow.matches ? [] : [mark("split", "Handwriting beside the text")]), mark("ink", "Handwriting only")]);
});
onClick("vault-switch", (e) => {
  if (isMobile) return;
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const others = recentVaults().filter((v) => v !== vault.root);
  showMenu(r.left, r.top - 8 - 30 * (others.length + 3), [
    ...others.map((v) => ({ label: fileName(v), run: () => void setRoot(v).then(() => renderView()) })),
    "separator" as const,
    { label: "Open folder as vault...", run: () => void openVaultDialog() },
    { label: "Open a file...", run: () => void openFileDialog() },
  ]);
});
onClick("more", (e) => {
  const path = active.nav.path;
  if (!path) return;
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  showMenu(r.right - 220, r.bottom + 4, [
    ...(isText(active.kind) ? [{ label: active.mode === "edit" ? "Read" : "Edit", run: toggleMode }] : []),
    { label: "Rename...", run: () => void askRename(path) },
    ...onDisk(path),
    "separator",
    { label: phone.matches ? "Close note" : "Close tab", run: () => void closeTab(active) },
  ]);
});
for (const b of document.querySelectorAll<HTMLElement>("[data-pane]")) b.onclick = () => showPane(b.dataset.pane as PaneName);
$("tree-filter").addEventListener("input", (e) => void tree.setFilter((e.target as HTMLInputElement).value));

// Links inside notes, canvases and bases.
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

// ---------- Shortcuts ----------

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
    if (key === "o" && e.shiftKey) run(isMobile ? switcher : openVaultDialog);
    else if (key === "o") run(switcher);
    else if (key === "f" && e.shiftKey) run(() => showPane("search"));
    else if (key === "n") run(() => newNote());
    else if (key === "t") run(() => $("new-tab").click());
    else if (key === "w") run(() => closeTab(active));
    else if (key === "s") run(() => flushSave(active));
    else if (key === "e") run(toggleMode);
    else if (key === "g") run(() => navigate({ path: null, special: "graph" }));
    else if (key === "m" && e.shiftKey) run(() => (settings.learning ? toggleMap() : showSettings("ai")));
    else if (key === "l" && e.shiftKey) run(() => settings.learning && toggleLayout());
    else if (key === "h" && e.shiftKey) run(() => cycleInk());
    else if (key === "r" && e.shiftKey) run(reviewNote);
    else if (key === ",") run(() => showSettings());
  },
  true,
);

function refreshAll() {
  applyAppearance();
  renderView();
  learnActive();
}

// ---------- Window ----------

getCurrentWebview().onDragDropEvent((event) => {
  if (event.payload.type !== "drop") return;
  const file = event.payload.paths.find((p) => kindOf(p));
  if (file) void openPath(file, true);
});

/** Writes at once every change still waiting: the notes first, since they place the handwriting. */
async function saveEverything() {
  for (const t of tabs) await flushSave(t);
  await saveAll();
}

getCurrentWindow().onCloseRequested(saveEverything);
// Leaving the app for another also saves: from there it can be quit without a word.
document.addEventListener("visibilitychange", () => document.hidden && void saveEverything());

if (isMobile) {
  longPressMenus(".tree-item");
  phoneBars();
}

/**
 * Android's back, called by MainActivity: closes what is open over the note, then goes to the note
 * before. False when nothing is left to go back to, and Android puts the app away.
 */
function goBack(): boolean {
  if (document.querySelector(".menu, .modal-container, .ink-brush-panel, .ink-teach-shade"))
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  else if (narrow.matches && filesShown()) setLeft(false);
  else if (active.back.length) void goHistory("back");
  else return false;
  return true;
}
if (isMobile) Object.assign(window, { perpetualBack: goBack });

/** Reads the vault from disk again and reloads the open note when it changed elsewhere. */
async function reloadFromDisk() {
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
}

// Coming back to the app reloads the vault: notes changed elsewhere show up without reopening.
let focusTimer = 0;
window.addEventListener("focus", () => {
  clearTimeout(focusTimer);
  focusTimer = window.setTimeout(() => void reloadFromDisk(), 200);
});

startSync({
  root: () => vault.root,
  before: async () => {
    for (const t of tabs) await flushSave(t);
  },
  after: async (changed) => {
    if (changed) await reloadFromDisk();
  },
});
onSyncChange(() => renderStatus());

async function restartNow() {
  // The system closes the app to update it and doesn't open it again.
  if (isMobile) {
    const { version, allowed } = updateState.ready ?? { version: "", allowed: true };
    const now = allowed
      ? `Perpetual closes to install ${version}. Open it again in a few seconds.`
      : "Android asks once if Perpetual may install its updates. Allow it on the next screen and come back. After that, new versions go in by themselves when you leave the app.";
    if (!(await ask(now, { title: "Update Perpetual", kind: "info", okLabel: "Continue", cancelLabel: "Not now" }))) return;
  }
  await saveEverything();
  await restartToUpdate().catch((e) => message(String(e), { title: "Could not update", kind: "error" }));
}
onUpdateChange(() => renderStatus());
startUpdates();

type SavedWorkspace = { tabs: (Nav & { ink?: InkMode })[]; active: number; root?: string | null };
function saveWorkspace() {
  const data: SavedWorkspace = { tabs: tabs.map((t) => ({ ...t.nav, ink: t.ink })), active: tabs.indexOf(active), root: vault.root };
  localStorage.setItem("perpetual.workspace", JSON.stringify(data));
}

async function restoreWorkspace() {
  const data = JSON.parse(localStorage.getItem("perpetual.workspace") ?? "null") as SavedWorkspace | null;
  if (!data?.tabs?.length) return;
  const restored: Tab[] = [];
  for (const { ink, ...nav } of data.tabs) {
    // An iPhone moves the app's folder with every update: the notes are the same, in another path.
    if (isMobile && vault.root && data.root && nav.path?.startsWith(`${data.root}/`)) nav.path = vault.root + nav.path.slice(data.root.length);
    if (nav.path && !(await invoke<boolean>("exists", { path: nav.path }))) continue;
    const t = makeTab();
    try {
      await loadNav(t, nav);
      if (ink && t.kind === "markdown") t.ink = narrow.matches && ink === "split" ? "ink" : ink;
      restored.push(t);
    } catch {
      // A file that no longer opens is left out.
    }
  }
  if (!restored.length) return;
  tabs = restored;
  active = restored[Math.min(Math.max(data.active, 0), restored.length - 1)] as Tab;
}

// ---------- Start ----------

applyAppearance();
const filesOpen = settings.leftOpen;
showPane("files");
setLeft(filesOpen && !narrow.matches);
await setRoot((await invoke<string | null>("notes_home")) ?? settings.root);
await restoreWorkspace();
/** Opens a file the system handed over (command line, Finder), reusing its tab when it is open. */
async function openFromSystem(path: string) {
  const open = tabs.find((t) => t.nav.path === path);
  if (open) activate(open, true);
  else await openPath(path, !!active.nav.path);
}
const initial = await invoke<string | null>("initial_file");
if (initial) await openFromSystem(initial);
else activate(active, true);
const takeOpened = async () => {
  for (const path of (await invoke<string[] | null>("take_opened_files")) ?? []) await openFromSystem(path);
};
void listen("files-opened", () => void takeOpened());
await takeOpened();
