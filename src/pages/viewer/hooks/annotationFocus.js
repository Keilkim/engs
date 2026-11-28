// Bringing a saved word or expression into view on its page, shared by the viewer's
// saved-words list and arrivals from review ('원문에서 다시 살펴보기').
import { bookmarkScrollDelta } from '../../../utils/readingBookmark.js';

// How long the word glows after arriving at it.
export const FOCUS_HIGHLIGHT_MS = 5000;

function parseObject(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string' || !value) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Where an annotation sits in a document: { page, y } with y the middle of its box
 * (0-100 down the page), or y null when it has no box. Null for a row that carries no
 * document geometry (a video scene, a chat word, a manual entry).
 */
export function annotationSpot(annotation) {
  const rect = parseObject(annotation?.selection_rect);
  if (!rect) return null;
  const bounds = parseObject(rect.bounds) || rect;
  const hasPage = Number.isInteger(rect.page) && rect.page >= 0;
  const hasBox = Number.isFinite(bounds.y);
  if (!hasPage && !hasBox) return null;
  const middle = hasBox ? bounds.y + (Number.isFinite(bounds.height) ? bounds.height / 2 : 0) : null;
  return { page: hasPage ? rect.page : 0, y: middle === null ? null : Math.max(0, Math.min(100, middle)) };
}

/** Scroll so the spot `y` (0-100 down `image`) sits near the top of `scroller`. */
export function scrollToSpot({ scroller, image, y, behavior = 'auto' }) {
  if (!scroller || !image || !Number.isFinite(y)) return;
  const rect = image.getBoundingClientRect();
  const box = scroller.getBoundingClientRect();
  if (!rect.height) return;
  const delta = bookmarkScrollDelta({ imageTop: rect.top, imageHeight: rect.height,
    scrollerTop: box.top, scrollerHeight: scroller.clientHeight || box.height, y });
  scroller.scrollTo({ top: Math.max(0, scroller.scrollTop + delta), behavior });
}

const smoothUnlessReduced = () => (typeof window !== 'undefined'
  && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

/**
 * Open the annotation's page, glow it and scroll it into view. A page change first
 * lets the new page lay out (two frames) so the scroll measures the right image.
 */
export function goToAnnotation(annotation, { currentPage, setCurrentPage, highlight, scrollContainerRef, zoomWrapperRef }) {
  const spot = annotationSpot(annotation) || { page: currentPage, y: null };
  const changingPage = spot.page !== currentPage;
  if (changingPage) setCurrentPage(spot.page);
  highlight(annotation.id, FOCUS_HIGHLIGHT_MS);
  const scroll = () => scrollToSpot({ scroller: scrollContainerRef.current,
    image: zoomWrapperRef.current?.querySelector('img'), y: spot.y, behavior: smoothUnlessReduced() });
  if (changingPage) requestAnimationFrame(() => requestAnimationFrame(scroll));
  else scroll();
}
