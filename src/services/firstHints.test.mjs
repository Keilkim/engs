import test from 'node:test';
import assert from 'node:assert/strict';
import { HINT_IDS, normalizeSeenHints, hasSeenHint, withHintSeen, readerHintLines, captionHintLines } from './firstHints.js';

test('seen list: unique ids, junk dropped', () => {
  assert.deepEqual(normalizeSeenHints(['reader', 'reader', 3, '', null, 'captions']), ['reader', 'captions']);
  assert.deepEqual(normalizeSeenHints('reader'), []);
  assert.deepEqual(normalizeSeenHints(undefined), []);
});

test('a hint is marked once and then stays seen', () => {
  let seen = [];
  assert.equal(hasSeenHint(seen, HINT_IDS.READER), false);
  seen = withHintSeen(seen, HINT_IDS.READER);
  seen = withHintSeen(seen, HINT_IDS.READER);
  assert.deepEqual(seen, ['reader']);
  assert.equal(hasSeenHint(seen, HINT_IDS.READER), true);
  assert.equal(hasSeenHint(seen, HINT_IDS.CAPTIONS), false);
  assert.deepEqual(withHintSeen(seen, ''), ['reader']);
});

test('reader hint names the gestures this device uses', () => {
  const touch = readerHintLines({ pointer: false, pages: true });
  assert.ok(touch.some(line => line.includes('옆으로 쓸')), 'sideways swipe = bookmark');
  assert.ok(touch.some(line => line.includes('위아래')), 'up/down = page turn');
  assert.ok(!touch.some(line => line.includes('B 키')));

  const pointer = readerHintLines({ pointer: true, pages: false });
  assert.ok(pointer.some(line => line.includes('B 키')));
  assert.ok(!pointer.some(line => line.includes('←/→')), 'one page: nothing to turn');
  assert.ok(!readerHintLines({ bookmark: false }).some(line => line.includes('북마크')));
});

test('caption hint: keys only where there is a keyboard', () => {
  assert.ok(captionHintLines({ pointer: true }).some(line => line.includes('Space')));
  assert.ok(!captionHintLines({ pointer: false }).some(line => line.includes('Space')));
});
