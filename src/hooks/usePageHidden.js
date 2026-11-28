import { useEffect, useRef } from 'react';

/**
 * Calls `onHidden` when the page stops being seen: the tab is hidden (another app,
 * a locked screen) or the page is being left. For sound and the microphone, which
 * should never keep going while the learner is away, and for writes that must not wait:
 * a phone often discards a background tab without ever sending `pagehide`.
 */
export default function usePageHidden(onHidden) {
  const callback = useRef(onHidden);
  useEffect(() => { callback.current = onHidden; });

  useEffect(() => {
    const hide = () => { if (document.hidden) callback.current?.(); };
    const leave = () => callback.current?.();
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', leave);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', leave);
    };
  }, []);
}
