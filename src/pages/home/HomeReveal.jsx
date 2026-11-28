import { useEffect, useState } from 'react';

// Longer than the CSS transition; settles the section if transitionend never fires
// (e.g. the tab was hidden mid-way).
const SETTLE_BACKUP_MS = 500;

/**
 * A Home section that can arrive late or turn out empty (the shelves). Opening and
 * closing animate its height (grid rows 0fr <-> 1fr), so the library below glides
 * instead of jumping when a feed lands or comes back empty. While closing it keeps
 * showing the last content it had, inert, and drops it once closed. A section that
 * is open on the first paint (cached) simply renders, with no motion.
 */
export default function HomeReveal({ open, children }) {
  // Derived from props during render (React's "previous render" pattern), so the
  // closing frames still have something to draw.
  const [kept, setKept] = useState(open ? children : null);
  const [wasOpen, setWasOpen] = useState(open);
  const [moving, setMoving] = useState(false);
  if (open && kept !== children) setKept(children);
  if (wasOpen !== open) {
    setWasOpen(open);
    setMoving(true);
  }

  useEffect(() => {
    if (!moving) return undefined;
    const timer = setTimeout(() => {
      setMoving(false);
      if (!open) setKept(null);
    }, SETTLE_BACKUP_MS);
    return () => clearTimeout(timer);
  }, [moving, open]);

  function handleTransitionEnd(event) {
    if (event.target !== event.currentTarget || event.propertyName !== 'grid-template-rows') return;
    setMoving(false);
    if (!open) setKept(null);
  }

  const state = open ? (moving ? 'opening' : 'open') : (moving ? 'closing' : 'closed');
  return (
    <div className="home-reveal" data-state={state} onTransitionEnd={handleTransitionEnd}>
      <div className="home-reveal-body" inert={!open} aria-hidden={open ? undefined : true}>
        {open ? children : kept}
      </div>
    </div>
  );
}
