// Pure helpers for PDF ingest (kept apart from pdfUtils.ts so node tests can run them).

// Pixel budget per rendered page. Mobile Safari blanks canvases above ~16.7M px,
// so a huge media box is rendered below the default 2x instead of failing.
export const MAX_PAGE_PIXELS = 10_000_000;
const MAX_SCALE = 2;

/** Render scale for a page whose size at scale 1 is width x height (PDF points). */
export function renderScale(width, height) {
  const area = width * height;
  if (!(area > 0)) return MAX_SCALE;
  return Math.min(MAX_SCALE, Math.sqrt(MAX_PAGE_PIXELS / area));
}

/** A canvas that failed to render serializes to an empty data URL ("data:,"). */
export function isRenderedImage(dataUrl) {
  return typeof dataUrl === 'string' && /^data:image\/[\w.+-]+;base64,./.test(dataUrl);
}

/**
 * Page text from pdf.js getTextContent() items, keeping the PDF's own line
 * breaks (hasEOL). Marked-content markers carry no `str` and are skipped.
 */
export function textFromPdfItems(items) {
  let text = '';
  for (const item of items || []) {
    if (typeof item?.str !== 'string') continue;
    text += item.str;
    if (item.hasEOL) text += '\n';
  }
  return text
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
