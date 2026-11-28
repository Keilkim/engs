// Where a key press lands, so a screen-wide shortcut knows when to stay out of the way.
// Pure (no React); `target` only needs `closest()` (and `matches()` for :focus-visible),
// so tests can pass a stand-in.

// A slider moves on arrows (and Home/End/Page keys) but types nothing.
const SLIDER = 'input[type="range"]';
// Typing goes here: every key belongs to the field.
const FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
// A focused control presses itself on Space/Enter (native buttons and their ARIA roles).
const CONTROL = 'button, a[href], summary, [role="button"], [role="link"], [role="menuitem"], '
  + '[role="menuitemradio"], [role="menuitemcheckbox"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"]';

/** 'field' (typing goes there), 'control' (Space/Enter press it) or null. */
export function keyTarget(target) {
  if (!target || typeof target.closest !== 'function') return null;
  if (target.closest(FIELD)) return 'field';
  if (target.closest(CONTROL)) return 'control';
  return null;
}

const ACTIVATION_KEYS = new Set(['Enter', ' ', 'Spacebar']);
const SLIDER_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

// Whether the learner reached the element with the keyboard. A button or slider that only
// kept focus after a click or drag (no :focus-visible) does not own the keys that follow.
// Without `matches` (or the selector) it counts as keyboard-reached, which always yields.
function reachedByKeyboard(element) {
  try {
    return typeof element?.matches === 'function' ? element.matches(':focus-visible') : true;
  } catch {
    return true;
  }
}

/**
 * Whether a screen-wide shortcut may take this keydown: nobody took it yet, no modifier
 * or IME composition, not typed into a field, not a Space/Enter meant for a control or
 * an arrow meant for a slider the learner reached with the keyboard, and nothing
 * (`covered`: a menu, panel or dialog) open over the screen.
 */
export function mayTakeShortcut(event, { covered = false } = {}) {
  if (!event || event.defaultPrevented || covered) return false;
  if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.keyCode === 229) return false;
  const slider = typeof event.target?.closest === 'function' ? event.target.closest(SLIDER) : null;
  if (slider) return !(SLIDER_KEYS.has(event.key) && reachedByKeyboard(slider));
  const kind = keyTarget(event.target);
  if (kind === 'field') return false;
  if (kind === 'control') return !(ACTIVATION_KEYS.has(event.key) && reachedByKeyboard(event.target.closest(CONTROL)));
  return true;
}
