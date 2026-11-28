import test from 'node:test';
import assert from 'node:assert/strict';
import { hasSeenIntro, markIntroSeen } from './intro.js';

function memoryStorage() {
  const map = new Map();
  return { getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)), map };
}

test('hasSeenIntro: the account flag or this account\'s local copy', () => {
  const storage = memoryStorage();
  assert.equal(hasSeenIntro(null, storage), false);
  assert.equal(hasSeenIntro({ id: 'a' }, storage), false);
  assert.equal(hasSeenIntro({ id: 'a', user_metadata: { onboarding_completed: true } }, storage), true);
  storage.setItem('onboarding_completed:a', 'true');
  assert.equal(hasSeenIntro({ id: 'a' }, storage), true);
  // Another account on the same browser has not seen it.
  assert.equal(hasSeenIntro({ id: 'b' }, storage), false);
});

test('hasSeenIntro: unreadable storage is "not seen", not a crash', () => {
  const broken = { getItem() { throw new Error('blocked'); } };
  assert.equal(hasSeenIntro({ id: 'a' }, broken), false);
});

test('markIntroSeen: stores locally and saves to the account once', async () => {
  const storage = memoryStorage();
  const saves = [];
  markIntroSeen({ id: 'a' }, async updates => { saves.push(updates); }, storage);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(storage.getItem('onboarding_completed:a'), 'true');
  assert.deepEqual(saves, [{ onboarding_completed: true }]);

  markIntroSeen({ id: 'a', user_metadata: { onboarding_completed: true } }, async updates => { saves.push(updates); }, storage);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(saves.length, 1);
});

test('markIntroSeen: a failed save or blocked storage never throws', async () => {
  const blocked = { setItem() { throw new Error('quota'); } };
  assert.doesNotThrow(() => markIntroSeen({ id: 'a' }, async () => { throw new Error('offline'); }, blocked));
  assert.doesNotThrow(() => markIntroSeen({ id: 'a' }, () => { throw new Error('sync'); }, blocked));
  assert.doesNotThrow(() => markIntroSeen(null));
  await new Promise(resolve => setTimeout(resolve, 0));
});
