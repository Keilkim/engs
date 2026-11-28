import test from 'node:test';
import assert from 'node:assert/strict';
import { inferLemma } from './lemma.js';
import { wordForm, acceptedForms } from './wordForms.js';

test('infers base forms from how the word is used in its sentence', () => {
  const cases = [
    ['went', 'I went home yesterday.', 'go', 'past'],
    ['studied', 'She studied hard.', 'study', 'past'],
    ['running', 'He is running fast.', 'run', 'presentParticiple'],
    ['taken', 'It has taken years.', 'take', 'pastParticiple'],
    ['goes', 'He goes there.', 'go', 'thirdPerson'],
    ['mice', 'The mice ran away.', 'mouse', 'plural'],
    ['better', 'This is better than that.', 'good', 'comparative'],
    ['happiest', 'the happiest day', 'happy', 'superlative'],
    ['gave up', 'She gave up smoking.', 'give up', 'past'],
  ];
  for (const [word, sentence, lemma, form] of cases) assert.deepEqual(inferLemma(word, sentence), { lemma, form }, word);
});

test('leaves base forms and unreliable conversions alone', () => {
  for (const [word, sentence] of [['beautiful', 'a beautiful day'], ['left', 'Turn left here.'], ["didn't", "I didn't go"], ['news', 'the news'], ['run', 'I run daily.']]) {
    assert.deepEqual(inferLemma(word, sentence), { lemma: '', form: '' }, word);
  }
});

test('labels a form only when the base form inflects to the tapped word', () => {
  const cases = [
    ['concerned', 'He is concerned about it.', 'concern', 'pastParticiple'],
    ['overwhelmed', 'I was overwhelmed by the work.', 'overwhelm', 'pastParticiple'],
    ['books', '', 'book', 'plural'],
    ['kids', '', 'kid', 'plural'],
    ['books', 'She books a table.', 'book', 'thirdPerson'],
    ['goes', '', 'go', 'thirdPerson'],
  ];
  for (const [word, sentence, lemma, form] of cases) assert.deepEqual(inferLemma(word, sentence), { lemma, form }, `${word} / ${sentence}`);
  for (const [word, sentence] of [['are', 'They are here.'], ['am', 'I am here.'], ['wanna', ''], ['broken', 'The window was broken by him.']]) {
    assert.deepEqual(inferLemma(word, sentence), { lemma: '', form: '' }, word);
  }
});

test('wordForm prefers stored judgement and only infers legacy rows', () => {
  const never = () => { throw new Error('should not infer'); };
  assert.deepEqual(wordForm({ lemma: 'go', form: 'past' }, 'went', never), { surface: 'went', lemma: 'go', form: 'past', formLabel: '과거형' });
  assert.equal(wordForm({ lemma: '', form: 'base' }, 'apple', never).lemma, '');
  assert.equal(wordForm({ sentence: 'She studied hard.' }, 'studied', inferLemma).lemma, 'study');
  assert.equal(wordForm({}, 'studied').lemma, '');
  assert.deepEqual(acceptedForms({ word: 'went', lemma: 'go' }), ['went', 'go']);
});
