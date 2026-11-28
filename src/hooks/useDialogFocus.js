import { useEffect, useRef } from 'react';
import { useDismissable } from './useDismissable';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), '
  + 'textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable]:not([contenteditable="false"])';
// Open dialogs, newest last: only the top one keeps Tab inside itself.
const openDialogs = [];

function keepTabInside(event) {
  if (event.key !== 'Tab' || event.defaultPrevented) return;
  const dialog = openDialogs.at(-1)?.current;
  if (!dialog) return;
  const items = [...dialog.querySelectorAll(FOCUSABLE)].filter(item => item.getClientRects().length > 0);
  const active = document.activeElement;
  const first = items[0];
  const last = items.at(-1);
  if (!first) {
    event.preventDefault();
    dialog.focus({ preventScroll: true });
  } else if (!dialog.contains(active)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  } else if (event.shiftKey && (active === first || active === dialog)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * Modal dialog plumbing shared by the app's centered dialogs.
 *
 * While `open`: remembers what had focus, moves focus to the dialog container
 * (not its first field — on iOS that would raise the keyboard over half the
 * card), locks page scroll behind the dim layer, and joins the app's dismiss
 * layer (useDismissable): Escape goes to `onEscape` while this is the top-most
 * open surface, and never past it to the screen behind. Tab and Shift+Tab go
 * round the dialog's own controls, never to the page under the dim layer. On close or unmount it
 * restores the page's scroll and returns focus to whatever opened the dialog.
 *
 * Returns a ref for the dialog element, which should carry tabIndex={-1}.
 */
export function useDialogFocus(open, { onEscape } = {}) {
  const dialogRef = useRef(null);
  useDismissable(open, onEscape);

  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    root.style.overflow = 'hidden';
    dialogRef.current?.focus({ preventScroll: true });
    openDialogs.push(dialogRef);
    if (openDialogs.length === 1) document.addEventListener('keydown', keepTabInside);

    return () => {
      const index = openDialogs.lastIndexOf(dialogRef);
      if (index >= 0) openDialogs.splice(index, 1);
      if (!openDialogs.length) document.removeEventListener('keydown', keepTabInside);
      root.style.overflow = previousOverflow;
      if (previous && typeof previous.focus === 'function' && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open]);

  return dialogRef;
}
