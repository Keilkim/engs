import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://auth.fixture.test';
process.env.SUPABASE_ANON_KEY = 'test-key';
const { requireUser } = await import('../../api/_lib/security.js');

function response() {
  return {
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; },
  };
}

test('temporary auth failures block work but allow retry with the same session', async t => {
  const req = { headers: { authorization: 'Bearer existing-session' } };
  const statuses = [429, 500, 503, 200];
  t.mock.method(globalThis, 'fetch', async () => Response.json({ id: 'member' }, { status: statuses.shift() }));
  for (let i = 0; i < 3; i++) {
    const res = response();
    assert.equal(await requireUser(req, res), null);
    assert.equal(res.code, 503);
    assert.match(res.body.error, /잠시 후 다시 시도/);
  }
  assert.deepEqual(await requireUser(req, response()), { id: 'member', token: 'existing-session' });
});

test('invalid and anonymous sessions still require login', async t => {
  const replies = [new Response(null, { status: 401 }), Response.json({ id: 'anon', is_anonymous: true })];
  t.mock.method(globalThis, 'fetch', async () => replies.shift());
  for (const token of ['invalid', 'anonymous']) {
    const res = response();
    assert.equal(await requireUser({ headers: { authorization: `Bearer ${token}` } }, res), null);
    assert.equal(res.code, 401);
  }
});
