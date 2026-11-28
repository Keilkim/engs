import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// apiFetch is swapped for globalThis.__apiFetch so each test scripts the audio server.
const bundle = await build({
  entryPoints: [fileURLToPath(new URL('./audioWindowCache.js', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{ name: 'mock-api-fetch', setup(builder) {
    builder.onResolve({ filter: /\/apiFetch$/ }, () => ({ path: 'apiFetch', namespace: 'audio-test' }));
    builder.onLoad({ filter: /.*/, namespace: 'audio-test' }, () => ({
      contents: 'export const apiFetch = (...args) => globalThis.__apiFetch(...args);',
      loader: 'js',
    }));
  } }],
});
const { AudioWindowCache } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const ctx = { decodeAudioData: async () => ({ numberOfChannels: 1, length: 1, sampleRate: 1, duration: 1, getChannelData: () => new Float32Array(1) }) };
const ok = () => new Response(JSON.stringify({ audioBase64: btoa('x') }));
test('failed prefetch backs off and gives up on a permanent refusal', async () => {
  let calls = 0;
  globalThis.__apiFetch = async () => { calls++; return new Response(JSON.stringify({ error: 'busy' }), { status: 503 }); };
  const c = new AudioWindowCache({ videoId: 'x', ctx, videoDuration: 1000 });
  c.prefetch(1); await new Promise(r => setTimeout(r, 5));
  for (let i = 0; i < 20; i++) c.prefetch(1);
  await new Promise(r => setTimeout(r, 5));
  assert.equal(calls, 1);
  assert.equal(c.canRequest(1), false);
  assert.equal(c.canRequest(1, Date.now() + 2001), true);
  globalThis.__apiFetch = async () => { calls++; return new Response('{}', { status: 400 }); };
  await c.getDecoded(2).catch(() => {});
  assert.equal(c.isPermanentFailure(2), true);
  globalThis.__apiFetch = async () => new Response('{}', { status: 429, headers: { 'Retry-After': '60' } });
  await c.getDecoded(3).catch(() => {});
  assert.equal(c.isPermanentFailure(3), false);
  assert.equal(c.canRequest(3, Date.now() + 30000), false);
});
test('seek keeps the in-flight target window and aborts the rest', async () => {
  const signals = [];
  globalThis.__apiFetch = (url, init) => new Promise((resolve, reject) => {
    signals.push(init.signal);
    init.signal.addEventListener('abort', () => reject(new DOMException('a', 'AbortError')));
    setTimeout(() => resolve(ok()), 20);
  });
  const c = new AudioWindowCache({ videoId: 'x', ctx, videoDuration: 1000 });
  const p0 = c.getDecoded(0); const p5 = c.getDecoded(5);
  c.cancelExcept([0, 1]);
  const again = c.getDecoded(0);
  assert.equal(signals.length, 2);
  await assert.rejects(p5, { name: 'AbortError' });
  assert.ok(await p0); assert.ok(await again);
  assert.equal(c.isPermanentFailure(5), false); assert.equal(c.canRequest(5), true);
});
test('own timeout is a real failure, not an abort', async () => {
  globalThis.__apiFetch = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('a', 'AbortError'))));
  const c = new AudioWindowCache({ videoId: 'x', ctx, videoDuration: 1000, fetchTimeoutMs: 20 });
  await assert.rejects(c.getDecoded(0), /timed out/);
  assert.equal(c.canRequest(0), false);
});
test('a give-up after busy errors clears for the next slow-mode run; a refusal does not', async () => {
  globalThis.__apiFetch = async () => new Response('{}', { status: 503 });
  const c = new AudioWindowCache({ videoId: 'x', ctx, videoDuration: 1000, maxAttempts: 2, retryBaseMs: 0 });
  await c.getDecoded(1).catch(() => {});
  await c.getDecoded(1).catch(() => {});
  assert.equal(c.isPermanentFailure(1), true);
  globalThis.__apiFetch = async () => new Response('{}', { status: 404 });
  await c.getDecoded(2).catch(() => {});
  assert.equal(c.isPermanentFailure(2), true);
  c.resetTransientFailures();
  assert.equal(c.isPermanentFailure(1), false);
  assert.equal(c.canRequest(1), true);
  assert.equal(c.isPermanentFailure(2), true);
});
