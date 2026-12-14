import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createSessionScopeTracker } from '../utils/sessionScope.js';
import { isSavedPattern } from './savedPatterns.js';
import { sameVocabulary } from './vocabularyKey.js';

const tracker = createSessionScopeTracker();
let fixture;
function reset(candidates = []) {
  tracker.updateUser(null);
  tracker.updateUser('owner');
  fixture = { candidates, words: [], cards: [], calls: [] };
  return fixture;
}

function query(table, args) {
  const call = { table, args, filters: {}, op: 'read' };
  const builder = {
    select(columns) { call.columns = columns; return this; },
    or(filter) { call.or = filter; return this; },
    eq(name, value) { call.filters[name] = value; return this; },
    ilike() { return this; },
    order() { return this; },
    limit() { return this; },
    range(start, end) { call.start = start; call.end = end; return this; },
    abortSignal(signal) { call.signal = signal; return this; },
    insert(row) { call.op = 'insert'; call.row = row; return this; },
    update(row) { call.op = 'update'; call.row = row; return this; },
    delete() { call.op = 'delete'; return this; },
    single() { return this; },
    maybeSingle() { call.one = true; return this; },
    then(resolve) {
      fixture.calls.push(call);
      if (table === 'saved_expression_matches') {
        return resolve(fixture.matches ? { data: fixture.matches } : { error: { code: '57014' } });
      }
      if (call.op === 'insert') return resolve({ data: { ...call.row, id: 900 } });
      if (call.op !== 'read') return resolve({ data: [{ id: call.filters.id }] });
      if (table === 'vocabulary_candidates') {
        fixture.onLookup?.();
        if (fixture.rpcError) return resolve({ error: { code: fixture.rpcError } });
        return resolve({ data: fixture.candidates.slice(call.start, call.end + 1) });
      }
      const rows = (table === 'annotations' ? fixture.words : fixture.cards)
        .filter(row => Object.entries(call.filters).every(([name, value]) => String(row[name]) === String(value)));
      return resolve({ data: call.one ? rows[0] : rows.slice(call.start, call.end + 1) });
    },
  };
  return builder;
}

globalThis.__annotationMocks = {
  supabase: { from: query, rpc: query, auth: { getUser: async () => ({ data: { user: { id: 'owner' } } }) } },
  captureSessionScope: async () => tracker.getSnapshot(),
  assertSessionScope: tracker.assertCurrent,
};
const bundle = await build({
  entryPoints: [fileURLToPath(new URL('./annotation.ts', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{ name: 'annotation-boundaries', setup(builder) {
    builder.onResolve({ filter: /^\.\/(supabase|sessionScope\.js)$/ }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
      contents: 'export const { supabase, captureSessionScope, assertSessionScope } = globalThis.__annotationMocks;',
    }));
  } }],
});
const { saveAnnotation, deleteAnnotation, markAnnotationDeletesPending, getSavedWordKeys, getSavedPatternKeys, createSentencePattern } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
delete globalThis.__annotationMocks;

function word(id, lemmaKey, card_status = 'active') {
  return { id, user_id: 'owner', type: 'highlight', selected_text: 'went', card_status,
    ai_analysis_json: JSON.stringify({ isVocabulary: true, lemmaKey, definition: '[동사] 갔다', sentence: 'We went home.' }) };
}
const save = () => saveAnnotation({ source_id: 1, type: 'highlight', selected_text: 'goes', selection_rect: null,
  ai_analysis_json: JSON.stringify({ isVocabulary: true, lemma: 'go', form: 'thirdPerson', definition: '[동사] 가다' }) });
const inserted = () => fixture.calls.filter(call => call.op === 'insert').map(call => call.table);

test('one active lookup still saves the highlight, matching forms without a second card', async () => {
  const f = reset([word(1, 'go|동사')]);
  assert.equal((await save()).alreadySaved, 'go');
  assert.deepEqual(f.calls.map(call => call.table), ['vocabulary_candidates', 'annotations']);
  assert.deepEqual(f.calls[0].args, { p_base: 'go', p_active_only: true });
  assert.equal(f.calls[0].signal, tracker.getSnapshot().signal);
  assert.equal(JSON.parse(f.calls[1].row.ai_analysis_json).lemmaKey, 'go|동사');
});

test('different parts of speech and pending deletes do not suppress a card, undo restores the match', async () => {
  reset([word(1, 'go|명사'), word(2, 'go')]);
  markAnnotationDeletesPending([2], true);
  try {
    assert.equal((await save()).alreadySaved, '');
    assert.deepEqual(inserted(), ['annotations', 'review_items']);
  } finally { markAnnotationDeletesPending([2], false); }
  assert.equal((await save()).alreadySaved, 'go');
  assert.deepEqual(inserted(), ['annotations', 'review_items', 'annotations']);
});

test('a legacy match past the first page is still inferred from the sentence', async () => {
  const f = reset([...Array.from({ length: 500 }, (_, i) => word(i + 1, 'go|명사')), word(501)]);
  assert.equal((await save()).alreadySaved, 'go');
  assert.deepEqual(f.calls.filter(call => call.args).map(call => call.start), [0, 500]);
  assert.deepEqual(inserted(), ['annotations']);
});

test('deletion checks inactive and uncarded siblings and transfers only ownership, oldest eligible first', async () => {
  const f = reset([word(1, 'go'), word(2, 'go', 'inactive'), word(3, 'go', null), word(4, 'go', null)]);
  f.words = [word(1, 'go')];
  f.cards = [{ user_id: 'owner', id: 45, annotation_id: 1, status: 'active' }];
  await deleteAnnotation('1');
  assert.deepEqual(f.calls.find(call => call.args).args, { p_base: 'go', p_active_only: false });
  const update = f.calls.find(call => call.op === 'update');
  assert.deepEqual(update.row, { annotation_id: 3 });
  assert.deepEqual(update.filters, { id: 45, user_id: 'owner' });
});

test('an account switch during lookup cancels the write without any further reads', async () => {
  const f = reset();
  f.onLookup = () => tracker.updateUser('other');
  await assert.rejects(save(), { name: 'AbortError' });
  assert.deepEqual(f.calls.map(call => call.table), ['vocabulary_candidates']);
});

test('10,000 keyed words and cards give the same decision with one lookup instead of 42 page reads', async () => {
  const f = reset([word(10000, 'go|동사')]);
  f.words = Array.from({ length: 9999 }, (_, i) => word(i + 1, `word${i}`)).concat(f.candidates);
  f.cards = f.words.map(({ id }) => ({ user_id: 'owner', annotation_id: id, status: 'active' }));
  const indexed = await save();
  assert.equal(f.calls.filter(call => call.op === 'read').length, 1);
  f.calls = [];
  f.rpcError = '57014';
  const fallback = await save();
  assert.equal(f.calls.filter(call => call.op === 'read' && !call.args).length, 42);
  assert.equal(indexed.alreadySaved, 'go');
  assert.equal(fallback.alreadySaved, indexed.alreadySaved);
});

test('menu includes non-active words across sources and reuses the lookup until a delete, undo or sign-out', async () => {
  const f = reset([word(1, 'go|동사', 'inactive'), word(2, 'other', null)]);
  const signal = new AbortController().signal;
  const keys = await getSavedWordKeys('go', signal);
  assert.deepEqual([...keys], ['go|동사']);
  assert.equal([...keys].some(key => sameVocabulary(key, 'go|명사')), false);
  assert.equal(await getSavedWordKeys('go', signal), keys);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].args, { p_base: 'go', p_active_only: false });
  markAnnotationDeletesPending([1], true);
  try {
    assert.equal((await getSavedWordKeys('go', signal)).size, 0);
  } finally { markAnnotationDeletesPending([1], false); }
  assert.ok((await getSavedWordKeys('go', signal)).has('go|동사'));
  tracker.updateUser('other');
  f.candidates = [];
  assert.equal((await getSavedWordKeys('go', signal)).size, 0);
});

test('one SQL request matches a sentence, ignoring pending deletions and keeping the pattern list separate', async () => {
  const f = reset();
  f.matches = [{ expression_key: 'go home', standalone: false }, { expression_key: 'give up', standalone: true }];
  const patterns = ['Go HOME', 'go home', 'give up', 'try again'].map(value => ({ words: [value] }));
  markAnnotationDeletesPending([80], true);
  try {
    const signal = new AbortController().signal;
    const saved = await getSavedPatternKeys(patterns, signal);
    assert.deepEqual(patterns.map(p => isSavedPattern(saved, p)), [true, true, true, false]);
    assert.deepEqual([...saved.standalone], ['give up']);
    assert.equal(await getSavedPatternKeys([...patterns].reverse(), signal), saved);
    assert.deepEqual(f.calls.map(c => c.args), [{ p_keys: ['give up', 'go home', 'try again'], p_ignored: ['80'] }]);
  } finally { markAnnotationDeletesPending([80], false); }
});

test('legacy filter covers grammar, standalone patterns and manual phrases, keeping distinct slots and new items', async () => {
  const f = reset();
  f.words = [
    { type: 'grammar', patterns: [{ words: [' Take  A into Account '] }, { spans: ['walk away'] }] },
    { type: 'sentence_pattern', pattern: 'not only...but also' },
    { isVocabulary: true },
  ].map((data, i) => ({ id: i + 1, type: 'highlight', user_id: 'owner', selected_text: 'Give up', ai_analysis_json: JSON.stringify(data) }));
  const signal = new AbortController().signal;
  const patterns = ['take A into account', 'not only...but also', 'give up', 'walk away'].map(value => ({ words: [value] }));
  const saved = await getSavedPatternKeys(patterns, signal);
  assert.ok(isSavedPattern(saved, { words: ['take A into account'] }));
  assert.ok(isSavedPattern(saved, { words: ['not only', 'but also'] }));
  assert.ok(isSavedPattern(saved, { words: ['give up'] }));
  assert.ok(isSavedPattern(saved, { words: ['walk away'] }));
  assert.equal(isSavedPattern(saved, { words: ['take into account'] }), false);
  assert.equal(isSavedPattern(saved, { words: ['give'] }), false);
  assert.equal(isSavedPattern(saved, { words: [] }), false);
  assert.equal(await getSavedPatternKeys(patterns, signal), saved);
  assert.equal(f.calls.length, 2);
  assert.doesNotMatch(f.calls[1].columns, /selection_rect|source|\*/);
  await createSentencePattern('stay up', ['stay up'], '', '');
  assert.notEqual(await getSavedPatternKeys(patterns, signal), saved);
});

test('closing during a saved-word check stops the read and never caches its result', async () => {
  const f = reset([word(1, 'go')]);
  const controller = new AbortController();
  f.onLookup = () => controller.abort();
  await assert.rejects(getSavedWordKeys('go', controller.signal), { name: 'AbortError' });
  f.candidates = [];
  assert.equal((await getSavedWordKeys('go', new AbortController().signal)).size, 0);
  assert.equal(f.calls.length, 2);
});

test('transient errors fall back for one save, a missing migration falls back until reload', async () => {
  const f = reset();
  f.words = [word(1, 'go')];
  f.cards = [{ user_id: 'owner', annotation_id: 1, status: 'active' }];
  f.rpcError = '57014';
  assert.equal((await save()).alreadySaved, 'go');
  f.rpcError = 'PGRST202';
  assert.equal((await save()).alreadySaved, 'go');
  assert.equal((await save()).alreadySaved, 'go');
  assert.equal(f.calls.filter(call => call.args).length, 2);
  assert.deepEqual(inserted(), ['annotations', 'annotations', 'annotations']);
  f.calls.length = 0;
  assert.ok((await getSavedWordKeys('go', new AbortController().signal)).has('go'));
  assert.deepEqual(f.calls.map(c => c.table), ['annotations']);
  assert.match(f.calls[0].or, /lemmaKey%go/);
});
