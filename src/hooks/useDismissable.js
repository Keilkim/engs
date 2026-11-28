import { useEffect, useRef } from 'react';
import { createLayerStack } from '../utils/dismissLayers';

// One stack and one listener for the whole app (see utils/dismissLayers).
const stack = createLayerStack();
let listening = false;

function onKeyDown(event) {
  if (stack.handleKey(event)) event.preventDefault();
}

function syncListener() {
  if (typeof document === 'undefined') return;
  const needed = stack.size > 0;
  if (needed === listening) return;
  listening = needed;
  // Bubble phase on the document: a control that handles Escape itself (and prevents
  // the default) is left alone, and screen shortcuts on window run after this.
  if (needed) document.addEventListener('keydown', onKeyDown);
  else document.removeEventListener('keydown', onKeyDown);
}

/**
 * While `open`, this surface is a dismiss layer: Escape closes it when it is the top-most
 * open surface. `onDismiss` may be omitted for a surface that must be answered, which then
 * only keeps Escape from reaching what is behind it. `within` (a ref) limits the layer to
 * while focus is inside that element, for surfaces that do not cover the screen.
 */
export function useDismissable(open, onDismiss, { within = null } = {}) {
  const onDismissRef = useRef(onDismiss);
  useEffect(() => { onDismissRef.current = onDismiss; });

  const scoped = !!within;
  useEffect(() => {
    if (!open) return undefined;
    const close = stack.open({
      onDismiss: () => onDismissRef.current?.(),
      within: scoped ? target => !!(target && within.current?.contains(target)) : null,
    });
    syncListener();
    return () => { close(); syncListener(); };
  }, [open, scoped, within]);
}

/** Whether a menu, panel or dialog is open over the screen; screen-wide shortcuts yield then. */
export function hasOpenLayer() {
  return stack.covered();
}

export default useDismissable;
