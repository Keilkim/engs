import { useCallback, useEffect, useMemo } from 'react';
import { useToast } from '../feedback';
import usePageHidden from '../../hooks/usePageHidden';
import { createDeferredCommits, UNDO_WINDOW_MS } from '../../services/deferredCommit';

/**
 * Deletes that can be taken back for a few seconds. `remove({ key, message, hide,
 * restore, commit, failMessage })` hides the thing at once and shows
 * "<message> · 되돌리기"; `commit` (the server delete) runs when that window closes
 * (its clock stops while the line is pointed at or focused), when the screen unmounts,
 * when the page is hidden or left, or before signing out (flushDeferredCommits). 되돌리기 calls `restore`, and so
 * does a commit that fails, with `failMessage` on the status line. `remove.undo(key)` takes a
 * waiting delete back from code (as 되돌리기 does), e.g. when the learner opens the same word
 * again instead of tapping 되돌리기; `remove.has(key)` tells whether one is waiting.
 */
export function useUndoableDelete() {
  const toast = useToast();
  const commits = useMemo(() => createDeferredCommits(), []);

  useEffect(() => () => { void commits.flush(); }, [commits]);
  // A phone may discard a background tab without `pagehide`, so hiding commits too.
  usePageHidden(useCallback(() => { void commits.flush(); }, [commits]));

  return useMemo(() => Object.assign(({ key, message, hide, restore, commit, failMessage }) => {
    let toastId = null;
    const dismiss = () => { if (toastId != null) toast.dismiss(toastId); };
    hide();
    commits.schedule(key, {
      commit: async () => {
        dismiss();
        try {
          await commit();
        } catch (err) {
          console.error('Undoable delete failed:', err);
          restore();
          toast.show({ tone: 'error', message: failMessage });
        }
      },
      undo: () => {
        dismiss();
        restore();
      },
    });
    toastId = toast.show({
      message,
      action: { label: '되돌리기', onClick: () => commits.undo(key), undo: true },
      duration: UNDO_WINDOW_MS,
      onHold: on => commits.hold(key, on),
      key: `undo:${key}`,
    });
  }, { undo: key => commits.undo(key), has: key => commits.has(key) }), [commits, toast]);
}

/** `list` without the row `id`. */
export const withoutRow = (list, id) => (list.some(row => row.id === id) ? list.filter(row => row.id !== id) : list);

/** `list` with `row` back in creation order (lists here are oldest first), unless it is there. */
export function withRow(list, row) {
  if (list.some(item => item.id === row.id)) return list;
  const at = list.findIndex(item => String(item.created_at ?? '') > String(row.created_at ?? ''));
  return at === -1 ? [...list, row] : [...list.slice(0, at), row, ...list.slice(at)];
}
