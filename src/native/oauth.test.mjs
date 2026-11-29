import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { authenticateProvider } from './oauth.js';

const redirect = 'https://engs-red.vercel.app/ios-auth.html';
const credentials = { access_token: 'test-access', refresh_token: 'test-refresh' };

function flow(callback, exchangeError = null, provider = 'google') {
  const calls = [];
  const run = () => authenticateProvider({
    signInWithOAuth: async request => {
      calls.push(request);
      return { data: { url: 'https://example.test/auth/v1/authorize' } };
    },
    exchangeCodeForSession: async code => {
      calls.push(code);
      return { error: exchangeError, data: { session: credentials } };
    },
  }, { setSession: async tokens => { calls.push(tokens); return {}; } }, provider, redirect,
  url => { calls.push(url); return callback; });
  return { run, calls };
}

for (const provider of ['google', 'kakao']) {
  test(`a native ${provider} callback establishes the ordinary app session`, async () => {
    const { run, calls } = flow({ code: 'once' }, null, provider);
    await run();
    assert.deepEqual(calls, [
      { provider, options: { redirectTo: redirect, skipBrowserRedirect: true } },
      'https://example.test/auth/v1/authorize', 'once', credentials,
    ]);
  });
}

test('closing the sheet, an absent callback or an unsuccessful exchange leaves the app signed out', async () => {
  const cancelled = flow({ cancelled: true });
  await assert.rejects(cancelled.run, { name: 'AbortError' });
  const absent = flow(null);
  await assert.rejects(absent.run);
  const failed = flow({ code: 'expired' }, new Error('expired code'));
  await assert.rejects(failed.run, /expired code/);
  for (const { calls } of [cancelled, absent, failed]) assert.ok(!calls.includes(credentials));
});

test('the HTTPS callback returns only the one-time code or provider error to the authentication sheet', () => {
  const html = readFileSync(new URL('../../public/ios-auth.html', import.meta.url), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  for (const [search, hash, expected] of [
    ['?code=once&next=https://example.test', '#access_token=test', '?code=once'],
    ['', '#error=access_denied', '?error=access_denied'],
    ['', '#refresh_token=test', '?error=missing_code'],
  ]) {
    const link = {};
    let opened;
    const history = { replaceState: (_state, _title, path) => assert.equal(path, '/ios-auth.html') };
    const location = { search, hash, pathname: '/ios-auth.html', replace: url => { opened = url; } };
    runInNewContext(script, { URL, URLSearchParams, location, history, document: { getElementById: () => link } });
    assert.equal(opened, 'orangedust://auth/callback' + expected);
    assert.equal(link.href, opened);
  }
});
