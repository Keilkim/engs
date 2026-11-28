// Per-account browser caches. The account id is part of every key, so one
// browser profile never shows a cache built for another account, and a single
// prefix lets a sign-out drop that account's caches without a list of names.
const PREFIX = 'orange-dust:user:';

export function userCacheKey(userId, name) {
  return userId ? `${PREFIX}${userId}:${name}` : null;
}

function keysOf(storage) {
  const keys = [];
  for (let i = 0; i < storage.length; i += 1) keys.push(storage.key(i));
  return keys;
}

// True for a per-account key that the signed-in account (none while signed out)
// must not keep. Shared by every store (Web Storage, IndexedDB) so one rule decides.
export function isForeignUserCacheKey(key, userId) {
  if (typeof key !== 'string' || !key.startsWith(PREFIX)) return false;
  return !(userId && key.startsWith(`${PREFIX}${userId}:`));
}

// Only the signed-in account's caches may stay (none while signed out).
export function retainUserCache(storages, userId) {
  for (const storage of storages) {
    try {
      keysOf(storage)
        .filter(key => isForeignUserCacheKey(key, userId))
        .forEach(key => storage.removeItem(key));
    } catch { /* storage unavailable (private mode) */ }
  }
}

// getStorage picks where the current session lives, so a cache never outlives
// a login that was meant to end with the browser.
export function createUserCache(getStorage) {
  return {
    read(userId, name, fallback) {
      const key = userCacheKey(userId, name);
      if (!key) return fallback;
      try {
        const value = getStorage().getItem(key);
        return value ? JSON.parse(value) : fallback;
      } catch {
        return fallback;
      }
    },
    write(userId, name, value) {
      const key = userCacheKey(userId, name);
      if (!key) return;
      try {
        getStorage().setItem(key, JSON.stringify(value));
      } catch { /* ignore quota / private-mode failures */ }
    },
  };
}
