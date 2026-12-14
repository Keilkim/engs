import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createSessionScopeTracker } from '../utils/sessionScope.js';

const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const STORAGE_ROOT = 'https://project.example/storage/v1/object/public/sources/';
const tracker = createSessionScopeTracker();
let active;

function source(id, patch = {}) {
  return { id, user_id: OWNER, type: 'image', file_path: `${STORAGE_ROOT}${OWNER}/${id}.png`, captions_data: { segments: [{ text: `caption ${id}` }] }, ...patch };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function query(table) {
  const descriptor = { kind: 'query', table, operation: 'select', columns: '*', filters: [] };
  let execution;
  const matches = row => descriptor.filters.every(([kind, column, value]) => {
    if (column === 'youtube_data->>video_id') return row.youtube_data?.video_id === value;
    if (column === 'captions_data->>timingVersion') return (row.captions_data?.timingVersion?.toString() ?? null) === value;
    if (column === 'captions_data->whisper->>createdAt') return (row.captions_data?.whisper?.createdAt ?? null) === value;
    if (column === 'captions_data->>language') return row.captions_data?.language === value;
    if (kind === 'not' && column === 'captions_data->segments->0') return row.captions_data?.segments?.[0] != null;
    if (kind === 'in') return value.some(item => String(row[column]) === String(item));
    if (kind === 'is') return (row[column] ?? null) === value;
    if (kind === 'like') return typeof row[column] === 'string' && row[column].startsWith(value.replace(/%$/, ''));
    return String(row[column]) === String(value);
  });
  async function execute() {
    const fixture = active;
    fixture.calls.push(structuredClone(descriptor));
    const failure = fixture.failQuery?.(descriptor);
    if (failure) return { data: null, error: new Error(failure) };
    let rows = fixture.tables[table].filter(matches);
    if (descriptor.order) rows.sort((a, b) => a[descriptor.order] - b[descriptor.order]);
    if (descriptor.operation === 'select' && descriptor.columns.startsWith('id, title')) {
      rows = rows.map(row => ({ ...row, video_id: row.youtube_data?.video_id ?? null }));
    }
    if (descriptor.limit) rows = rows.slice(0, descriptor.limit);
    if (descriptor.range) rows = rows.slice(descriptor.range[0], descriptor.range[1] + 1);
    const snapshot = structuredClone(rows);
    if (descriptor.operation === 'delete') {
      if (!fixture.ignoreDeletes) fixture.tables[table] = fixture.tables[table].filter(row => !rows.includes(row));
    } else if (descriptor.operation === 'update') {
      for (const row of rows) Object.assign(row, descriptor.updates);
    }
    if (descriptor.columns === 'captions_data' && fixture.holdCaptions) {
      fixture.captionStarted.resolve();
      await fixture.holdCaptions.promise;
    }
    if (fixture.afterQuery) await fixture.afterQuery(descriptor);
    if (descriptor.operation === 'update' && descriptor.requireOne && !rows.length) return { data: null, error: { code: 'PGRST116' } };
    const data = descriptor.operation === 'update' ? structuredClone(rows) : snapshot;
    return { data: descriptor.single ? data[0] || null : data, error: null };
  }
  const run = () => execution ||= execute();
  const builder = {
    select(columns = '*') { descriptor.columns = columns; return this; },
    delete() { descriptor.operation = 'delete'; return this; },
    update(updates) { descriptor.operation = 'update'; descriptor.updates = updates; return this; },
    eq(column, value) { descriptor.filters.push(['eq', column, value]); return this; },
    not(column, operator, value) { assert.equal(operator, 'is'); assert.equal(value, null); descriptor.filters.push(['not', column, value]); return this; },
    in(column, value) { descriptor.filters.push(['in', column, value]); return this; },
    is(column, value) { descriptor.filters.push(['is', column, value]); return this; },
    like(column, value) { descriptor.filters.push(['like', column, value]); return this; },
    order(column) { descriptor.order = column; return this; },
    limit(value) { descriptor.limit = value; return this; },
    range(from, to) { descriptor.range = [from, to]; return this; },
    abortSignal() { return this; }, // emulate a late transport result even after cancellation
    single() { descriptor.single = true; descriptor.requireOne = true; return run(); },
    maybeSingle() { descriptor.single = true; return run(); },
    then(resolve, reject) { return run().then(resolve, reject); },
  };
  return builder;
}

const storage = {
  getPublicUrl(path) { return { data: { publicUrl: `${STORAGE_ROOT}${path}` } }; },
  async list(prefix, options) {
    const fixture = active;
    fixture.calls.push({ kind: 'storage-list', prefix, options });
    if (fixture.storageListError) return { error: new Error('storage list unavailable') };
    const entries = new Map();
    for (const path of [...fixture.files].sort()) {
      if (!path.startsWith(`${prefix}/`)) continue;
      const rest = path.slice(prefix.length + 1);
      entries.set(rest.split('/')[0], { name: rest.split('/')[0], id: rest.includes('/') ? null : path });
    }
    return { data: [...entries.values()].slice(options.offset, options.offset + options.limit) };
  },
  async remove(paths) {
    const fixture = active;
    fixture.calls.push({ kind: 'storage-remove', paths });
    if (fixture.storageRemoveError) return { error: new Error('storage remove unavailable') };
    for (const path of paths) fixture.files.delete(path);
    return { data: [], error: null };
  },
};
const supabase = {
  from: query,
  storage: { from(bucket) { assert.equal(bucket, 'sources'); return storage; } },
  auth: { async getSession() { return { data: { session: { user: { id: tracker.getSnapshot().userId } } } }; } },
};
globalThis.__sourceLifecycleMocks = {
  supabase,
  uploadStorageObject: async (bucket, path, file) => {
    const fixture = active;
    fixture.calls.push({ kind: 'storage-upload', bucket, path, type: file.type });
    if (fixture.uploadError) throw new Error('upload unavailable');
    fixture.files.add(path);
  },
  captureSessionScope: async () => tracker.getSnapshot(),
  assertSessionScope: tracker.assertCurrent,
  subscribeSessionScope: tracker.subscribe,
};
const bundle = await build({
  stdin: {
    contents: "export * from './source'; export { resetAllSources } from './settings'; export * as homeCache from './homeCache';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{ name: 'mock-source-boundaries', setup(builder) {
    builder.onResolve({ filter: /^\.\/(supabase|sessionScope)$/ }, args => ({ path: args.path, namespace: 'source-test' }));
    builder.onLoad({ filter: /.*/, namespace: 'source-test' }, () => ({
      contents: 'export const { supabase, uploadStorageObject, captureSessionScope, assertSessionScope, subscribeSessionScope } = globalThis.__sourceLifecycleMocks;',
      loader: 'js',
    }));
  } }],
});
const { deleteSource, getSourceCaptions, getSavedYouTubeCaptions, updateSource, touchSource, getSavedExternalKeys, clearSourceCaptionsCache, storagePathFromPublicUrl, resetAllSources,
  getSources, getSourceThumbnails, thumbnailStoragePath, sourceStoragePaths, uploadThumbnail, findLegacyThumbnailIds, readLegacyPreview,
  replaceLegacyThumbnail, prefetchSource, getSource, VIDEO_SOURCE_COLUMNS, homeCache } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
delete globalThis.__sourceLifecycleMocks;

function fixture(rows = [source(1)]) {
  active = {
    calls: [],
    tables: { sources: rows, chat_logs: rows.map(row => ({ id: row.id, source_id: row.id, user_id: row.user_id })), annotations: [], review_items: [] },
    files: new Set(rows.flatMap(row => [row.file_path, row.thumbnail])
      .filter(url => typeof url === 'string' && url.startsWith(STORAGE_ROOT)).map(url => url.slice(STORAGE_ROOT.length))),
    captionStarted: deferred(),
  };
  tracker.updateUser(null);
  tracker.updateUser(OWNER);
  clearSourceCaptionsCache();
  return active;
}
const captionReads = f => f.calls.filter(call => call.kind === 'query' && call.columns === 'captions_data');
const mutations = f => f.calls.filter(call => call.kind === 'query' && call.operation === 'delete');

test('video import reuses only the active learner’s timed captions for this video and language', async () => {
  const saved = { type: 'youtube', youtube_data: { video_id: 'jNQXAC9IVRw', duration: 416 }, captions_data: { language: 'en', source: 'manual', segments: [{ start: 1, end: 3, text: 'Hello' }] } };
  const f = fixture([
    source(1, { ...saved, user_id: OTHER }),
    source(2, { ...saved, captions_data: { ...saved.captions_data, segments: [] } }),
    source(3, saved),
  ]);
  assert.equal((await getSavedYouTubeCaptions('jNQXAC9IVRw')).durationSec, 416);
  assert.equal(await getSavedYouTubeCaptions('jNQXAC9IVRw', 'fr'), null);
  assert.equal(await getSavedYouTubeCaptions('another-id'), null);
  f.tables.sources.pop();
  assert.equal(await getSavedYouTubeCaptions('jNQXAC9IVRw'), null);
});

test('source lookup failure leaves its file, row, and chat available for a retry', async () => {
  const f = fixture();
  f.failQuery = q => q.operation === 'select' && q.columns === 'type, file_path, thumbnail' ? 'lookup unavailable' : null;
  await assert.rejects(deleteSource('1'), /lookup unavailable/);
  assert.equal(f.files.size, 1);
  assert.equal(f.tables.sources.length, 1);
  assert.equal(f.tables.chat_logs.length, 1);
  assert.equal(mutations(f).length, 0);
});

test('storage removal failure preserves source and chat; retry completes deletion', async () => {
  const f = fixture();
  f.storageRemoveError = true;
  await assert.rejects(deleteSource('1'), /storage remove unavailable/);
  assert.equal(f.tables.sources.length, 1);
  assert.equal(f.tables.chat_logs.length, 1);
  assert.equal(mutations(f).length, 0);
  f.storageRemoveError = false;
  await deleteSource('1');
  assert.equal(f.tables.sources.length, 0);
  assert.equal(f.tables.chat_logs.length, 0);
  assert.equal(f.files.size, 0);
});

test('chat cleanup failure is surfaced before deleting the retryable source row', async () => {
  const f = fixture();
  f.failQuery = q => q.table === 'chat_logs' && q.operation === 'delete' ? 'chat unavailable' : null;
  await assert.rejects(deleteSource('1'), /chat unavailable/);
  assert.equal(f.tables.sources.length, 1);
  assert.equal(f.tables.chat_logs.length, 1);
  f.failQuery = null;
  await deleteSource('1');
  assert.equal(f.tables.sources.length, 0);
});

test('database deletion failure retains the source path and the next attempt can finish', async () => {
  const f = fixture();
  f.failQuery = q => q.table === 'sources' && q.operation === 'delete' ? 'source unavailable' : null;
  await assert.rejects(deleteSource('1'), /source unavailable/);
  assert.equal(f.tables.sources.length, 1);
  f.failQuery = null;
  await deleteSource('1');
  assert.equal(f.tables.sources.length, 0);
});

test('successful deletion invalidates a cached caption and does not serve deleted data', async () => {
  const f = fixture();
  assert.deepEqual(await getSourceCaptions(1), f.tables.sources[0].captions_data);
  await deleteSource('1');
  assert.equal(await getSourceCaptions(1), null);
  assert.equal(captionReads(f).length, 2);
});

test('a lookalike external storage URL is never sent to the local Storage remove API', async () => {
  for (const url of [
    `${STORAGE_ROOT.replace('project.example', 'external.example')}${OWNER}/1.png`,
    `https://external.example/?url=${STORAGE_ROOT}${OWNER}/1.png`,
    `https://project.example/storage/v1/object/public/sources-foreign/${OWNER}/1.png`,
  ]) {
    const f = fixture([source(1, { file_path: url })]);
    assert.equal(storagePathFromPublicUrl(url), null);
    await deleteSource('1');
    assert.equal(f.calls.some(call => call.kind === 'storage-remove'), false);
  }
});

test('concurrent caption reads share one query and use the cached result afterward', async () => {
  const f = fixture();
  f.holdCaptions = deferred();
  const first = getSourceCaptions(1);
  const second = getSourceCaptions('1');
  await f.captionStarted.promise;
  assert.equal(captionReads(f).length, 1);
  f.holdCaptions.resolve();
  assert.deepEqual(await first, await second);
  assert.deepEqual(await getSourceCaptions(1), f.tables.sources[0].captions_data);
  assert.equal(captionReads(f).length, 1);
});

test('account changes clear cached captions even for an identical source ID', async () => {
  const f = fixture([source(1), source(1, { user_id: OTHER, captions_data: { segments: [{ text: 'other account' }] } })]);
  assert.equal((await getSourceCaptions(1)).segments[0].text, 'caption 1');
  tracker.updateUser(OTHER);
  assert.equal((await getSourceCaptions(1)).segments[0].text, 'other account');
  assert.equal(captionReads(f).length, 2);
});

test('late captions from a previous account are rejected and cannot replace the next account cache', async () => {
  const f = fixture([source(1), source(1, { user_id: OTHER, captions_data: { segments: [{ text: 'new account' }] } })]);
  const hold = f.holdCaptions = deferred();
  const pending = getSourceCaptions(1);
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await f.captionStarted.promise;
  tracker.updateUser(OTHER);
  f.holdCaptions = null;
  assert.equal((await getSourceCaptions(1)).segments[0].text, 'new account');
  hold.resolve();
  await rejected;
  assert.equal((await getSourceCaptions(1)).segments[0].text, 'new account');
  assert.equal(captionReads(f).length, 2);
});

test('a completed caption repair cannot overwrite a newer transcript and reimports only reuse current rows', async () => {
  const before = { source: 'gemini', language: 'en', segments: [{ start: 110, end: 112, text: 'Hello' }] };
  const newer = { ...before, timingVersion: 2, segments: [{ start: 70, end: 72, text: 'Hello' }], originalSegments: before.segments };
  const f = fixture([source(1, { type: 'youtube', youtube_data: { video_id: 'jNQXAC9IVRw' }, captions_data: before })]);
  await updateSource('1', { captions_data: newer }, undefined, '*', before);
  await assert.rejects(updateSource('1', { captions_data: before }, undefined, '*', before), /자막이 변경/);
  assert.deepEqual(f.tables.sources[0].captions_data, newer);
  const copied = await getSavedYouTubeCaptions('jNQXAC9IVRw');
  assert.deepEqual(copied.segments, newer.segments);
  assert.equal(copied.originalSegments, undefined);
});

test('a source update invalidates an in-flight old caption response', async () => {
  const f = fixture();
  const hold = f.holdCaptions = deferred();
  const pending = getSourceCaptions(1);
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await f.captionStarted.promise;
  const updated = { segments: [{ text: 'updated captions' }] };
  await updateSource('1', { captions_data: updated });
  f.holdCaptions = null;
  assert.deepEqual(await getSourceCaptions(1), updated);
  hold.resolve();
  await rejected;
  assert.deepEqual(await getSourceCaptions(1), updated);
  assert.equal(captionReads(f).length, 2);
});

test('reset processes more than 200 source rows and orphan uploads without touching another user', async () => {
  const rows = Array.from({ length: 425 }, (_, i) => source(i + 1));
  rows.push(source(999, { user_id: OTHER, file_path: `${STORAGE_ROOT}${OTHER}/999.png` }));
  const f = fixture(rows);
  f.files.add(`${OWNER}/old/nested/orphan.pdf`);
  f.tables.annotations = [{ id: 500, user_id: OWNER }, { id: 600, user_id: OTHER }];
  f.tables.review_items = [{ id: 500, user_id: OWNER }, { id: 600, user_id: OTHER }];
  f.tables.chat_logs.push({ id: 500, source_id: null, user_id: OWNER });
  assert.equal(await resetAllSources(), true);
  assert.deepEqual(f.tables.sources.map(row => row.id), [999]);
  assert.deepEqual([...f.files], [`${OTHER}/999.png`]);
  for (const table of ['annotations', 'review_items', 'chat_logs']) {
    assert.ok(f.tables[table].length > 0);
    assert.ok(f.tables[table].every(row => row.user_id === OTHER));
  }
  const sourceDeletes = mutations(f).filter(call => call.table === 'sources');
  assert.deepEqual(sourceDeletes.map(call => call.filters.find(filter => filter[0] === 'in')[2].length), [200, 200, 25]);
});

test('reset Storage failures preserve database rows and surface the failure', async () => {
  for (const failure of ['storageListError', 'storageRemoveError']) {
    const f = fixture();
    f[failure] = true;
    await assert.rejects(resetAllSources(), /storage .* unavailable/);
    assert.equal(f.tables.sources.length, 1);
    assert.equal(mutations(f).length, 0);
    f[failure] = false;
    assert.equal(await resetAllSources(), true);
  }
});

test('reset source lookup and chat-delete failures never pretend reset succeeded', async () => {
  for (const failure of ['lookup', 'chat']) {
    const f = fixture();
    f.failQuery = q => failure === 'lookup'
      ? q.table === 'sources' && q.operation === 'select' ? 'lookup unavailable' : null
      : q.table === 'chat_logs' && q.operation === 'delete' ? 'chat unavailable' : null;
    await assert.rejects(resetAllSources(), /unavailable/);
    assert.equal(f.tables.sources.length, 1);
    f.failQuery = null;
    await resetAllSources();
    assert.equal(f.tables.sources.length, 0);
  }
});

test('reset detects a non-progressing database delete instead of looping indefinitely', async () => {
  const f = fixture();
  f.ignoreDeletes = true;
  await assert.rejects(resetAllSources(), /자료 삭제가 완료되지 않았어요/);
  assert.equal(mutations(f).filter(call => call.table === 'sources').length, 1);
});

test('reset reports failures in the final manual-data cleanup', async () => {
  const f = fixture([]);
  f.tables.annotations.push({ id: 1, user_id: OWNER });
  f.failQuery = q => q.table === 'annotations' ? 'annotation cleanup unavailable' : null;
  await assert.rejects(resetAllSources(), /annotation cleanup unavailable/);
  assert.equal(f.tables.annotations.length, 1);
});

test('opening a source stamps only last_accessed, scoped to its owner', async () => {
  const f = fixture([source(1), source(1, { user_id: OTHER })]);
  await touchSource(1);
  const [update] = f.calls.filter(call => call.operation === 'update');
  assert.deepEqual(Object.keys(update.updates), ['last_accessed']);
  assert.ok(update.filters.some(([, column, value]) => column === 'user_id' && value === OWNER));
  assert.ok(f.tables.sources[0].last_accessed);
  assert.equal(f.tables.sources[1].last_accessed, undefined);
});

test('a failed last_accessed stamp never throws into the viewer', async () => {
  const f = fixture();
  f.failQuery = q => q.operation === 'update' ? 'offline' : null;
  await touchSource(1);
});

test('small updates read back only the id unless the caller asks for more', async () => {
  const f = fixture();
  await updateSource('1', { pinned: true });
  await updateSource('1', { pinned: false }, undefined, 'id, pinned');
  assert.deepEqual(f.calls.filter(call => call.operation === 'update').map(call => call.columns), ['id', 'id, pinned']);
});

test('a video saved earlier as a page still counts as that video for discovery dedup', async () => {
  fixture([
    source(1, { type: 'screenshot', file_path: 'https://www.youtube.com/live/dQw4w9WgXcQ?si=x' }),
    source(2, { type: 'youtube', youtube_data: { video_id: 'abcdefghijk' } }),
    source(3, { type: 'screenshot', file_path: 'https://example.com/article' }),
  ]);
  const keys = await getSavedExternalKeys();
  assert.ok(keys.has('yt:dQw4w9WgXcQ'));
  assert.ok(keys.has('yt:abcdefghijk'));
  assert.ok([...keys].some(key => key.startsWith('web:')));
});

test('source lists read past the server row cap in pages', async () => {
  const rows = Array.from({ length: 1203 }, (_, i) => source(i + 1, { type: 'url', file_path: `https://example.com/${i + 1}` }));
  const f = fixture(rows);
  const keys = await getSavedExternalKeys();
  assert.equal(keys.size, 1203);
  assert.deepEqual(f.calls.filter(call => call.table === 'sources').map(call => call.range), [[0, 499], [500, 999], [1000, 1499]]);
});

const THUMB = `${STORAGE_ROOT}${OWNER}/thumbnails/1-abc.webp`;

test('thumbnail paths live in the account folder, typed by format, never guessable from input', () => {
  assert.equal(thumbnailStoragePath(OWNER, 'image/webp', 1700, 'n1'), `${OWNER}/thumbnails/1700-n1.webp`);
  assert.equal(thumbnailStoragePath(OWNER, 'image/jpeg', 1700, 'n1'), `${OWNER}/thumbnails/1700-n1.jpg`);
  assert.match(thumbnailStoragePath(OWNER, 'image/webp'), new RegExp(`^${OWNER}/thumbnails/\\d+-[0-9a-f-]{36}\\.webp$`));
  assert.throws(() => thumbnailStoragePath('../x', 'image/webp'), /account/);
  assert.throws(() => thumbnailStoragePath(OWNER, 'text/html'), /type/);
  assert.throws(() => thumbnailStoragePath(OWNER, 'image/webp', 1, '../../x'), /name/);
});

test('a source owns its uploaded file and its own-folder thumbnail, nothing else', () => {
  const file = `${STORAGE_ROOT}${OWNER}/doc.pdf`;
  assert.deepEqual(sourceStoragePaths({ type: 'pdf', file_path: file, thumbnail: THUMB }, OWNER),
    [`${OWNER}/doc.pdf`, `${OWNER}/thumbnails/1-abc.webp`]);
  // A web capture keeps the page URL in file_path; only the thumbnail is ours.
  assert.deepEqual(sourceStoragePaths({ type: 'screenshot', file_path: 'https://example.com/a', thumbnail: THUMB }, OWNER),
    [`${OWNER}/thumbnails/1-abc.webp`]);
  assert.deepEqual(sourceStoragePaths({ type: 'url', thumbnail: `${STORAGE_ROOT}${OTHER}/thumbnails/x.webp` }, OWNER), []);
  assert.deepEqual(sourceStoragePaths({ type: 'image', thumbnail: 'data:image/jpeg;base64,AAAA' }, OWNER), []);
  assert.deepEqual(sourceStoragePaths({ type: 'youtube', thumbnail: 'https://img.youtube.com/vi/x/hqdefault.jpg' }, OWNER), []);
});

test('deleting a source removes its thumbnail file with its upload, and a failure keeps both for a retry', async () => {
  const f = fixture([source(1, { thumbnail: THUMB }), source(2, { type: 'screenshot', file_path: 'https://example.com/p', thumbnail: THUMB.replace('1-abc', '2-def') })]);
  assert.equal(f.files.size, 3);
  f.storageRemoveError = true;
  await assert.rejects(deleteSource('1'), /storage remove unavailable/);
  assert.equal(f.files.size, 3);
  f.storageRemoveError = false;
  await deleteSource('1');
  await deleteSource('2');
  assert.equal(f.files.size, 0);
  assert.deepEqual(f.calls.filter(call => call.kind === 'storage-remove').at(-1).paths, [`${OWNER}/thumbnails/2-def.webp`]);
});

test('the library list reads text columns only, scoped to the owner, one request for concurrent callers', async () => {
  const f = fixture([source(1, { type: 'youtube', youtube_data: { video_id: 'abcdefghijk' } }), source(2)]);
  const [a, b] = await Promise.all([getSources(), getSources()]);
  assert.equal(a, b);
  const lists = f.calls.filter(call => call.table === 'sources' && call.operation === 'select');
  assert.equal(lists.length, 1);
  assert.doesNotMatch(lists[0].columns, /screenshot|thumbnail|pages|ocr_data|captions_data|content/);
  assert.ok(lists[0].filters.some(([kind, column, value]) => kind === 'eq' && column === 'user_id' && value === OWNER));
  assert.equal(a.find(row => row.id === 1).video_id, 'abcdefghijk');
  await getSources();
  assert.equal(f.calls.filter(call => call.table === 'sources').length, 2);
});

test('previews come only for the ids asked; inline screenshots are read only where no thumbnail exists', async () => {
  const f = fixture([
    source(1, { thumbnail: THUMB, screenshot: 'data:image/jpeg;base64,BIG' }),
    source(2, { thumbnail: null, screenshot: 'data:image/jpeg;base64,OLD' }),
    source(3, { thumbnail: null, screenshot: null }),
    source(4, { thumbnail: 'never-asked' }),
  ]);
  assert.deepEqual(await getSourceThumbnails([1, 2, 3, 99]), { 1: THUMB, 2: 'data:image/jpeg;base64,OLD', 3: null });
  const reads = f.calls.filter(call => call.table === 'sources');
  assert.deepEqual(reads.map(call => call.columns), ['id, thumbnail', 'id, screenshot']);
  assert.deepEqual(reads[1].filters.find(([kind]) => kind === 'in')[2], ['2', '3']);
  await assert.rejects(getSourceThumbnails(Array.from({ length: 51 }, (_, i) => i)), /At most/);
});

test('legacy backfill finds inline previews by id, replaces them, and keeps nothing when the row moved on', async () => {
  const f = fixture([
    source(1, { thumbnail: 'data:image/jpeg;base64,T' }),
    source(2, { thumbnail: null, screenshot: 'data:image/jpeg;base64,S' }),
    source(3, { thumbnail: THUMB, screenshot: 'data:image/jpeg;base64,S' }),
    source(4, { type: 'youtube', thumbnail: null, screenshot: 'https://img.youtube.com/vi/x/maxresdefault.jpg' }),
  ]);
  assert.deepEqual(await findLegacyThumbnailIds(), ['2', '1']);
  assert.ok(f.calls.filter(call => call.table === 'sources').every(call => call.columns === 'id'));
  assert.deepEqual(await readLegacyPreview(2), { from: 'screenshot', image: 'data:image/jpeg;base64,S' });
  assert.equal(await readLegacyPreview(3), null);

  const blob = new Blob(['x'], { type: 'image/webp' });
  const url = await replaceLegacyThumbnail(2, 'screenshot', blob);
  assert.match(url, new RegExp(`^${STORAGE_ROOT}${OWNER}/thumbnails/.+\\.webp$`));
  assert.equal(f.tables.sources[1].thumbnail, url);
  assert.equal(f.tables.sources[1].screenshot, 'data:image/jpeg;base64,S');

  // Another device already replaced it: the new upload is removed, the row is untouched.
  f.tables.sources[0].thumbnail = THUMB;
  const before = f.files.size;
  assert.equal(await replaceLegacyThumbnail(1, 'thumbnail', blob), null);
  assert.equal(f.tables.sources[0].thumbnail, THUMB);
  assert.equal(f.files.size, before);

  f.uploadError = true;
  await assert.rejects(replaceLegacyThumbnail(2, 'screenshot', blob), /upload unavailable/);
  assert.equal(f.files.size, before);
});

test('an uploaded thumbnail that failed mid-way is removed', async () => {
  const f = fixture([]);
  f.uploadError = true;
  await assert.rejects(uploadThumbnail(new Blob(['x'], { type: 'image/webp' })), /upload unavailable/);
  const upload = f.calls.find(call => call.kind === 'storage-upload');
  assert.ok(upload.path.startsWith(`${OWNER}/thumbnails/`));
  assert.deepEqual(f.calls.find(call => call.kind === 'storage-remove').paths, [upload.path]);
});

test('Home cache follows writes: renames, pins, new previews and deletions patch the cached list', async () => {
  fixture([source(1, { title: 'old' }), source(2)]);
  homeCache.updateHomeCache(OWNER, entry => ({ ...entry, sources: [{ id: 1, title: 'old', pinned: false }, { id: 2, title: 'b', pinned: false }],
    thumbs: { 1: { src: 'data:x', at: 1 }, 2: { src: null, at: 1 } } }));
  await updateSource('1', { title: 'new', pinned: true, pages: '[]' });
  let entry = homeCache.peekHomeCache(OWNER);
  assert.deepEqual(entry.sources[0], { id: 1, title: 'new', pinned: true });
  await updateSource('1', { thumbnail: THUMB });
  assert.equal(homeCache.peekHomeCache(OWNER).thumbs[1].src, THUMB);
  await deleteSource('2');
  entry = homeCache.peekHomeCache(OWNER);
  assert.deepEqual(entry.sources.map(row => row.id), [1]);
  assert.equal(entry.thumbs[2], undefined);
  await homeCache.retainHomeCache(null);
  assert.equal(homeCache.peekHomeCache(OWNER), null);
});

test('a press-time prefetch serves the viewer read once, and a write drops it', async () => {
  const f = fixture([source(1, { title: 'a' })]);
  prefetchSource(1);
  const row = await getSource('1', 'id, title');
  assert.equal(row.title, 'a');
  assert.equal(f.calls.filter(call => call.table === 'sources').length, 1);
  await getSource('1', 'id, title');
  assert.equal(f.calls.filter(call => call.table === 'sources').length, 2);
  prefetchSource(1);
  await updateSource('1', { title: 'b' });
  assert.equal((await getSource('1')).title, 'b');
});

test('only the most recent unclaimed press stays warm, and a video read skips document payloads', async () => {
  const f = fixture([source(1), source(2)]);
  prefetchSource(1);
  await new Promise(resolve => setImmediate(resolve));
  prefetchSource(2, VIDEO_SOURCE_COLUMNS);
  prefetchSource(2, VIDEO_SOURCE_COLUMNS);
  await getSource('2', VIDEO_SOURCE_COLUMNS);
  await getSource('1');
  assert.deepEqual(f.calls.map(c => c.columns), ['*', VIDEO_SOURCE_COLUMNS, '*']);
  assert.doesNotMatch(VIDEO_SOURCE_COLUMNS, /pages|thumbnail|screenshot|ocr_data/);
  assert.match(VIDEO_SOURCE_COLUMNS, /captions_data/);
});

test('cancelling a video open does not fall back to another read when the warm request ends late', async () => {
  const f = fixture();
  const controller = new AbortController();
  prefetchSource(1, VIDEO_SOURCE_COLUMNS);
  const pending = getSource('1', VIDEO_SOURCE_COLUMNS, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.ok(f.calls.length <= 1);
});

test('discovery reuses the library listing for duplicate detection', async () => {
  const f = fixture([source(1, { type: 'youtube', youtube_data: { video_id: 'abcdefghijk' } })]);
  const rows = await getSources();
  const keys = await getSavedExternalKeys(rows);
  assert.ok(keys.has('yt:abcdefghijk'));
  assert.equal(f.calls.length, 1);
});
