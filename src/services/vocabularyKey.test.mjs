import test from 'node:test';
import assert from 'node:assert/strict';
import { vocabularyKey, sameVocabulary, findSameVocabulary, partOfSpeechOf, baseWordOf, needsInference, filterSameVocabulary, reviewCardHeir } from './vocabularyKey.js';
import { inferLemma } from '../utils/lemma.js';

const vocab = (selected_text, analysis, id = selected_text) => ({
  id, selected_text, ai_analysis_json: JSON.stringify({ isVocabulary: true, ...analysis }),
});

test('an inflected save keys on its base word and the part of speech its definition names', () => {
  assert.equal(vocabularyKey({ lemma: 'Go', form: 'past', definition: '[동사] 가다' }, 'went'), 'go|동사');
  assert.equal(vocabularyKey({ form: 'base', definition: '[명사] 책' }, 'Book'), 'book|명사');
  assert.equal(vocabularyKey({ definition: '가다' }, 'go'), 'go');
  assert.equal(vocabularyKey({ lemmaKey: 'go|동사', lemma: 'ignored' }, 'went'), 'go|동사');
  assert.equal(baseWordOf('go|동사'), 'go');
  assert.equal(partOfSpeechOf('[noun] a written work\n[verb] to reserve'), 'noun');
  assert.equal(partOfSpeechOf('▸ no bracket'), '');
});

test('the same base word matches; a different part of speech does not', () => {
  assert.equal(sameVocabulary('go|동사', 'go|동사'), true);
  assert.equal(sameVocabulary('go|동사', 'go'), true);
  assert.equal(sameVocabulary('book|명사', 'book|동사'), false);
  assert.equal(sameVocabulary('go', 'went'), false);
  assert.equal(sameVocabulary('', ''), false);
});

test('"goes" finds the saved "went" through their stored base word', () => {
  const rows = [
    vocab('apple', { form: 'base', definition: '[명사] 사과' }),
    vocab('went', { lemma: 'go', form: 'past', definition: '[동사] 가다' }),
  ];
  const key = vocabularyKey({ lemma: 'go', form: 'thirdPerson', definition: '[동사] 가다' }, 'goes');
  assert.equal(findSameVocabulary(key, rows)?.selected_text, 'went');
  assert.equal(findSameVocabulary(vocabularyKey({ form: 'base', definition: '[명사] 바나나' }, 'banana'), rows), null);
});

test('a legacy row without a stored base form is inferred, once per row', () => {
  const legacy = vocab('studied', { definition: '[동사] 공부하다', sentence: 'She studied hard.' }, 7);
  assert.equal(needsInference(JSON.parse(legacy.ai_analysis_json)), true);
  let calls = 0;
  const infer = (word, sentence) => { calls += 1; return inferLemma(word, sentence); };
  const cache = new Map();
  const key = vocabularyKey({ lemma: 'study', form: 'presentParticiple', definition: '[동사] 공부하다' }, 'studying');
  assert.equal(findSameVocabulary(key, [legacy], infer, cache)?.id, 7);
  assert.equal(findSameVocabulary(key, [legacy], infer, cache)?.id, 7);
  assert.equal(calls, 1);
  // Without inference the legacy spelling alone is not the same word.
  assert.equal(findSameVocabulary(key, [legacy]), null);
});

test('rows that are not vocabulary or are unreadable are skipped', () => {
  const rows = [
    { id: 1, selected_text: 'go', ai_analysis_json: '{"type":"grammar"}' },
    { id: 2, selected_text: 'go', ai_analysis_json: '{broken' },
  ];
  assert.equal(findSameVocabulary('go', rows), null);
});

test('a deleted save hands its review card to the oldest other save of the entry', () => {
  const rows = [
    vocab('go', { lemmaKey: 'go|동사', definition: '[동사] 가다' }, 1),
    vocab('book', { lemmaKey: 'book|명사', definition: '[명사] 책' }, 2),
    vocab('went', { lemmaKey: 'go|동사', definition: '[동사] 갔다' }, 3),
    vocab('goes', { lemmaKey: 'go|동사', definition: '[동사] 간다' }, 4),
  ];
  const cards = [{ annotation_id: 1, status: 'active' }, { annotation_id: 2, status: 'active' }];
  assert.equal(reviewCardHeir('go|동사', 1, rows, cards)?.id, 3);
  // Saves being deleted with it are passed over; nothing left means the card goes too.
  assert.equal(reviewCardHeir('go|동사', 1, rows, cards, { leaving: new Set(['3']) })?.id, 4);
  assert.equal(reviewCardHeir('go|동사', 1, rows, cards, { leaving: new Set(['3', '4']) }), null);
  // Another save that already has an active card keeps the entry in review: no move.
  assert.equal(reviewCardHeir('go|동사', 1, rows, [...cards, { annotation_id: 4, status: 'active' }]), null);
  // A save with a card of its own (e.g. suspended) is not given a second one.
  assert.equal(reviewCardHeir('go|동사', 1, rows, [...cards, { annotation_id: 3, status: 'suspended' }])?.id, 4);
  assert.equal(reviewCardHeir('book|동사', 2, rows, cards), null);
  assert.deepEqual(filterSameVocabulary('go', rows).map(row => row.id), [1, 3, 4]);
});
