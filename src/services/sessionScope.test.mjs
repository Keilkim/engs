import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

function memoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: i => [...map.keys()][i] ?? null,
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    keys: () => [...map.keys()],
  };
}

// Each load gets a fresh module, auth mock and storages.
async function load({ storedUserId }) {
  const auth = { getSessionCalls: 0, listeners: [] };
  let resolveSession;
  const sessionRead = new Promise(resolve => { resolveSession = resolve; });
  auth.mock = {
    onAuthStateChange(callback) { auth.listeners.push(callback); },
    getSession() { auth.getSessionCalls += 1; return sessionRead; },
  };
  auth.finishStartup = () => resolveSession({ data: { session: storedUserId ? { user: { id: storedUserId } } : null }, error: null });
  auth.emit = userId => auth.listeners.forEach(cb => cb('EVENT', userId ? { user: { id: userId } } : null));
  globalThis.localStorage = memoryStorage();
  globalThis.sessionStorage = memoryStorage();
  globalThis.__scopeAuth = auth.mock;
  const bundle = await build({ entryPoints: [fileURLToPath(new URL('./sessionScope.js', import.meta.url))], bundle: true,
    write: false, format: 'esm', platform: 'node', plugins: [{ name: 'scope-boundaries', setup(builder) {
      builder.onResolve({ filter: /^\.\/supabase$/ }, args => ({ path: args.path, namespace: 'mock' }));
      builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const supabase = { auth: globalThis.__scopeAuth };' }));
    } }] });
  const mod = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}#${Math.random()}`);
  return { mod, auth };
}

test('captures before startup share the one local session read and never ask the Auth server', async () => {
  const { mod, auth } = await load({ storedUserId: 'a' });
  const captures = [mod.captureSessionScope(), mod.captureSessionScope(), mod.captureSessionScope()];
  auth.finishStartup();
  const scopes = await Promise.all(captures);
  assert.equal(auth.getSessionCalls, 1);
  assert.ok(scopes.every(scope => scope === scopes[0] && scope.userId === 'a'));
  assert.equal(await mod.captureSessionScope(), scopes[0]);
  assert.equal(auth.getSessionCalls, 1);
});

test('signing out drops the account caches and a new account never reads the old ones', async () => {
  const { mod, auth } = await load({ storedUserId: 'a' });
  auth.finishStartup();
  await mod.sessionScopeReady;
  mod.userCache.write('a', 'feed', [1]);
  localStorage.setItem('theme', 'dark');
  auth.emit(null);
  assert.equal(mod.userCache.read('a', 'feed', null), null);
  assert.deepEqual(localStorage.keys(), ['theme']);
  auth.emit('b');
  assert.equal(mod.getSessionScopeSnapshot().userId, 'b');
});

test('a signed-out start removes caches left by an earlier account', async () => {
  const { mod, auth } = await load({ storedUserId: null });
  mod.userCache.write('a', 'feed', [1]);
  auth.finishStartup();
  await mod.sessionScopeReady;
  assert.deepEqual(localStorage.keys(), []);
});

test('without auto-login the caches live with the session, not on disk', async () => {
  const { mod, auth } = await load({ storedUserId: 'a' });
  auth.finishStartup();
  await mod.sessionScopeReady;
  localStorage.setItem('autoLogin', 'false');
  mod.userCache.write('a', 'feed', [1]);
  assert.deepEqual(localStorage.keys(), ['autoLogin']);
  assert.deepEqual(mod.userCache.read('a', 'feed', null), [1]);
});
