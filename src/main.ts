import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, open, save } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import DOMPurify from "dompurify";
import { marked } from "marked";

const empty = document.getElementById("empty") as HTMLParagraphElement;
const view = document.getElementById("view") as HTMLElement;
const editor = document.getElementById("editor") as HTMLTextAreaElement;

const isMac = navigator.userAgent.includes("Mac");
const MD_EXT = ["md", "markdown", "mdown", "txt"];

let path: string | null = null;
let saved = "";
let editing = false;

empty.textContent = `${isMac ? "⌘" : "Ctrl+"}O para abrir um arquivo, ou arraste um .md para cá`;

const isDirty = () => editor.value !== saved;
const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;

function refreshTitle() {
  const name = path ? fileName(path) : editor.value ? "sem título" : "folha";
  getCurrentWindow().setTitle(isDirty() ? `${name} •` : name);
}

function render() {
  const hasDoc = path !== null || editor.value !== "" || editing;
  empty.hidden = hasDoc;
  view.hidden = !hasDoc || editing;
  editor.hidden = !hasDoc || !editing;
  if (hasDoc && !editing) {
    view.innerHTML = DOMPurify.sanitize(marked.parse(editor.value, { async: false }));
  }
  refreshTitle();
}

async function confirmDiscard(): Promise<boolean> {
  if (!isDirty()) return true;
  return ask("Há alterações não salvas. Descartar?", { title: "folha", kind: "warning" });
}

async function load(p: string) {
  if (!(await confirmDiscard())) return;
  try {
    const text = await invoke<string>("read_file", { path: p });
    path = p;
    saved = text;
    editor.value = text;
    editing = false;
    render();
    window.scrollTo(0, 0);
  } catch (e) {
    alert(String(e));
  }
}

async function openDialog() {
  const p = await open({ multiple: false, filters: [{ name: "Markdown", extensions: MD_EXT }] });
  if (typeof p === "string") await load(p);
}

async function saveFile() {
  if (!path) {
    const p = await save({ filters: [{ name: "Markdown", extensions: ["md"] }] });
    if (!p) return;
    path = p;
  }
  try {
    await invoke("write_file", { path, contents: editor.value });
    saved = editor.value;
    refreshTitle();
  } catch (e) {
    alert(String(e));
  }
}

function toggleEdit() {
  editing = !editing;
  render();
  if (editing) editor.focus();
}

window.addEventListener("keydown", (e) => {
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (!mod) return;
  const key = e.key.toLowerCase();
  if (key === "o") { e.preventDefault(); openDialog(); }
  else if (key === "s") { e.preventDefault(); saveFile(); }
  else if (key === "e") { e.preventDefault(); toggleEdit(); }
});

editor.addEventListener("input", refreshTitle);

// Tab insere dois espaços em vez de sair do campo.
editor.addEventListener("keydown", (e) => {
  if (e.key !== "Tab") return;
  e.preventDefault();
  editor.setRangeText("  ", editor.selectionStart, editor.selectionEnd, "end");
  refreshTitle();
});

// Links do documento abrem no navegador, não dentro do app.
view.addEventListener("click", (e) => {
  const a = (e.target as HTMLElement).closest("a");
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute("href") ?? "";
  if (/^(https?:|mailto:)/i.test(href)) openUrl(href);
  else if (href.startsWith("#")) document.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView();
});

getCurrentWebview().onDragDropEvent((event) => {
  if (event.payload.type !== "drop") return;
  const file = event.payload.paths.find((p) => MD_EXT.includes(p.split(".").pop()?.toLowerCase() ?? ""));
  if (file) load(file);
});

getCurrentWindow().onCloseRequested(async (e) => {
  if (!(await confirmDiscard())) e.preventDefault();
});

invoke<string | null>("initial_file").then((p) => {
  if (p) load(p);
  else render();
});
