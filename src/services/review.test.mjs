import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const owner = { userId: 'a', signal: new AbortController().signal };
let currentScope = owner;
let record;
let calls;
let switchOnRead;
let compete;
let rows = [];
const mocks = {
  captureSessionScope: async () => currentScope,
  assertSessionScope: scope => { if (scope !== currentScope) throw new DOMException('Changed', 'AbortError'); },
  localDateString: () => '2026-10-30',
  supabase: { from(table) {
    const call = { table, filters: [], updates: null, columns: '', list: false };
    calls.push(call);
    const query = {
      select(columns) { if (!call.updates) call.columns = columns; return query; }, order() { return query; },
      range(from, to) { call.list = true; call.range = [from, to]; return query; }, single() { return query; }, maybeSingle() { return query; },
      in(key, value) { call.filters.push([key, value]); return query; }, lte(key, value) { call.filters.push([key, value]); return query; },
      update(updates) { call.updates = updates; return query; },
      eq(key, value) { call.filters.push([key, value]); return query; },
      is(key, value) { call.filters.push([key, value]); return query; },
      not() { return query; }, limit() { return query; },
      abortSignal() { return query; },
      then(resolve) {
        if (call.list) return Promise.resolve({ data: rows.slice(call.range[0], call.range[1] + 1), error: null }).then(resolve);
        if (!call.updates) {
          if (switchOnRead) currentScope = { userId: 'b' };
          return Promise.resolve({ data: { ...record }, error: null }).then(resolve);
        }
        if (compete) {
          record = { ...record, next_review_date: '2099-01-01', repetitions: 2 };
          return Promise.resolve({ data: null, error: null }).then(resolve);
        }
        record = { ...record, ...call.updates };
        return Promise.resolve({ data: record, error: null }).then(resolve);
      },
    };
    return query;
  } },
};
globalThis.__reviewMocks = mocks;
const bundle = await build({ stdin: { contents: "export * from './review.js'; export { noteReviewItemsChanged, noteSourceDeleted } from './homeCache.js';",
  resolveDir: fileURLToPath(new URL('.', import.meta.url)) }, bundle: true,
  write: false, format: 'esm', platform: 'node', plugins: [{ name: 'review-boundaries', setup(builder) {
    builder.onResolve({ filter: /^(\.\/supabase|\.\/sessionScope\.js|\.\.\/utils\/dateUtils)$/ }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const { supabase, captureSessionScope, assertSessionScope, localDateString } = globalThis.__reviewMocks;' }));
  } }] });
const { updateReviewResult, setReviewStatus, getTodayReviewItems, getReviewItemsByIds, getReviewChoicePool, getReviewScenes,
  prefetchTodayReview, takeTodayReviewPrefetch, practiceResumeIds, noteReviewItemsChanged, noteSourceDeleted, chooseReviewBatch,
  defaultReviewOptions } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
delete globalThis.__reviewMocks;
function reset() {
  currentScope = owner; calls = []; switchOnRead = false; compete = false; rows = [];
  record = { id: 1, user_id: 'a', status: 'active', next_review_date: '2026-10-30', last_reviewed: null, repetitions: 0 };
}

test('review writes pin owner and compare previous state; repeated submission does not reschedule', async () => {
  reset();
  const result = await updateReviewResult(1, true);
  assert.equal(result.alreadyRecorded, false);
  const mutation = calls.find(call => call.updates);
  assert.ok(mutation.filters.some(([key, value]) => key === 'user_id' && value === 'a'));
  assert.ok(mutation.filters.some(([key, value]) => key === 'last_reviewed' && value === null));
  record.next_review_date = '2099-01-01';
  assert.equal((await updateReviewResult(1, true)).alreadyRecorded, true);
  assert.equal(calls.filter(call => call.updates).length, 1);
});

test('an earlier answer (the widget\'s) is not recorded over a review made after it', async () => {
  // Due today, but reviewed at 11:00 elsewhere after a widget answer given at 10:00.
  reset(); record.last_reviewed = '2026-10-30T02:00:00.000Z';
  assert.equal((await updateReviewResult(1, true, { answeredAt: '2026-10-30T01:00:00.000Z' })).alreadyRecorded, true);
  assert.equal((await updateReviewResult(1, true, { answeredAt: '2026-10-30T02:00:00.000Z' })).alreadyRecorded, true);
  assert.equal(calls.some(call => call.updates), false);
  // Answered after the last review: recorded as usual.
  assert.equal((await updateReviewResult(1, true, { answeredAt: '2026-10-30T03:00:00.000Z' })).alreadyRecorded, false);
  assert.equal(calls.filter(call => call.updates).length, 1);
});

test('account switch after read prevents a write to the next account', async () => {
  reset(); switchOnRead = true;
  await assert.rejects(updateReviewResult(1, true), { name: 'AbortError' });
  assert.equal(calls.some(call => call.updates), false);
});

test('a competing tab that wins the compare-and-set is recognized, not overwritten', async () => {
  reset(); compete = true;
  const result = await updateReviewResult(1, false);
  assert.equal(result.alreadyRecorded, true);
  assert.equal(result.item.repetitions, 2);
});

test('suspended cards cannot be graded and invalid statuses cannot be written', async () => {
  reset(); record.status = 'suspended';
  await assert.rejects(updateReviewResult(1, true), /복습에서 빠졌/);
  assert.equal(calls.some(call => call.updates), false);
  await assert.rejects(setReviewStatus(1, 'deleted'), /잘못된/);
});

test('the due backlog is read with scheduling fields only; OCR boxes never ride along with cards', async () => {
  reset(); rows = Array.from({ length: 501 }, (_, index) => ({ id: index + 1 }));
  assert.equal((await getTodayReviewItems()).length, 501);
  const due = calls.filter(call => call.list);
  assert.equal(due.length, 2); // a backlog over one page is still read to the end
  assert.ok(due.every(call => !/ai_analysis_json|selection_rect|youtube_data/.test(call.columns)));
  assert.ok(due[0].filters.some(([key]) => key === 'next_review_date'));
  reset(); rows = [{ id: 3 }];
  await getReviewItemsByIds(['3']);
  assert.match(calls[0].columns, /ai_analysis_json/);
  assert.doesNotMatch(calls[0].columns, /selection_rect/);
  assert.ok(calls[0].filters.some(([key, value]) => key === 'id' && value[0] === '3'));
});

test('the choice pool is one bounded page of text, and scenes are read only for the ids asked', async () => {
  reset(); rows = Array.from({ length: 900 }, (_, index) => ({ id: index + 1 }));
  assert.equal((await getReviewChoicePool()).length, 500);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0].columns, /source|selection_rect/);
  reset();
  assert.deepEqual(await getReviewScenes([]), {});
  assert.equal(calls.length, 0);
  rows = [{ id: 4, annotation: { selection_rect: '{"type":"youtube_word"}' } }];
  assert.deepEqual(await getReviewScenes(['4']), { 4: '{"type":"youtube_word"}' });
});

const dueRows = () => [1, 2, 3].map(id => ({ id, status: 'active', next_review_date: '2026-10-30', last_reviewed: null, repetitions: 0,
  annotation: { selected_text: `word${id}` } }));

test('a prefetched start is shared once with the review screen, for that account and resume batch only', async () => {
  reset(); rows = dueRows();
  const started = prefetchTodayReview('a');
  assert.equal(prefetchTodayReview('a'), started); // a second idle/press does not refetch
  const warm = await takeTodayReviewPrefetch('a');
  assert.deepEqual(warm.chosen, ['1', '2', '3']);
  assert.equal(warm.cards.length, 3);
  assert.equal(warm.options.size, 5);
  assert.equal(takeTodayReviewPrefetch('a'), null); // used once
  prefetchTodayReview('a');
  assert.equal(takeTodayReviewPrefetch('b'), null); // another account never gets it
  prefetchTodayReview('a', { resumeIds: ['2'] });
  assert.equal(takeTodayReviewPrefetch('a'), null); // a different resume batch is a different start
  assert.equal(prefetchTodayReview(null), null);
});

test('any review write drops the prefetched start, so a stale due list is never shown', async () => {
  reset(); rows = dueRows();
  await prefetchTodayReview('a');
  await updateReviewResult(1, true);
  assert.equal(takeTodayReviewPrefetch('a'), null);
  reset(); rows = dueRows();
  await prefetchTodayReview('a');
  await setReviewStatus(1, 'suspended');
  assert.equal(takeTodayReviewPrefetch('a'), null);
});

test('saving, editing or deleting a card anywhere also retires a start read before it', async () => {
  for (const write of [() => noteReviewItemsChanged(), () => noteReviewItemsChanged('a'), () => noteSourceDeleted('a', 1)]) {
    reset(); rows = dueRows();
    const started = prefetchTodayReview('a');
    await started;
    write();
    assert.notEqual(prefetchTodayReview('a'), started, 'a press after the write reads again');
    await takeTodayReviewPrefetch('a');
    prefetchTodayReview('a');
    write();
    assert.equal(takeTodayReviewPrefetch('a'), null, 'a start read before the write is not served');
  }
});

test('a batch is chosen again once its cards show two forms of one word, reading only the new picks', async () => {
  const due = [1, 2, 3, 4].map(id => ({ id, status: 'active', next_review_date: '2026-10-30', last_reviewed: null, repetitions: 0,
    annotation: { selected_text: ['went', 'goes', 'run', 'cat'][id - 1] } }));
  const content = { 1: 'go', 2: 'go', 3: 'run', 4: 'cat' };
  const full = id => ({ ...due[id - 1], annotation: { ...due[id - 1].annotation,
    ai_analysis_json: JSON.stringify({ isVocabulary: true, lemma: content[id], form: 'past' }) } });
  const reads = [];
  const read = async ids => { reads.push(ids); return ids.filter(id => id !== '9').map(id => full(Number(id))); };
  const batch = await chooseReviewBatch(due, { size: 3, newLimit: 5 }, { read });
  assert.deepEqual(batch.map(item => item.id), [1, 3, 4]);
  assert.deepEqual(reads, [['1', '2', '3'], ['4']]);
  // Cards already read (Home's prefetch) are not read again; a card gone since is passed over.
  reads.length = 0;
  const gone = [...due, { ...due[0], id: 9, annotation: { selected_text: 'tree' } }];
  const again = await chooseReviewBatch(gone, { size: 5, newLimit: 5 }, { read, known: [full(1), full(2)] });
  assert.deepEqual(again.map(item => item.id), [1, 3, 4]);
  assert.deepEqual(reads, [['3', '4', '9']]);
});

test('resume ids come from an unfinished, non-sample checkpoint only', () => {
  const saved = { kind: 'daily', ids: ['1', '2'], answers: { 1: { correct: true } } };
  assert.deepEqual(practiceResumeIds(saved), ['1', '2']);
  assert.equal(practiceResumeIds({ ...saved, kind: 'sample' }), null);
  assert.equal(practiceResumeIds({ ...saved, answers: { 1: {}, 2: {} } }), null);
  assert.equal(practiceResumeIds(null), null);
});

test('a remembered batch size is kept, but a return after a long break still starts small', () => {
  const recent = new Date(Date.now() - 86400000).toISOString();
  const longAgo = new Date(Date.now() - 30 * 86400000).toISOString();
  assert.deepEqual(defaultReviewOptions(recent), { size: 5, newLimit: 5, sourceId: '' });
  assert.deepEqual(defaultReviewOptions(recent, { size: 10, newLimit: 0 }), { size: 10, newLimit: 0, sourceId: '' });
  assert.equal(defaultReviewOptions(longAgo, { size: 20 }).size, 3);
  assert.equal(defaultReviewOptions(longAgo, { size: 3 }).size, 3);
  assert.equal(defaultReviewOptions(null, { size: null }).size, 5);
});

test('cards saved before base forms were stored share one card per word from the first batch', async () => {
  const words = ['went', 'goes', 'go', 'cat'];
  const due = words.map((word, i) => ({ id: i + 1, status: 'active', next_review_date: '2026-10-30', last_reviewed: null,
    repetitions: 0, annotation: { selected_text: word } }));
  // Legacy content: a vocabulary row with no lemma and no judged form.
  const full = id => ({ ...due[id - 1], annotation: { ...due[id - 1].annotation,
    ai_analysis_json: JSON.stringify({ isVocabulary: true, definition: 'x' }) } });
  const read = async ids => ids.map(id => full(Number(id)));
  const lemma = { went: 'go', goes: 'go', go: 'go', cat: 'cat' };
  let loads = 0;
  const loadInfer = async () => { loads += 1; return word => (lemma[word] === word ? { lemma: '', form: 'base' } : { lemma: lemma[word], form: 'past' }); };
  const batch = await chooseReviewBatch(due, { size: 5, newLimit: 5 }, { read, loadInfer });
  assert.deepEqual(batch.map(item => item.id), [1, 4]);
  assert.equal(loads, 1);
  // Without legacy rows nothing is loaded.
  loads = 0;
  await chooseReviewBatch(due.slice(3), { size: 5, newLimit: 5 }, {
    read: async ids => ids.map(id => ({ ...full(Number(id)), annotation: { selected_text: 'cat', ai_analysis_json: '{"isVocabulary":true,"lemma":"cat"}' } })),
    loadInfer,
  });
  assert.equal(loads, 0);
});
