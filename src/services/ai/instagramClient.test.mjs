import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createSessionScopeTracker } from '../../utils/sessionScope.js';

const tracker = createSessionScopeTracker();
const auth = {};
globalThis.__instagramClientMocks = {
  supabase: { auth }, captureSessionScope: tracker.getSnapshot, assertSessionScope: tracker.assertCurrent,
};
const bundle = await build({
  entryPoints: [fileURLToPath(new URL('./instagram.js', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{ name: 'mock-session', setup(builder) {
    builder.onResolve({ filter: /^\.\.?\/(supabase|sessionScope)$/ }, () => ({ path: 'session', namespace: 'ig-test' }));
    builder.onLoad({ filter: /.*/, namespace: 'ig-test' }, () => ({
      contents: 'export const { supabase, captureSessionScope, assertSessionScope } = globalThis.__instagramClientMocks;',
    }));
  } }],
});
const { getInstagramPlayback, transcribeInstagram } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
delete globalThis.__instagramClientMocks;
const link = 'https://www.instagram.com/reel/Example/';

function setup(t, statuses, onRefresh) {
  tracker.updateUser('owner');
  const session = { user: { id: 'owner' }, access_token: 'old' };
  auth.getSession = async () => ({ data: { session } });
  auth.refreshSession = t.mock.fn(async () => {
    session.access_token = 'new';
    return onRefresh?.() ?? { data: { session } };
  });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    calls.push([path, init.headers.get('Authorization')]);
    const status = statuses.shift();
    if (status instanceof Error) throw status;
    return Response.json(status === 200 ? { ok: true } : { error: '요청 실패' }, { status });
  });
  return calls;
}

test('an app 401 retries transcription once with the refreshed token', async t => {
  const calls = setup(t, [401, 200]);
  assert.deepEqual(await transcribeInstagram(link, undefined, tracker.getSnapshot()), { ok: true });
  assert.deepEqual(calls, [['/api/whisper', 'Bearer old'], ['/api/whisper', 'Bearer new']]);
  assert.equal(auth.refreshSession.mock.callCount(), 1);
});

for (const failure of [422, 503, 429, new TypeError('offline')]) {
  test(`transcription never refreshes or repeats after ${failure}`, async t => {
    const calls = setup(t, [failure]);
    await assert.rejects(transcribeInstagram(link), failure instanceof Error ? failure : { status: failure });
    assert.equal(calls.length, 1);
    assert.equal(auth.refreshSession.mock.callCount(), 0);
  });
}

for (const [name, refresh, expected] of [
  ['failed refresh', () => ({ error: new Error('expired') }), 1],
  ['a refresh returning a different user', () => ({ data: { session: { user: { id: 'other' } } } }), 1],
  ['second 401', undefined, 2],
]) {
  test(`${name} identifies the app login`, async t => {
    const calls = setup(t, [401, 401], refresh);
    await assert.rejects(getInstagramPlayback(link), { status: 401, message: /앱.*로그인/ });
    assert.equal(calls.length, expected);
    assert.equal(auth.refreshSession.mock.callCount(), 1);
  });
}

test('a temporary session refresh failure does not ask the learner to log in again', async t => {
  const calls = setup(t, [401], () => ({ error: { status: 503 } }));
  await assert.rejects(getInstagramPlayback(link), { status: 503, message: /잠시 후 다시 시도/ });
  assert.equal(calls.length, 1);
});

for (const action of ['cancellation', 'account change']) {
  test(`${action} during refresh blocks the retry`, async t => {
    const controller = new AbortController();
    const calls = setup(t, [401], () => action === 'cancellation' ? controller.abort() : tracker.updateUser('other'));
    await assert.rejects(transcribeInstagram(link, controller.signal, tracker.getSnapshot()), { name: 'AbortError' });
    assert.equal(calls.length, 1);
  });
}
