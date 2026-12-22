import { invoke } from "@tauri-apps/api/core";
import { onVaultChange, vault, type VaultFile } from "./vault";

/** Text that is not writing: code, addresses, the targets of links. */
const NOT_WORDS = /```[\s\S]*?```|`[^`\n]*`|https?:\/\/\S+|\]\([^)\n]*\)/g;
const WORD = /\p{L}+(?:['-]\p{L}+)*/gu;
const MOST = 20_000;
const EVERY_MS = 10_000;

/** What comes right before the first word of a sentence, a line or something in bold. */
const OPENING = /[\n.!?:"“(>*#\]-]\s*$/;

type Seen = { n: number; forms: Map<string, number> };
const counted = new Map<string, { mtime: number; words: Map<string, Seen> }>();

function count(words: Map<string, Seen>, word: string, n: number, forms: Iterable<[string, number]>) {
  const seen = words.get(word) ?? { n: 0, forms: new Map() };
  seen.n += n;
  for (const [form, times] of forms) seen.forms.set(form, (seen.forms.get(form) ?? 0) + times);
  words.set(word, seen);
}

function wordsOf(f: VaultFile): Map<string, Seen> {
  const known = counted.get(f.path);
  if (known?.mtime === f.mtime) return known.words;
  const words = new Map<string, Seen>();
  const text = (f.content ?? "").replace(NOT_WORDS, " ");
  for (const m of text.matchAll(WORD)) {
    const form = m[0];
    const w = form.toLowerCase();
    if (w.length < 2 || w.length >= 30) continue;
    // Any word starts a sentence with a capital, so there it says nothing about how it is written.
    const first = m.index === 0 || OPENING.test(text.slice(Math.max(0, m.index - 4), m.index));
    const plain = first && form.slice(1) === w.slice(1);
    count(words, w, 1, plain ? [] : [[form, 1]]);
  }
  counted.set(f.path, { mtime: f.mtime, words });
  return words;
}

/** The words the notes use twice or more, as they are mostly written: once can be a slip, or a
 *  word the reader got wrong. */
export function repeatedWords(files: VaultFile[]): string[] {
  const all = new Map<string, Seen>();
  for (const f of files) for (const [w, seen] of wordsOf(f)) count(all, w, seen.n, seen.forms);
  return [...all]
    .filter(([, seen]) => seen.n > 1)
    .sort((a, b) => b[1].n - a[1].n)
    .slice(0, MOST)
    .map(([w, seen]) => {
      const [form, times] = [...seen.forms].reduce((a, b) => (b[1] > a[1] ? b : a), [w, 0]);
      return times > (seen.forms.get(w) ?? 0) ? form : w;
    });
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
