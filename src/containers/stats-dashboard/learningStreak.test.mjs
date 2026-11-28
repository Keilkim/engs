import test from 'node:test';
import assert from 'node:assert/strict';
import { learningStreak, statsPieces } from './learningStreak.js';

const week = counts => counts.map(cardsReviewed => ({ cardsReviewed }));

test('the run counts back from today, or from yesterday while today is still open', () => {
  assert.deepEqual(learningStreak(week([0, 0, 0, 1, 2, 0, 3])), { today: 3, streak: 1, atLeast: false });
  assert.deepEqual(learningStreak(week([0, 0, 0, 1, 2, 4, 0])), { today: 0, streak: 3, atLeast: false });
  assert.deepEqual(learningStreak(week([0, 0, 0, 0, 0, 0, 0])), { today: 0, streak: 0, atLeast: false });
});

test('a run reaching the first day read may be longer than the week', () => {
  assert.deepEqual(learningStreak(week([1, 1, 1, 1, 1, 1, 1])), { today: 1, streak: 7, atLeast: true });
  assert.deepEqual(learningStreak(week([1, 1, 1, 1, 1, 1, 0])), { today: 0, streak: 6, atLeast: true });
  assert.deepEqual(learningStreak([]), { today: 0, streak: 0, atLeast: false });
});

test('the line says only what is known', () => {
  assert.deepEqual(statsPieces({ cards: 12, week: week([0, 0, 0, 0, 2, 1, 5]) }), ['복습 카드 12', '오늘 5개 복습', '3일 연속']);
  assert.deepEqual(statsPieces({ cards: 0, week: week([0, 0, 0, 0, 0, 1, 0]) }), ['복습 카드 0', '오늘은 아직 복습 전']);
  assert.deepEqual(statsPieces({ cards: null, week: null }), []);
  assert.deepEqual(statsPieces({ cards: 3 }), ['복습 카드 3']);
});
