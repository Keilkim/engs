import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const USER = '11111111-1111-4111-8111-111111111111';
globalThis.__searchBackfillMocks = {
  indexSource: () => { throw new Error('the test passes index'); },
  loadSearchMeta: () => { throw new Error('the test passes loadMeta'); },
  peekHomeCache: () => null,
};
const bundle = await build({
  entryPoints: [fileURLToPath(new URL('./searchBackfill.js', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{ name: 'search-backfill-boundaries', setup(builder) {
    builder.onResolve({ filter: /services\/search$|services\/homeCache$/ }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
      contents: 'export const { indexSource, loadSearchMeta, peekHomeCache } = globalThis.__searchBackfillMocks;',
      loader: 'js',
    }));
  } }],
});
const {
  runSearchBackfill, chooseSearchBackfill, activeSearchSkips, SEARCH_BACKFILL_PER_VISIT, SEARCH_BACKFILL_SKIP_MS,
} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const idle = async signal => signal?.throwIfAborted();
const rows = ids => ids.map(id => ({ id }));

function world({ sources, indexed = [], fail = {}, skips = {}, meta = 'ok' }) {
  const calls = [];
  let stored = { ...skips };
  return {
    calls,
    get stored() { return stored; },
    options: {
      idle,
      listSources: () => rows(sources),
      loadMeta: async () => (meta === 'ok' ? { userId: USER, indexed: new Set(indexed.map(String)), originals: new Map() } : null),
      index: async (id, options) => {
        calls.push([id, options.autoTitle]);
        if (fail[id]) throw fail[id];
      },
      readSkips: () => stored,
      writeSkips: (_user, next) => { stored = next; },
      now: () => 10_000,
    },
  };
}

test('a visit indexes a couple of unindexed sources, newest first, one at a time', async () => {
  const w = world({ sources: [9, 8, 7, 6, 5], indexed: [8] });
  const done = await runSearchBackfill(USER, new AbortController().signal, w.options);
  assert.equal(SEARCH_BACKFILL_PER_VISIT, 2);
  assert.deepEqual(done, ['9', '7']);
  assert.deepEqual(w.calls, [['9', undefined], ['7', undefined]]);
});

test('without the index table (or its rows) nothing is attempted', async () => {
  const w = world({ sources: [3, 2, 1], meta: 'missing' });
  assert.deepEqual(await runSearchBackfill(USER, null, w.options), []);
  assert.equal(w.calls.length, 0);
});

test('a failing source is set aside and the next one is still tried', async () => {
  const w = world({ sources: [3, 2, 1], fail: { 3: new Error('no text') } });
  const done = await runSearchBackfill(USER, null, w.options);
  assert.deepEqual(done, ['2']);
  assert.deepEqual(Object.keys(w.stored), ['3']);
  // The next visit skips it while the skip lasts.
  const again = world({ sources: [3, 2, 1], indexed: [2], skips: w.stored });
  assert.deepEqual(await runSearchBackfill(USER, null, again.options), ['1']);
});

test('a run that leaves the index unfinished is set aside too, so it is not redone every visit', async () => {
  const w = world({ sources: [3, 2, 1] });
  w.options.index = async id => { w.calls.push([id]); return { complete: id !== '3' }; };
  assert.deepEqual(await runSearchBackfill(USER, null, w.options), ['3', '2']);
  assert.deepEqual(Object.keys(w.stored), ['3']);
});

test('offline, quota and sign-out end the visit instead of marking sources', async () => {
  for (const kind of ['offline', 'quota', 'auth']) {
    const w = world({ sources: [3, 2, 1], fail: { 3: Object.assign(new Error(kind), { kind }) } });
    assert.deepEqual(await runSearchBackfill(USER, null, w.options), []);
    assert.equal(w.calls.length, 1);
    assert.deepEqual(w.stored, {});
  }
});

test('a busy or unconfigured server ends the visit without setting the source aside', async () => {
  for (const code of ['busy', 'timeout', 'not_configured']) {
    const w = world({ sources: [3, 2, 1], fail: { 3: Object.assign(new Error(code), { kind: 'error', code }) } });
    assert.deepEqual(await runSearchBackfill(USER, null, w.options), []);
    assert.equal(w.calls.length, 1);
    assert.deepEqual(w.stored, {});
  }
});

test('an abort stops the run between sources', async () => {
  const controller = new AbortController();
  const w = world({ sources: [3, 2, 1] });
  w.options.index = async id => { w.calls.push([id]); controller.abort(); };
  await assert.rejects(runSearchBackfill(USER, controller.signal, w.options));
  assert.equal(w.calls.length, 1);
});

test('choosing and skip expiry are pure', () => {
  assert.deepEqual(chooseSearchBackfill(rows([5, 4, 3]), new Set(['4']), { 5: 1 }), ['3']);
  assert.deepEqual(chooseSearchBackfill(null, new Set(), {}), []);
  assert.deepEqual(activeSearchSkips({ a: 100, b: 100 + SEARCH_BACKFILL_SKIP_MS, c: 'x' }, 100 + SEARCH_BACKFILL_SKIP_MS), { b: 100 + SEARCH_BACKFILL_SKIP_MS });
});
