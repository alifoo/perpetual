import { invoke } from "@tauri-apps/api/core";

type Entry = { name: string; path: string; is_dir: boolean };

export const MD_EXT = ["md", "markdown", "mdown", "txt"];
export const isMarkdown = (p: string) => MD_EXT.includes(p.split(".").pop()?.toLowerCase() ?? "");

const CHEVRON = '<svg viewBox="0 0 24 24" class="chev"><path d="M9 6l6 6-6 6" /></svg>';

export function createTree(nav: HTMLElement, onOpen: (path: string) => void) {
  const expanded = new Set<string>();
  let root: string | null = null;
  let active: string | null = null;

  async function renderDir(dir: string, depth: number): Promise<HTMLElement[]> {
    let entries: Entry[];
    try {
      entries = await invoke<Entry[]>("list_dir", { path: dir });
    } catch {
      return [];
    }
    const rows: HTMLElement[] = [];
    for (const e of entries) {
      const row = document.createElement("button");
      row.className = "node";
      row.style.paddingLeft = `${10 + depth * 14}px`;
      row.dataset.path = e.path;
      row.title = e.name;
      if (e.is_dir) {
        const open = expanded.has(e.path);
        row.classList.add("dir");
        row.classList.toggle("open", open);
        row.innerHTML = `${CHEVRON}<span></span>`;
        row.onclick = () => {
          if (expanded.has(e.path)) expanded.delete(e.path);
          else expanded.add(e.path);
          refresh();
        };
        rows.push(row);
        if (open) rows.push(...(await renderDir(e.path, depth + 1)));
      } else {
        row.innerHTML = `<i class="pad"></i><span></span>`;
        if (isMarkdown(e.path)) row.onclick = () => onOpen(e.path);
        else row.disabled = true;
        row.classList.toggle("active", e.path === active);
        rows.push(row);
      }
      row.querySelector("span")!.textContent = e.name;
    }
    return rows;
  }

  async function refresh() {
    if (!root) {
      nav.replaceChildren();
      return;
    }
    const scroll = nav.scrollTop;
    nav.replaceChildren(...(await renderDir(root, 0)));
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
    /** Marca o arquivo aberto e abre as pastas até ele. */
    setActive(path: string | null) {
      active = path;
      if (root && path?.startsWith(root)) {
        const parts = path.slice(root.length).split(/[\\/]/).filter(Boolean);
        let dir = root;
        for (const part of parts.slice(0, -1)) {
          dir = `${dir}${dir.endsWith("/") || dir.endsWith("\\") ? "" : sep(root)}${part}`;
          expanded.add(dir);
        }
      }
      return refresh();
    },
    refresh,
  };
}

const sep = (p: string) => (p.includes("\\") && !p.includes("/") ? "\\" : "/");
