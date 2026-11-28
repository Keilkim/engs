import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeToast, enqueueToast, dismissToast, normalizeConfirm, bottomClearance, newestUndo, isUndoKey, TOAST_LIMIT } from './toastQueue.js';

test('normalizeToast: a string or empty message', () => {
  assert.equal(normalizeToast('', 1), null);
  assert.equal(normalizeToast({ message: '   ' }, 1), null);
  assert.equal(normalizeToast(null, 1), null);
  const toast = normalizeToast('  저장했어요 ', 7);
  assert.equal(toast.id, 7);
  assert.equal(toast.message, '저장했어요');
  assert.equal(toast.tone, 'info');
  assert.equal(toast.action, null);
  assert.equal(toast.duration, 4000);
});

test('normalizeToast: errors and actions stay longer; an explicit duration wins', () => {
  assert.equal(normalizeToast({ message: 'x', tone: 'error' }, 1).duration, 6000);
  const withAction = normalizeToast({ message: 'x', action: { label: '다시 시도', onClick: () => {} } }, 1);
  assert.equal(withAction.duration, 8000);
  assert.equal(withAction.action.label, '다시 시도');
  assert.equal(normalizeToast({ message: 'x', duration: 1500 }, 1).duration, 1500);
  assert.equal(normalizeToast({ message: 'x', duration: -3 }, 1).duration, 4000);
});

test('normalizeToast: unknown tones fall back and half-formed actions are dropped', () => {
  assert.equal(normalizeToast({ message: 'x', tone: 'loud' }, 1).tone, 'info');
  assert.equal(normalizeToast({ message: 'x', action: { label: '다시' } }, 1).action, null);
  assert.equal(normalizeToast({ message: 'x', action: { label: ' ', onClick: () => {} } }, 1).action, null);
});

test('enqueueToast: newest last, capped, oldest leaves first', () => {
  let list = [];
  for (let i = 1; i <= TOAST_LIMIT + 1; i += 1) list = enqueueToast(list, normalizeToast(`m${i}`, i));
  assert.equal(list.length, TOAST_LIMIT);
  assert.deepEqual(list.map(item => item.message), ['m2', 'm3']);
});

test('enqueueToast: the same message (or key) replaces its earlier copy instead of stacking', () => {
  let list = enqueueToast([], normalizeToast({ message: '실패했어요', tone: 'error' }, 1));
  list = enqueueToast(list, normalizeToast({ message: '다른 소식' }, 2));
  list = enqueueToast(list, normalizeToast({ message: '실패했어요', tone: 'error' }, 3));
  assert.deepEqual(list.map(item => item.id), [2, 3]);

  list = enqueueToast([], normalizeToast({ message: '하나', key: 'pin' }, 1));
  list = enqueueToast(list, normalizeToast({ message: '둘', key: 'pin' }, 2));
  assert.deepEqual(list.map(item => item.message), ['둘']);
});

test('dismissToast removes by id and keeps the same list when nothing matches', () => {
  const list = enqueueToast([], normalizeToast('a', 1));
  assert.equal(dismissToast(list, 99), list);
  assert.deepEqual(dismissToast(list, 1), []);
});

test('normalizeConfirm fills calm Korean defaults', () => {
  assert.deepEqual(normalizeConfirm({ title: '삭제할까요?', tone: 'danger', confirmLabel: '삭제' }), {
    title: '삭제할까요?', message: '', confirmLabel: '삭제', cancelLabel: '취소', tone: 'danger',
  });
  assert.equal(normalizeConfirm().title, '계속할까요?');
  assert.equal(normalizeConfirm({ tone: 'odd' }).tone, 'default');
});

test('bottomClearance: rises above the highest bottom bar, never above a full-screen layer', () => {
  assert.equal(bottomClearance([], 800), 0);
  // A 52px floating button 20px above the bottom, and a 60px bar flush with it.
  assert.equal(bottomClearance([{ top: 728, height: 52 }, { top: 740, height: 60 }], 800, 100), 72);
  // A full-screen tap layer (or anything reaching above the room the line needs) is skipped.
  assert.equal(bottomClearance([{ top: 0, height: 800 }, { top: 740, height: 60 }], 800, 100), 60);
  assert.equal(bottomClearance([{ top: 50, height: 750 }], 800, 100), 0);
  // Hidden or off-screen boxes do not count.
  assert.equal(bottomClearance([{ top: 760, height: 0 }, { top: 820, height: 40 }, null], 800, 100), 0);
});

test('newestUndo: Ctrl/⌘+Z takes back the newest undoable line only', () => {
  const retry = normalizeToast({ message: 'r', action: { label: '다시 시도', onClick: () => {} } }, 1);
  const undo = normalizeToast({ message: 'u', action: { label: '되돌리기', onClick: () => {}, undo: true } }, 2);
  const plain = normalizeToast('p', 3);
  assert.equal(retry.action.undo, false);
  assert.equal(newestUndo([undo, retry, plain]), undo);
  assert.equal(newestUndo([retry, plain]), null);
  assert.equal(newestUndo(null), null);
});

test('isUndoKey: Ctrl+Z or ⌘+Z, whatever the layout, never with Shift or mid-composition', () => {
  const key = extra => ({ key: 'z', code: 'KeyZ', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
    isComposing: false, keyCode: 90, defaultPrevented: false, ...extra });
  assert.equal(isUndoKey(key({ ctrlKey: true })), true);
  assert.equal(isUndoKey(key({ metaKey: true, key: 'ㅋ' })), true);
  assert.equal(isUndoKey(key({})), false);
  assert.equal(isUndoKey(key({ metaKey: true, shiftKey: true })), false);
  assert.equal(isUndoKey(key({ ctrlKey: true, isComposing: true })), false);
  assert.equal(isUndoKey(key({ ctrlKey: true, defaultPrevented: true })), false);
});

test('normalizeToast: onHold is kept only when it is a function', () => {
  const onHold = () => {};
  assert.equal(normalizeToast({ message: 'x', onHold }, 1).onHold, onHold);
  assert.equal(normalizeToast({ message: 'x', onHold: 'no' }, 1).onHold, null);
});
