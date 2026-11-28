import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAnnotationIndex, annotationKind, annotationsOfKind, penStrokesOf, findAnnotationAt } from './annotationIndex.js';

const box = (x, y, w = 10, h = 4, page = 0) => JSON.stringify({ page, bounds: { x, y, width: w, height: h } });
const vocab = { id: 1, ai_analysis_json: JSON.stringify({ isVocabulary: true }), selection_rect: box(10, 10) };
const grammar = { id: 2, ai_analysis_json: JSON.stringify({ type: 'grammar' }), selection_rect: JSON.stringify({ page: 0, bounds: { x: 0, y: 8, width: 60, height: 10 }, lines: [{ x: 0, y: 8, width: 60, height: 10 }] }) };
const noteless = { id: 3, ai_analysis_json: JSON.stringify({ type: 'grammar' }), selection_rect: null };
const pen = { id: 4, ai_analysis_json: null, created_at: 't', selection_rect: JSON.stringify({ type: 'pen_stroke', points: [{ x: 1, y: 1 }], color: '#000', strokeWidth: 1, bounds: { x: 0, y: 0, width: 100, height: 100 }, page: 0 }) };
const bookmark = { id: 5, ai_analysis_json: JSON.stringify({ type: 'reading_bookmark' }), selection_rect: null };
const otherPage = { id: 6, ai_analysis_json: JSON.stringify({ isVocabulary: true }), selection_rect: box(10, 10, 10, 4, 1) };
const broken = { id: 7, ai_analysis_json: '{oops', selection_rect: '{oops' };
const index = buildAnnotationIndex([vocab, grammar, noteless, pen, bookmark, otherPage, broken]);

test('each annotation is classified once, and malformed JSON is just "other"', () => {
  assert.deepEqual(index.map(entry => entry.kind), ['vocab', 'grammar', 'grammar', 'pen', 'other', 'vocab', 'other']);
  assert.equal(annotationKind(vocab), 'vocab');
});

test('per-page lists keep the old getter semantics', () => {
  assert.deepEqual(annotationsOfKind(index, 'vocab').map(a => a.id), [1, 6]);
  assert.deepEqual(annotationsOfKind(index, 'vocab', 0).map(a => a.id), [1]);
  assert.deepEqual(annotationsOfKind(index, 'grammar').map(a => a.id), [2, 3]);
  assert.deepEqual(annotationsOfKind(index, 'grammar', 0).map(a => a.id), [2]);
});

test('pen strokes come from the loaded rows in PenCanvas shape', () => {
  assert.deepEqual(penStrokesOf(index), [{ id: 4, points: [{ x: 1, y: 1 }], color: '#000', strokeWidth: 1, bounds: { x: 0, y: 0, width: 100, height: 100 }, page: 0, createdAt: 't' }]);
});

test('hit test prefers the word on a tap and the sentence on a long press, ignoring pen strokes', () => {
  assert.equal(findAnnotationAt(index, 12, 11, 0, false).id, 1);
  assert.equal(findAnnotationAt(index, 12, 11, 0, true).id, 2);
  assert.equal(findAnnotationAt(index, 50, 90, 0, false), null);
  assert.equal(findAnnotationAt(index, 12, 11, 1, false).id, 6);
});
