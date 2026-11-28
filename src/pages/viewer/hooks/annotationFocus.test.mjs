import test from 'node:test';
import assert from 'node:assert/strict';
import { annotationSpot } from './annotationFocus.js';

test('a document word or expression opens at its page and the middle of its box', () => {
  assert.deepEqual(annotationSpot({ selection_rect: JSON.stringify({ page: 3, bounds: { x: 10, y: 40, width: 8, height: 2 } }) }),
    { page: 3, y: 41 });
  // Grammar saves keep the tapped word's box beside the sentence's lines and words.
  assert.deepEqual(annotationSpot({ selection_rect: JSON.stringify({ page: 0, bounds: { x: 1, y: 98.5, width: 4, height: 3 },
    lines: [], words: [] }) }), { page: 0, y: 100 });
  // Older rows stored the box itself; an already parsed rect works too.
  assert.deepEqual(annotationSpot({ selection_rect: { x: 5, y: 12, width: 3, height: 2 } }), { page: 0, y: 13 });
  assert.deepEqual(annotationSpot({ selection_rect: JSON.stringify({ page: 2 }) }), { page: 2, y: null });
});

test('rows without document geometry have no spot', () => {
  assert.equal(annotationSpot({ selection_rect: JSON.stringify({ type: 'youtube_word', timestamp: 12, segmentIndex: 4 }) }), null);
  assert.equal(annotationSpot({ selection_rect: JSON.stringify({ type: 'chat_word' }) }), null);
  assert.equal(annotationSpot({ selection_rect: null }), null);
  assert.equal(annotationSpot({ selection_rect: 'not json' }), null);
  assert.equal(annotationSpot(null), null);
});
