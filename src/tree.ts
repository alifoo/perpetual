import { invoke } from "@tauri-apps/api/core";
import { icon } from "./icons";
import { extOf, kindOf, relTo } from "./kinds";
import { vault } from "./vault";

type Entry = { name: string; path: string; is_dir: boolean };

export type TreeHandlers = {
  open: (path: string, newTab: boolean) => void;
  context: (e: MouseEvent, path: string, isDir: boolean) => void;
  /** The learning state of a note (writing, mastered...), drawn as a dot at the end of its row. */
  state?: (path: string) => string | undefined;
};

/** File explorer: folders load on demand, notes without ".md", filter by name. */
export function createTree(nav: HTMLElement, h: TreeHandlers) {
  const expanded = new Set<string>();
  let root: string | null = null;
  let active: string | null = null;
  let desc = false;
  let filter = "";

  const sorted = (list: Entry[]) => (desc ? [...list].reverse().sort((a, b) => Number(b.is_dir) - Number(a.is_dir)) : list);

  function row(e: { name: string; path: string; is_dir: boolean }, depth: number): HTMLElement {
    const el = document.createElement("div");
    el.className = e.is_dir ? "tree-item nav-folder-title" : "tree-item nav-file-title";
    el.style.setProperty("--depth", String(depth));
    el.dataset.path = e.path;
    const ext = extOf(e.name);
    const supported = !e.is_dir && kindOf(e.path) !== null;
    // As in Obsidian: the name without extension; files that are not notes show it in a tag.
    const label = e.is_dir || !ext ? e.name : e.name.slice(0, -(ext.length + 1));
    el.innerHTML = `${e.is_dir ? icon("chevronRight", "collapse-icon") : ""}<span class="tree-item-inner"></span>${
      !e.is_dir && ext && ext !== "md" ? `<span class="nav-file-tag">${ext}</span>` : ""
    }`;
    (el.querySelector(".tree-item-inner") as HTMLElement).textContent = label;
    const state = e.is_dir ? undefined : h.state?.(e.path);
    if (state) {
      const dot = document.createElement("span");
      dot.className = `state-dot is-${state}`;
      el.append(dot);
    }
    if (e.is_dir) {
      el.classList.toggle("is-collapsed", !expanded.has(e.path));
      el.onclick = () => {
        if (expanded.has(e.path)) expanded.delete(e.path);
        else expanded.add(e.path);
        void refresh();
      };
    } else {
      el.classList.toggle("is-active", e.path === active);
      if (supported) el.onclick = (ev) => h.open(e.path, ev.metaKey || ev.ctrlKey);
      else el.classList.add("is-unsupported");
    }
    el.oncontextmenu = (ev) => {
      ev.preventDefault();
      h.context(ev, e.path, e.is_dir);
    };
    return el;
  }

  async function renderDir(dir: string, depth: number): Promise<HTMLElement[]> {
    let entries: Entry[];
    try {
      entries = sorted(await invoke<Entry[]>("list_dir", { path: dir }));
    } catch {
      return [];
    }
    const out: HTMLElement[] = [];
    for (const e of entries) {
      out.push(row(e, depth));
      if (e.is_dir && expanded.has(e.path)) {
        const children = document.createElement("div");
        children.className = "tree-item-children";
        children.style.setProperty("--depth", String(depth));
        children.append(...(await renderDir(e.path, depth + 1)));
        out.push(children);
      }
    }
    return out;
  }

  /** With a filter the list is flat: vault files whose path has the text. */
  function renderFiltered(): HTMLElement[] {
    const q = filter.toLowerCase();
    return vault.files
      .filter((f) => f.rel.toLowerCase().includes(q))
      .slice(0, 300)
      .map((f) => {
        const el = row({ name: f.name, path: f.path, is_dir: false }, 0);
        if (f.folder) {
          const folder = document.createElement("span");
          folder.className = "tree-item-folder";
          folder.textContent = f.folder;
          el.querySelector(".tree-item-inner")?.after(folder);
        }
        return el;
      });
  }

  async function refresh() {
    if (!root) {
      nav.replaceChildren();
      return;
    }
    const scroll = nav.scrollTop;
    nav.replaceChildren(...(filter ? renderFiltered() : await renderDir(root, 0)));
    nav.scrollTop = scroll;
  }

  return {
    get root() {
      return root;
    },
    setRoot(dir: string | null) {
      root = dir;
      expanded.clear();
      return refresh();
    },
    setActive(path: string | null) {
      active = path;
      const rel = path ? relTo(root, path) : null;
      if (root && rel) {
        let dir = root.replace(/[\\/]+$/, "");
        const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
        for (const part of rel.split("/").slice(0, -1)) {
          dir = `${dir}${sep}${part}`;
          expanded.add(dir);
        }
      }
      return refresh();
    },
    setFilter(q: string) {
      filter = q.trim();
      return refresh();
    },
    toggleSort() {
      desc = !desc;
      return refresh();
    },
    collapseAll() {
      expanded.clear();
      return refresh();
    },
    refresh,
  };
}
