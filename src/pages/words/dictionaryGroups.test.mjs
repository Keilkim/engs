import test from 'node:test';
import assert from 'node:assert/strict';
import { groupWordRows, sourcesSummary } from './dictionaryGroups.js';

const row = (id, surface, { lemma = '', formLabel = '', definition = '', title = '' } = {}) => ({
  item: { id, selected_text: surface, source_id: title ? 1 : null, sources: title ? { title } : null },
  definition,
  form: { surface, lemma, form: lemma ? 'past' : '', formLabel },
});

test('forms of one word and repeated saves become one entry under the base form', () => {
  const groups = groupWordRows([
    row(5, 'went', { lemma: 'go', formLabel: '과거형', definition: '갔다', title: 'Video' }),
    row(4, 'run', { definition: '달리다' }),
    row(3, 'goes', { lemma: 'go', formLabel: '3인칭 단수', definition: '간다', title: 'Article' }),
    row(2, 'Went', { lemma: 'go', formLabel: '과거형', title: 'Video' }),
    row(1, 'go', { definition: '가다' }),
  ]);
  assert.deepEqual(groups.map(group => group.head), ['go', 'run']);
  const [go] = groups;
  assert.deepEqual(go.rows.map(entry => entry.item.id), [5, 3, 2, 1]);
  assert.deepEqual(go.forms.map(form => form.surface), ['went', 'goes']);
  assert.equal(go.definition, '가다'); // the base form's own meaning
  assert.equal(go.latest.id, 5);
  assert.deepEqual(go.sources, ['Video', 'Article', '직접 추가']);
  assert.equal(sourcesSummary(go.sources), 'Video 외 2곳');
});

test('a word with no base form keeps its saved spelling and the newest meaning', () => {
  const [only] = groupWordRows([row(2, 'Seoul', { definition: '서울' }), row(1, 'seoul', { definition: '' })]);
  assert.equal(only.head, 'Seoul');
  assert.deepEqual(only.forms, []);
  assert.equal(only.definition, '서울');
  assert.equal(sourcesSummary([]), '');
});

test('entries follow the save rule: one base word with two parts of speech stays two entries', () => {
  const groups = groupWordRows([
    row(4, 'booked', { lemma: 'book', formLabel: '과거형', definition: '[동사] 예약했다' }),
    row(3, 'book', { definition: '[동사] 예약하다' }),
    row(2, 'books', { lemma: 'book', definition: '' }),
    row(1, 'book', { definition: '[명사] 책' }),
  ]);
  // The undated save ("books", no part of speech) joins the first entry it meets.
  assert.deepEqual(groups.map(group => group.rows.map(entry => entry.item.id)), [[4, 3, 2], [1]]);
  assert.deepEqual(groups.map(group => group.definition), ['[동사] 예약하다', '[명사] 책']);
  assert.equal(new Set(groups.map(group => group.key)).size, 2);
  // A stored key (new saves) wins over the spelling.
  const [stored] = groupWordRows([
    { ...row(6, 'went', { definition: '[동사] 갔다' }), analysis: { lemmaKey: 'go|동사' } },
    row(5, 'go', { definition: '[동사] 가다' }),
  ]);
  assert.deepEqual(stored.rows.map(entry => entry.item.id), [6, 5]);
});
