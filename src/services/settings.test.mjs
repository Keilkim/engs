import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const ROW_CAP = 1000; // PostgREST max-rows: a read never returns more than this
const owner = { userId: 'a' };
let scope;
let rows;
let deletes;
let dropDeletes;
let beforeDelete;
const analysis = value => JSON.stringify(value);
const mocks = {
  captureSessionScope: async () => scope,
  assertSessionScope: captured => { if (captured !== scope) throw new DOMException('Changed', 'AbortError'); },
  storagePathFromPublicUrl: () => null,
  clearSourceCaptionsCache() {},
  removeUserStorageFiles: async () => {},
  supabase: { from(table) {
    assert.equal(table, 'annotations');
    const q = { filters: [], mutation: null, limit: Infinity };
    const query = {
      select() { return query; }, order() { return query; },
      eq(key, value) { q.filters.push(row => row[key] === value); return query; },
      gt(key, value) { q.filters.push(row => row[key] > value); return query; },
      in(key, values) { q.filters.push(row => values.includes(row[key])); return query; },
      ilike(key, pattern) {
        const needle = pattern.replace(/^%|%$/g, '').toLowerCase();
        q.filters.push(row => String(row[key]).toLowerCase().includes(needle));
        return query;
      },
      limit(n) { q.limit = n; return query; },
      delete() { q.mutation = 'delete'; return query; },
      then(resolve) {
        const hit = rows.filter(row => q.filters.every(f => f(row))).sort((x, y) => x.id - y.id);
        if (q.mutation !== 'delete') {
          return Promise.resolve({ data: hit.slice(0, Math.min(q.limit, ROW_CAP)), error: null }).then(resolve);
        }
        deletes += 1;
        beforeDelete?.();
        const hit2 = rows.filter(row => q.filters.every(f => f(row)));
        const removed = dropDeletes ? [] : hit2;
        rows = rows.filter(row => !removed.includes(row));
        return Promise.resolve({ data: removed.map(({ id }) => ({ id })), error: null }).then(resolve);
      },
    };
    return query;
  } },
};
globalThis.__settingsMocks = mocks;
const bundle = await build({ entryPoints: [fileURLToPath(new URL('./settings.js', import.meta.url))], bundle: true,
  write: false, format: 'esm', platform: 'node', logLevel: 'silent', plugins: [{ name: 'settings-boundaries', setup(builder) {
    builder.onResolve({ filter: /^(\.\/supabase|\.\/source|\.\/sessionScope|\.\.\/lib\/storageCleanup)$/ }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const { supabase, captureSessionScope, assertSessionScope, storagePathFromPublicUrl, clearSourceCaptionsCache, removeUserStorageFiles } = globalThis.__settingsMocks;' }));
  } }] });
const { resetVocabulary, resetGrammar } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
delete globalThis.__settingsMocks;

function seed(list) {
  scope = owner; deletes = 0; dropDeletes = false; beforeDelete = null;
  rows = list.map((row, i) => ({ id: i + 1, user_id: 'a', type: 'highlight', ...row }));
}

test('vocabulary reset removes every word even past the server row cap', async () => {
  seed([
    ...Array.from({ length: 1500 }, () => ({ ai_analysis_json: null })), // pen strokes
    ...Array.from({ length: 1200 }, (_, i) => ({ ai_analysis_json: analysis({ isVocabulary: true, word: `w${i}` }) })),
    { ai_analysis_json: analysis({ type: 'grammar' }) },
    { user_id: 'b', ai_analysis_json: analysis({ isVocabulary: true }) },
  ]);
  assert.equal(await resetVocabulary(), 1200);
  assert.equal(rows.some(row => row.user_id === 'a' && row.ai_analysis_json?.includes('isVocabulary')), false);
  assert.equal(rows.length, 1502);
});

test('grammar reset deletes only top-level grammar analyses that the server filter narrowed to', async () => {
  seed([
    { ai_analysis_json: analysis({ type: 'grammar', pattern: 'p' }) },
    { ai_analysis_json: analysis({ isVocabulary: true, examples: [{ type: 'grammar' }] }) },
    { type: 'pen', ai_analysis_json: analysis({ type: 'grammar' }) },
  ]);
  assert.equal(await resetGrammar(), 1);
  assert.equal(rows.length, 2);
});

test('nothing to delete reports zero without issuing deletes', async () => {
  seed([{ ai_analysis_json: null }]);
  assert.equal(await resetVocabulary(), 0);
  assert.equal(deletes, 0);
});

test('a delete that silently removes nothing fails instead of reporting success', async () => {
  seed([{ ai_analysis_json: analysis({ isVocabulary: true }) }]);
  dropDeletes = true;
  await assert.rejects(resetVocabulary(), /일부는 지우지 못했어요/);
});

test('a word deleted elsewhere between the read and the delete is not a failure', async () => {
  seed(Array.from({ length: 450 }, (_, i) => ({ ai_analysis_json: analysis({ isVocabulary: true, word: `w${i}` }) })));
  // Another tab removes one selected word after this page was read.
  beforeDelete = () => { if (deletes === 1) rows = rows.filter(row => row.id !== 2); };
  assert.equal(await resetVocabulary(), 449);
  assert.equal(rows.length, 0);
});

test('an account change mid-reset stops before deleting', async () => {
  seed([{ ai_analysis_json: analysis({ isVocabulary: true }) }]);
  const reset = resetVocabulary();
  scope = { userId: 'b' };
  await assert.rejects(reset, { name: 'AbortError' });
  assert.equal(deletes, 0);
});
