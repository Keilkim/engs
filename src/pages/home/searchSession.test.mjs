import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSearchSession, focusSnippet, highlightParts, mergeSearchPage, termsOf, IDLE_SEARCH, SEARCH_PAGE_SIZE,
} from './searchSession.js';

// Manual timers and a fetchPage whose answers the test releases one by one.
function harness() {
  const timers = new Map();
  let nextTimer = 1;
  const calls = [];
  const session = createSearchSession({
    delay: 300,
    setTimer(fn, ms) { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
    clearTimer(id) { timers.delete(id); },
    fetchPage(request) {
      return new Promise((resolve, reject) => { calls.push({ ...request, resolve, reject }); });
    },
  });
  const tick = () => { const pending = [...timers.values()]; timers.clear(); pending.forEach(timer => timer.fn()); };
  const flushPromises = () => new Promise(resolve => setImmediate(resolve));
  return { session, calls, timers, tick, flushPromises };
}

const page = (ids, hasMore = false, extra = {}) => ({
  results: ids.map(id => ({ sourceId: String(id), exact: id % 2 === 0, score: 0.5, snippet: `about ${id}` })),
  hasMore,
  terms: [],
  ...extra,
});

test('typing waits out the debounce, and only the last query is asked', async () => {
  const { session, calls, timers, tick } = harness();
  session.setQuery('a');
  session.setQuery('ap');
  session.setQuery('apple ');
  assert.equal(timers.size, 1, 'each keystroke replaces the pending wait');
  assert.equal(session.getState().status, 'pending');
  assert.equal(calls.length, 0);
  tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].query, 'apple');
  assert.equal(calls[0].offset, 0);
  assert.equal(calls[0].limit, SEARCH_PAGE_SIZE);
});

test('a newer query aborts the older request and ignores its late answer', async () => {
  const { session, calls, tick, flushPromises } = harness();
  session.setQuery('apple');
  tick();
  session.setQuery('banana');
  assert.equal(calls[0].signal.aborted, true);
  calls[0].resolve(page([1]));
  await flushPromises();
  assert.equal(session.getState().status, 'pending');
  tick();
  calls[1].resolve(page([2]));
  await flushPromises();
  assert.deepEqual(session.getState().results.map(row => row.sourceId), ['2']);
  assert.equal(session.getState().query, 'banana');
});

test('"더 찾기" appends the next page from the server offset, without repeats', async () => {
  const { session, calls, tick, flushPromises } = harness();
  session.setQuery('tea');
  tick();
  calls[0].resolve(page([1, 2, 3, 4], true));
  await flushPromises();
  assert.equal(session.getState().hasMore, true);
  session.loadMore();
  session.loadMore(); // a second tap while loading sends nothing
  assert.equal(calls.length, 2);
  assert.equal(calls[1].offset, 4);
  assert.equal(session.getState().loadingMore, true);
  calls[1].resolve(page([4, 5, 6], false));
  await flushPromises();
  const state = session.getState();
  assert.deepEqual(state.results.map(row => row.sourceId), ['1', '2', '3', '4', '5', '6']);
  assert.equal(state.offset, 7);
  assert.equal(state.hasMore, false);
  session.loadMore();
  assert.equal(calls.length, 2, 'nothing more to load');
});

test('the favorites toggle is part of the query', async () => {
  const { session, calls, tick } = harness();
  session.setQuery('tea');
  tick();
  session.setQuery('tea', { pinnedOnly: true });
  tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].pinnedOnly, true);
  session.setQuery('tea', { pinnedOnly: true });
  assert.equal(calls.length, 2, 'the same query and filter again asks nothing');
});

test('clearing the query returns to idle and cancels what is pending', async () => {
  const { session, calls, timers, tick } = harness();
  session.setQuery('tea');
  tick();
  session.setQuery('te');
  session.setQuery('   ');
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(timers.size, 0);
  assert.equal(session.getState(), IDLE_SEARCH);
});

test('a failed first page reports its kind, and retry asks again at once', async () => {
  const { session, calls, tick, flushPromises } = harness();
  session.setQuery('tea');
  tick();
  calls[0].reject(Object.assign(new Error('x'), { kind: 'quota' }));
  await flushPromises();
  assert.equal(session.getState().status, 'error');
  assert.equal(session.getState().error, 'quota');
  session.retry();
  assert.equal(calls.length, 2);
  assert.equal(session.getState().status, 'pending');
  calls[1].reject(new Error('unknown'));
  await flushPromises();
  assert.equal(session.getState().error, 'error');
});

test('a failed "더 찾기" keeps the results and can be retried', async () => {
  const { session, calls, tick, flushPromises } = harness();
  session.setQuery('tea');
  tick();
  calls[0].resolve(page([1, 2, 3, 4], true));
  await flushPromises();
  session.loadMore();
  calls[1].reject(Object.assign(new Error('x'), { kind: 'offline' }));
  await flushPromises();
  assert.equal(session.getState().status, 'ready');
  assert.equal(session.getState().results.length, 4);
  assert.equal(session.getState().moreError, 'offline');
  session.retry();
  assert.equal(calls[2].offset, 4);
});

test('an aborted request is silent, and flush skips the wait', async () => {
  const { session, calls, timers, flushPromises } = harness();
  session.setQuery('tea');
  session.flush();
  assert.equal(timers.size, 0);
  assert.equal(calls.length, 1);
  calls[0].reject(new DOMException('gone', 'AbortError'));
  await flushPromises();
  assert.equal(session.getState().status, 'pending');
});

test('dispose stops everything and a later query starts afresh', async () => {
  const { session, calls, tick } = harness();
  session.setQuery('tea');
  tick();
  session.dispose();
  assert.equal(calls[0].signal.aborted, true);
  session.setQuery('tea');
  tick();
  assert.equal(calls.length, 2);
});

test('subscribers hear each change', () => {
  const { session } = harness();
  let heard = 0;
  const off = session.subscribe(() => { heard += 1; });
  session.setQuery('tea');
  off();
  session.setQuery('');
  assert.equal(heard, 1);
});

test('merging keeps the query first among the highlight terms', () => {
  const state = { ...IDLE_SEARCH, query: 'ran', status: 'pending' };
  const next = mergeSearchPage(state, page([1], false, { terms: ['run', 'RAN'] }), 0);
  assert.deepEqual(next.terms, ['ran', 'run']);
  assert.deepEqual(termsOf('  Tea ', ['tea', '', null, 'teas']), ['Tea', 'teas']);
});

test('highlights split text case-insensitively, longest term first, with regex characters literal', () => {
  assert.deepEqual(highlightParts('Run, runner, RUN!', ['run', 'runner']), [
    { text: 'Run', hit: true }, { text: ', ', hit: false }, { text: 'runner', hit: true },
    { text: ', ', hit: false }, { text: 'RUN', hit: true }, { text: '!', hit: false },
  ]);
  assert.deepEqual(highlightParts('a (b) c', ['(b)']), [
    { text: 'a ', hit: false }, { text: '(b)', hit: true }, { text: ' c', hit: false },
  ]);
  assert.deepEqual(highlightParts('plain', []), [{ text: 'plain', hit: false }]);
  assert.deepEqual(highlightParts('', ['x']), []);
});

test('a snippet is cut so its first match shows on one line', () => {
  const long = 'The morning was quiet and the street was empty when she finally ordered a cup of green tea.';
  const focused = focusSnippet(long, ['tea']);
  assert.ok(focused.startsWith('…'));
  assert.ok(focused.includes('tea'));
  assert.ok(focused.indexOf('tea') <= 30);
  assert.equal(focusSnippet('green tea is nice', ['tea']), 'green tea is nice');
  assert.equal(focusSnippet('  no   match here ', ['tea']), 'no match here');
  assert.equal(focusSnippet('', ['tea']), '');
});

test('base forms highlight only as whole words, in any script', () => {
  // "went" -> "go": not inside "good" or "ago", but on its own (any case).
  assert.deepEqual(highlightParts('Go, good ago, go!', ['went'], ['go']).filter(part => part.hit).map(part => part.text), ['Go', 'go']);
  assert.deepEqual(highlightParts('café go', [], ['go']).filter(part => part.hit).map(part => part.text), ['go']);
  assert.deepEqual(highlightParts('고양이 go', ['고양'], []).filter(part => part.hit).map(part => part.text), ['고양']);
  const long = 'Good morning, it was a good day ago and then we decided to go to the beach.';
  const focused = focusSnippet(long, ['went'], { words: ['go'] });
  assert.ok(focused.startsWith('…'));
  assert.ok(focused.includes(' go to'));
  assert.equal(focusSnippet('a good day', ['went'], { words: ['go'] }), 'a good day');
});

test('"더 찾기" sends back how page 1 was ranked, and a page that adds nothing ends the list', async () => {
  const { session, calls, tick, flushPromises } = harness();
  session.setQuery('tea');
  tick();
  assert.equal('semantic' in calls[0], false);
  calls[0].resolve(page([1, 2, 3, 4], true, { semantic: true, queryVector: 'VEC', words: ['tea'] }));
  await flushPromises();
  session.loadMore();
  assert.equal(calls[1].semantic, true);
  assert.equal(calls[1].queryVector, 'VEC');
  // The server says more, but every row is one already shown.
  calls[1].resolve(page([3, 4], true, { semantic: true }));
  await flushPromises();
  const state = session.getState();
  assert.equal(state.hasMore, false);
  assert.equal(state.queryVector, 'VEC', 'page 1 ranking is kept');
});

test('an exact-only first page keeps later pages exact-only', async () => {
  const { session, calls, tick, flushPromises } = harness();
  session.setQuery('tea');
  tick();
  calls[0].resolve(page([1, 2, 3, 4], true, { semantic: false, queryVector: null }));
  await flushPromises();
  session.loadMore();
  assert.equal(calls[1].semantic, false);
  assert.equal(calls[1].queryVector, null);
});

test('a pasted paragraph is searched by its first 200 characters', () => {
  const { session, calls, tick } = harness();
  session.setQuery(`  ${'long sentence '.repeat(40)}`);
  tick();
  assert.ok(calls[0].query.length <= 200);
  assert.equal(calls[0].query, calls[0].query.trim());
});

test('back online, a search that failed for the connection asks again by itself', async () => {
  const { session, calls, tick, flushPromises } = harness();
  session.setQuery('tea');
  tick();
  calls[0].reject(Object.assign(new Error('x'), { kind: 'offline' }));
  await flushPromises();
  session.reconnect();
  assert.equal(calls.length, 2);
  calls[1].resolve(page([1, 2, 3, 4], true));
  await flushPromises();
  session.loadMore();
  calls[2].reject(Object.assign(new Error('x'), { kind: 'offline' }));
  await flushPromises();
  session.reconnect();
  assert.equal(calls.length, 4);
  assert.equal(calls[3].offset, 4);
  // Other failures wait for a tap.
  calls[3].reject(Object.assign(new Error('x'), { kind: 'quota' }));
  await flushPromises();
  session.reconnect();
  assert.equal(calls.length, 4);
});
