import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';

export const ToastContext = createContext(null);
export const ConfirmContext = createContext(null);

// Outside the provider (an isolated render) feedback is dropped rather than crashing the caller.
const silentToast = { show: () => null, dismiss: () => {} };
const declineConfirm = () => Promise.resolve(false);

/**
 * The app's quiet status line: `show({ message, tone: 'info' | 'success' | 'error',
 * action?: { label, onClick, undo? }, duration?, key?, onHold? })` → id, and `dismiss(id)`.
 * Not a dialog: it never takes focus and leaves on its own. A line that offers an action
 * belongs to the screen that showed it, so it leaves when that screen unmounts: the
 * layer outlives routes, and a 다시 시도 must never act for a screen that is gone.
 */
export function useToast() {
  const api = useContext(ToastContext) || silentToast;
  const alive = useRef(true);
  // Ids of the action lines this screen showed, closed again when it unmounts.
  const [owned] = useState(() => new Set());
  const scoped = useMemo(() => ({
    show: input => {
      // Shown after the screen left (a late failure): the words stay, the action does not.
      const shown = input?.action && !alive.current ? { ...input, action: null } : input;
      const id = api.show(shown);
      if (id != null && shown?.action) owned.add(id);
      return id;
    },
    dismiss: id => {
      owned.delete(id);
      api.dismiss(id);
    },
  }), [api, owned]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      owned.forEach(id => api.dismiss(id));
      owned.clear();
    };
  }, [api, owned]);
  return scoped;
}

/**
 * `confirm({ title, message?, confirmLabel?, cancelLabel?, tone?: 'danger' })` → Promise<boolean>.
 * Only for actions that cannot be taken back (deleting data, paying for work); a reversible
 * action just runs, with an undo where one really exists.
 */
export function useConfirm() {
  return useContext(ConfirmContext) || declineConfirm;
}
