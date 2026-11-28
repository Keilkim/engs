// /api/index-source and /api/search against a fake Supabase + Gemini (global fetch).
import test from 'node:test';
import assert from 'node:assert/strict';

// security.js reads these at import time.
process.env.SUPABASE_URL = 'https://db.test';
process.env.SUPABASE_ANON_KEY = 'anon';
process.env.GOOGLE_API_KEY = 'google';
delete process.env.GEMINI_EMBED_MODEL;
delete process.env.SEARCH_MIN_SIMILARITY;

const { default: indexSource } = await import('../../../api/index-source.js');
const { default: search } = await import('../../../api/search.js');

const USER = '11111111-1111-1111-1111-111111111111';
let tokenSeq = 0;

function fakeRes() {
  return {
    statusCode: 200, body: undefined, headers: {}, writableEnded: false, headersSent: false, destroyed: false,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; this.writableEnded = true; this.headersSent = true; return this; },
    setHeader(key, value) { this.headers[key] = value; },
    end() { this.writableEnded = true; },
    on() {},
  };
}

/** Installs a fetch fake; `routes` answers by a test on method + URL. Returns the call log. */
function fakeFetch(t, { source, meta = null, quota = () => true, rpcRows = [], embedStatus = 200, describe, describeStatus = 200 } = {}) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url: String(url), body, auth: init.headers?.Authorization });
    const json = (value, status = 200) => new Response(value === undefined ? null : JSON.stringify(value), { status });
    const u = String(url);
    if (u.endsWith('/auth/v1/user')) return json({ id: USER });
    if (u.endsWith('/rpc/consume_api_quota')) return json(quota(body));
    if (u.includes(':batchEmbedContents')) {
      if (embedStatus !== 200) return json({ error: { message: 'x' } }, embedStatus);
      return json({ embeddings: body.requests.map((_, i) => ({ values: Array.from({ length: 768 }, (_, k) => (k === i % 768 ? 1 : 0)) })) });
    }
    if (u.includes(':generateContent')) {
      if (describeStatus !== 200) return json({}, describeStatus);
      const reply = describe ?? { title: 'The Water Cycle', summary: '물의 순환을 설명해요.', keywords: ['water cycle', '물의 순환'] };
      return json({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }] });
    }
    if (u.includes('/rest/v1/sources?') && method === 'GET') return json(source ? [source] : []);
    if (u.includes('/rest/v1/source_search_meta?') && method === 'GET') return json(meta ? [meta] : []);
    if (u.endsWith('/rest/v1/rpc/search_sources')) return json(rpcRows);
    return json(undefined, method === 'POST' ? 201 : 204);
  };
  t.after(() => { globalThis.fetch = original; });
  return calls;
}

const request = body => ({ method: 'POST', headers: { authorization: `Bearer token-${(tokenSeq += 1)}` }, body });
const writes = calls => calls.filter(call => call.method !== 'GET' && call.url.includes('/rest/v1/') && !call.url.includes('/rpc/'));

const pdf = (extra = {}) => ({
  id: 7, user_id: USER, title: 'scan_0012.pdf', type: 'pdf', content: null, captions_data: null, youtube_data: null,
  source_language: 'en', created_at: new Date().toISOString(),
  ocr_data: { pages: [{ text: 'Water evaporates. Clouds form. Rain falls.' }] },
  ...extra,
});

test('index-source: a new import is chunked, embedded, described and retitled', async (t) => {
  const calls = fakeFetch(t, { source: pdf() });
  const res = fakeRes();
  await indexSource(request({ sourceId: 7, autoTitle: true }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.chunks, 1);
  assert.equal(res.body.title, 'The Water Cycle');
  assert.equal(res.body.originalTitle, 'scan_0012.pdf');

  const quota = calls.filter(call => call.url.endsWith('/rpc/consume_api_quota')).map(call => call.body);
  // The one Gemini unit is checked before the chunks' embed units are spent.
  assert.deepEqual(quota.map(q => [q.p_kind, q.p_amount]), [['gemini', 1], ['embed', 1]]);
  for (const call of calls.filter(c => c.url.startsWith('https://db.test/rest'))) assert.match(call.auth, /^Bearer token-/);

  const [del, chunks, meta, retitle] = writes(calls);
  assert.equal(del.method, 'DELETE');
  assert.match(del.url, /source_search_chunks\?source_id=eq\.7$/);
  assert.equal(chunks.body[0].content, 'Water evaporates. Clouds form. Rain falls.');
  assert.match(chunks.body[0].embedding, /^\[1,0,0,/);
  assert.equal(meta.body.original_title, 'scan_0012.pdf');
  assert.match(meta.body.content_hash, /^[0-9a-f]{64}$/);
  assert.equal(meta.body.index_version, 1);
  assert.deepEqual(meta.body.keywords, ['water cycle', '물의 순환']);
  // The title changes only after meta holds the original.
  assert.equal(retitle.method, 'PATCH');
  assert.deepEqual(retitle.body, { title: 'The Water Cycle' });
});

test('index-source: unchanged content spends nothing; YouTube titles stay', async (t) => {
  // First run, to learn the hash.
  let calls = fakeFetch(t, { source: pdf({ type: 'youtube', ocr_data: null, captions_data: { segments: [{ text: 'Hi there.' }] } }) });
  let res = fakeRes();
  await indexSource(request({ sourceId: 7, autoTitle: true }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.title, 'scan_0012.pdf');
  assert.ok(!writes(calls).some(call => call.url.includes('/sources?')), 'YouTube title untouched');
  const hash = writes(calls).find(call => call.url.includes('source_search_meta')).body.content_hash;

  calls = fakeFetch(t, {
    source: pdf({ type: 'youtube', ocr_data: null, captions_data: { segments: [{ text: 'Hi there.' }] } }),
    meta: { source_id: 7, content_hash: hash, ai_title: 'X', summary: 's', keywords: ['k'], original_title: null },
  });
  res = fakeRes();
  await indexSource(request({ sourceId: 7 }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.skipped, true);
  assert.ok(!calls.some(call => call.url.includes('generativelanguage') || call.url.includes('consume_api_quota')));
  assert.deepEqual(writes(calls), []);
});

test('index-source: a typed title on a new import is kept', async (t) => {
  const calls = fakeFetch(t, { source: pdf({ title: 'My notes' }) });
  const res = fakeRes();
  await indexSource(request({ sourceId: 7, autoTitle: false }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.title, 'My notes');
  assert.ok(!writes(calls).some(call => call.url.includes('/sources?')));
  const metaWrites = writes(calls).filter(call => call.url.includes('source_search_meta'));
  assert.equal(metaWrites.length, 2);
  assert.ok(metaWrites.every(call => call.body.original_title === 'My notes'));
});

test('index-source: a typed title is recorded before anything can fail, so a later back-fill keeps it', async (t) => {
  // The add-time call runs out of embed quota: the stub with the title is already in.
  let calls = fakeFetch(t, { source: pdf({ title: 'Ch.3 notes' }), quota: body => body.p_kind !== 'embed' });
  let res = fakeRes();
  await indexSource(request({ sourceId: 7, autoTitle: false }), res);
  assert.equal(res.statusCode, 429);
  const [stub, ...rest] = writes(calls);
  assert.deepEqual(stub.body, { source_id: 7, user_id: USER, original_title: 'Ch.3 notes' });
  assert.match(stub.url, /on_conflict=source_id/);
  assert.deepEqual(rest, []);
  const quotaOrder = calls.filter(call => call.url.endsWith('/rpc/consume_api_quota')).map(call => call.body.p_kind);
  assert.deepEqual(quotaOrder, ['gemini', 'embed']);

  // Home's back-fill comes later without autoTitle: the stub (no hash) is indexed, the title stays.
  calls = fakeFetch(t, {
    source: pdf({ title: 'Ch.3 notes', created_at: new Date(Date.now() - 2 * 3600_000).toISOString() }),
    meta: { source_id: 7, content_hash: null, ai_title: null, summary: null, keywords: [], original_title: 'Ch.3 notes' },
  });
  res = fakeRes();
  await indexSource(request({ sourceId: 7 }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.title, 'Ch.3 notes');
  assert.ok(!writes(calls).some(call => call.url.includes('/sources?')), 'the typed title is not replaced');
  assert.equal(writes(calls).find(call => call.body?.content_hash).body.original_title, 'Ch.3 notes');
});

test('index-source: a fresh source reached without autoTitle is left undecided', async (t) => {
  const calls = fakeFetch(t, { source: pdf({ title: 'Typed maybe' }) });
  const res = fakeRes();
  await indexSource(request({ sourceId: 7 }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.title, 'Typed maybe');
  assert.equal(writes(calls).find(call => call.url.includes('source_search_meta')).body.original_title, null);
});

test('index-source: a failed description keeps the chunks and hash; the next call asks for just the description', async (t) => {
  let calls = fakeFetch(t, { source: pdf(), describeStatus: 500 });
  let res = fakeRes();
  await indexSource(request({ sourceId: 7, autoTitle: true }), res);
  assert.equal(res.statusCode, 200);
  const meta = writes(calls).find(call => call.url.includes('source_search_meta')).body;
  assert.match(meta.content_hash, /^[0-9a-f]{64}$/);
  assert.equal(meta.summary, null);
  assert.equal(meta.original_title, null);
  assert.equal(res.body.title, 'scan_0012.pdf');

  // Same text, no summary: one Gemini call, no embedding, and the title decision follows.
  calls = fakeFetch(t, {
    source: pdf({ created_at: new Date(Date.now() - 2 * 3600_000).toISOString() }),
    meta: { source_id: 7, content_hash: meta.content_hash, ai_title: null, summary: null, keywords: [], original_title: null },
  });
  res = fakeRes();
  await indexSource(request({ sourceId: 7 }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.skipped, true);
  assert.equal(res.body.summary, '물의 순환을 설명해요.');
  assert.ok(!calls.some(call => call.url.includes(':batchEmbedContents')), 'nothing re-embedded');
  assert.deepEqual(calls.filter(call => call.url.endsWith('/rpc/consume_api_quota')).map(call => [call.body.p_kind, call.body.p_amount]), [['gemini', 1]]);
  const [patch, retitle] = writes(calls);
  assert.equal(patch.method, 'PATCH');
  assert.deepEqual(patch.body, { ai_title: 'The Water Cycle', summary: '물의 순환을 설명해요.', keywords: ['water cycle', '물의 순환'], original_title: 'scan_0012.pdf' });
  assert.deepEqual(retitle.body, { title: 'The Water Cycle' });
});

test('index-source: without the Gemini unit no embed units are spent', async (t) => {
  const calls = fakeFetch(t, { source: pdf(), quota: body => body.p_kind !== 'gemini' });
  const res = fakeRes();
  await indexSource(request({ sourceId: 7, autoTitle: true }), res);
  assert.equal(res.statusCode, 429);
  assert.deepEqual(calls.filter(call => call.url.endsWith('/rpc/consume_api_quota')).map(call => call.body.p_kind), ['gemini']);
});

test('index-source: rejects bad ids and other users\' sources; embed failure is a friendly 502', async (t) => {
  fakeFetch(t, { source: null });
  let res = fakeRes();
  await indexSource(request({ sourceId: 'x' }), res);
  assert.equal(res.statusCode, 400);
  res = fakeRes();
  await indexSource(request({ sourceId: 7 }), res);
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.code, 'not_found');

  const calls = fakeFetch(t, { source: pdf(), embedStatus: 500 });
  res = fakeRes();
  await indexSource(request({ sourceId: 7, autoTitle: true }), res);
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.code, 'embed_failed');
  assert.deepEqual(writes(calls), [], 'nothing is half-written');
});

const row = (id, exact, score) => ({ source_id: id, exact, score, snippet: `s${id}` });

test('search: query + base form, embedded query, page of 4 with hasMore', async (t) => {
  const calls = fakeFetch(t, { rpcRows: [row(1, true, 0.2), row(2, false, 0.9), row(3, false, 0.8), row(4, false, 0.7), row(5, false, 0.6)] });
  const res = fakeRes();
  await search(request({ query: ' Went ', pinnedOnly: true }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.results.map(r => r.sourceId), [1, 2, 3, 4]);
  assert.equal(res.body.hasMore, true);
  assert.equal(res.body.semantic, true);
  const rpc = calls.find(call => call.url.endsWith('/rpc/search_sources')).body;
  // The base form is matched as a whole word only (p_words), so "go" does not find "good".
  assert.deepEqual(rpc.p_terms, ['went']);
  assert.deepEqual(rpc.p_words, ['go']);
  assert.deepEqual(res.body.terms, ['went']);
  assert.deepEqual(res.body.words, ['go']);
  assert.equal(rpc.p_limit, 5);
  assert.equal(rpc.p_offset, 0);
  assert.equal(typeof res.body.queryVector, 'string');
  assert.equal(rpc.p_pinned_only, true);
  assert.match(rpc.p_embedding, /^\[/);
  const embed = calls.find(call => call.url.includes(':batchEmbedContents')).body;
  assert.equal(embed.requests[0].content.parts[0].text, 'task: search result | query: Went');
});

test('search: weak similar-only results are cut, so paging stops there', async (t) => {
  fakeFetch(t, { rpcRows: [row(1, true, 0), row(2, false, 0.6), row(3, false, 0.3), row(4, false, 0.2), row(5, false, 0.1)] });
  const res = fakeRes();
  await search(request({ query: 'rain' }), res);
  assert.deepEqual(res.body.results.map(r => r.sourceId), [1, 2]);
  assert.equal(res.body.hasMore, false);
});

test('search: without embedding quota it still answers exact matches', async (t) => {
  const calls = fakeFetch(t, { quota: () => false, rpcRows: [row(1, true, 0)] });
  const res = fakeRes();
  await search(request({ query: '사과' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.semantic, false);
  assert.deepEqual(res.body.results.map(r => r.sourceId), [1]);
  assert.ok(!calls.some(call => call.url.includes('generativelanguage')));
  assert.equal(calls.find(call => call.url.endsWith('/rpc/search_sources')).body.p_embedding, null);
});

test('search: empty and over-long queries are refused before any spend', async (t) => {
  const calls = fakeFetch(t, {});
  let res = fakeRes();
  await search(request({ query: '   ' }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'empty_query');
  res = fakeRes();
  await search(request({ query: 'a'.repeat(201) }), res);
  assert.equal(res.statusCode, 400);
  assert.ok(!calls.some(call => call.url.includes('consume_api_quota')));
});

test('search: "더 찾기" ranks by the first page\'s vector and spends no embedding', async (t) => {
  let calls = fakeFetch(t, { rpcRows: [row(1, false, 0.9)] });
  let res = fakeRes();
  await search(request({ query: 'rain' }), res);
  const { queryVector } = res.body;
  const firstVector = calls.find(call => call.url.endsWith('/rpc/search_sources')).body.p_embedding;

  calls = fakeFetch(t, { rpcRows: [row(2, false, 0.8)] });
  res = fakeRes();
  await search(request({ query: 'rain', offset: 4, semantic: true, queryVector }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.semantic, true);
  assert.equal(res.body.queryVector, undefined);
  assert.ok(!calls.some(call => call.url.includes('generativelanguage') || call.url.includes('consume_api_quota')));
  assert.equal(calls.find(call => call.url.endsWith('/rpc/search_sources')).body.p_embedding, firstVector);
});

test('search: a page after an exact-only first page stays exact-only; a lost vector that cannot be remade is a retryable 503', async (t) => {
  let calls = fakeFetch(t, { rpcRows: [row(3, true, 0)] });
  let res = fakeRes();
  await search(request({ query: 'rain', offset: 4, semantic: false }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.semantic, false);
  assert.ok(!calls.some(call => call.url.includes('generativelanguage') || call.url.includes('consume_api_quota')));
  assert.equal(calls.find(call => call.url.endsWith('/rpc/search_sources')).body.p_embedding, null);

  calls = fakeFetch(t, { quota: () => false });
  res = fakeRes();
  await search(request({ query: 'rain', offset: 4, semantic: true, queryVector: 'not-a-vector' }), res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, 'busy');
  assert.ok(!calls.some(call => call.url.endsWith('/rpc/search_sources')));
});

test('search: the list ends at the deepest page instead of repeating it', async (t) => {
  let calls = fakeFetch(t, { rpcRows: [row(1, true, 0), row(2, true, 0), row(3, true, 0), row(4, true, 0), row(5, true, 0)] });
  let res = fakeRes();
  await search(request({ query: 'rain', offset: 396, semantic: false }), res);
  assert.equal(res.body.results.length, 4);
  assert.equal(res.body.hasMore, false);

  calls = fakeFetch(t, {});
  res = fakeRes();
  await search(request({ query: 'rain', offset: 400, semantic: false }), res);
  assert.deepEqual(res.body.results, []);
  assert.equal(res.body.hasMore, false);
  assert.ok(!calls.some(call => call.url.endsWith('/rpc/search_sources')));
});
