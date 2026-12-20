/** Os formatos que o Obsidian abre, e como o app mostra cada um. */
export type Kind = "markdown" | "canvas" | "base" | "image" | "audio" | "video" | "pdf";

const EXT: Record<string, Kind> = {
  md: "markdown",
  markdown: "markdown",
  txt: "markdown",
  canvas: "canvas",
  base: "base",
  avif: "image",
  bmp: "image",
  gif: "image",
  jpeg: "image",
  jpg: "image",
  png: "image",
  svg: "image",
  webp: "image",
  flac: "audio",
  m4a: "audio",
  mp3: "audio",
  ogg: "audio",
  wav: "audio",
  "3gp": "audio",
  // .webm pode ser áudio ou vídeo; o player de vídeo toca os dois.
  webm: "video",
  mkv: "video",
  mov: "video",
  mp4: "video",
  ogv: "video",
  pdf: "pdf",
};

export const ALL_EXT = Object.keys(EXT);

export const extOf = (p: string) => {
  const name = p.split(/[\\/]/).pop() ?? p;
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
};

export const kindOf = (p: string): Kind | null => EXT[extOf(p)] ?? null;

/** Formatos guardados como texto, que podem ser editados. */
export const isText = (k: Kind | null) => k === "markdown" || k === "canvas" || k === "base";

export const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;
export const baseName = (p: string) => fileName(p).replace(/\.[^.]+$/, "");
export const parentDir = (p: string) => p.replace(/[\\/][^\\/]*$/, "") || p;

const sepOf = (p: string) => (p.includes("\\") && !p.includes("/") ? "\\" : "/");

/** Junta um caminho relativo (com ./ e ../) a uma pasta. */
export function joinPath(dir: string, rel: string): string {
  const sep = sepOf(dir);
  const parts = dir.split(/[\\/]/);
  for (const part of rel.split(/[\\/]/)) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join(sep);
}

/** Caminho relativo ao cofre, sempre com "/", ou null se o arquivo está fora. */
export function relTo(root: string | null, path: string): string | null {
  if (!root) return null;
  const norm = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "");
  const r = norm(root);
  const p = norm(path);
  return p.startsWith(`${r}/`) ? p.slice(r.length + 1) : null;
}
