import test from 'node:test';
import assert from 'node:assert/strict';
import { entryReview, matchesEntry, reviewCardsByItem, reviewWhen, searchText } from './reviewStatus.js';

const card = (id, annotationId, status, date) => ({ id, annotation_id: annotationId, status, next_review_date: date });

test('an entry is in review while any of its saves has an active card; practice shows the soonest due', () => {
  const byItem = reviewCardsByItem([
    card(1, 10, 'suspended', '2026-11-01'),
    card(2, 11, 'active', '2026-12-05'),
    card(3, 12, 'active', '2026-11-30'),
    card(4, 99, 'active', '2026-11-29'),
  ]);
  const review = entryReview([10, '11', 12], byItem);
  assert.equal(review.status, 'active');
  assert.equal(review.card.id, 3);
  assert.deepEqual(review.active.map(entry => entry.id), [3, 2]);
  assert.equal(review.cards.length, 3);
});

test('an entry whose cards are all set aside is suspended; one without a card has no state', () => {
  const byItem = reviewCardsByItem([card(5, 20, 'suspended', '2026-11-03'), card(6, 20, 'suspended', '2026-11-02'), { id: 7 }]);
  const review = entryReview([20], byItem);
  assert.equal(review.status, 'suspended');
  assert.equal(review.card.id, 6);
  assert.deepEqual(review.active, []);
  assert.equal(entryReview([21], byItem), null);
});

test('when a card comes back reads in local calendar days', () => {
  const now = new Date(2026, 10, 29, 23, 30);
  assert.equal(reviewWhen('2026-11-28', now), '복습할 때예요');
  assert.equal(reviewWhen('2026-11-29', now), '오늘 복습');
  assert.equal(reviewWhen('2026-11-30', now), '내일 복습');
  assert.equal(reviewWhen('2026-12-02', now), '3일 후 복습');
  assert.equal(reviewWhen('2026-12-20', now), '12월 20일 복습');
  assert.equal(reviewWhen(null, now), '복습 예정');
});

test('filter and search both narrow the list', () => {
  const entry = { review: { status: 'suspended' }, search: searchText('Went', ['go', ''], null, '가다') };
  assert.equal(entry.search, 'went go 가다');
  assert.ok(matchesEntry(entry));
  assert.ok(matchesEntry(entry, { filter: 'suspended', query: ' GO ' }));
  assert.ok(!matchesEntry(entry, { filter: 'active' }));
  assert.ok(!matchesEntry(entry, { query: 'run' }));
  assert.ok(!matchesEntry({ review: null, search: 'note' }, { filter: 'suspended' }));
});
