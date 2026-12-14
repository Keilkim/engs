import test from 'node:test';
import assert from 'node:assert/strict';
import { stackedPlayerHeight } from './playerSize.js';

const phone = { width: 390, height: 784 };

test('a portrait Reel can grow and shrink from the default 45% on a tall phone', () => {
  const height = px => stackedPlayerHeight(px, phone, 9 / 16);
  assert.equal(height(0), 30);
  assert.equal(height(392), 50);
  assert.equal(height(784), 72);
});

test('a square post stops growing when the video fills the width', () => {
  assert.equal(stackedPlayerHeight(784, phone, 1), 100 * phone.width / phone.height);
});

test('even when a full-width landscape video takes less than 30%, it can shrink', () => {
  const height = px => stackedPlayerHeight(px, phone, 16 / 9);
  assert.equal(height(784), 100 * phone.width * 9 / 16 / phone.height);
  assert.equal(height(196), 25);
  assert.ok(height(0) > 0 && height(0) < 25);
});
