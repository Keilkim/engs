import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { useDismissable } from '../../hooks/useDismissable';
import { ToastContext, ConfirmContext } from './context';
import { normalizeToast, enqueueToast, dismissToast, normalizeConfirm, bottomClearance, newestUndo, isUndoKey } from './toastQueue';
import { keyTarget } from '../../utils/keyTargets';
import './feedback.css';

// A confirm button that appears under a finger ignores the rest of the tap that summoned it,
// so a double tap on "삭제" can never answer the sheet it just opened.
const ARM_MS = 350;
// Spacing between the status line and the viewport (or a bar) below it; matches --spacing-md.
const EDGE_GAP = 16;
// While a line is shown, how often it checks again for bars that opened or closed under it.
const REPLACE_MS = 300;

/**
 * Lift (px) that keeps the status line clear of controls fixed at the bottom of the page.
 * It hit-tests the band the line would cover at rest and rises above any fixed box found there,
 * so a page needs no registration and a bar hidden at this width (display: none) is never hit.
 */
function measureBottomLift(region) {
  const height = window.innerHeight;
  const first = region.firstElementChild?.getBoundingClientRect();
  if (!first || typeof document.elementsFromPoint !== 'function') return 0;
  // The band the stack covers at rest (no lift), safe-area inset included.
  const lift = parseFloat(region.style.getPropertyValue('--feedback-toast-offset')) || 0;
  const band = height - (region.getBoundingClientRect().top + lift);
  const fixedOf = new Map();
  const nearestFixed = element => {
    if (!element || element === document.body) return null;
    if (!fixedOf.has(element)) {
      fixedOf.set(element, getComputedStyle(element).position === 'fixed' ? element : nearestFixed(element.parentElement));
    }
    return fixedOf.get(element);
  };
  const bars = new Set();
  for (let y = height - 1; y > height - band; y -= 12) {
    for (const x of [first.left + 8, first.left + first.width / 2, first.right - 8]) {
      for (const element of document.elementsFromPoint(x, y)) {
        const bar = region.contains(element) ? null : nearestFixed(element);
        if (bar) bars.add(bar);
      }
    }
  }
  return bottomClearance([...bars].map(bar => bar.getBoundingClientRect()), height, band + EDGE_GAP);
}

function Toast({ toast, onDismiss }) {
  const [held, setHeld] = useState(false);
  const remaining = useRef(toast.duration);
  const ref = useRef(null);
  // Not a dialog: Escape closes it only while focus is inside it (a keyboard user who
  // tabbed to its action), never instead of the screen's own Escape.
  useDismissable(true, () => onDismiss(toast.id), { within: ref });

  // Work timed to this line (an undo window) waits while it is held, and goes on when it is
  // let go or closed.
  const { onHold } = toast;
  useEffect(() => {
    if (!held || !onHold) return undefined;
    onHold(true);
    return () => onHold(false);
  }, [held, onHold]);

  // Focus that came here (a keyboard user tabbed to 되돌리기) goes back where it came from
  // when the line leaves under it, instead of falling to the page body.
  const returnTo = useRef(null);
  useEffect(() => () => {
    const back = returnTo.current;
    const active = document.activeElement;
    if (back?.isConnected && (!active || active === document.body)) back.focus({ preventScroll: true });
  }, []);

  // Leaves on its own, but never while it is pointed at or focused (there is time to read and act).
  useEffect(() => {
    if (held) return undefined;
    const startedAt = Date.now();
    const timer = setTimeout(() => onDismiss(toast.id), Math.max(0, remaining.current));
    return () => {
      clearTimeout(timer);
      remaining.current -= Date.now() - startedAt;
    };
  }, [held, toast.id, onDismiss]);

  return (
    <div
      ref={ref}
      className={`feedback-toast is-${toast.tone}`}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={event => {
        setHeld(true);
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) returnTo.current = event.relatedTarget;
      }}
      onBlur={event => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        setHeld(false);
        // Focus moved on to something else on purpose; nothing to give back.
        if (event.relatedTarget) returnTo.current = null;
      }}
    >
      <span className="feedback-toast-mark" aria-hidden="true" />
      <p className="feedback-toast-text">{toast.message}</p>
      {toast.action && (
        <button
          type="button"
          className="feedback-toast-action"
          aria-keyshortcuts={toast.action.undo ? 'Control+Z Meta+Z' : undefined}
          onClick={() => { onDismiss(toast.id); toast.action.onClick(); }}
        >
          {toast.action.label}
        </button>
      )}
      <button type="button" className="feedback-toast-close" aria-label="알림 닫기" onClick={() => onDismiss(toast.id)}>
        <span aria-hidden="true">×</span>
      </button>
    </div>
  );
}

function ConfirmSheet({ request, onSettle }) {
  const titleId = useId();
  const messageId = useId();
  const armedAt = useRef(Infinity);
  const dialogRef = useDialogFocus(true, { onEscape: () => onSettle(false) });

  useEffect(() => { armedAt.current = performance.now(); }, []);
  const accept = () => { if (performance.now() - armedAt.current >= ARM_MS) onSettle(true); };

  return (
    <div className="feedback-confirm-overlay" onClick={() => onSettle(false)}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={request.message ? messageId : undefined}
        className="feedback-confirm"
        onClick={event => event.stopPropagation()}
      >
        <h2 id={titleId} className="feedback-confirm-title">{request.title}</h2>
        {request.message && <p id={messageId} className="feedback-confirm-message">{request.message}</p>}
        <div className="feedback-confirm-actions">
          <button type="button" className="feedback-confirm-cancel" onClick={() => onSettle(false)}>
            {request.cancelLabel}
          </button>
          <button
            type="button"
            className={`feedback-confirm-accept${request.tone === 'danger' ? ' is-danger' : ''}`}
            onClick={accept}
          >
            {request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * One calm feedback layer for the whole app, mounted once at the root: a polite status line at
 * the bottom (useToast) and an in-app confirm sheet for actions that cannot be undone (useConfirm).
 */
export default function FeedbackProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const toastSeq = useRef(0);
  const dismiss = useCallback(id => setToasts(list => dismissToast(list, id)), []);
  const show = useCallback(input => {
    const toast = normalizeToast(input, ++toastSeq.current);
    if (!toast) return null;
    setToasts(list => enqueueToast(list, toast));
    return toast.id;
  }, []);
  const toastApi = useMemo(() => ({ show, dismiss }), [show, dismiss]);

  // Placed before paint each time the stack changes, then kept above any bottom bar while it
  // is shown: on resize (the keyboard too) and every so often, since a sheet or bar may open
  // or close under it without telling anyone.
  const regionRef = useRef(null);
  const toastCount = toasts.length;
  useLayoutEffect(() => {
    const region = regionRef.current;
    if (!region || !toastCount) return undefined;
    const place = () => {
      const next = `${measureBottomLift(region)}px`;
      if (region.style.getPropertyValue('--feedback-toast-offset') !== next) {
        region.style.setProperty('--feedback-toast-offset', next);
      }
    };
    place();
    const timer = setInterval(place, REPLACE_MS);
    const viewport = window.visualViewport;
    window.addEventListener('resize', place);
    viewport?.addEventListener('resize', place);
    return () => {
      clearInterval(timer);
      window.removeEventListener('resize', place);
      viewport?.removeEventListener('resize', place);
    };
  }, [toastCount]);

  // Ctrl/⌘+Z takes back what an undo line offers, so it never has to be reached by Tab in
  // time. Typing in a field keeps its own undo.
  const toastsRef = useRef(toasts);
  useEffect(() => { toastsRef.current = toasts; }, [toasts]);
  useEffect(() => {
    const onKey = event => {
      if (!isUndoKey(event) || keyTarget(event.target) === 'field') return;
      const target = newestUndo(toastsRef.current);
      if (!target) return;
      event.preventDefault();
      dismiss(target.id);
      target.action.onClick();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dismiss]);

  const [request, setRequest] = useState(null);
  const pending = useRef(null);
  const confirmSeq = useRef(0);
  const settle = useCallback(value => {
    const resolve = pending.current;
    pending.current = null;
    setRequest(null);
    resolve?.(value);
  }, []);
  // A newer question replaces an unanswered one, which counts as "취소".
  const confirm = useCallback(input => new Promise(resolve => {
    pending.current?.(false);
    pending.current = resolve;
    setRequest({ ...normalizeConfirm(input), id: ++confirmSeq.current });
  }), []);
  useEffect(() => () => { pending.current?.(false); pending.current = null; }, []);

  return (
    <ToastContext.Provider value={toastApi}>
      <ConfirmContext.Provider value={confirm}>
        {children}
        {/* Always mounted, so screen readers announce what is added to it. */}
        <div ref={regionRef} className="feedback-toasts" role="status" aria-live="polite">
          {toasts.map(toast => <Toast key={toast.id} toast={toast} onDismiss={dismiss} />)}
        </div>
        {request && <ConfirmSheet key={request.id} request={request} onSettle={settle} />}
      </ConfirmContext.Provider>
    </ToastContext.Provider>
  );
}
