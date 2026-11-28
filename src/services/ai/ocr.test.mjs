import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// tesseract.js is replaced by a stub whose createWorker fails on demand.
globalThis.__ocrMock = { failures: 0, created: 0 };
const bundle = await build({
  entryPoints: [fileURLToPath(new URL('./ocr.js', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{ name: 'mock-tesseract', setup(builder) {
    builder.onResolve({ filter: /^tesseract\.js$/ }, () => ({ path: 'tesseract', namespace: 'ocr-test' }));
    builder.onLoad({ filter: /.*/, namespace: 'ocr-test' }, () => ({
      contents: `export default { async createWorker() {
        const mock = globalThis.__ocrMock;
        if (mock.failures > 0) { mock.failures -= 1; throw new Error('worker download failed'); }
        mock.created += 1;
        return { async recognize() { return { data: { text: 'ok' } }; }, async terminate() {} };
      } };`,
      loader: 'js',
    }));
  } }],
});
const { createOcrSession } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('a worker that failed to start is started again for the next page', async () => {
  globalThis.__ocrMock = { failures: 1, created: 0 };
  const session = createOcrSession();
  await assert.rejects(session.recognize('page-1'), /worker download failed/);
  const result = await session.recognize('page-2');
  assert.equal(result.data.text, 'ok');
  await session.recognize('page-3');
  assert.equal(globalThis.__ocrMock.created, 1, 'a started worker is reused');
  await session.terminate();
});
