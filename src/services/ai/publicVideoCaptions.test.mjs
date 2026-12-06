import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readPublicVideoCaptions } from './publicVideoCaptions.js';

const input = { videoId: 'jNQXAC9IVRw', duration: 416, language: 'en' };
const cue = { start: 1.2, end: 2.6, text: 'Hello.' };
const reply = (cues, reason = 'STOP', modality = 'VIDEO') => ({
  usageMetadata: { promptTokensDetails: [{ modality, tokenCount: 100 }] },
  candidates: [{ finishReason: reason, content: { parts: [{ text: JSON.stringify(cues) }] } }],
});

test('public video captions use the original timeline and keep sentence timing separate from Whisper words', async () => {
  const clips = [];
  const result = await readPublicVideoCaptions({ ...input, generate: async request => {
    const part = request.contents[0].parts[0];
    assert.equal(part.fileData.fileUri, 'https://www.youtube.com/watch?v=' + input.videoId);
    clips.push(part.videoMetadata);
    return reply([cue]);
  } });
  assert.deepEqual(clips, [{ startOffset: '0s', endOffset: '300s' }, { startOffset: '300s', endOffset: '416s' }]);
  assert.equal(result.source, 'gemini');
  assert.deepEqual(result.segments, [{ id: 0, ...cue }, { id: 1, start: 301.2, end: 302.6, text: 'Hello.' }]);
});

test('unusable output splits only the affected clip and preserves the original timeline', async () => {
  const malformed = reply([]);
  malformed.candidates[0].content.parts[0].text = '[{';
  for (const failed of [malformed, reply([cue], 'MAX_TOKENS'), reply([{ ...cue, end: cue.start }])]) {
    const clips = [];
    const result = await readPublicVideoCaptions({ ...input, generate: async request => {
      const { startOffset, endOffset } = request.contents[0].parts[0].videoMetadata;
      clips.push([startOffset, endOffset]);
      return clips.length === 2 ? failed : reply([cue]);
    } });
    assert.deepEqual(clips, [['0s', '300s'], ['300s', '416s'], ['300s', '358s'], ['358s', '416s']]);
    assert.deepEqual(result.segments.map(s => [s.id, s.start]), [[0, 1.2], [1, 301.2], [2, 359.2]]);
  }
});

test('a refusal, ungrounded clip or repeated invalid timing never returns partial captions', async () => {
  for (const [failed, message, expectedCalls] of [
    [reply([cue], 'MAX_TOKENS'), /응답이 중간에/, 3],
    [reply([cue], 'RECITATION'), /서비스에서/, 2],
    [reply([cue], 'SAFETY'), /서비스에서/, 2],
    [reply([cue], 'STOP', 'TEXT'), /영상 입력/, 2],
    [reply([{ start: 8, end: 1, text: 'invalid' }]), /시간표시/, 3],
    [reply([{ start: 305, end: 310, text: 'wrong time base' }]), /시간표시/, 3],
  ]) {
    let calls = 0;
    await assert.rejects(readPublicVideoCaptions({ ...input, generate: async () => ++calls === 1 ? reply([cue]) : failed }), message);
    assert.equal(calls, expectedCalls);
  }
});

test('a transport error or a cancellation during recovery stops further generation', async () => {
  const limit = Object.assign(new Error('quota'), { status: 429 });
  let calls = 0;
  await assert.rejects(readPublicVideoCaptions({ ...input, generate: async () => { calls++; throw limit; } }), e => e === limit);
  assert.equal(calls, 1);
  const controller = new AbortController();
  calls = 0;
  await assert.rejects(readPublicVideoCaptions({ ...input, signal: controller.signal, generate: async () => {
    if (++calls === 1) return reply([cue], 'MAX_TOKENS');
    controller.abort();
    return reply([cue]);
  } }), { name: 'AbortError' });
  assert.equal(calls, 2);
});

test('a silent clip is allowed, and cancelling a request prevents subsequent video calls', async () => {
  const controller = new AbortController();
  let calls = 0;
  const result = await readPublicVideoCaptions({ ...input, generate: async () => reply(++calls === 1 ? [] : [cue]) });
  assert.equal(result.segments[0].start, 301.2);
  calls = 0;
  await assert.rejects(readPublicVideoCaptions({ ...input, signal: controller.signal, generate: async () => {
    calls++; controller.abort(); return reply([cue]);
  } }), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('import uses the public link only after an explicit audio bot denial, and word upgrades keep the Whisper path', async t => {
  let response;
  let googleCalls = 0;
  const requests = [];
  const scope = { userId: 'learner' };
  globalThis.videoImportFixture = {
    apiFetch: async (url, init) => {
      assert.equal(url, '/api/whisper');
      requests.push(JSON.parse(init.body));
      return response;
    },
    fetchGemini: async (_body, options) => {
      assert.equal(options.sessionScope, scope);
      googleCalls++;
      return reply([cue]);
    },
  };
  t.after(() => { delete globalThis.videoImportFixture; });
  const module = await build({
    entryPoints: ['src/services/ai/youtube.js'], bundle: true, format: 'esm', write: false,
    plugins: [{ name: 'video-import-fixture', setup(builder) {
      builder.onResolve({ filter: /(?:\.\.\/apiFetch|\.\/config)$/ }, args => ({ path: args.path, namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
        contents: 'export const { apiFetch, fetchGemini } = globalThis.videoImportFixture;',
      }));
    } }],
  });
  const { transcribeYouTubeCaptions, transcribeYouTubeWithWhisper } = await import('data:text/javascript;base64,' + Buffer.from(module.outputFiles[0].contents).toString('base64'));
  const run = () => transcribeYouTubeCaptions(input.videoId, 'en', undefined, 0, undefined, scope);
  response = Response.json({ source: 'whisper', segments: [cue] });
  assert.equal((await run()).source, 'whisper');
  for (const status of [401, 429, 503, 504]) {
    response = Response.json({ error: 'failed' }, { status });
    await assert.rejects(run(), { status });
  }
  assert.equal(googleCalls, 0);
  const denial = () => Response.json({ code: 'YOUTUBE_BOT_BLOCKED', durationSec: 10 }, { status: 502 });
  response = denial();
  assert.equal((await run()).source, 'gemini');
  assert.equal(requests.at(-1).allowPublicVideo, true);
  response = denial();
  await assert.rejects(transcribeYouTubeWithWhisper(input.videoId), { code: 'YOUTUBE_BOT_BLOCKED' });
  assert.equal(requests.at(-1).allowPublicVideo, undefined);
  assert.equal(googleCalls, 1);
});
