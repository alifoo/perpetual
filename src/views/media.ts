import { convertFileSrc } from "@tauri-apps/api/core";
import type { Kind } from "../kinds";

/** Imagem, áudio e vídeo pelo protocolo de arquivos do Tauri. */
export function renderMedia(container: HTMLElement, path: string, kind: Kind) {
  const wrap = document.createElement("div");
  wrap.className = `media-view media-${kind}`;
  const src = convertFileSrc(path);
  if (kind === "image") {
    const img = document.createElement("img");
    img.src = src;
    img.alt = "";
    wrap.append(img);
  } else {
    const el = document.createElement(kind === "audio" ? "audio" : "video");
    el.controls = true;
    el.src = src;
    wrap.append(el);
  }
  container.append(wrap);
}
