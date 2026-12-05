import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

test('home speaking uses the selected grader and never sends a failed local answer to Gemini', async t => {
  const module = await build({
    entryPoints: ['src/services/ai/practiceSpeech.js'], bundle: true, format: 'esm', write: false,
    plugins: [{ name: 'practice-grading-fixtures', setup(builder) {
      builder.onResolve({ filter: /(?:native\/index\.js|\/apiFetch|\/sessionScope)$/ }, args => ({ path: args.path, namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
        contents: 'export const { gradeSpeechOnDevice, apiFetch, captureSessionScope, assertSessionScope } = globalThis.practiceSpeechFixture;',
      }));
    } }],
  });
  const scope = { userId: 'learner' };
  const card = { question: '미루다', expectedMeaning: 'postpone', transcript: 'put it off' };
  const controller = new AbortController();
  let local, cloudRequests = 0;
  globalThis.practiceSpeechFixture = {
    captureSessionScope: async () => scope,
    assertSessionScope: current => assert.equal(current, scope),
    gradeSpeechOnDevice: async () => local(),
    apiFetch: async (url, options) => {
      cloudRequests++;
      assert.equal(url, '/api/gemini');
      assert.deepEqual(JSON.parse(options.body), { ...card, task: 'widget-review-score' });
      assert.equal(options.sessionScope, scope);
      return Response.json({ score: 9 });
    },
  };
  t.after(() => { delete globalThis.practiceSpeechFixture; });
  const { gradePracticeSpeech } = await import('data:text/javascript;base64,' + Buffer.from(module.outputFiles[0].contents).toString('base64'));
  const grade = () => gradePracticeSpeech(scope.userId, card, controller.signal);
  local = () => ({ provider: 'apple', score: 8 });
  assert.equal(await grade(), 8);
  local = () => { throw new Error('local inference interrupted'); };
  await assert.rejects(grade, /interrupted/);
  assert.equal(cloudRequests, 0);
  local = () => ({ provider: 'gemini' });
  assert.equal(await grade(), 9);
  local = () => { controller.abort(); return { provider: 'gemini' }; };
  await assert.rejects(grade, { name: 'AbortError' });
  await assert.rejects(() => gradePracticeSpeech('another', card, new AbortController().signal), { name: 'AbortError' });
  assert.equal(cloudRequests, 1);
});
