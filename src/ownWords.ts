import { invoke } from "@tauri-apps/api/core";
import { onVaultChange, vault, type VaultFile } from "./vault";

/** Text that is not writing: code, addresses, the targets of links. */
const NOT_WORDS = /```[\s\S]*?```|`[^`\n]*`|https?:\/\/\S+|\]\([^)\n]*\)/g;
const WORD = /\p{L}+(?:['-]\p{L}+)*/gu;
const MOST = 20_000;
const EVERY_MS = 10_000;

const counted = new Map<string, { mtime: number; words: Map<string, number> }>();

function wordsOf(f: VaultFile): Map<string, number> {
  const known = counted.get(f.path);
  if (known?.mtime === f.mtime) return known.words;
  const words = new Map<string, number>();
  for (const m of (f.content ?? "").replace(NOT_WORDS, " ").matchAll(WORD)) {
    const w = m[0].toLowerCase();
    if (w.length > 1 && w.length < 30) words.set(w, (words.get(w) ?? 0) + 1);
  }
  counted.set(f.path, { mtime: f.mtime, words });
  return words;
}

/** The words the notes use twice or more: once can be a slip, or a word the reader got wrong. */
export function repeatedWords(files: VaultFile[]): string[] {
  const all = new Map<string, number>();
  for (const f of files) for (const [w, n] of wordsOf(f)) all.set(w, (all.get(w) ?? 0) + n);
  return [...all]
    .filter(([, n]) => n > 1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MOST)
    .map(([w]) => w);
}

/** The names of the notes, the latest first. */
export const noteNames = (): string[] =>
  vault.files
    .filter((f) => f.ext === "md")
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, 300)
    .map((f) => f.basename);

let stale = true;
let sentAt = 0;
let sending: Promise<unknown> = Promise.resolve();
onVaultChange(() => {
  stale = true;
});

/** Tells the reader the person's words, when the notes changed since the last time. */
export function teachWords(): Promise<unknown> {
  if (stale && Date.now() - sentAt > EVERY_MS) {
    stale = false;
    sentAt = Date.now();
    const notes = vault.files.filter((f) => f.content != null);
    sending = invoke("ink_words", { names: noteNames(), words: repeatedWords(notes) }).catch(() => {
      stale = true;
    });
  }
  return sending;
}
