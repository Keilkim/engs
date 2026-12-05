export const READING_BOOKMARK_TYPE = 'reading_bookmark';

// The automatically remembered spot ("하던 곳"), kept beside the manual bookmark.
export const READING_POSITION_TYPE = 'reading_position';

const isPercent = value => Number.isFinite(value) && value >= 0 && value <= 100;

// `duration` (video) and `pages`/`seen` (document) are optional: they only feed the
// glanceable progress bar, so a position without them still restores.
export function normalizeReadingPosition(value) {
  if (value?.kind === 'progress' && isPercent(value.percent)) {
    return { kind: 'progress', percent: value.percent };
  }
  if (value?.kind === 'video' && Number.isFinite(value.time) && value.time >= 0) {
    const position = { kind: 'video', time: value.time };
    if (Number.isFinite(value.duration) && value.duration > 0) position.duration = value.duration;
    return position;
  }
  if (value?.kind === 'document' && Number.isInteger(value.page) && value.page >= 0 && isPercent(value.y)) {
    const position = { kind: 'document', page: value.page, y: value.y };
    if (Number.isInteger(value.pages) && value.pages > value.page) position.pages = value.pages;
    if (isPercent(value.seen)) position.seen = value.seen;
    return position;
  }
  return null;
}

/** Fraction at the bookmark itself, including the height within its page.
 * Older bookmarks only stored their coordinates, so accept the source's known length. */
export function bookmarkProgress(position, dimensions = {}) {
  if (position?.kind === 'progress') return position.percent / 100;
  if (position?.kind === 'document') {
    const pages = position.pages ?? dimensions.pages;
    return Number.isInteger(pages) && pages > position.page
      ? (position.page + position.y / 100) / pages : null;
  }
  if (position?.kind === 'video') {
    const duration = position.duration ?? dimensions.duration;
    return duration > 0 ? Math.min(1, position.time / duration) : null;
  }
  return null;
}

// `savedAt` is when the row was last written, so a bookmark and an automatic
// position can be compared (the newer one wins).
export function parseReadingBookmark(row, type = READING_BOOKMARK_TYPE) {
  if (!row) return null;
  try {
    const data = JSON.parse(row.ai_analysis_json);
    const position = data.type === type && normalizeReadingPosition(data);
    return position ? { id: row.id, ...position, savedAt: row.created_at ?? null } : null;
  } catch { return null; }
}

// Deliberately reject diagonal scrolling, small drags, and zoomed/pinch gestures.
export function isBookmarkSwipe({ dx, dy, elapsed, zoomScale, multiTouch = false }) {
  return !multiTouch && zoomScale <= 1 && elapsed > 0 && elapsed < 1800
    && Math.abs(dx) >= 80 && Math.abs(dy) <= 30 && Math.abs(dx) > Math.abs(dy) * 2;
}

// Restore with the bookmark a fifth of the way down the screen, so the lines
// just above it show again instead of the mark sitting on the top edge.
export const BOOKMARK_VIEW_OFFSET = 0.2;

export function bookmarkScrollDelta({ imageTop, imageHeight, scrollerTop, scrollerHeight, y }) {
  return imageTop - scrollerTop + imageHeight * y / 100 - scrollerHeight * BOOKMARK_VIEW_OFFSET;
}

// The inverse of bookmarkScrollDelta: the spot on the page (0-100) that sits at the
// restore line now, so restoring it brings back this exact view.
export function viewAnchorY({ imageTop, imageHeight, scrollerTop, scrollerHeight }) {
  if (!(imageHeight > 0)) return 0;
  const y = (scrollerTop + scrollerHeight * BOOKMARK_VIEW_OFFSET - imageTop) / imageHeight * 100;
  return Math.max(0, Math.min(100, y));
}

// How far down the page (0-100) has been on screen: the bottom edge of the view.
export function viewSeenY({ imageTop, imageHeight, scrollerTop, scrollerHeight }) {
  if (!(imageHeight > 0)) return 100;
  const y = (scrollerTop + scrollerHeight - imageTop) / imageHeight * 100;
  return Math.max(0, Math.min(100, y));
}
