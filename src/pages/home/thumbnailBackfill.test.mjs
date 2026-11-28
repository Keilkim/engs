import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const USER = '11111111-1111-4111-8111-111111111111';
let world;
globalThis.__backfillMocks = {
  async findLegacyThumbnailIds(limit) { world.calls.push(['find', limit]); return world.legacy.slice(0, limit); },
  async readLegacyPreview(id) {
    world.calls.push(['read', id]);
    if (world.readFails?.has(id)) throw new Error('offline');
    return world.previews[id] ?? null;
  },
  async replaceLegacyThumbnail(id, from, blob) { world.calls.push(['replace', id, from, blob.type]); return `https://x/${id}.webp`; },
  makeThumbnailBlob: () => { throw new Error('the test passes makeBlob'); },
};
const bundle = await build({
  entryPoints: [fileURLToPath(new URL('./thumbnailBackfill.js', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{ name: 'backfill-boundaries', setup(builder) {
    builder.onResolve({ filter: /services\/source$|modals\/sourceHelpers$/ }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
      contents: 'export const { findLegacyThumbnailIds, readLegacyPreview, replaceLegacyThumbnail, makeThumbnailBlob } = globalThis.__backfillMocks;',
      loader: 'js',
    }));
  } }],
});
const { runThumbnailBackfill, chooseBackfillIds, BACKFILL_PER_VISIT, BACKFILL_RECHECK_MS, BACKFILL_SKIP_MS, peekHomeCache, updateHomeCache } = await import(
  `data:text/javascript;base64,${Buffer.from(`${bundle.outputFiles[0].text}
export { peekHomeCache, updateHomeCache };`).toString('base64')}`);

const idle = async signal => signal?.throwIfAborted();
const makeBlob = async image => (image === 'data:broken' ? null : new Blob(['x'], { type: 'image/webp' }));

function setup(legacy, previews = {}) {
  world = { calls: [], legacy, previews };
  updateHomeCache(USER, () => ({ sources: [], thumbs: {}, review: null, backfill: { skip: {}, doneAt: null } }));
}

test('a visit replaces a few inline previews, newest first, one at a time', async () => {
  const ids = ['9', '8', '7', '6', '5', '4'];
  setup(ids, Object.fromEntries(ids.map(id => [id, { from: 'screenshot', image: `data:${id}` }])));
  await runThumbnailBackfill(USER, new AbortController().signal, { idle, makeBlob });
  const replaced = world.calls.filter(call => call[0] === 'replace').map(call => call[1]);
  assert.deepEqual(replaced, ids.slice(0, BACKFILL_PER_VISIT));
  assert.ok(world.calls.every(call => call[0] !== 'replace' || call[3] === 'image/webp'));
});

test('failures skip only that row, for a while, and later visits reach the rows behind it', async () => {
  setup(['3', '2', '1'], { 3: { from: 'thumbnail', image: 'data:broken' }, 1: { from: 'screenshot', image: 'data:1' } });
  world.readFails = new Set(['2']);
  let now = 1000;
  await runThumbnailBackfill(USER, null, { idle, makeBlob, now: () => now });
  assert.deepEqual(Object.keys(peekHomeCache(USER).backfill.skip).sort(), ['2', '3']);
  assert.deepEqual(world.calls.filter(call => call[0] === 'replace').map(call => call[1]), ['1']);
  // Skipped rows widen the lookup so they cannot hide the rest.
  world.calls = [];
  world.legacy = ['3', '2', '0'];
  world.previews = { 0: { from: 'screenshot', image: 'data:0' } };
  await runThumbnailBackfill(USER, null, { idle, makeBlob, now: () => now });
  assert.deepEqual(world.calls[0], ['find', BACKFILL_PER_VISIT + 2]);
  assert.deepEqual(world.calls.filter(call => call[0] === 'replace').map(call => call[1]), ['0']);
  // After the skip period they are tried again.
  now += BACKFILL_SKIP_MS;
  world.calls = [];
  world.readFails = null;
  world.legacy = ['3', '2'];
  await runThumbnailBackfill(USER, null, { idle, makeBlob, now: () => now });
  assert.deepEqual(world.calls.filter(call => call[0] === 'read').map(call => call[1]), ['3', '2']);
  assert.deepEqual(chooseBackfillIds(['3', '2', '1'], ['2'], 2), ['3', '1']);
});

test('nothing left marks the account done for a day; an abort stops before the next row', async () => {
  setup([]);
  let now = 5000;
  await runThumbnailBackfill(USER, null, { idle, makeBlob, now: () => now });
  assert.equal(peekHomeCache(USER).backfill.doneAt, 5000);
  world.calls = [];
  await runThumbnailBackfill(USER, null, { idle, makeBlob, now: () => now + BACKFILL_RECHECK_MS - 1 });
  assert.deepEqual(world.calls, []);

  setup(['2', '1'], { 2: { from: 'screenshot', image: 'data:2' }, 1: { from: 'screenshot', image: 'data:1' } });
  const controller = new AbortController();
  const stopAfterFirst = async signal => {
    if (world.calls.some(call => call[0] === 'replace')) controller.abort();
    signal?.throwIfAborted();
  };
  await assert.rejects(runThumbnailBackfill(USER, controller.signal, { idle: stopAfterFirst, makeBlob }), { name: 'AbortError' });
  assert.deepEqual(world.calls.filter(call => call[0] === 'replace').map(call => call[1]), ['2']);
  assert.deepEqual(peekHomeCache(USER).backfill.skip, {});
});

test('rows left only on the skip list are not "nothing left", and a later find clears done', async () => {
  setup(['3'], { 3: { from: 'thumbnail', image: 'data:broken' } });
  let now = 1000;
  await runThumbnailBackfill(USER, null, { idle, makeBlob, now: () => now });
  assert.deepEqual(Object.keys(peekHomeCache(USER).backfill.skip), ['3']);
  await runThumbnailBackfill(USER, null, { idle, makeBlob, now: () => now });
  assert.equal(peekHomeCache(USER).backfill.doneAt, null);

  // A row that turns inline after the account was marked done clears the mark.
  updateHomeCache(USER, entry => ({ ...entry, backfill: { skip: {}, doneAt: 1 } }));
  world.legacy = ['5'];
  world.previews = { 5: { from: 'thumbnail', image: 'data:5' } };
  now = 1 + BACKFILL_RECHECK_MS;
  await runThumbnailBackfill(USER, null, { idle, makeBlob, now: () => now });
  assert.equal(peekHomeCache(USER).backfill.doneAt, null);
  assert.deepEqual(world.calls.filter(call => call[0] === 'replace').map(call => call[1]), ['5']);
});
