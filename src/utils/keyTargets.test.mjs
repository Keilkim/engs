import test from 'node:test';
import assert from 'node:assert/strict';
import { keyTarget, mayTakeShortcut } from './keyTargets.js';

// A stand-in element: `matches` lists the selectors (comma-split) it sits inside.
const el = (...inside) => ({
  closest: selector => (selector.split(',').map(part => part.trim()).some(part => inside.includes(part)) ? {} : null),
});
const key = (k, extra = {}) => ({ key: k, code: k === ' ' ? 'Space' : k, target: el(), defaultPrevented: false,
  altKey: false, ctrlKey: false, metaKey: false, isComposing: false, keyCode: 0, ...extra });

test('keyTarget: fields, controls, the rest', () => {
  assert.equal(keyTarget(el('input')), 'field');
  assert.equal(keyTarget(el('textarea')), 'field');
  assert.equal(keyTarget(el('[contenteditable]:not([contenteditable="false"])')), 'field');
  assert.equal(keyTarget(el('button')), 'control');
  assert.equal(keyTarget(el('[role="menuitem"]')), 'control');
  assert.equal(keyTarget(el()), null);
  assert.equal(keyTarget(null), null);
  assert.equal(keyTarget({}), null);
});

test('mayTakeShortcut: typing in a field is never a shortcut', () => {
  assert.equal(mayTakeShortcut(key('ArrowRight', { target: el('input') })), false);
  assert.equal(mayTakeShortcut(key(' ', { target: el('textarea') })), false);
  assert.equal(mayTakeShortcut(key('ArrowRight')), true);
});

test('mayTakeShortcut: Space/Enter on a focused button press the button, arrows still work', () => {
  assert.equal(mayTakeShortcut(key(' ', { target: el('button') })), false);
  assert.equal(mayTakeShortcut(key('Enter', { target: el('button') })), false);
  assert.equal(mayTakeShortcut(key('ArrowLeft', { target: el('button') })), true);
  assert.equal(mayTakeShortcut(key(' ')), true);
});

test('mayTakeShortcut: modifiers, IME, a taken key or an open surface yield', () => {
  assert.equal(mayTakeShortcut(key('b', { metaKey: true })), false);
  assert.equal(mayTakeShortcut(key('b', { ctrlKey: true })), false);
  assert.equal(mayTakeShortcut(key('b', { altKey: true })), false);
  assert.equal(mayTakeShortcut(key('b', { isComposing: true })), false);
  assert.equal(mayTakeShortcut(key('b', { keyCode: 229 })), false);
  assert.equal(mayTakeShortcut(key('b', { defaultPrevented: true })), false);
  assert.equal(mayTakeShortcut(key('b'), { covered: true }), false);
  assert.equal(mayTakeShortcut(null), false);
});

// A stand-in that also answers :focus-visible (whether it was reached with the keyboard).
const focused = (keyboard, ...inside) => {
  const node = { matches: selector => selector === ':focus-visible' && keyboard };
  return { closest: selector => (selector.split(',').map(part => part.trim()).some(part => inside.includes(part)) ? node : null) };
};

test('mayTakeShortcut: a button kept focused by a click does not own Space/Enter', () => {
  assert.equal(mayTakeShortcut(key(' ', { target: focused(false, 'button') })), true);
  assert.equal(mayTakeShortcut(key('Enter', { target: focused(false, 'button') })), true);
  assert.equal(mayTakeShortcut(key(' ', { target: focused(true, 'button') })), false);
});

test('mayTakeShortcut: a slider keeps its arrows only when reached with the keyboard, never Space', () => {
  const slider = 'input[type="range"]';
  assert.equal(keyTarget(el(slider, 'input')), 'field');
  assert.equal(mayTakeShortcut(key(' ', { target: focused(true, slider, 'input') })), true);
  assert.equal(mayTakeShortcut(key('ArrowRight', { target: focused(true, slider, 'input') })), false);
  assert.equal(mayTakeShortcut(key('ArrowRight', { target: focused(false, slider, 'input') })), true);
  assert.equal(mayTakeShortcut(key('ArrowLeft', { target: el(slider, 'input') })), false);
});
