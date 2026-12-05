import { BOOKMARK_VIEW_OFFSET } from '../../../utils/readingBookmark.js';

// A swipe marks its exact touch. The header and keyboard mark the usual reading
// line, a fifth of the way through the visible part of this page.
export function documentBookmarkPosition({ page, pages, image, viewport, clientY }) {
  if (!(image?.height > 0)) return null;
  let line = clientY;
  if (!Number.isFinite(line)) {
    if (!viewport) return null;
    const top = Math.max(image.top, viewport.top);
    const bottom = Math.min(image.bottom, viewport.bottom);
    if (bottom <= top) return null;
    line = top + (bottom - top) * BOOKMARK_VIEW_OFFSET;
  }
  const y = Math.max(0, Math.min(100, (line - image.top) / image.height * 100));
  return { kind: 'document', page, y, pages };
}
