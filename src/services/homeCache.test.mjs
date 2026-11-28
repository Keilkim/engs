import test from 'node:test';
import assert from 'node:assert/strict';
import {
  noteSourceChange, noteSourceDeleted, peekHomeCache, previewOf, reconcileHomeSources, retainHomeCache, subscribeHomeCache,
  thumbnailIdsToFetch, THUMB_RECHECK_MS, updateHomeCache, youtubeThumbnailUrl, loadHomeCache, noteReviewRecorded,
  homeLibraryWriteMark, holdSourcePatch, withHeldPatches, noteSourceCreated, noteLibraryCleared, noteReviewItemsChanged,
  reviewItemsWriteMark,
} from './homeCache.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

test('YouTube cards use the small still from the video id; anything else is rejected', () => {
  assert.equal(youtubeThumbnailUrl('dQw4w9WgXcQ'), 'https://img.youtube.com/vi/dQw4w9WgXcQ/mqdefault.jpg');
  assert.equal(youtubeThumbnailUrl('../../x'), null);
  assert.equal(youtubeThumbnailUrl(null), null);
});

test('a preview is a URL, null for none, or undefined while still unknown', () => {
  const thumbs = { 1: { src: 'https://x/1.webp', at: 1 }, 2: { src: null, at: 1 } };
  assert.equal(previewOf({ id: 1 }, thumbs), 'https://x/1.webp');
  assert.equal(previewOf({ id: 2 }, thumbs), null);
  assert.equal(previewOf({ id: 3 }, thumbs), undefined);
  assert.equal(previewOf({ id: 4, video_id: 'dQw4w9WgXcQ' }, {}), youtubeThumbnailUrl('dQw4w9WgXcQ'));
});

test('previews are read only for unknown rows and for old URL/none answers, never for videos or inline images', () => {
  const now = 10 * THUMB_RECHECK_MS;
  const rows = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5, video_id: 'dQw4w9WgXcQ' }, { id: 6 }];
  const thumbs = {
    1: { src: 'https://x/1.webp', at: now - 1 },
    2: { src: 'https://x/2.webp', at: now - THUMB_RECHECK_MS - 1 },
    3: { src: 'data:image/jpeg;base64,A', at: 0 },
    4: { src: null, at: 0 },
  };
  assert.deepEqual(thumbnailIdsToFetch(rows, thumbs, now), ['2', '4', '6']);
});

test('reconciling with fresh rows drops previews of deleted rows and keeps the rest', () => {
  const entry = { sources: [{ id: 1 }, { id: 2 }], thumbs: { 1: { src: 'a' }, 2: { src: 'b' } }, review: { due: 1 } };
  const next = reconcileHomeSources(entry, [{ id: 2 }, { id: 3 }]);
  assert.deepEqual(next.sources, [{ id: 2 }, { id: 3 }]);
  assert.deepEqual(next.thumbs, { 2: { src: 'b' } });
  assert.deepEqual(next.review, { due: 1 });
});

test('local writes patch the list fields Home shows, and listeners hear about it', async () => {
  let heard = 0;
  const stop = subscribeHomeCache(() => { heard += 1; });
  updateHomeCache(A, entry => ({ ...entry, sources: [{ id: 1, title: 'a', pinned: false }, { id: 2, title: 'b', pinned: false }] }));
  const before = peekHomeCache(A);
  noteSourceChange(A, 1, { pinned: true, pages: '[...]' });
  assert.notEqual(peekHomeCache(A), before, 'a new snapshot for useSyncExternalStore');
  assert.deepEqual(peekHomeCache(A).sources[0], { id: 1, title: 'a', pinned: true });
  noteSourceChange(A, '2', { thumbnail: 'https://x/2.webp' });
  assert.equal(peekHomeCache(A).thumbs[2].src, 'https://x/2.webp');
  noteSourceDeleted(A, 2);
  assert.deepEqual(peekHomeCache(A).sources.map(row => row.id), [1]);
  assert.equal(peekHomeCache(A).thumbs[2], undefined);
  // Without a cached entry nothing is created out of a write.
  noteSourceChange(B, 1, { title: 'x' });
  assert.equal(peekHomeCache(B), null);
  stop();
  assert.ok(heard >= 4);
});

test('a graded card lowers the cached due count without going below zero', () => {
  updateHomeCache(A, entry => ({ ...entry, review: { due: 1, total: 4, lastReviewed: null } }));
  noteReviewRecorded(A, '2026-11-28T00:00:00Z');
  noteReviewRecorded(A);
  assert.equal(peekHomeCache(A).review.due, 0);
  assert.equal(peekHomeCache(A).review.total, 4);
  assert.ok(peekHomeCache(A).review.lastReviewed);
});

test('a graded card also adds one to the cached gauges for its day, once they are cached', () => {
  updateHomeCache(A, entry => ({ ...entry, progress: null }));
  noteReviewRecorded(A, undefined, '2026-11-29');
  assert.equal(peekHomeCache(A).progress, null);
  updateHomeCache(A, entry => ({ ...entry, review: null, progress: { from: '2026-11-01', days: { '2026-11-29': 2 } } }));
  noteReviewRecorded(A, undefined, '2026-11-29');
  noteReviewRecorded(A, undefined, '2026-11-30');
  assert.deepEqual(peekHomeCache(A).progress.days, { '2026-11-29': 3, '2026-11-30': 1 });
  assert.equal(peekHomeCache(A).review, null);
});

test('every library write moves the mark a list read is checked against; a new preview does not', () => {
  updateHomeCache(A, entry => ({ ...entry, sources: [{ id: 1, title: 'a', pinned: false }] }));
  let mark = homeLibraryWriteMark();
  const moved = () => { const next = homeLibraryWriteMark(); const changed = next !== mark; mark = next; return changed; };
  noteSourceChange(A, 1, { pinned: true });
  assert.ok(moved(), 'pin');
  noteSourceChange(A, 1, { thumbnail: 'https://x/1.webp' });
  assert.equal(moved(), false, 'a preview is not in the list rows');
  noteSourceCreated();
  assert.ok(moved(), 'create');
  noteSourceDeleted(A, 1);
  assert.ok(moved(), 'delete');
  const release = holdSourcePatch(A, 1, { pinned: true });
  assert.ok(moved(), 'optimistic edit');
  release();
});

test('a list read lands with unconfirmed optimistic edits on top, in order, and only for that account', () => {
  const rows = [{ id: 1, title: 'a', pinned: false }, { id: 2, title: 'b', pinned: false }];
  const releasePin = holdSourcePatch(A, 1, { pinned: true });
  const releaseRename = holdSourcePatch(A, '1', { title: 'renamed' });
  assert.deepEqual(withHeldPatches(A, rows)[0], { id: 1, title: 'renamed', pinned: true });
  assert.equal(withHeldPatches(A, rows)[1], rows[1]);
  assert.deepEqual(withHeldPatches(B, rows), rows);
  releasePin();
  assert.deepEqual(withHeldPatches(A, rows)[0], { id: 1, title: 'renamed', pinned: false });
  releaseRename();
  assert.deepEqual(withHeldPatches(A, rows), rows);
});

test('a library reset empties the cached list, previews and counts; a bulk card delete drops only the counts', () => {
  updateHomeCache(A, entry => ({ ...entry, sources: [{ id: 1 }], thumbs: { 1: { src: 'https://x/1.webp', at: 1 } }, review: { due: 2 } }));
  const reviews = reviewItemsWriteMark();
  noteReviewItemsChanged();
  assert.equal(peekHomeCache(A).review.due, 2, 'a single card change keeps the counts until Home re-reads them');
  noteReviewItemsChanged(A);
  assert.equal(peekHomeCache(A).review, null);
  assert.ok(reviewItemsWriteMark() > reviews);
  updateHomeCache(A, entry => ({ ...entry, review: { due: 2 } }));
  noteLibraryCleared(A);
  assert.deepEqual(peekHomeCache(A).sources, []);
  assert.deepEqual(peekHomeCache(A).thumbs, {});
  assert.equal(peekHomeCache(A).review, null);
});

test('only the signed-in account keeps a cache; a signed-out browser keeps none', async () => {
  updateHomeCache(A, entry => ({ ...entry, review: { due: 3 } }));
  updateHomeCache(B, entry => ({ ...entry, review: { due: 5 } }));
  await retainHomeCache(A);
  assert.equal(peekHomeCache(A).review.due, 3);
  assert.equal(peekHomeCache(B), null);
  assert.equal(updateHomeCache(B, entry => entry), null, 'another account cannot write while A is signed in');
  assert.equal(await loadHomeCache(B), null);
  await retainHomeCache(null);
  assert.equal(peekHomeCache(A), null);
});
