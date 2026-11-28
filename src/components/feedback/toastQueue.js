// Pure rules for the app's quiet status line (FeedbackProvider renders it).

export const TOAST_TONES = ['info', 'success', 'error'];
// At most this many at once: a second one can stack, a third pushes out the oldest.
export const TOAST_LIMIT = 2;

const TONE_MS = { info: 4000, success: 4000, error: 6000 };
// An offered action (다시 시도, 되돌리기) needs time to be read and reached.
const ACTION_MS = 8000;

/**
 * A toast from `show()`'s argument (a string or { message, tone, action, duration, key,
 * onHold }), or null when there is nothing to say. `key` names a toast that a newer one with
 * the same key replaces; by default the same tone and message replace each other, so repeated
 * taps on a failing control never stack identical lines. `action.undo` marks an action that
 * takes back what was just done (Ctrl/⌘+Z runs it too); `onHold(on)` hears when the line is
 * held open (pointed at or focused), so work timed to it can wait as well.
 */
export function normalizeToast(input, id) {
  const options = typeof input === 'string' ? { message: input } : input || {};
  const message = typeof options.message === 'string' ? options.message.trim() : '';
  if (!message) return null;
  const tone = TOAST_TONES.includes(options.tone) ? options.tone : 'info';
  const action = options.action && typeof options.action.onClick === 'function'
    && typeof options.action.label === 'string' && options.action.label.trim()
    ? { label: options.action.label.trim(), onClick: options.action.onClick, undo: options.action.undo === true }
    : null;
  const duration = Number.isFinite(options.duration) && options.duration > 0
    ? options.duration
    : Math.max(TONE_MS[tone], action ? ACTION_MS : 0);
  const key = options.key != null && options.key !== '' ? String(options.key) : `${tone}:${message}`;
  const onHold = typeof options.onHold === 'function' ? options.onHold : null;
  return { id, key, message, tone, action, duration, onHold };
}

/** The newest toast that offers an undo, or null: what Ctrl/⌘+Z takes back. */
export function newestUndo(list) {
  for (let i = (list?.length || 0) - 1; i >= 0; i -= 1) {
    if (list[i].action?.undo) return list[i];
  }
  return null;
}

/** Ctrl+Z (⌘+Z on a Mac) without Shift or Alt, not mid-composition or already taken. */
export function isUndoKey(event) {
  return !!event && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229
    && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey
    && (event.code === 'KeyZ' || String(event.key).toLowerCase() === 'z');
}

/** `list` with `toast` added as the newest, replacing one with its key and keeping at most `limit`. */
export function enqueueToast(list, toast, limit = TOAST_LIMIT) {
  return [...list.filter(item => item.key !== toast.key), toast].slice(-Math.max(1, limit));
}

export function dismissToast(list, id) {
  return list.some(item => item.id === id) ? list.filter(item => item.id !== id) : list;
}

/** Defaults for the confirm sheet; it is only for actions that cannot be taken back. */
export function normalizeConfirm(input) {
  const options = typeof input === 'string' ? { title: input } : input || {};
  const text = value => (typeof value === 'string' ? value.trim() : '');
  return {
    title: text(options.title) || '계속할까요?',
    message: text(options.message),
    confirmLabel: text(options.confirmLabel) || '확인',
    cancelLabel: text(options.cancelLabel) || '취소',
    tone: options.tone === 'danger' ? 'danger' : 'default',
  };
}

/**
 * How far the status line rises so it sits above whatever is fixed at the bottom of the screen
 * where it would appear (a floating add button, a page bar, a chat input): the distance from the
 * viewport bottom to the highest such bar top. A layer reaching up past `room` (a full-screen
 * overlay, a tall sheet) is not a bar, and rising above it would push the line off screen.
 */
export function bottomClearance(rects, viewportHeight, room = 0) {
  let lift = 0;
  for (const rect of rects || []) {
    if (!rect || !(rect.height > 0) || rect.top < room || rect.top >= viewportHeight) continue;
    lift = Math.max(lift, viewportHeight - rect.top);
  }
  return Math.round(lift);
}
