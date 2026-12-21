/**
 * Keeps links pointing at a file after it is renamed or its folder is, as Obsidian does: every
 * [[wikilink]] and [text](path) that led to a moved file is rewritten to its new place, keeping
 * the heading (#), the alias (|) and the embed mark (!). A link keeps its form: a bare name stays
 * a bare name, a path stays a path, a relative path stays relative.
 */

/** Old vault path (rel) to new vault path, for every file that moved. */
export type Moves = Map<string, string>;

/** Finds which vault file a link target leads to, from the note that holds it (before the move). */
export type Resolver = (target: string, fromRel: string) => string | null;

const CODE = /```[\s\S]*?```|`[^`\n]*`/g;
const WIKILINK = /(!?)\[\[([^\]\n]+?)\]\]/g;
const MDLINK = /(!?\[[^\]\n]*\]\()([^)\s]+)((?:\s+"[^"]*")?\))/g;

const dirOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const lastPart = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const dropMd = (p: string) => p.replace(/\.md$/i, "");

/** The path from one folder to a file, with ../ where needed. */
function relativePath(fromDir: string, toRel: string): string {
  const from = fromDir ? fromDir.split("/") : [];
  const to = toRel.split("/");
  let i = 0;
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
  return [...from.slice(i).map(() => ".."), ...to.slice(i)].join("/");
}

function newWikiTarget(oldTarget: string, newRel: string): string {
  const keepsExt = /\.[a-z0-9]+$/i.test(lastPart(oldTarget));
  const shown = keepsExt ? newRel : dropMd(newRel);
  return oldTarget.includes("/") ? shown : lastPart(shown);
}

function newHref(oldPath: string, fromRel: string, oldRel: string, newRel: string): string {
  const fromRoot = oldPath.replace(/^\.?\//, "") === oldRel || dropMd(oldPath.replace(/^\.?\//, "")) === dropMd(oldRel);
  const keepsExt = /\.[a-z0-9]+$/i.test(lastPart(oldPath));
  let p = fromRoot ? newRel : relativePath(dirOf(fromRel), newRel);
  if (!keepsExt) p = dropMd(p);
  return p
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Rewrites one piece of text outside code: wikilinks and markdown links to moved files. */
function rewritePlain(text: string, fromRel: string, moves: Moves, resolve: Resolver): string {
  let out = text.replace(WIKILINK, (all, bang: string, inner: string) => {
    const [targetPart = "", ...aliasParts] = inner.split("|");
    const hashAt = targetPart.indexOf("#");
    const target = (hashAt < 0 ? targetPart : targetPart.slice(0, hashAt)).trim();
    const heading = hashAt < 0 ? "" : targetPart.slice(hashAt);
    if (!target) return all;
    const hit = resolve(target, fromRel);
    const to = hit ? moves.get(hit) : undefined;
    if (!hit || !to) return all;
    const alias = aliasParts.length ? `|${aliasParts.join("|")}` : "";
    return `${bang}[[${newWikiTarget(target, to)}${heading}${alias}]]`;
  });
  out = out.replace(MDLINK, (all, head: string, href: string, tail: string) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("#")) return all;
    const hashAt = href.indexOf("#");
    const path = decode(hashAt < 0 ? href : href.slice(0, hashAt));
    const anchor = hashAt < 0 ? "" : href.slice(hashAt);
    const hit = resolve(path, fromRel);
    const to = hit ? moves.get(hit) : undefined;
    if (!hit || !to) return all;
    // A relative path is counted from where the note will be, since it may move with a folder.
    return `${head}${newHref(path, moves.get(fromRel) ?? fromRel, hit, to)}${anchor}${tail}`;
  });
  return out;
}

/** The note's text with its links to moved files rewritten; the same text when none changed. */
export function rewriteLinks(text: string, fromRel: string, moves: Moves, resolve: Resolver): string {
  let out = "";
  let last = 0;
  for (const m of text.matchAll(CODE)) {
    const at = m.index ?? 0;
    out += rewritePlain(text.slice(last, at), fromRel, moves, resolve) + m[0];
    last = at + m[0].length;
  }
  return out + rewritePlain(text.slice(last), fromRel, moves, resolve);
}

/** Every file that moves when `fromRel` (a file or a folder) becomes `toRel`. */
export function movesFor(allRels: string[], fromRel: string, toRel: string): Moves {
  const moves: Moves = new Map();
  for (const rel of allRels) {
    if (rel === fromRel) moves.set(rel, toRel);
    else if (rel.startsWith(`${fromRel}/`)) moves.set(rel, toRel + rel.slice(fromRel.length));
  }
  return moves;
}
