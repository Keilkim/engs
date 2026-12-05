import test from 'node:test';
import assert from 'node:assert/strict';
import { documentBookmarkPosition } from './documentBookmark.js';

test('a swipe marks its position within the page, using the original number of document pages', () => {
  const mark = documentBookmarkPosition({ page: 2, pages: 40,
    image: { top: 100, bottom: 600, height: 500 }, clientY: 475 });
  assert.deepEqual(mark, { kind: 'document', page: 2, pages: 40, y: 75 });
});

test('the header or B key marks the reading line even on a whole, centered page', () => {
  const mark = documentBookmarkPosition({ page: 0, pages: 1,
    image: { top: 300, bottom: 500, height: 200 }, viewport: { top: 100, bottom: 700 } });
  assert.equal(mark.y, 20);
});

test('the reading line on a scrolled screenshot restores the same viewport', () => {
  const mark = documentBookmarkPosition({ page: 0, pages: 1,
    image: { top: -400, bottom: 1600, height: 2000 }, viewport: { top: 100, bottom: 600 } });
  assert.equal(mark.y, 30);
});
