// Pure rules for turning pages with a mouse wheel or a trackpad (no DOM).
//
// One gesture has one result. A wheel gesture is the run of wheel events with no pause
// longer than QUIET_MS between them (a trackpad flick keeps sending fading events for its
// inertia), in one direction. Its delta is added up until it crosses PAGE_DELTA, which
// turns one page; the rest of that gesture turns nothing more. A gesture that scrolled
// the page's own content never turns a page, so scrolling to the end of a long page
// doesn't spill over into the next one.

export const PAGE_DELTA = 50; // px of wheel travel for one turn (one mouse-wheel notch is ~100)
export const QUIET_MS = 220; // a longer pause ends the gesture
const LINE_PX = 16;

/** Wheel delta in px (DOM_DELTA_LINE / DOM_DELTA_PAGE scaled like the browser would). */
export function wheelDeltaPx(delta, deltaMode = 0, pageHeight = 800) {
  if (!Number.isFinite(delta)) return 0;
  if (deltaMode === 1) return delta * LINE_PX;
  if (deltaMode === 2) return delta * pageHeight;
  return delta;
}

/** Whether a box ({ scrollTop, scrollHeight, clientHeight }) can still scroll toward `delta`'s sign. */
export function canScrollToward(box, delta) {
  if (!box || !delta) return false;
  const room = box.scrollHeight - box.clientHeight;
  if (!(room > 1)) return false;
  return delta > 0 ? box.scrollTop < room - 1 : box.scrollTop > 0;
}

/**
 * A pager fed every wheel event: feed({ delta, time, scrollable }) →
 * 'scroll' (let the content scroll natively), 'next' / 'prev' (turn one page), or
 * 'hold' (take the event, do nothing). `scrollable`: the content under the pointer can
 * still scroll in this direction.
 */
export function createWheelPager({ pageDelta = PAGE_DELTA, quietMs = QUIET_MS } = {}) {
  let gesture = null;
  return function feed({ delta, time, scrollable = false }) {
    const dir = Math.sign(delta || 0);
    if (!dir) return 'hold';
    if (!gesture || time - gesture.last > quietMs || dir !== gesture.dir) {
      gesture = { dir, sum: 0, done: false, last: time };
    }
    gesture.last = time;
    if (scrollable) {
      gesture.done = true;
      return 'scroll';
    }
    if (gesture.done) return 'hold';
    gesture.sum += delta;
    if (Math.abs(gesture.sum) < pageDelta) return 'hold';
    gesture.done = true;
    return dir > 0 ? 'next' : 'prev';
  };
}
