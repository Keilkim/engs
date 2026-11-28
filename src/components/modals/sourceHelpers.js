import { extractTextWithWordPositions, createOcrSession } from '../../services/ai/ocr';
import { captureWebpageScreenshot, uploadThumbnail } from '../../services/source';
import { loadImage, readBlobAsDataURL } from '../../utils/abort';
import { assertOcrRan } from './importRules';

// Build the same learning material for new links and legacy article recovery.
// Prepare everything before writing, so a failed capture/OCR leaves saved data intact.
// The card preview comes back inline (a few KB); a new import uploads it as a
// file (storeThumbnail), and a recovered row gets it moved by the Home backfill.
export async function prepareWebCapture(url, onProgress, signal) {
  signal?.throwIfAborted();
  onProgress?.('웹페이지를 담는 중...');
  const { image } = await captureWebpageScreenshot(url.trim(), signal);
  signal?.throwIfAborted();
  const pages = [image];

  onProgress?.('미리보기를 만드는 중...');
  const thumbnail = await generateThumbnailFromPage(pages[0], signal);
  if (!thumbnail) throw new Error('웹페이지 이미지를 읽지 못했어요. 다시 시도해 주세요.');

  const ocrData = await ocrAllPages(pages, onProgress, signal);
  if (!ocrData.pages.some(page => page.words.length > 0)) {
    throw new Error('웹페이지에서 글자를 인식하지 못했어요. 다시 시도해 주세요.');
  }

  return {
    type: 'screenshot',
    pages: JSON.stringify(pages),
    thumbnail,
    ocr_data: ocrData,
  };
}

// Card previews are small files: 320px wide fills a two-column phone grid at 2x.
export const THUMBNAIL_WIDTH = 320;
const THUMBNAIL_QUALITY = 0.75;

// Crop to 3:4 from the top (the top of a page says the most about it) and scale
// down to THUMBNAIL_WIDTH; a smaller image is never scaled up.
export function drawThumbnail(img) {
  const width = Math.min(THUMBNAIL_WIDTH, img.naturalWidth || img.width);
  const scale = width / (img.naturalWidth || img.width);
  const scaledHeight = Math.round((img.naturalHeight || img.height) * scale);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.max(1, Math.min(scaledHeight, Math.round(width * (4 / 3))));
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, scaledHeight);
  return canvas;
}

function canvasBlob(canvas, type) {
  return new Promise(resolve => {
    try {
      canvas.toBlob(blob => resolve(blob), type, THUMBNAIL_QUALITY);
    } catch {
      resolve(null);
    }
  });
}

// WebP where the browser can encode it; browsers that cannot hand back a PNG
// instead, which is the cue to use JPEG.
export async function encodeThumbnail(canvas) {
  const webp = await canvasBlob(canvas, 'image/webp');
  if (webp?.type === 'image/webp' && webp.size > 0) return webp;
  const jpeg = await canvasBlob(canvas, 'image/jpeg');
  return jpeg?.size > 0 ? jpeg : null;
}

// Resolves null on load/decode failure so callers can proceed without a
// thumbnail instead of hanging forever on an unresolved promise.
export async function makeThumbnailBlob(imageSrc, signal) {
  try {
    const img = await loadImage(imageSrc, signal);
    signal?.throwIfAborted();
    const blob = await encodeThumbnail(drawThumbnail(img));
    signal?.throwIfAborted();
    return blob;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

// Generate a thumbnail (inline data URL) from an image file.
export async function generateImageThumbnail(file, signal) {
  const image = await readBlobAsDataURL(file, signal);
  return generateThumbnailFromPage(image, signal);
}

// Generate a thumbnail (inline data URL) from a page image. Resolves null on failure.
export async function generateThumbnailFromPage(pageImage, signal) {
  const blob = await makeThumbnailBlob(pageImage, signal);
  return blob ? readBlobAsDataURL(blob, signal) : null;
}

function dataUrlToBlob(dataUrl) {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl || '');
  if (!match) return null;
  const bytes = Uint8Array.from(atob(match[2]), char => char.charCodeAt(0));
  return new Blob([bytes], { type: match[1] });
}

/**
 * Turn a prepared preview (inline data URL or Blob) into what the row stores:
 * the uploaded file's public URL, or the small inline image itself when the
 * upload fails, so a flaky connection never fails an import over its preview
 * (the Home backfill moves it to Storage later). `path` is set only for an
 * upload, for the caller to remove if the row is never saved.
 */
export async function storeThumbnail(preview, { signal, sessionScope } = {}) {
  if (!preview) return { thumbnail: null, path: null };
  const blob = typeof preview === 'string' ? dataUrlToBlob(preview) : preview;
  const inline = typeof preview === 'string' ? preview : null;
  if (!blob) return { thumbnail: inline, path: null };
  try {
    const { path, url } = await uploadThumbnail(blob, signal, sessionScope);
    return { thumbnail: url, path };
  } catch (err) {
    signal?.throwIfAborted();
    if (err?.name === 'AbortError') throw err;
    console.warn('[thumbnail] upload failed, keeping it inline:', err);
    return { thumbnail: inline || await readBlobAsDataURL(blob, signal), path: null };
  }
}

// OCR all pages and extract word positions.
// A page whose OCR throws is kept as `failed: true` (not as a silent empty page)
// so the viewer can offer a retry; if every page threw, the import fails.
export async function ocrAllPages(pages, onProgress, signal) {
  signal?.throwIfAborted();
  const ocrData = { pages: [] };
  const session = createOcrSession(signal);

  try {
    for (let i = 0; i < pages.length; i++) {
      signal?.throwIfAborted();
      onProgress?.(`글자 읽는 중 ${i + 1}/${pages.length}...`);

      try {
        const result = await extractTextWithWordPositions(pages[i], session, signal);
        signal?.throwIfAborted();
        ocrData.pages.push({
          pageIndex: i,
          words: (result?.words || []).map(w => ({
            text: w.text,
            bbox: {
              x: w.bbox.x,
              y: w.bbox.y,
              width: w.bbox.width,
              height: w.bbox.height,
            },
          })),
        });
      } catch (err) {
        signal?.throwIfAborted();
        console.warn(`[OCR] page ${i + 1} failed:`, err);
        ocrData.pages.push({ pageIndex: i, words: [], failed: true });
      }
    }

    return assertOcrRan(ocrData);
  } finally {
    await session.terminate();
  }
}
