import { invoke } from "@tauri-apps/api/core";
import { AiOffError, aiEnabled, askJson } from "./ai";
import { settings } from "./settings";
import { splitFrontmatter, vault, type VaultFile } from "./vault";

/**
 * What the app knows about the person's learning, per vault:
 * - per note: its ecosystem (the field it belongs to), the concepts it covers and links worth adding;
 * - per ecosystem: a map of the field (concepts and what each requires), built by the model;
 * - per note: the last review, when the person asked for one.
 * Stored as JSON in the app's data folder, never inside the vault.
 */

export type Depth = "explained" | "mentioned";
export type NoteConcept = { name: string; depth: Depth };
export type LinkSuggestion = { phrase: string; target: string; reason: string };
export type NoteKnowledge = {
  hash: string;
  readAt: number;
  ecosystem: string | null;
  /** The language the note is written in, in English ("Portuguese"); the map uses the same. */
  language?: string;
  concepts: NoteConcept[];
  links: LinkSuggestion[];
};
export type MapConcept = { name: string; requires: string[]; aliases: string[] };
export type EcosystemMap = { name: string; concepts: MapConcept[]; mappedAt: number; knownAtMapping: number };
export type ReviewItem = { kind: "correction" | "question"; phrase: string; replacement: string; text: string };
export type Review = { hash: string; at: number; items: ReviewItem[] };

type Store = {
  version: 1;
  notes: Record<string, NoteKnowledge>;
  ecosystems: Record<string, EcosystemMap>;
  reviews: Record<string, Review>;
  /** Suggestions the person waved away ("Later", "Ignore"), by key. */
  dismissed: string[];
};

const empty = (): Store => ({ version: 1, notes: {}, ecosystems: {}, reviews: {}, dismissed: [] });
let store: Store = empty();
let storeRoot: string | null = null;

export const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

export function hashText(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

// ---------- Events ----------

const listeners = new Set<() => void>();
export const onKnowledgeChange = (fn: () => void) => listeners.add(fn);
let emitTimer = 0;
function emit() {
  clearTimeout(emitTimer);
  emitTimer = window.setTimeout(() => {
    for (const fn of listeners) fn();
  }, 30);
}

// ---------- Persistence ----------

export async function loadKnowledge(root: string | null) {
  storeRoot = root;
  store = empty();
  queue.length = 0;
  if (root) {
    try {
      const raw = await invoke<string | null>("knowledge_load", { root });
      if (raw) store = { ...empty(), ...(JSON.parse(raw) as Partial<Store>) };
    } catch {
      // A broken index starts over: it is rebuilt from the notes.
    }
  }
  emit();
}

let saveTimer = 0;
function persist() {
  clearTimeout(saveTimer);
  const root = storeRoot;
  if (!root) return;
  saveTimer = window.setTimeout(() => void invoke("knowledge_save", { root, data: JSON.stringify(store) }).catch(() => {}), 800);
}

/** Keeps what was learned about notes that were renamed or moved with their folder. */
export function moveKnowledge(moves: Map<string, string>) {
  let changed = false;
  for (const table of [store.notes, store.reviews] as Record<string, unknown>[]) {
    for (const [from, to] of moves) {
      if (!(from in table)) continue;
      table[to] = table[from];
      delete table[from];
      changed = true;
    }
  }
  if (changed) {
    persist();
    emit();
  }
}

export const noteKnowledge = (rel: string): NoteKnowledge | undefined => store.notes[rel];
export const reviewOf = (rel: string): Review | undefined => store.reviews[rel];
export const isDismissed = (key: string) => store.dismissed.includes(key);
export function dismiss(key: string) {
  if (!store.dismissed.includes(key)) store.dismissed.push(key);
  persist();
  emit();
}
export function dropReviewItem(rel: string, item: ReviewItem) {
  const r = store.reviews[rel];
  if (!r) return;
  r.items = r.items.filter((i) => i !== item);
  persist();
  emit();
}
export function dropLink(rel: string, link: LinkSuggestion) {
  const k = store.notes[rel];
  if (!k) return;
  k.links = k.links.filter((l) => l !== link);
  persist();
  emit();
}

// ---------- Learning queue ----------

type Job = { kind: "note"; rel: string } | { kind: "map"; eco: string } | { kind: "review"; rel: string; text: string };
const queue: Job[] = [];
let running: Job | null = null;

export type LearnStatus = { busy: string | null; error: string | null };
export const learnStatus: LearnStatus = { busy: null, error: null };

const sameJob = (a: Job, b: Job) =>
  a.kind === b.kind && (a.kind === "map" ? a.eco === (b as { eco: string }).eco : a.rel === (b as { rel: string }).rel);

function enqueue(job: Job, front = false) {
  if (running && sameJob(running, job) && job.kind !== "review") return;
  const at = queue.findIndex((j) => sameJob(j, job));
  if (at >= 0) queue.splice(at, 1);
  if (front) queue.unshift(job);
  else queue.push(job);
  void pump();
}

const MIN_NOTE_CHARS = 80;

/** Queues a note when its text changed since it was last read. */
export function learnNote(file: VaultFile, front = false): boolean {
  if (!aiEnabled() || file.ext !== "md" || !file.content) return false;
  const body = splitFrontmatter(file.content).body;
  if (body.trim().length < MIN_NOTE_CHARS) return false;
  if (store.notes[file.rel]?.hash === hashText(body)) return false;
  enqueue({ kind: "note", rel: file.rel }, front);
  return true;
}

/** What the AI did with a note, for the status bar. */
/** The language the AI found a note written in ("Portuguese", "English"). */
export const noteLanguage = (rel: string) => store.notes[rel]?.language;

export function aiNoteState(file: VaultFile | undefined): { text: string; title: string } | null {
  if (!file || file.ext !== "md" || !aiEnabled()) return null;
  const body = splitFrontmatter(file.content ?? "").body;
  if (body.trim().length < MIN_NOTE_CHARS) return { text: "AI: too short", title: `The AI reads notes with at least ${MIN_NOTE_CHARS} characters.` };
  const known = store.notes[file.rel];
  if (!known || known.hash !== hashText(body)) {
    const queued = queue.some((j) => j.kind === "note" && j.rel === file.rel) || (running?.kind === "note" && running.rel === file.rel);
    return { text: queued ? "AI: reading soon" : "AI: not read", title: "The AI reads a note when you open or change it." };
  }
  const n = known.links.length;
  return {
    text: n ? `AI: ${n} link ${n === 1 ? "idea" : "ideas"}` : "AI: read",
    title: n ? "See the Link windows beside the note." : "Read. It found no other note this one talks about without linking to it.",
  };
}

export function learnVault(): number {
  let n = 0;
  for (const f of [...vault.files].sort((a, b) => b.mtime - a.mtime)) if (learnNote(f)) n++;
  return n;
}

export function requestReview(rel: string, text: string) {
  enqueue({ kind: "review", rel, text }, true);
}

export const reviewing = (rel: string) =>
  (running?.kind === "review" && running.rel === rel) || queue.some((j) => j.kind === "review" && j.rel === rel);

async function pump() {
  if (running || !queue.length) return;
  const job = queue.shift() as Job;
  running = job;
  learnStatus.busy =
    job.kind === "note" ? `Reading ${vault.byRel.get(job.rel)?.basename ?? job.rel}` : job.kind === "map" ? `Mapping ${job.eco}` : "Reviewing the note";
  emit();
  try {
    if (job.kind === "note") await readNote(job.rel);
    else if (job.kind === "map") await mapEcosystem(job.eco);
    else await review(job.rel, job.text);
    learnStatus.error = null;
  } catch (e) {
    learnStatus.error = e instanceof AiOffError ? null : e instanceof Error ? e.message : String(e);
  } finally {
    running = null;
    learnStatus.busy = null;
    persist();
    emit();
    void pump();
  }
}

// ---------- Prompts ----------

const MAX_NOTE_CHARS = 9000;

/** Models, small local ones above all, sometimes drop a field: read arrays defensively. */
const list = <T>(x: T[] | undefined | null): T[] => (Array.isArray(x) ? x : []);

const NOTE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["ecosystem", "language", "concepts", "links"],
  properties: {
    language: { type: "string" },
    ecosystem: { type: "string", description: "Broad field of knowledge, or empty when the note is not about learning anything." },
    concepts: {
      type: "array",
      maxItems: 8,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "depth"],
        properties: { name: { type: "string" }, depth: { type: "string", enum: ["explained", "mentioned"] } },
      },
    },
    links: {
      type: "array",
      maxItems: 3,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["phrase", "target", "reason"],
        properties: { phrase: { type: "string" }, target: { type: "string" }, reason: { type: "string" } },
      },
    },
  },
};

const NOTE_SYSTEM = `You map what a person is learning, one note at a time.
Given one note, answer:
- ecosystem: the broad field of knowledge the note builds (for example "Distributed systems", "Music theory", "Tax law"). Reuse one of the existing ecosystem names when it fits. Use an empty string when the note does not teach anything: diaries, task lists, meeting logistics, plans, drafts of messages.
- language: the language the note is written in, as an English name ("English", "Portuguese").
- concepts: up to 8 concepts of that field the note covers, at the level of a textbook section that someone would study on its own ("Leader election", "Quorum"), never details of one concept ("vote request term check") and never the field itself. "explained" when the note explains it in the person's own words; "mentioned" when it only names it. Short names, in the language of the note. Reuse the existing concept names when they mean the same thing.
- links: up to 3 places where the note talks about another note of the vault without linking to it. "phrase" must be copied exactly from the note (a few words), "target" must be one of the given note titles, "reason" is one short sentence in English. Skip targets the note already links to. Return no links when none is clearly useful.`;

function existingVocabulary(): string {
  const ecos = Object.values(store.ecosystems).map((e) => `${e.name}: ${e.concepts.slice(0, 40).map((c) => c.name).join(", ")}`);
  const fromNotes = new Map<string, Set<string>>();
  for (const k of Object.values(store.notes)) {
    if (!k.ecosystem) continue;
    const set = fromNotes.get(k.ecosystem) ?? new Set<string>();
    for (const c of k.concepts) set.add(c.name);
    fromNotes.set(k.ecosystem, set);
  }
  for (const [eco, set] of fromNotes) if (!store.ecosystems[norm(eco)]) ecos.push(`${eco}: ${[...set].slice(0, 40).join(", ")}`);
  return ecos.length ? ecos.join("\n") : "(none yet)";
}

async function readNote(rel: string) {
  const file = vault.byRel.get(rel);
  if (!file?.content) return;
  const body = splitFrontmatter(file.content).body;
  const hash = hashText(body);
  const titles = vault.files
    .filter((f) => f.ext === "md" && f.rel !== rel)
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, 250)
    .map((f) => f.basename);
  const answer = await askJson<{ ecosystem: string; language: string; concepts: NoteConcept[]; links: LinkSuggestion[] }>({
    tier: "fast",
    system: NOTE_SYSTEM,
    schema: NOTE_SCHEMA,
    prompt: `Existing ecosystems and their concepts:\n${existingVocabulary()}\n\nOther notes in the vault:\n${titles.join("\n")}\n\nThe note "${file.basename}":\n"""\n${body.slice(0, MAX_NOTE_CHARS)}\n"""`,
  });
  const ecosystem = String(answer.ecosystem ?? "").trim() || null;
  const titleSet = new Set(titles.map(norm));
  store.notes[rel] = {
    hash,
    readAt: Date.now(),
    ecosystem: ecosystem ? canonicalEcosystem(ecosystem) : null,
    language: String(answer.language ?? "").trim() || undefined,
    concepts: list(answer.concepts).filter((c) => typeof c?.name === "string" && c.name.trim()).slice(0, 8),
    links: list(answer.links).filter((l) => titleSet.has(norm(l.target)) && body.includes(l.phrase) && !file.links.some((x) => norm(x.replace(/\.md$/i, "").split("/").pop() ?? "") === norm(l.target))),
  };
  if (ecosystem) maybeMap(canonicalEcosystem(ecosystem));
}

/** The existing spelling of an ecosystem name, so "distributed systems" and "Distributed Systems" stay one. */
function canonicalEcosystem(name: string): string {
  const key = norm(name);
  const mapped = store.ecosystems[key];
  if (mapped) return mapped.name;
  for (const k of Object.values(store.notes)) if (k.ecosystem && norm(k.ecosystem) === key) return k.ecosystem;
  return name.trim();
}

/** The language most notes of the ecosystem are written in. */
function ecosystemLanguage(eco: string): string {
  const tally = new Map<string, number>();
  for (const k of Object.values(store.notes)) {
    if (k.ecosystem && norm(k.ecosystem) === norm(eco) && k.language) tally.set(k.language, (tally.get(k.language) ?? 0) + 1);
  }
  return [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "English";
}

const REMAP_AFTER_NEW = 3;

function maybeMap(eco: string) {
  const map = store.ecosystems[norm(eco)];
  const known = coveredConcepts(eco);
  if (known.size < 2) return;
  const unmapped = [...known.keys()].filter((k) => !map || !findInMap(map, k)).length;
  if (!map || unmapped >= REMAP_AFTER_NEW) enqueue({ kind: "map", eco });
}

const MAP_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["concepts"],
  properties: {
    concepts: {
      type: "array",
      minItems: 8,
      maxItems: 40,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "requires", "aliases"],
        properties: {
          name: { type: "string" },
          requires: { type: "array", items: { type: "string" } },
          aliases: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
};

const MAP_SYSTEM = `You draw the skill tree of a field of knowledge, like the skill tree of a role-playing game.
Return 20 to 40 concepts of the field, from foundations to advanced topics, at the level of a textbook section. Never include the field itself. For each one:
- name: short, written in the language given below;
- requires: the names (from your own list) of the concepts one should understand first; empty for foundations;
- aliases: other names people use for it, including English and translated names.
Every concept the person already covered must be in the list with the same name. Keep the tree honest to how the field is really learned.`;

async function mapEcosystem(eco: string) {
  const known = coveredConcepts(eco);
  const covered = [...known.values()].map((c) => `${c.name} (${c.explained ? "explained" : "mentioned"})`);
  const answer = await askJson<{ concepts: MapConcept[] }>({
    tier: "strong",
    system: MAP_SYSTEM,
    schema: MAP_SCHEMA,
    prompt: `Field: ${eco}\nLanguage for the names: ${ecosystemLanguage(eco)}\nConcepts the person already covered in their notes:\n${covered.join("\n")}`,
  });
  const concepts = list(answer.concepts).filter((c) => typeof c?.name === "string" && c.name.trim());
  const names = new Set(concepts.map((c) => norm(c.name)));
  store.ecosystems[norm(eco)] = {
    name: eco,
    mappedAt: Date.now(),
    knownAtMapping: known.size,
    concepts: concepts.map((c) => ({
      name: c.name.trim(),
      aliases: list(c.aliases).filter((x) => typeof x === "string"),
      requires: list(c.requires).filter((r) => typeof r === "string" && names.has(norm(r)) && norm(r) !== norm(c.name)),
    })),
  };
}

const REVIEW_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["items"],
  properties: {
    items: {
      type: "array",
      maxItems: 5,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "phrase", "replacement", "text"],
        properties: {
          kind: { type: "string", enum: ["correction", "question"] },
          phrase: { type: "string" },
          replacement: { type: "string" },
          text: { type: "string" },
        },
      },
    },
  },
};

const REVIEW_SYSTEM = `You review a study note the way a patient expert would.
Return up to 4 corrections and at most 1 question.
- correction: only for what is factually wrong or misleading. "phrase" is the wrong part, copied exactly from the note (a few words up to one sentence). "replacement" is the corrected text, in the language and voice of the note, ready to replace the phrase. "text" says why in one short sentence, in English.
- question: one question that checks whether the person really understood the hardest idea of the note. "phrase" is copied exactly from the note, where the question applies; "replacement" is empty; "text" is the question, in the language of the note.
Never correct style, typos or wording. Return no corrections when the note is right.`;

async function review(rel: string, text: string) {
  const file = vault.byRel.get(rel);
  const body = splitFrontmatter(text).body;
  const answer = await askJson<{ items: ReviewItem[] }>({
    tier: "strong",
    system: REVIEW_SYSTEM,
    schema: REVIEW_SCHEMA,
    prompt: `The note "${file?.basename ?? rel}":\n"""\n${body.slice(0, MAX_NOTE_CHARS)}\n"""`,
  });
  store.reviews[rel] = {
    hash: hashText(body),
    at: Date.now(),
    items: list(answer.items).filter((i) => (i?.kind === "correction" || i?.kind === "question") && typeof i.phrase === "string" && i.phrase && body.includes(i.phrase)),
  };
}

// ---------- The model of what the person knows ----------

export type ConceptState = "mastered" | "forgetting" | "writing" | "approaching" | "fog";

export type ConceptView = {
  name: string;
  key: string;
  aliases: string[];
  requires: string[];
  state: ConceptState;
  /** 0..1, how close the person is to it (approaching only). */
  closeness: number;
  reason: string;
  /** The note about this concept, when there is one. */
  note: VaultFile | null;
  explainedIn: number;
  mentionedIn: number;
};

export type EcosystemView = {
  name: string;
  key: string;
  concepts: ConceptView[];
  mastered: number;
  total: number;
  level: number;
  mapped: boolean;
};

type Covered = { name: string; explained: boolean; notes: Set<string>; explainedNotes: Set<string>; lastSeen: number };

function coveredConcepts(eco: string): Map<string, Covered> {
  const out = new Map<string, Covered>();
  const ecoKey = norm(eco);
  for (const [rel, k] of Object.entries(store.notes)) {
    if (!k.ecosystem || norm(k.ecosystem) !== ecoKey) continue;
    const mtime = vault.byRel.get(rel)?.mtime ?? k.readAt;
    for (const c of k.concepts) {
      const key = norm(c.name);
      const cur = out.get(key) ?? { name: c.name, explained: false, notes: new Set<string>(), explainedNotes: new Set<string>(), lastSeen: 0 };
      cur.notes.add(rel);
      if (c.depth === "explained") {
        cur.explained = true;
        cur.explainedNotes.add(rel);
      }
      cur.lastSeen = Math.max(cur.lastSeen, mtime);
      out.set(key, cur);
    }
  }
  return out;
}

function findInMap(map: EcosystemMap, key: string): MapConcept | undefined {
  return map.concepts.find((c) => norm(c.name) === key || c.aliases.some((a) => norm(a) === key));
}

const FORGET_AFTER_MS = 21 * 24 * 3600 * 1000;
const APPROACH_AT = 0.4;
const CONCEPTS_PER_LEVEL = 4;

export function ecosystemNames(): string[] {
  const count = new Map<string, { name: string; n: number }>();
  for (const k of Object.values(store.notes)) {
    if (!k.ecosystem) continue;
    const key = norm(k.ecosystem);
    const cur = count.get(key) ?? { name: k.ecosystem, n: 0 };
    cur.n++;
    count.set(key, cur);
  }
  return [...count.values()].sort((a, b) => b.n - a.n).map((x) => x.name);
}

/** The ecosystem of a note, or else the one most of the recent notes belong to. */
export function currentEcosystem(rel: string | null): string | null {
  if (rel) {
    const own = store.notes[rel]?.ecosystem;
    if (own) return own;
  }
  const recent = Object.entries(store.notes)
    .filter(([, k]) => k.ecosystem)
    .sort(([a], [b]) => (vault.byRel.get(b)?.mtime ?? 0) - (vault.byRel.get(a)?.mtime ?? 0))
    .slice(0, 10);
  const tally = new Map<string, number>();
  for (const [, k] of recent) tally.set(k.ecosystem as string, (tally.get(k.ecosystem as string) ?? 0) + 1);
  return [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

const noteByName = () => {
  const m = new Map<string, VaultFile>();
  for (const f of vault.files) if (f.ext === "md") m.set(norm(f.basename), f);
  return m;
};

export function ecosystemView(eco: string, currentRel: string | null): EcosystemView {
  const key = norm(eco);
  const map = store.ecosystems[key];
  const covered = coveredConcepts(eco);
  const notes = noteByName();
  // "Writing now" is what the open note explains; what it only names keeps its own state.
  const writing = new Set((currentRel ? store.notes[currentRel]?.concepts : [])?.filter((c) => c.depth === "explained").map((c) => norm(c.name)) ?? []);
  const now = Date.now();

  const defs: MapConcept[] = map ? [...map.concepts] : [];
  for (const [k, c] of covered) if (!map || !findInMap(map, k)) defs.push({ name: c.name, requires: [], aliases: [] });

  const coveredOf = (d: MapConcept) => {
    for (const n of [d.name, ...d.aliases]) {
      const c = covered.get(norm(n));
      if (c) return c;
    }
    return undefined;
  };
  const noteOf = (d: MapConcept) => {
    for (const n of [d.name, ...d.aliases]) {
      const f = notes.get(norm(n));
      if (f) return f;
    }
    return null;
  };

  const base = defs.map((d) => {
    const c = coveredOf(d);
    const note = noteOf(d);
    const mastered = !!c?.explained || (!!note && (note.content?.length ?? 0) > 300);
    const lastSeen = Math.max(c?.lastSeen ?? 0, note?.mtime ?? 0);
    return { d, c, note, mastered, lastSeen };
  });
  const masteredKeys = new Set(base.filter((b) => b.mastered).map((b) => norm(b.d.name)));

  const concepts: ConceptView[] = base.map(({ d, c, note, mastered, lastSeen }) => {
    const k = norm(d.name);
    const isWriting = writing.has(k) || d.aliases.some((a) => writing.has(norm(a)));
    const mentions = c?.notes.size ?? 0;
    const knownReqs = d.requires.filter((r) => masteredKeys.has(norm(r)));
    const reqShare = d.requires.length ? knownReqs.length / d.requires.length : 0;
    const closeness = mastered ? 1 : Math.min(1, 0.55 * reqShare + 0.15 * Math.min(mentions, 3));
    let state: ConceptState = "fog";
    if (isWriting) state = "writing";
    else if (mastered) state = now - lastSeen > FORGET_AFTER_MS ? "forgetting" : "mastered";
    else if (closeness >= APPROACH_AT) state = "approaching";
    const reasons: string[] = [];
    if (mentions) reasons.push(`you mentioned it in ${mentions} ${mentions === 1 ? "note" : "notes"}`);
    if (knownReqs.length) reasons.push(`you already know ${knownReqs.slice(0, 2).join(" and ")}`);
    const reason = state === "forgetting" ? `Last seen ${Math.round((now - lastSeen) / 86_400_000)} days ago.` : reasons.length ? `${capitalize(reasons.join(", and "))}.` : "";
    return {
      name: d.name,
      key: k,
      aliases: d.aliases,
      requires: d.requires,
      state,
      closeness,
      reason,
      note,
      explainedIn: c?.explainedNotes.size ?? 0,
      mentionedIn: mentions,
    };
  });
  const masteredCount = concepts.filter((c) => c.state === "mastered" || c.state === "forgetting" || (c.state === "writing" && masteredKeys.has(c.key))).length;
  return {
    name: map?.name ?? eco,
    key,
    concepts,
    mastered: masteredCount,
    total: concepts.length,
    level: 1 + Math.floor(masteredCount / CONCEPTS_PER_LEVEL),
    mapped: !!map,
  };
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The state of the concept a note is about (for the dots in the file tree). */
export function noteStates(currentRel: string | null): Map<string, ConceptState> {
  const out = new Map<string, ConceptState>();
  for (const eco of ecosystemNames()) {
    for (const c of ecosystemView(eco, currentRel).concepts) if (c.note && c.state !== "fog") out.set(c.note.rel, c.state);
  }
  for (const [rel, k] of Object.entries(store.notes)) if (!out.has(rel) && k.ecosystem && k.concepts.some((c) => c.depth === "explained")) out.set(rel, "mastered");
  if (currentRel && store.notes[currentRel]?.ecosystem) out.set(currentRel, "writing");
  return out;
}

export const learningOn = () => aiEnabled() && settings.ai.auto;
