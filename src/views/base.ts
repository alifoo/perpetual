import { convertFileSrc } from "@tauri-apps/api/core";
import { parse as parseYaml } from "yaml";
import { kindOf, relTo } from "../kinds";
import { resolveLink, vault, type VaultFile } from "../vault";
import { compareValues, type Ctx, display, evalFilter, FileRef, LinkRef, makeCtx, propValue } from "./baseExpr";

type View = {
  type?: string;
  name?: string;
  limit?: number;
  filters?: unknown;
  order?: string[];
  sort?: { property: string; direction?: string }[];
  groupBy?: { property: string; direction?: string };
  image?: string;
};
type BaseDoc = {
  filters?: unknown;
  formulas?: Record<string, string>;
  properties?: Record<string, { displayName?: string }>;
  views?: View[];
};

const LABEL: Record<string, string> = {
  "file.name": "Nome do arquivo",
  "file.basename": "Nome",
  "file.path": "Caminho",
  "file.folder": "Pasta",
  "file.ext": "Extensão",
  "file.size": "Tamanho",
  "file.ctime": "Criado",
  "file.mtime": "Modificado",
  "file.tags": "Tags",
  "file.links": "Links",
};

/** A visão escolhida de cada base, enquanto o app está aberto. */
const chosenView = new Map<string, number>();

export function renderBase(container: HTMLElement, text: string, path: string, open: (path: string, newTab: boolean) => void) {
  let doc: BaseDoc;
  try {
    doc = (parseYaml(text || "{}") as BaseDoc) ?? {};
  } catch (e) {
    container.innerHTML = `<div class="view-error">Esta base não é um YAML válido: ${String(e)}<br>⌘E abre o texto para corrigir.</div>`;
    return;
  }
  if (!vault.root) {
    container.innerHTML = '<div class="view-error">Abra a pasta do cofre para a base ter notas para listar.</div>';
    return;
  }
  const views: View[] = doc.views?.length ? doc.views : [{ type: "table", name: "Tabela" }];
  const self = vault.byRel.get(relTo(vault.root, path) ?? "") ?? null;
  const formulas = doc.formulas ?? {};
  const errors = new Set<string>();
  let current = Math.min(chosenView.get(path) ?? 0, views.length - 1);

  const wrap = document.createElement("div");
  wrap.className = "bases-view";
  container.append(wrap);

  const label = (key: string) =>
    doc.properties?.[key]?.displayName ?? LABEL[key] ?? key.replace(/^(note|formula)\./, "");

  function rows(view: View): { file: VaultFile; ctx: Ctx }[] {
    const out: { file: VaultFile; ctx: Ctx }[] = [];
    for (const file of vault.files) {
      const ctx = makeCtx(file, self, formulas);
      try {
        if (evalFilter(doc.filters, ctx) && evalFilter(view.filters, ctx)) out.push({ file, ctx });
      } catch (e) {
        errors.add(`Filtro: ${(e as Error).message}`);
      }
    }
    const sorts = view.sort?.length ? view.sort : [{ property: "file.name", direction: "ASC" }];
    out.sort((a, b) => {
      for (const s of sorts) {
        const c = compareValues(safe(s.property, a.ctx), safe(s.property, b.ctx));
        if (c) return s.direction?.toUpperCase() === "DESC" ? -c : c;
      }
      return 0;
    });
    return view.limit ? out.slice(0, view.limit) : out;
  }

  function safe(key: string, ctx: Ctx): unknown {
    try {
      return propValue(key, ctx);
    } catch (e) {
      errors.add(`${key}: ${(e as Error).message}`);
      return null;
    }
  }

  function cell(v: unknown): Node {
    if (v instanceof FileRef || v instanceof LinkRef) {
      const file = v instanceof FileRef ? v.f : v.file;
      const a = document.createElement("a");
      a.className = file ? "internal-link" : "internal-link is-unresolved";
      a.href = "#";
      a.textContent = display(v);
      a.onclick = (e) => {
        e.preventDefault();
        if (file) open(file.path, e.metaKey || e.ctrlKey);
      };
      return a;
    }
    if (typeof v === "boolean") {
      const c = document.createElement("input");
      c.type = "checkbox";
      c.checked = v;
      c.disabled = true;
      return c;
    }
    if (Array.isArray(v)) {
      const span = document.createElement("span");
      span.className = "pills";
      for (const x of v) {
        const p = document.createElement("span");
        p.className = "pill";
        p.append(cell(x));
        span.append(p);
      }
      return span;
    }
    if (typeof v === "string" && /^\[\[.+\]\]$/.test(v)) {
      const target = v.slice(2, -2).split("|")[0] ?? "";
      const f = resolveLink(target);
      return cell(new LinkRef(target, f, v.slice(2, -2).split("|")[1]));
    }
    return document.createTextNode(display(v));
  }

  function nameCell(file: VaultFile, key: string, ctx: Ctx): Node {
    // A coluna do nome abre o arquivo, como no Obsidian.
    if (key === "file.name" || key === "file.basename") return cell(new LinkRef(file.rel, file, file.ext === "md" ? file.basename : file.name));
    return cell(safe(key, ctx));
  }

  function groups(view: View, list: { file: VaultFile; ctx: Ctx }[]) {
    if (!view.groupBy?.property) return [{ key: null as string | null, items: list }];
    const map = new Map<string, { file: VaultFile; ctx: Ctx }[]>();
    const raw = new Map<string, unknown>();
    for (const r of list) {
      const v = safe(view.groupBy.property, r.ctx);
      const k = display(v);
      raw.set(k, v);
      map.set(k, [...(map.get(k) ?? []), r]);
    }
    const keys = [...map.keys()].sort((a, b) => compareValues(raw.get(a), raw.get(b)));
    if (view.groupBy.direction?.toUpperCase() === "DESC") keys.reverse();
    return keys.map((k) => ({ key: k, items: map.get(k) ?? [] }));
  }

  function table(list: { file: VaultFile; ctx: Ctx }[], cols: string[]): HTMLElement {
    const t = document.createElement("table");
    t.className = "bases-table";
    const head = t.createTHead().insertRow();
    for (const c of cols) {
      const th = document.createElement("th");
      th.textContent = label(c);
      head.append(th);
    }
    const body = t.createTBody();
    for (const r of list) {
      const tr = body.insertRow();
      for (const c of cols) tr.insertCell().append(nameCell(r.file, c, r.ctx));
    }
    return t;
  }

  function cards(view: View, list: { file: VaultFile; ctx: Ctx }[], cols: string[]): HTMLElement {
    const grid = document.createElement("div");
    grid.className = "bases-cards";
    for (const r of list) {
      const card = document.createElement("div");
      card.className = "bases-card";
      const imgVal = view.image ? safe(view.image, r.ctx) : null;
      const imgFile = imgVal instanceof LinkRef ? imgVal.file : typeof imgVal === "string" ? resolveLink(imgVal.replace(/^\[\[|\]\]$/g, ""), r.file.rel) : null;
      if (imgFile && kindOf(imgFile.path) === "image") {
        const img = document.createElement("img");
        img.src = convertFileSrc(imgFile.path);
        card.append(img);
      } else if (typeof imgVal === "string" && /^https?:/.test(imgVal)) {
        const img = document.createElement("img");
        img.src = imgVal;
        card.append(img);
      }
      const title = document.createElement("div");
      title.className = "bases-card-title";
      title.append(cell(new LinkRef(r.file.rel, r.file)));
      card.append(title);
      for (const c of cols.filter((c) => c !== "file.name" && c !== "file.basename")) {
        const row = document.createElement("div");
        row.className = "bases-card-prop";
        const k = document.createElement("span");
        k.className = "bases-card-key";
        k.textContent = label(c);
        const v = document.createElement("span");
        v.append(cell(safe(c, r.ctx)));
        row.append(k, v);
        card.append(row);
      }
      grid.append(card);
    }
    return grid;
  }

  function listView(list: { file: VaultFile; ctx: Ctx }[], cols: string[]): HTMLElement {
    const ul = document.createElement("ul");
    ul.className = "bases-list";
    for (const r of list) {
      const li = document.createElement("li");
      li.append(cell(new LinkRef(r.file.rel, r.file)));
      for (const c of cols.filter((c) => c !== "file.name" && c !== "file.basename")) {
        const v = safe(c, r.ctx);
        if (v == null || v === "") continue;
        const s = document.createElement("span");
        s.className = "bases-list-prop";
        s.append(cell(v));
        li.append(s);
      }
      ul.append(li);
    }
    return ul;
  }

  function draw() {
    errors.clear();
    const view = views[current] ?? views[0] ?? {};
    const list = rows(view);
    const cols = view.order?.length ? view.order : ["file.name"];

    const bar = document.createElement("div");
    bar.className = "bases-toolbar";
    const tabs = document.createElement("div");
    tabs.className = "bases-views";
    views.forEach((v, i) => {
      const b = document.createElement("button");
      b.className = i === current ? "is-active" : "";
      b.textContent = v.name ?? `Visão ${i + 1}`;
      b.onclick = () => {
        current = i;
        chosenView.set(path, i);
        draw();
      };
      tabs.append(b);
    });
    const count = document.createElement("span");
    count.className = "bases-count";
    count.textContent = `${list.length} ${list.length === 1 ? "resultado" : "resultados"}`;
    bar.append(tabs, count);

    const body = document.createElement("div");
    body.className = "bases-body";
    const type = view.type ?? "table";
    for (const g of groups(view, list)) {
      if (g.key !== null) {
        const h = document.createElement("div");
        h.className = "bases-group";
        h.innerHTML = `<span></span><span class="bases-count"></span>`;
        (h.firstElementChild as HTMLElement).textContent = g.key || "(vazio)";
        (h.lastElementChild as HTMLElement).textContent = String(g.items.length);
        body.append(h);
      }
      body.append(type === "cards" ? cards(view, g.items, cols) : type === "list" ? listView(g.items, cols) : table(g.items, cols));
    }
    if (!["table", "cards", "list"].includes(type)) errors.add(`A visão "${type}" ainda não existe aqui; mostrei como tabela.`);

    const notice = document.createElement("div");
    if (errors.size) {
      notice.className = "bases-errors";
      notice.textContent = [...errors].slice(0, 4).join("\n");
    }
    wrap.replaceChildren(bar, ...(errors.size ? [notice] : []), body);
  }

  draw();
}
