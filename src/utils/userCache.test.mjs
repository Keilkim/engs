import test from 'node:test';
import assert from 'node:assert/strict';
import { createUserCache, retainUserCache, userCacheKey } from './userCache.js';

function memoryStorage(entries = {}) {
  const map = new Map(Object.entries(entries));
  return {
    get length() { return map.size; },
    key: i => [...map.keys()][i] ?? null,
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    keys: () => [...map.keys()],
  };
}

test('caches of different accounts never read each other', () => {
  const storage = memoryStorage();
  const cache = createUserCache(() => storage);
  cache.write('a', 'feed', { items: [1] });
  assert.deepEqual(cache.read('a', 'feed', null), { items: [1] });
  assert.equal(cache.read('b', 'feed', null), null);
});

test('without an account nothing is read or written', () => {
  const storage = memoryStorage();
  const cache = createUserCache(() => storage);
  cache.write(null, 'feed', { items: [1] });
  assert.deepEqual(storage.keys(), []);
  assert.equal(cache.read(null, 'feed', 'fallback'), 'fallback');
});

test('unavailable storage and corrupt values fall back silently', () => {
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('full'); } };
  const cache = createUserCache(() => broken);
  cache.write('a', 'feed', 1);
  assert.equal(cache.read('a', 'feed', 'fallback'), 'fallback');
  const corrupt = memoryStorage({ [userCacheKey('a', 'feed')]: '{bad' });
  assert.equal(createUserCache(() => corrupt).read('a', 'feed', 'fallback'), 'fallback');
});

test('only the signed-in account keeps its caches, in every storage', () => {
  const local = memoryStorage({
    [userCacheKey('a', 'feed')]: '1', [userCacheKey('b', 'feed')]: '2', theme: 'dark',
  });
  const session = memoryStorage({ [userCacheKey('b', 'prefs')]: '3' });
  retainUserCache([local, session], 'a');
  assert.deepEqual(local.keys(), [userCacheKey('a', 'feed'), 'theme']);
  assert.deepEqual(session.keys(), []);
  retainUserCache([local, session], null);
  assert.deepEqual(local.keys(), ['theme']);
});

test('an account id that prefixes another never keeps the other account caches', () => {
  const local = memoryStorage({ [userCacheKey('ab', 'feed')]: '1' });
  retainUserCache([local], 'a');
  assert.deepEqual(local.keys(), []);
});

test('foreign-key rule matches retention for any store', async () => {
  const { isForeignUserCacheKey } = await import('./userCache.js');
  assert.equal(isForeignUserCacheKey(userCacheKey('a', 'home'), 'a'), false);
  assert.equal(isForeignUserCacheKey(userCacheKey('ab', 'home'), 'a'), true);
  assert.equal(isForeignUserCacheKey(userCacheKey('a', 'home'), null), true);
  assert.equal(isForeignUserCacheKey('theme', null), false);
  assert.equal(isForeignUserCacheKey(42, 'a'), false);
});
