/* pdf.js, loaded only when a voucher is opened. The "legacy" build also runs on older phones. */
import { getDocument, PDFWorker, TextLayer } from "pdfjs-dist/legacy/build/pdf.min.mjs";
import Worker from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker";

let worker = null;

/** data: ArrayBuffer (it is handed over to the worker) */
export function load(data) {
  worker ??= new PDFWorker({ port: new Worker() });
  const files = new URL(__PDFJS_FILES__, document.baseURI).href;          // fonts and decoders, see pdfFiles() in vite.config.js
  return getDocument({ data, worker, standardFontDataUrl: `${files}standard_fonts/`, wasmUrl: `${files}wasm/`, iccUrl: `${files}iccs/` }).promise;
}

export function textLayer(page, container) {
  return new TextLayer({ textContentSource: page.streamTextContent(), container, viewport: page.getViewport({ scale: 1 }) }).render();
}
