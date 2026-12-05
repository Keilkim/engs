import test from 'node:test';
import assert from 'node:assert/strict';
import { createVoiceSessionReader } from './voiceSession.js';
import { createSessionScopeTracker } from '../utils/sessionScope.js';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function setup(fetchSession) {
  const tracker = createSessionScopeTracker();
  tracker.updateUser('learner');
  const finished = [];
  const plugin = { pending: { id: 'one' },
    getVoiceSessionRequest: async ({ userId }) => userId === 'learner' ? plugin.pending : {},
    finishVoiceSession: async event => { finished.push(event); plugin.pending = {}; },
  };
  const read = createVoiceSessionReader({ plugin, captureScope: async () => tracker.getSnapshot(),
    assertScope: tracker.assertCurrent, fetchSession });
  return { read, tracker, plugin, finished };
}

const expiresAt = new Date(Date.now() + 3600_000).toISOString();
const credential = { token: 'odw1.grade-only-token', ownerId: 'learner', expiresAt };

test('duplicated wake-ups issue one scoped credential, with no speech or raw auth data in the bridge request', async () => {
  const started = deferred();
  const reply = deferred();
  let calls = 0;
  const { read, finished } = setup((url, init) => {
    calls++;
    assert.equal(url, '/api/gemini');
    assert.equal(init.sessionScope.userId, 'learner');
    assert.deepEqual(JSON.parse(init.body), { task: 'widget-review-session' });
    started.resolve();
    return reply.promise;
  });
  const first = read();
  await started.promise;
  await read();
  reply.resolve(Response.json(credential));
  await first;
  await read();
  assert.equal(calls, 1);
  assert.deepEqual(finished, [{ id: 'one', userId: 'learner', token: credential.token, expiresAt }]);
});

test('no consent, cancelled requests, or an account switch cannot deliver a credential', async () => {
  for (const event of ['cancel', 'switch']) {
    const started = deferred();
    const reply = deferred();
    const { read, plugin, tracker, finished } = setup((_, init) => {
      started.resolve(init);
      return reply.promise;
    });
    const job = read();
    const init = await started.promise;
    if (event === 'cancel') plugin.pending = {};
    else tracker.updateUser('another');
    await read();
    assert.ok(init.signal.aborted || init.sessionScope.signal.aborted);
    reply.resolve(Response.json(credential));
    await job;
    assert.deepEqual(finished, []);
  }
  const { read, plugin } = setup(() => assert.fail('no request was consented'));
  plugin.pending = {};
  await read();
});

test('an expired token, wrong owner, offline app and denied login produce no usable credential', async () => {
  const cases = [
    [() => Response.json({ ...credential, expiresAt: '2000-01-01T00:00:00Z' }), 'login'],
    [() => Response.json({ ...credential, ownerId: 'other' }), 'login'],
    [() => Response.json({ ...credential, token: 'unscoped.access.jwt' }), 'login'],
    [() => new Response(null, { status: 401 }), 'login'],
    [() => new Response(null, { status: 500 }), 'server'],
    [() => { throw new TypeError('offline'); }, 'network'],
  ];
  for (const [fetch, error] of cases) {
    const { read, finished } = setup(fetch);
    await read();
    assert.deepEqual(finished, [{ id: 'one', userId: 'learner', error }]);
  }
});
