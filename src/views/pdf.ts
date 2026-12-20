import { convertFileSrc } from "@tauri-apps/api/core";
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * PDF pelo pdf.js (o WebView do Linux não mostra PDF sozinho). Cada página só é
 * desenhada quando chega perto da tela, então arquivos longos abrem rápido.
 */
export async function renderPdf(container: HTMLElement, path: string, signal: AbortSignal) {
  const wrap = document.createElement("div");
  wrap.className = "pdf-view";
  container.append(wrap);
  let doc: pdfjs.PDFDocumentProxy;
  try {
    const data = await fetch(convertFileSrc(path), { signal }).then((r) => r.arrayBuffer());
    const task = pdfjs.getDocument({ data });
    signal.addEventListener("abort", () => void task.destroy());
    doc = await task.promise;
  } catch (e) {
    if (!signal.aborted) wrap.textContent = `Não consegui abrir o PDF: ${String(e)}`;
    return;
  }
  const width = Math.min(container.clientWidth - 48, 900);
  const dpr = window.devicePixelRatio || 1;
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const page = entry.target as HTMLElement;
        observer.unobserve(page);
        void drawPage(page, Number(page.dataset.page));
      }
    },
    { root: container.closest(".view-content"), rootMargin: "600px 0px" },
  );
  signal.addEventListener("abort", () => observer.disconnect());

  async function drawPage(el: HTMLElement, n: number) {
    const page = await doc.getPage(n);
    if (signal.aborted) return;
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: (width / base.width) * dpr });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    canvas.style.width = `${width}px`;
    await page.render({ canvas, viewport }).promise;
    if (!signal.aborted) el.replaceChildren(canvas);
  }

  const first = await doc.getPage(1);
  const ratio = first.getViewport({ scale: 1 }).height / first.getViewport({ scale: 1 }).width;
  for (let n = 1; n <= doc.numPages; n++) {
    const page = document.createElement("div");
    page.className = "pdf-page";
    page.dataset.page = String(n);
    page.style.width = `${width}px`;
    page.style.height = `${width * ratio}px`;
    wrap.append(page);
    observer.observe(page);
  }
}
