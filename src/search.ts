import { vault } from "./vault";

/** Painel de busca: procura o texto em todas as notas e mostra as linhas onde aparece. */
export function createSearch(pane: HTMLElement, open: (path: string, newTab: boolean) => void) {
  pane.innerHTML = `<div class="search-input-container"><input type="search" placeholder="Buscar..." spellcheck="false"></div><div class="search-result-info"></div><div class="search-results"></div>`;
  const input = pane.querySelector("input") as HTMLInputElement;
  const info = pane.querySelector(".search-result-info") as HTMLElement;
  const list = pane.querySelector(".search-results") as HTMLElement;
  let timer = 0;

  const mark = (line: string, q: string) => {
    const frag = document.createDocumentFragment();
    const lower = line.toLowerCase();
    let i = 0;
    for (;;) {
      const at = lower.indexOf(q, i);
      if (at < 0) break;
      frag.append(line.slice(i, at));
      const m = document.createElement("mark");
      m.textContent = line.slice(at, at + q.length);
      frag.append(m);
      i = at + q.length;
    }
    frag.append(line.slice(i));
    return frag;
  };

  function run() {
    const q = input.value.trim().toLowerCase();
    list.replaceChildren();
    info.textContent = "";
    if (!q) return;
    let total = 0;
    for (const f of vault.files) {
      const inName = f.basename.toLowerCase().includes(q);
      const lines = (f.content ?? "").split("\n").filter((l) => l.toLowerCase().includes(q));
      if (!inName && !lines.length) continue;
      total++;
      const group = document.createElement("div");
      group.className = "search-result";
      const title = document.createElement("div");
      title.className = "search-result-file-title";
      title.innerHTML = '<span class="tree-item-inner"></span><span class="search-result-count"></span>';
      (title.firstElementChild as HTMLElement).append(mark(f.ext === "md" ? f.basename : f.name, q));
      (title.lastElementChild as HTMLElement).textContent = lines.length ? String(lines.length) : "";
      title.onclick = (e) => open(f.path, e.metaKey || e.ctrlKey);
      group.append(title);
      for (const line of lines.slice(0, 4)) {
        const m = document.createElement("div");
        m.className = "search-result-file-match";
        const at = line.toLowerCase().indexOf(q);
        const start = Math.max(0, at - 40);
        m.append(mark((start ? "…" : "") + line.slice(start, start + 160).trim(), q));
        m.onclick = (e) => open(f.path, e.metaKey || e.ctrlKey);
        group.append(m);
      }
      list.append(group);
      if (total >= 200) break;
    }
    info.textContent = total ? `${total} ${total === 1 ? "arquivo" : "arquivos"}` : "Nada encontrado.";
  }

  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = window.setTimeout(run, 150);
  });
  input.addEventListener("keydown", (e) => e.stopPropagation());

  return {
    focus() {
      input.focus();
      input.select();
    },
    refresh: run,
  };
}
