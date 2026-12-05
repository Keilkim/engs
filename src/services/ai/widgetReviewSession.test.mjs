import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://auth.widget.test';
process.env.SUPABASE_ANON_KEY = 'anon';
process.env.GOOGLE_API_KEY = 'widget-test-secret';
const { issueWidgetReviewSession, openWidgetReviewSession, widgetReviewSecret } = await import('../../../api/_lib/widgetReviewSession.js');
const { default: handler } = await import('../../../api/gemini.js');
const { requireUser } = await import('../../../api/_lib/security.js');

const card = { task: 'widget-review-score', question: 'postpone', expectedMeaning: '미루다', transcript: '연기하다' };
function mockAccessToken(sub, exp) {
  const claims = Buffer.from(JSON.stringify({ sub, exp })).toString('base64url');
  return `fixture.${claims}.signature`;
}
function response() {
  return {
    headers: {}, statusCode: 0, body: undefined,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }, on() {},
  };
}

test('widget grants are opaque, authenticated, and expire at or before their underlying verified session', () => {
  assert.equal(widgetReviewSecret({ GOOGLE_API_KEY:'same', VITE_GOOGLE_API_KEY:'same' }), null);
  assert.equal(widgetReviewSecret({ GOOGLE_API_KEY:'same', VITE_GOOGLE_API_KEY:'same', WIDGET_REVIEW_SESSION_SECRET:'separate' }), 'separate');
  const now = Date.now();
  const expiry = Math.floor(now / 1000) + 3600;
  const user = { id: 'owner', token: mockAccessToken('owner', expiry) };
  const secret = process.env.GOOGLE_API_KEY;
  const grant = issueWidgetReviewSession(user, secret, now);
  assert.equal(grant.ownerId, user.id);
  assert.equal(Date.parse(grant.expiresAt), expiry * 1000);
  assert.ok(!grant.token.includes(user.token) && !grant.token.includes(user.id));
  assert.deepEqual(openWidgetReviewSession(grant.token, secret, now), user);
  assert.notEqual(issueWidgetReviewSession(user, secret, now).token, grant.token);
  assert.equal(openWidgetReviewSession(grant.token, secret, expiry * 1000), null);
  assert.equal(openWidgetReviewSession(grant.token, secret + 'rotated', now), null);
  const changed = grant.token.slice(0, 8) + (grant.token[8] === 'A' ? 'B' : 'A') + grant.token.slice(9);
  assert.equal(openWidgetReviewSession(changed, secret, now), null);
  assert.equal(openWidgetReviewSession(grant.token + '*', secret, now), null);
  assert.equal(issueWidgetReviewSession({ ...user, id: 'other' }, secret, now), null);
  assert.equal(issueWidgetReviewSession(user, secret, expiry * 1000), null);
  const veryLong = issueWidgetReviewSession({ id:'u', token:mockAccessToken('u', expiry + 1e7) }, secret, now);
  assert.equal(Date.parse(veryLong.expiresAt), (Math.floor(now / 1000) + 7 * 24 * 3600) * 1000);
});

test('only an authenticated score-task request can use the widget grant, charging the original account', async t => {
  const owner = 'widget-owner-test';
  const upstream = mockAccessToken(owner, Math.floor(Date.now() / 1000) + 3600);
  let quotaAllows = false;
  let usageCalls = 0;
  let generationCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/auth/v1/user')) {
      assert.equal(init.headers.Authorization, 'Bearer ' + upstream);
      return Response.json({ id: owner, is_anonymous: false });
    }
    if (url.endsWith('/rpc/consume_api_quota')) {
      usageCalls++;
      assert.equal(init.headers.Authorization, 'Bearer ' + upstream);
      assert.equal(JSON.parse(init.body).p_kind, 'gemini');
      return Response.json(quotaAllows);
    }
    assert.match(url, /:generateContent$/);
    assert.equal(JSON.parse(init.body).contents.length, 1);
    generationCalls++;
    return Response.json({ candidates:[{ finishReason:'STOP', content:{ parts:[{ text:'{"score":8}' }] } }] });
  });
  const request = async (body, token) => {
    const res = response();
    await handler({ method:'POST', headers:token ? { authorization:'Bearer ' + token } : {}, body }, res);
    return res;
  };
  const session = { task:'widget-review-session', ownerId:'ignored-claim' };
  assert.equal((await request(session)).statusCode, 401);
  assert.equal((await request(session, upstream)).statusCode, 429);
  quotaAllows = true;
  const issued = await request(session, upstream);
  assert.equal(issued.statusCode, 200);
  assert.equal(issued.headers['Cache-Control'], 'private, no-store');
  assert.equal(issued.body.ownerId, owner);
  const grant = issued.body.token;
  const baseline = usageCalls;
  for (const body of [session, { contents:[{ role:'user', parts:[{ text:'unrelated' }] }] }, { task:'other' }]) {
    assert.equal((await request(body, grant)).statusCode, 401);
  }
  const ordinaryGuard = response();
  assert.equal(await requireUser({ headers:{ authorization:'Bearer ' + grant } }, ordinaryGuard), null);
  assert.equal(ordinaryGuard.statusCode, 401);
  assert.equal(usageCalls, baseline);
  assert.equal(generationCalls, 0);
  assert.deepEqual((await request(card, grant)).body, { score:8 });
  assert.equal(generationCalls, 1);
  quotaAllows = false;
  assert.equal((await request(card, grant)).statusCode, 429);
  assert.equal(generationCalls, 1);
  assert.equal(usageCalls, baseline + 2);
});

test('a stalled widget grade has one deadline across auth, quota and generation', async t => {
  for (const stalledAt of ['auth', 'quota', 'generation']) {
    await t.test(stalledAt, async sub => {
      const deadline = new AbortController();
      sub.mock.method(AbortSignal, 'timeout', ms => {
        assert.equal(ms, 12_000);
        return deadline.signal;
      });
      const calls = [];
      sub.mock.method(globalThis, 'fetch', async (url, init) => {
        const stage = url.endsWith('/auth/v1/user') ? 'auth'
          : url.endsWith('/rpc/consume_api_quota') ? 'quota' : 'generation';
        calls.push(stage);
        if (stage === stalledAt) {
          deadline.abort(new DOMException('fixture timeout', 'TimeoutError'));
          init.signal.throwIfAborted();
        }
        return Response.json(stage === 'auth' ? { id: stalledAt } : true);
      });
      const token = mockAccessToken(stalledAt, Math.floor(Date.now() / 1000) + 3600);
      const grant = issueWidgetReviewSession({ id: stalledAt, token }, widgetReviewSecret());
      const res = response();
      await handler({ method: 'POST', headers: { authorization: 'Bearer ' + grant.token }, body: card }, res);
      assert.equal(res.statusCode, 504);
      assert.equal(res.body.score, undefined);
      assert.equal(calls.at(-1), stalledAt);
    });
  }
});
