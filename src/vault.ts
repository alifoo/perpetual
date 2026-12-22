import { invoke } from "@tauri-apps/api/core";
import { parse as parseYaml } from "yaml";
import { baseName, extOf, fileName, relTo } from "./kinds";

/** A vault file, with what notes carry: properties, tags and links. */
export type VaultFile = {
  path: string;
  rel: string;
  name: string;
  basename: string;
  ext: string;
  folder: string;
  size: number;
  mtime: number;
  ctime: number;
  content: string | null;
  frontmatter: Record<string, unknown>;
  tags: string[];
  /** Relative paths (rel) of the notes and files this note points to. */
  links: string[];
  rawLinks: string[];
};

type Raw = { path: string; rel: string; size: number; mtime: number; ctime: number; content: string | null };

export const vault = {
  root: null as string | null,
  files: [] as VaultFile[],
  byRel: new Map<string, VaultFile>(),
  byBase: new Map<string, VaultFile[]>(),
  byName: new Map<string, VaultFile[]>(),
};

const listeners = new Set<() => void>();
export const onVaultChange = (fn: () => void) => listeners.add(fn);
const emit = () => {
  for (const fn of listeners) fn();
};

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** Splits the properties block (YAML between ---) from the note body. */
export function splitFrontmatter(text: string): { data: Record<string, unknown>; body: string; raw: string | null } {
  const m = FRONTMATTER.exec(text);
  if (!m) return { data: {}, body: text, raw: null };
  let data: Record<string, unknown> = {};
  try {
    const parsed = parseYaml(m[1] ?? "");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
  } catch {
    // Invalid properties: the note still opens, without them.
  }
  return { data, body: text.slice(m[0].length), raw: m[1] ?? "" };
}

const WIKILINK = /!?\[\[([^\]\n]+?)\]\]/g;
const MDLINK = /!?\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const TAG = /(?:^|[\s(])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;
const CODE = /```[\s\S]*?```|`[^`\n]*`/g;

/** Target of a [[link]]: without the alias (|) and without the heading (#). */
export const linkTarget = (inner: string) => (inner.split("|")[0] ?? "").split("#")[0]?.trim() ?? "";

function readTags(data: Record<string, unknown>, body: string): string[] {
  const out = new Set<string>();
  const fm = data.tags ?? data.tag;
  const list = Array.isArray(fm) ? fm : typeof fm === "string" ? fm.split(/[,\s]+/) : [];
  for (const t of list) if (t) out.add(String(t).replace(/^#/, ""));
  for (const m of body.replace(CODE, "").matchAll(TAG)) if (m[1]) out.add(m[1]);
  return [...out];
}

function readLinks(body: string): string[] {
  const out: string[] = [];
  const text = body.replace(CODE, "");
  for (const m of text.matchAll(WIKILINK)) {
    const t = linkTarget(m[1] ?? "");
    if (t) out.push(t);
  }
  for (const m of text.matchAll(MDLINK)) {
    const href = m[1] ?? "";
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("#")) continue;
    try {
      out.push(decodeURIComponent(href.split("#")[0] ?? ""));
    } catch {
      out.push(href.split("#")[0] ?? "");
    }
  }
  return out;
}

function build(raw: Raw): VaultFile {
  const ext = extOf(raw.rel);
  const folder = raw.rel.includes("/") ? raw.rel.slice(0, raw.rel.lastIndexOf("/")) : "";
  const f: VaultFile = {
    ...raw,
    name: fileName(raw.rel),
    basename: baseName(raw.rel),
    ext,
    folder,
    frontmatter: {},
    tags: [],
    links: [],
    rawLinks: [],
  };
  if (raw.content != null) {
    const { data, body } = splitFrontmatter(raw.content);
    f.frontmatter = data;
    f.tags = readTags(data, body);
    f.rawLinks = readLinks(raw.content);
  }
  return f;
}

function addToIndex(f: VaultFile) {
  vault.byRel.set(f.rel, f);
  for (const [map, key] of [
    [vault.byBase, f.basename.toLowerCase()],
    [vault.byName, f.name.toLowerCase()],
  ] as const) {
    const list = map.get(key) ?? [];
    list.push(f);
    map.set(key, list);
  }
}

/**
 * Finds a link's file: path from the vault root, path
 * relative to the note, or just the name (the one closest to the note when there are several).
 */
export function resolveLink(target: string, fromRel: string | null = null): VaultFile | null {
  if (!target) return null;
  const t = target.replace(/\\/g, "/").replace(/^\.?\//, "");
  const tries = [t, `${t}.md`];
  for (const x of tries) {
    const hit = vault.byRel.get(x);
    if (hit) return hit;
  }
  if (fromRel && t.includes("/")) {
    const dir = fromRel.includes("/") ? fromRel.slice(0, fromRel.lastIndexOf("/")) : "";
    const parts = dir ? dir.split("/") : [];
    for (const p of t.split("/")) {
      if (p === "..") parts.pop();
      else if (p !== ".") parts.push(p);
    }
    const joined = parts.join("/");
    const hit = vault.byRel.get(joined) ?? vault.byRel.get(`${joined}.md`);
    if (hit) return hit;
  }
  const last = t.split("/").pop()?.toLowerCase() ?? "";
  const candidates = vault.byName.get(last) ?? vault.byBase.get(last) ?? [];
  const pool = candidates.filter((c) => c.rel.toLowerCase().endsWith(t.toLowerCase()) || !t.includes("/"));
  if (pool.length <= 1) return pool[0] ?? null;
  // Several with the same name: the one in the note's folder, otherwise the shortest path.
  const dir = fromRel?.includes("/") ? fromRel.slice(0, fromRel.lastIndexOf("/")) : "";
  return pool.find((c) => c.folder === dir) ?? [...pool].sort((a, b) => a.rel.length - b.rel.length)[0] ?? null;
}

function resolveAll() {
  for (const f of vault.files) {
    f.links = [];
    for (const raw of f.rawLinks) {
      const hit = resolveLink(raw, f.rel);
      if (hit && !f.links.includes(hit.rel)) f.links.push(hit.rel);
    }
  }
}

function reindex(files: VaultFile[]) {
  vault.files = files;
  vault.byRel.clear();
  vault.byBase.clear();
  vault.byName.clear();
  for (const f of files) addToIndex(f);
  resolveAll();
}

/** Reads the whole vault again (open folder, return to the app, rename). */
export async function loadVault(root: string | null) {
  vault.root = root;
  if (!root) {
    reindex([]);
    emit();
    return;
  }
  const raw = await invoke<Raw[]>("scan_vault", { root });
  if (vault.root !== root) return;
  reindex(raw.map(build));
  emit();
}

/** Updates a note after saving, without rereading the vault. */
export function updateNote(path: string, content: string) {
  const rel = relTo(vault.root, path);
  if (!rel) return;
  const old = vault.byRel.get(rel);
  const now = Date.now();
  const f = build({
    path,
    rel,
    size: new Blob([content]).size,
    mtime: now,
    ctime: old?.ctime ?? now,
    content: extOf(rel) === "md" ? content : null,
  });
  reindex(old ? vault.files.map((x) => (x.rel === rel ? f : x)) : [...vault.files, f]);
  emit();
}

/** Forgets a file that was removed, without rereading the vault. */
export function dropFile(path: string) {
  const rel = relTo(vault.root, path);
  if (!rel || !vault.byRel.has(rel)) return;
  reindex(vault.files.filter((x) => x.rel !== rel));
  emit();
}

/** Notes that point to this file. */
export const backlinksOf = (rel: string) => vault.files.filter((f) => f.links.includes(rel));
