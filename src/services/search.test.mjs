import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const USER = 'u1';
const scope = { userId: USER, signal: new AbortController().signal };
let world;

function query(table) {
  const call = { table, filters: [], columns: '' };
  world.calls.push(call);
  const result = () => world.answer(call);
  const chain = {
    select(columns) { call.columns = columns; return chain; },
    eq(column, value) { call.filters.push([column, value]); return chain; },
    order() { return chain; },
    range(from, to) { call.range = [from, to]; return chain; },
    abortSignal() { return chain; },
    maybeSingle() { call.single = true; return chain; },
    then(resolve, reject) { return Promise.resolve(result()).then(resolve, reject); },
  };
  return chain;
}

globalThis.__searchMocks = {
  supabase: { from: query },
  apiFetch: (...args) => world.fetch(...args),
  captureSessionScope: async () => scope,
  assertSessionScope: () => {},
  noteSourceChange: (...args) => world.patches.push(args),
  peekHomeCache: () => world.cache,
};
const bundle = await build({
  stdin: { contents: "export * from './search.js';", resolveDir: new URL('.', import.meta.url).pathname, loader: 'js' },
  bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{ name: 'search-boundaries', setup(builder) {
    builder.onResolve({ filter: /^\.\/(supabase|apiFetch|sessionScope|homeCache\.js)$/ }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
      contents: 'export const { supabase, apiFetch, captureSessionScope, assertSessionScope, noteSourceChange, peekHomeCache } = globalThis.__searchMocks;',
      loader: 'js',
    }));
  } }],
});
const search = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

function reset(overrides = {}) {
  world = {
    calls: [],
    patches: [],
    cache: null,
    answer: () => ({ data: [], error: null }),
    fetch: async () => new Response(JSON.stringify({ results: [], hasMore: false }), { status: 200 }),
    ...overrides,
  };
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

test('a search page is normalized to what the screen reads', async () => {
  reset({
    fetch: async (path, init) => {
      assert.equal(path, '/api/search');
      assert.deepEqual(JSON.parse(init.body), { query: 'tea', offset: 4, pinnedOnly: true });
      return json({ results: [{ sourceId: 7, exact: true, score: 0.9, snippet: '  green\n tea  ' }, { nope: 1 }, { sourceId: '8' }], hasMore: true, terms: ['teas', 3], words: ['tea', null] });
    },
  });
  const page = await search.searchSources({ query: 'tea', offset: 4, pinnedOnly: true });
  assert.deepEqual(page, {
    results: [
      { sourceId: '7', exact: true, score: 0.9, snippet: 'green tea' },
      { sourceId: '8', exact: false, score: null, snippet: '' },
    ],
    hasMore: true,
    terms: ['teas'],
    words: ['tea'],
    semantic: false,
    queryVector: null,
  });
});

test('a later page carries the first page\'s ranking; a pasted paragraph is cut to the limit', async () => {
  const bodies = [];
  reset({ fetch: async (_path, init) => { bodies.push(JSON.parse(init.body)); return json({ results: [], semantic: true, queryVector: 'AAAA' }); } });
  const first = await search.searchSources({ query: `  ${'word '.repeat(80)}` });
  assert.equal(first.semantic, true);
  assert.equal(first.queryVector, 'AAAA');
  assert.equal(bodies[0].query.length <= 200, true);
  assert.equal(bodies[0].query, bodies[0].query.trim());
  assert.equal('semantic' in bodies[0], false);
  await search.searchSources({ query: 'tea', offset: 4, semantic: true, queryVector: 'AAAA' });
  assert.deepEqual(bodies[1], { query: 'tea', offset: 4, pinnedOnly: false, semantic: true, queryVector: 'AAAA' });
  await search.searchSources({ query: 'tea', offset: 4, semantic: false, queryVector: 'AAAA' });
  assert.deepEqual(bodies[2], { query: 'tea', offset: 4, pinnedOnly: false, semantic: false });
});

test('failures carry a kind the screen can word', async () => {
  reset({ fetch: async () => json({ error: '한도', code: 'quota_exceeded' }, 429) });
  await assert.rejects(search.searchSources({ query: 'x' }), err => err.kind === 'quota' && err.status === 429);
  reset({ fetch: async () => json({ error: 'login' }, 401) });
  await assert.rejects(search.searchSources({ query: 'x' }), err => err.kind === 'auth');
  reset({ fetch: async () => new Response('oops', { status: 500 }) });
  await assert.rejects(search.searchSources({ query: 'x' }), err => err.kind === 'error');
  reset({ fetch: async () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(search.searchSources({ query: 'x' }), err => err.kind === 'offline');
  reset({ fetch: async () => { throw new DOMException('gone', 'AbortError'); } });
  await assert.rejects(search.searchSources({ query: 'x' }), err => err.name === 'AbortError');
  assert.equal(search.searchErrorKind(400, { code: 'AUTH_REQUIRED' }), 'auth');
  assert.equal(search.searchErrorKind(503, null), 'error');
  // The query itself: trying again the same way cannot help.
  assert.equal(search.searchErrorKind(400, { code: 'query_too_long' }), 'query');
  assert.equal(search.searchErrorKind(400, { code: 'empty_query' }), 'query');
});

test('the index rows load into a shared snapshot; an unreadable table gives null', async () => {
  const done = { content_hash: 'h', summary: 's', index_version: 1 };
  reset({ answer: () => ({ data: [
    { source_id: 1, original_title: 'scan.pdf', ...done },
    { source_id: 2, original_title: null, ...done },
    // Unfinished: a typed-title stub, a failed description, an older index version.
    { source_id: 3, original_title: 'Typed', content_hash: null, summary: null, index_version: null },
    { source_id: 4, original_title: null, ...done, summary: null },
    { source_id: 5, original_title: null, ...done, index_version: 0 },
  ], error: null }) });
  let heard = 0;
  const off = search.subscribeSearchMeta(() => { heard += 1; });
  const meta = await search.loadSearchMeta();
  off();
  assert.deepEqual([...meta.indexed], ['1', '2']);
  assert.deepEqual([...meta.originals], [['1', 'scan.pdf'], ['3', 'Typed']]);
  assert.match(world.calls[0].columns, /content_hash/);
  assert.equal(search.peekSearchMeta(USER), meta);
  assert.equal(search.peekSearchMeta('someone-else'), null);
  assert.equal(heard, 1);
  assert.deepEqual(world.calls[0].filters, [['user_id', USER]]);

  reset({ answer: () => ({ data: null, error: { code: 'PGRST205', message: 'missing table' } }) });
  assert.equal(await search.loadSearchMeta(), null);
});

test('indexing patches a title the server changed, once per source at a time', async () => {
  let posts = 0;
  let release;
  reset({
    cache: { sources: [{ id: 5, title: 'IMG_0042.jpg' }] },
    fetch: async (path, init) => {
      posts += 1;
      assert.equal(path, '/api/index-source');
      assert.deepEqual(JSON.parse(init.body), { sourceId: 5, autoTitle: true });
      await new Promise(resolve => { release = resolve; });
      return json({ ok: true });
    },
    answer: call => (call.table === 'sources'
      ? { data: { title: 'A walk by the river' }, error: null }
      : { data: { original_title: 'IMG_0042.jpg', content_hash: 'h', summary: 's', index_version: 1 }, error: null }),
  });
  await search.loadSearchMeta();
  const first = search.indexSource(5, { autoTitle: true });
  const second = search.indexSource('5', { autoTitle: true });
  await new Promise(resolve => setImmediate(resolve));
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(posts, 1);
  assert.deepEqual(a, { title: 'A walk by the river', originalTitle: 'IMG_0042.jpg', complete: true });
  assert.equal(a, b);
  assert.deepEqual(world.patches, [[USER, '5', { title: 'A walk by the river' }]]);
  assert.equal(search.peekSearchMeta(USER).originals.get('5'), 'IMG_0042.jpg');
  assert.equal(search.peekSearchMeta(USER).indexed.has('5'), true);
});

test('a title choice or a text change runs again after the run in flight; plain repeats join it', async () => {
  const bodies = [];
  const releases = [];
  reset({
    fetch: async (_path, init) => {
      bodies.push(JSON.parse(init.body));
      await new Promise(resolve => { releases.push(resolve); });
      return json({ ok: true });
    },
    answer: call => (call.table === 'sources' ? { data: { title: 'T' }, error: null } : { data: null, error: null }),
  });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  // A text change (no title choice) is in flight when the add flow's call arrives.
  const refresh = search.indexSource(9, { refresh: true });
  await tick();
  const typed = search.indexSource(9, { autoTitle: false });
  const backfill = search.indexSource(9);
  const again = search.indexSource(9, { refresh: true });
  await tick();
  assert.deepEqual(bodies, [{ sourceId: 9 }]);
  releases.shift()();
  await refresh;
  await tick();
  // The typed title is sent; the back-fill and the second refresh join that queued run.
  assert.deepEqual(bodies, [{ sourceId: 9 }, { sourceId: 9, autoTitle: false }]);
  releases.shift()();
  const results = await Promise.all([typed, backfill, again]);
  assert.equal(bodies.length, 2);
  assert.equal(results[0], results[1]);
  assert.equal(results[0].complete, false);
});

test('an unchanged title is not patched', async () => {
  reset({
    cache: { sources: [{ id: 6, title: 'Same' }] },
    fetch: async (_path, init) => {
      // A back-fill call leaves autoTitle out; the server decides.
      assert.deepEqual(JSON.parse(init.body), { sourceId: 6 });
      return json({ ok: true, skipped: true });
    },
    answer: call => (call.table === 'sources' ? { data: { title: 'Same' }, error: null } : { data: null, error: null }),
  });
  await search.indexSource(6);
  assert.deepEqual(world.patches, []);
});
