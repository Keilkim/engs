import { abortable } from './abort';
import { renderScale, isRenderedImage, textFromPdfItems } from './pdfPages.js';

// pdfjs-dist is dynamically imported to avoid bundling it in the main chunk
let pdfjsLib: typeof import('pdfjs-dist') | null = null;

async function loadPdfjs() {
  if (!pdfjsLib) {
    pdfjsLib = await import('pdfjs-dist');
    // Load the worker from the bundled asset instead of a remote CDN so PDF
    // conversion works offline / on networks that block unpkg.
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/build/pdf.worker.min.mjs',
      import.meta.url
    ).toString();
  }
  return pdfjsLib;
}

export interface PdfPages {
  images: string[];   // rendered page JPEG data URLs
  texts: string[];    // the PDF's own text layer per page ('' for scanned pages)
  totalPages: number; // page count of the whole document (may exceed images.length)
}

// Convert PDF pages to high-quality images plus their embedded text.
// `maxPages` caps how many pages are rendered (discovery ingests only an OVERVIEW —
// 1–3 pages — so inline `pages` stays small and interest-matching needs only the top).
// Omitted → render every page. `totalPages` lets callers say when a cap applied.
export async function convertPdfToImages(
  file: File,
  onProgress?: (status: string) => void,
  maxPages?: number,
  signal?: AbortSignal
): Promise<PdfPages> {
  signal?.throwIfAborted();
  const pdfjs = await abortable(loadPdfjs(), signal);
  signal?.throwIfAborted();
  const arrayBuffer = await abortable(file.arrayBuffer(), signal);
  signal?.throwIfAborted();
  const loadingTask = pdfjs.getDocument({ data: arrayBuffer });
  let renderTask;
  let destroying;
  const destroy = () => (destroying ??= loadingTask.destroy());
  const abort = () => {
    renderTask?.cancel();
    void destroy().catch(() => {});
  };
  signal?.addEventListener('abort', abort, { once: true });
  const images: string[] = [];
  const texts: string[] = [];
  let totalPages = 0;

  try {
    const pdf = await abortable(loadingTask.promise, signal);
    totalPages = pdf.numPages;
    const numPages = maxPages ? Math.min(pdf.numPages, maxPages) : pdf.numPages;
    for (let i = 1; i <= numPages; i++) {
      signal?.throwIfAborted();
      onProgress?.(`Converting page ${i}/${numPages}...`);

      const page = await abortable(pdf.getPage(i), signal);
      signal?.throwIfAborted();
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: renderScale(base.width, base.height) });

      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d')!;
      canvas.height = viewport.height;
      canvas.width = viewport.width;

      try {
        renderTask = page.render({ canvas, canvasContext: context, viewport });
        await abortable(renderTask.promise, signal);
        signal?.throwIfAborted();
        const image = canvas.toDataURL('image/jpeg', 0.9);
        // An over-limit canvas serializes to "data:,"; never save a blank page.
        if (!isRenderedImage(image)) throw new Error(`PDF ${i}페이지를 이미지로 바꾸지 못했어요. 페이지가 너무 클 수 있어요.`);
        images.push(image);
        texts.push(await pageText(page, signal));
      } finally {
        renderTask = null;
        page.cleanup();
        canvas.width = 0;
        canvas.height = 0;
      }
    }
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    try {
      await destroy();
    } catch (error) {
      if (!signal?.aborted) throw error;
    }
  }

  return { images, texts, totalPages };
}

// The embedded text layer is extra chat material; a page without one (a scan)
// or a failed read just falls back to OCR text.
async function pageText(page, signal?: AbortSignal): Promise<string> {
  try {
    const content = await abortable(page.getTextContent(), signal);
    return textFromPdfItems(content.items);
  } catch {
    signal?.throwIfAborted();
    return '';
  }
}
