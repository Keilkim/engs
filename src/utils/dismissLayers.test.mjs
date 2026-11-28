import test from 'node:test';
import assert from 'node:assert/strict';
import { createLayerStack, isDismissKey, topLayer } from './dismissLayers.js';

const escape = (extra = {}) => ({ key: 'Escape', isComposing: false, keyCode: 27, defaultPrevented: false, target: null, ...extra });

test('isDismissKey: a plain Escape only', () => {
  assert.equal(isDismissKey(escape()), true);
  assert.equal(isDismissKey(escape({ key: 'Enter' })), false);
  // Ending an IME composition, or a press a control already handled, is not a close.
  assert.equal(isDismissKey(escape({ isComposing: true })), false);
  assert.equal(isDismissKey(escape({ keyCode: 229 })), false);
  assert.equal(isDismissKey(escape({ defaultPrevented: true })), false);
  assert.equal(isDismissKey(null), false);
});

test('one Escape closes the top-most layer only, then the one below', () => {
  const stack = createLayerStack();
  const closed = [];
  const closeChat = stack.open({ onDismiss: () => closed.push('chat') });
  stack.open({ onDismiss: () => closed.push('menu') });
  assert.equal(stack.handleKey(escape()), true);
  assert.deepEqual(closed, ['menu']);
  // The menu layer stays until its surface really closes (it removes itself then).
  closeChat();
  assert.equal(stack.size, 1);
});

test('layers close in any order and leave the rest intact', () => {
  const stack = createLayerStack();
  const hits = [];
  const a = stack.open({ onDismiss: () => hits.push('a') });
  const b = stack.open({ onDismiss: () => hits.push('b') });
  a();
  stack.handleKey(escape());
  assert.deepEqual(hits, ['b']);
  b();
  assert.equal(stack.size, 0);
  assert.equal(stack.handleKey(escape()), false);
});

test('a layer without onDismiss still keeps Escape from the screen behind', () => {
  const stack = createLayerStack();
  stack.open({});
  assert.equal(stack.handleKey(escape()), true);
});

test('a focus-scoped layer takes Escape only while focus is inside it', () => {
  const inside = { id: 'toast-button' };
  const toast = { within: target => target === inside, onDismiss() {} };
  assert.equal(topLayer([toast], null), null);
  assert.equal(topLayer([toast], inside), toast);

  const stack = createLayerStack();
  const hits = [];
  stack.open({ onDismiss: () => hits.push('menu') });
  stack.open({ within: target => target === inside, onDismiss: () => hits.push('toast') });
  // The newer status line does not steal Escape from the menu...
  stack.handleKey(escape());
  // ...unless the learner is on it.
  stack.handleKey(escape({ target: inside }));
  assert.deepEqual(hits, ['menu', 'toast']);
});

test('covered(): only layers over the screen count', () => {
  const stack = createLayerStack();
  const closeToast = stack.open({ within: () => false });
  assert.equal(stack.covered(), false);
  const closeMenu = stack.open({});
  assert.equal(stack.covered(), true);
  closeMenu();
  closeToast();
  assert.equal(stack.covered(), false);
});

test('a throwing focus check is treated as "not inside"', () => {
  const layer = { within() { throw new Error('detached'); } };
  assert.equal(topLayer([layer], {}), null);
});
