import { kindOf } from "./kinds";
import { keys } from "./keys";
import { resizableDialog } from "./resize";
import { vault, type VaultFile } from "./vault";

/** Scores a file for quick search: name before path, letters in order. */
function score(f: VaultFile, q: string): number {
  if (!q) return 1;
  const name = f.basename.toLowerCase();
  const path = f.rel.toLowerCase();
  if (name === q) return 1000;
  if (name.startsWith(q)) return 800 - name.length;
  if (name.includes(q)) return 600 - name.indexOf(q);
  if (path.includes(q)) return 400 - path.indexOf(q);
  let i = 0;
  let gaps = 0;
  for (const c of path) {
    if (c === q[i]) i++;
    else if (i > 0) gaps++;
    if (i === q.length) return 200 - gaps;
  }
  return -1;
}

export type SwitcherHandlers = {
  open: (path: string, newTab: boolean) => void;
  create: (name: string) => void;
};

/** Quick switcher (⌘O): type, arrows, Enter opens, ⌘Enter opens in a new tab. */
export function openSwitcher(h: SwitcherHandlers) {
  const bg = document.createElement("div");
  bg.className = "modal-container";
  bg.innerHTML = `<div class="modal-bg"></div>
    <div class="prompt">
      <div class="prompt-input-container"><input class="prompt-input" placeholder="Type a file name..." spellcheck="false"></div>
      <div class="prompt-results"></div>
      <div class="prompt-instructions">
        <span><kbd>↑↓</kbd> navigate</span><span><kbd>↵</kbd> open</span><span><kbd>${keys("⌘↵")}</kbd> new tab</span><span><kbd>${keys("⇧↵")}</kbd> create</span><span><kbd>esc</kbd> close</span>
      </div>
    </div>`;
  const input = bg.querySelector("input") as HTMLInputElement;
  const results = bg.querySelector(".prompt-results") as HTMLElement;
  let items: ({ file: VaultFile } | { create: string })[] = [];
  let sel = 0;

  resizableDialog(bg.querySelector(".prompt") as HTMLElement, "switcher", { w: 380, h: 160 });
  const close = () => bg.remove();

  function draw() {
    const q = input.value.trim().toLowerCase();
    const recent = [...vault.files].sort((a, b) => b.mtime - a.mtime);
    const found = (q ? vault.files : recent)
      .filter((f) => kindOf(f.path))
      .map((f) => ({ f, s: score(f, q) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 50)
      .map((x) => ({ file: x.f }));
    items = q && !found.some((x) => x.file.basename.toLowerCase() === q) ? [...found, { create: input.value.trim() }] : found;
    sel = Math.min(sel, Math.max(0, items.length - 1));
    results.replaceChildren(
      ...items.map((it, i) => {
        const el = document.createElement("div");
        el.className = `suggestion-item${i === sel ? " is-selected" : ""}`;
        if ("create" in it) {
          el.innerHTML = `<span class="suggestion-content">Create note: <b></b></span><span class="suggestion-hint">${keys("⇧↵")}</span>`;
          (el.querySelector("b") as HTMLElement).textContent = it.create;
        } else {
          el.innerHTML = '<div class="suggestion-content"><div class="suggestion-title"></div><div class="suggestion-note"></div></div>';
          const title = el.querySelector(".suggestion-title") as HTMLElement;
          title.textContent = it.file.ext === "md" ? it.file.basename : it.file.name;
          (el.querySelector(".suggestion-note") as HTMLElement).textContent = it.file.folder;
        }
        el.onmousemove = () => {
          if (sel !== i) {
            sel = i;
            draw();
          }
        };
        el.onclick = (e) => choose(it, e.metaKey || e.ctrlKey);
        return el;
      }),
    );
    if (!items.length) results.innerHTML = '<div class="suggestion-empty">Nothing found.</div>';
    results.querySelector(".is-selected")?.scrollIntoView({ block: "nearest" });
  }

  function choose(it: (typeof items)[number] | undefined, newTab: boolean) {
    if (!it) return;
    close();
    if ("create" in it) h.create(it.create);
    else h.open(it.file.path, newTab);
  }

  input.addEventListener("input", () => {
    sel = 0;
    draw();
  });
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      sel = Math.min(sel + 1, items.length - 1);
      draw();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      sel = Math.max(sel - 1, 0);
      draw();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey && input.value.trim()) choose({ create: input.value.trim() }, false);
      else choose(items[sel], e.metaKey || e.ctrlKey);
    } else if (e.key === "Escape") close();
  });
  (bg.querySelector(".modal-bg") as HTMLElement).onclick = close;
  document.body.append(bg);
  draw();
  input.focus();
}
