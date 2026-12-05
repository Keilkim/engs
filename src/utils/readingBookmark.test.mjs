import test from 'node:test';
import assert from 'node:assert/strict';
import { bookmarkProgress, bookmarkScrollDelta, BOOKMARK_VIEW_OFFSET, normalizeReadingPosition } from './readingBookmark.js';

test('manual progress uses the exact bookmark line or second, including one-page sources and closing seconds', () => {
  assert.equal(bookmarkProgress({ kind: 'document', page: 1, y: 50, seen: 100, pages: 4 }), 0.375);
  assert.equal(bookmarkProgress({ kind: 'document', page: 0, y: 50 }, { pages: 1 }), 0.5);
  assert.equal(bookmarkProgress({ kind: 'document', page: 0, y: 0 }), null);
  assert.equal(bookmarkProgress({ kind: 'document', page: 2, y: 50 }, { pages: 2 }), null);
  assert.equal(bookmarkProgress({ kind: 'video', time: 595 }, { duration: 600 }), 595 / 600);
  assert.equal(bookmarkProgress({ kind: 'video', time: 0, duration: 120 }), 0);
  assert.equal(bookmarkProgress({ kind: 'video', time: 15 }), null);
});

test('embedded video percentage survives normalization including either endpoint', () => {
  for (const percent of [0, 42, 100]) {
    const position = { kind: 'progress', percent };
    assert.deepEqual(normalizeReadingPosition(position), position);
    assert.equal(bookmarkProgress(position), percent / 100);
  }
  for (const percent of [-1, 101, '50', NaN]) {
    assert.equal(normalizeReadingPosition({ kind: 'progress', percent }), null);
  }
});

test('restoring a bookmark leaves room above it instead of pinning it to the top edge', () => {
  // Page image starts 40px below the scroller top and is 2000px tall; the bookmark is halfway down.
  const delta = bookmarkScrollDelta({ imageTop: 140, imageHeight: 2000, scrollerTop: 100, scrollerHeight: 800, y: 50 });
  const markOnScreen = 140 + 1000 - delta - 100; // distance from the scroller top after scrolling
  assert.equal(markOnScreen, 800 * BOOKMARK_VIEW_OFFSET);
});

test('a bookmark near the top of the page simply scrolls to the start', () => {
  const delta = bookmarkScrollDelta({ imageTop: 100, imageHeight: 2000, scrollerTop: 100, scrollerHeight: 800, y: 2 });
  assert.ok(delta < 0); // the browser clamps scrollTop at 0, so the page start stays visible
});

test('the remembered view spot restores the same scroll position', async () => {
  const { viewAnchorY, viewSeenY } = await import('./readingBookmark.js');
  // Scrolled so the image top is 900px above the scroller top.
  const view = { imageTop: -800, imageHeight: 3000, scrollerTop: 100, scrollerHeight: 800 };
  const y = viewAnchorY(view);
  assert.equal(Math.round(bookmarkScrollDelta({ ...view, y })), 0);
  // The bottom edge of the view: (100 + 800 + 800) / 3000 of the way down.
  assert.equal(viewSeenY(view), 1700 / 3000 * 100);
  assert.equal(viewSeenY({ ...view, imageTop: -2200 }), 100);
  assert.equal(viewAnchorY({ ...view, imageHeight: 0 }), 0);
});

test('positions keep optional length fields only when they are valid, and rows report when they were saved', async () => {
  const { normalizeReadingPosition, parseReadingBookmark, READING_POSITION_TYPE } = await import('./readingBookmark.js');
  assert.deepEqual(normalizeReadingPosition({ kind: 'video', time: 4, duration: 90 }), { kind: 'video', time: 4, duration: 90 });
  assert.deepEqual(normalizeReadingPosition({ kind: 'video', time: 4, duration: -1 }), { kind: 'video', time: 4 });
  assert.deepEqual(normalizeReadingPosition({ kind: 'document', page: 2, y: 10, pages: 5, seen: 60 }),
    { kind: 'document', page: 2, y: 10, pages: 5, seen: 60 });
  // A page count that cannot hold the page, or a share past 100, is dropped.
  assert.deepEqual(normalizeReadingPosition({ kind: 'document', page: 6, y: 10, pages: 5, seen: 160 }),
    { kind: 'document', page: 6, y: 10 });
  const row = { id: 3, created_at: '2026-11-28T01:00:00Z',
    ai_analysis_json: JSON.stringify({ type: READING_POSITION_TYPE, kind: 'video', time: 8 }) };
  assert.deepEqual(parseReadingBookmark(row, READING_POSITION_TYPE),
    { id: 3, kind: 'video', time: 8, savedAt: '2026-11-28T01:00:00Z' });
  assert.equal(parseReadingBookmark(row), null); // Not a bookmark row.
});
