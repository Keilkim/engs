import test from 'node:test';
import assert from 'node:assert/strict';
import { renderScale, isRenderedImage, textFromPdfItems, MAX_PAGE_PIXELS } from './pdfPages.js';

test('ordinary pages render at 2x; huge pages stay inside the pixel budget', () => {
  assert.equal(renderScale(595, 842), 2); // A4
  const scale = renderScale(3000, 4000);
  assert.ok(scale < 2);
  assert.ok(3000 * scale * 4000 * scale <= MAX_PAGE_PIXELS + 1);
  assert.equal(renderScale(0, 0), 2);
});

test('an empty canvas export is not a page image', () => {
  assert.equal(isRenderedImage('data:,'), false);
  assert.equal(isRenderedImage(''), false);
  assert.equal(isRenderedImage('data:image/jpeg;base64,/9j/4AAQ'), true);
});

test('page text keeps the PDF line breaks and skips marked-content items', () => {
  const items = [
    { type: 'beginMarkedContent' },
    { str: 'The quick', hasEOL: false },
    { str: ' ', hasEOL: false },
    { str: 'brown fox  ', hasEOL: true },
    { str: 'jumps over.', hasEOL: true },
    { str: '', hasEOL: true },
    { str: '', hasEOL: true },
    { str: 'Next paragraph', hasEOL: false },
  ];
  assert.equal(textFromPdfItems(items), 'The quick brown fox\njumps over.\n\nNext paragraph');
  assert.equal(textFromPdfItems([]), '');
  assert.equal(textFromPdfItems(undefined), '');
});
