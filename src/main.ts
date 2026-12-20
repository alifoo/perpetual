import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, open, save } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import DOMPurify from "dompurify";
import { marked } from "marked";
import "@fontsource-variable/geist-mono";
import "@fontsource/instrument-serif/400.css";
import "@fontsource/instrument-serif/400-italic.css";
import { createEditor } from "./editor";
import { applyTheme, saveSettings, settings, setupSettingsDialog } from "./settings";
import { createTree, isMarkdown, MD_EXT } from "./tree";

const empty = document.getElementById("empty") as HTMLParagraphElement;
const view = document.getElementById("view") as HTMLElement;
const editorEl = document.getElementById("editor") as HTMLDivElement;
const sidebar = document.getElementById("sidebar") as HTMLElement;
const rootName = document.getElementById("root-name") as HTMLSpanElement;
const treeEmpty = document.getElementById("tree-empty") as HTMLParagraphElement;

const isMac = navigator.userAgent.includes("Mac");
const mod = isMac ? "⌘" : "Ctrl+";

let path: string | null = null;
let saved = "";
let editing = false;

const editor = createEditor(editorEl, () => refreshTitle());
const tree = createTree(document.getElementById("tree") as HTMLElement, (p) => load(p));

empty.innerHTML = `${mod}O abre um arquivo<br>${mod}E começa um em branco`;

const isDirty = () => editor.value !== saved;
const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const parentDir = (p: string) => p.replace(/[\\/][^\\/]*$/, "") || p;

function refreshTitle() {
  const name = path ? fileName(path) : editing ? "sem título" : "folha";
  getCurrentWindow().setTitle(isDirty() ? `${name} •` : name);
}

function render() {
  const hasDoc = path !== null || editing;
  empty.hidden = hasDoc;
  view.hidden = !hasDoc || editing;
  editorEl.hidden = !hasDoc || !editing;
  if (hasDoc && !editing) {
    view.innerHTML = DOMPurify.sanitize(marked.parse(editor.value, { async: false }));
  }
  refreshTitle();
}

async function setRoot(dir: string | null) {
  settings.root = dir;
  saveSettings();
  rootName.textContent = dir ? fileName(dir) : "";
  rootName.title = dir ?? "";
  treeEmpty.hidden = dir !== null;
  await tree.setRoot(dir);
}

function setSidebar(open: boolean) {
  settings.sidebarOpen = open;
  saveSettings();
  sidebar.hidden = !open;
}

async function confirmDiscard(): Promise<boolean> {
  if (!isDirty()) return true;
  return ask("Há alterações não salvas. Descartar?", { title: "folha", kind: "warning" });
}

async function load(p: string) {
  if (p === path) return;
  if (!(await confirmDiscard())) return;
  try {
    const text = await invoke<string>("read_file", { path: p });
    path = p;
    saved = text;
    editor.set(text);
    editing = settings.alwaysEdit;
    render();
    document.getElementById("page")!.scrollTo(0, 0);
    if (editing) editor.focus();
    // Arquivo fora da pasta aberta: a árvore passa a mostrar a pasta dele.
    if (!tree.root || !p.startsWith(tree.root)) await setRoot(parentDir(p));
    await tree.setActive(p);
  } catch (e) {
    alert(String(e));
  }
}

async function openFileDialog() {
  const p = await open({ multiple: false, filters: [{ name: "Markdown", extensions: MD_EXT }] });
  if (typeof p === "string") await load(p);
}

async function openFolderDialog() {
  const dir = await open({ directory: true, multiple: false });
  if (typeof dir !== "string") return;
  await setRoot(dir);
  setSidebar(true);
}

async function saveFile() {
  if (!path && !editing) return;
  if (!path) {
    const p = await save({
      defaultPath: tree.root ?? undefined,
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (!p) return;
    path = p;
  }
  try {
    await invoke("write_file", { path, contents: editor.value });
    saved = editor.value;
    refreshTitle();
    await tree.setActive(path);
  } catch (e) {
    alert(String(e));
  }
}

function toggleEdit() {
  editing = !editing;
  render();
  if (editing) editor.focus();
}

// Fase de captura: os atalhos do app valem mesmo com o cursor dentro do editor.
window.addEventListener(
  "keydown",
  (e) => {
    if (!(isMac ? e.metaKey : e.ctrlKey)) return;
    const key = e.key.toLowerCase();
    const run = (fn: () => unknown) => {
      e.preventDefault();
      e.stopPropagation();
      fn();
    };
    if (key === "o" && e.shiftKey) run(openFolderDialog);
    else if (key === "o") run(openFileDialog);
    else if (key === "s") run(saveFile);
    else if (key === "e") run(toggleEdit);
    else if (key === "b") run(() => setSidebar(!settings.sidebarOpen));
    else if (key === ",") run(() => document.getElementById("open-settings")!.click());
  },
  true,
);

document.getElementById("toggle-sidebar")!.addEventListener("click", () => setSidebar(!settings.sidebarOpen));
document.getElementById("open-folder")!.addEventListener("click", openFolderDialog);
document.getElementById("open-folder-2")!.addEventListener("click", openFolderDialog);

// Links do documento abrem no navegador; links para outro .md abrem no app.
view.addEventListener("click", (e) => {
  const a = (e.target as HTMLElement).closest("a");
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute("href") ?? "";
  if (/^(https?:|mailto:)/i.test(href)) openUrl(href);
  else if (href.startsWith("#")) document.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView();
  else if (path && isMarkdown(href.split("#")[0])) load(`${parentDir(path)}/${decodeURIComponent(href.split("#")[0])}`);
});

getCurrentWebview().onDragDropEvent((event) => {
  if (event.payload.type !== "drop") return;
  const file = event.payload.paths.find(isMarkdown);
  if (file) load(file);
});

getCurrentWindow().onCloseRequested(async (e) => {
  if (!(await confirmDiscard())) e.preventDefault();
});

applyTheme();
setupSettingsDialog();
setSidebar(settings.sidebarOpen);
setRoot(settings.root).then(async () => {
  const p = await invoke<string | null>("initial_file");
  if (p) await load(p);
  else render();
});
