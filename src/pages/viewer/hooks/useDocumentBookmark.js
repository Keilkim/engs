import { useCallback, useEffect, useState } from 'react';
import useReadingBookmark from '../../../hooks/useReadingBookmark';
import useReadingPosition from '../../../hooks/useReadingPosition';
import { viewAnchorY, viewSeenY } from '../../../utils/readingBookmark';
import { latestPosition, resumeTarget } from '../../../utils/resumePosition';
import { scrollToSpot } from './annotationFocus';

// Before positions were remembered per account, this browser kept only a page number.
// It still opens there until the first new position replaces it.
function legacyPagePosition(sourceId) {
  try {
    const page = Number.parseInt(localStorage.getItem(`viewer:lastPage:${sourceId}`), 10);
    return page > 0 ? { kind: 'document', page, y: 0 } : null;
  } catch {
    return null;
  }
}

/**
 * The document viewer's reading place: the manual bookmark (a sideways swipe on the page,
 * or the header's bookmark button / the B key: saveAtView) plus
 * the automatically remembered page and scroll spot. On opening it goes to `focus`
 * ({ page, y, onArrive }, e.g. a word opened from review) or else to the newer of the
 * remembered spot and the bookmark; from then on it remembers where the learner is.
 */
export default function useDocumentBookmark({ sourceId, source, containerNode, zoomWrapperRef,
  scrollContainerRef, zoomScale, currentPage, setCurrentPage, totalPages, focus = null }) {
  const reading = useReadingBookmark(sourceId);
  const remembered = useReadingPosition(sourceId);
  const { bookmark, ready, settled, save } = reading;
  const { note } = remembered;
  const pages = Math.max(1, totalPages);
  const loaded = !!source && String(source.id) === String(sourceId);

  // Where to open is decided once, when everything it depends on is known (or has been
  // waited for long enough: RESUME_WAIT_MS); a bookmark saved later in the visit must not
  // move the page. The viewer opens every source at its first page, so a learner already
  // on another page by then has chosen where to read, and nothing is restored over it.
  const [plan, setPlan] = useState({ for: null, target: null });
  const [arrivedFor, setArrivedFor] = useState(null);
  if (loaded && plan.for !== sourceId && (focus || (settled && remembered.ready))) {
    const moved = !focus && currentPage !== 0;
    const latest = latestPosition(bookmark?.kind === 'document' ? bookmark : null, remembered.position);
    setPlan({ for: sourceId, target: focus || (moved ? null : resumeTarget(latest || legacyPagePosition(sourceId))) });
  }
  const planned = plan.for === sourceId;
  const target = planned ? plan.target : null;
  const arrived = planned && (!target || arrivedFor === sourceId);

  // Go to the target's page once. Leaving that page before the restore finished (a page
  // turn while its image still loads) is the learner's choice: the restore stops there and
  // remembering starts from where they are.
  const [requestedPage, setRequestedPage] = useState(null);
  const page = target ? Math.min(target.page, pages - 1) : 0;
  const pageKey = `${sourceId}:${page}`;
  if (target && !arrived) {
    if (currentPage === page) {
      if (requestedPage !== pageKey) setRequestedPage(pageKey);
    } else if (requestedPage !== pageKey) {
      setRequestedPage(pageKey);
      setCurrentPage(page);
    } else {
      setArrivedFor(sourceId);
    }
  }

  useEffect(() => {
    if (!target || arrived || !containerNode || currentPage !== page) return;
    const image = zoomWrapperRef.current?.querySelector('img');
    if (!image) return;
    let frame;
    const arrive = () => {
      frame = requestAnimationFrame(() => {
        scrollToSpot({ scroller: scrollContainerRef.current, image, y: target.y });
        setArrivedFor(sourceId);
        target.onArrive?.();
      });
    };
    // A page image that fails to load still ends the restore, so the visit is remembered.
    const fail = () => setArrivedFor(sourceId);
    if (image.complete && image.naturalHeight > 0) arrive();
    else if (image.complete && image.src) fail();
    else {
      image.addEventListener('load', arrive, { once: true });
      image.addEventListener('error', fail, { once: true });
    }
    return () => {
      image.removeEventListener('load', arrive);
      image.removeEventListener('error', fail);
      cancelAnimationFrame(frame);
    };
  }, [target, arrived, containerNode, currentPage, page, sourceId, scrollContainerRef, zoomWrapperRef]);

  // Remember the spot on every page turn and scroll once arrived (never the blank
  // start before the restore). Zoomed-in views are a closer look, not a new place.
  useEffect(() => {
    if (!arrived || zoomScale > 1) return undefined;
    const scroller = scrollContainerRef.current;
    const measure = () => {
      const image = zoomWrapperRef.current?.querySelector('img');
      if (!image) return;
      const spot = { kind: 'document', page: Math.min(currentPage, pages - 1), y: 0 };
      if (!scroller) {
        // A page that fits the screen is seen whole. One such page has no progress to
        // show (it would read as "done" the moment it opens), so it records none.
        note(pages > 1 ? { ...spot, seen: 100, pages } : spot);
        return;
      }
      const rect = image.getBoundingClientRect();
      if (!rect.height) return; // Not laid out yet.
      const box = scroller.getBoundingClientRect();
      const view = { imageTop: rect.top, imageHeight: rect.height,
        scrollerTop: box.top, scrollerHeight: scroller.clientHeight || box.height };
      note({ ...spot, y: viewAnchorY(view), seen: viewSeenY(view), pages });
    };
    measure();
    if (!scroller) return undefined;
    // A long capture still loading has no height yet: measure again once it has one.
    const image = zoomWrapperRef.current?.querySelector('img');
    image?.addEventListener('load', measure, { once: true });
    scroller.addEventListener('scroll', measure, { passive: true });
    return () => {
      image?.removeEventListener('load', measure);
      scroller.removeEventListener('scroll', measure);
    };
  }, [arrived, zoomScale, currentPage, pages, note, scrollContainerRef, zoomWrapperRef, containerNode]);

  const saveAtPoint = useCallback((_clientX, clientY) => {
    if (zoomScale > 1 || !ready) return;
    const rect = zoomWrapperRef.current?.getBoundingClientRect();
    if (!rect?.height) return;
    const y = Math.max(0, Math.min(100, (clientY - rect.top) / rect.height * 100));
    save({ kind: 'document', page: currentPage, y });
  }, [zoomScale, ready, currentPage, save, zoomWrapperRef]);

  // The button / B key: the spot that restoring would bring back to this same view
  // (the line a fifth of the way down). A page seen whole is bookmarked at its top.
  const saveAtView = useCallback(() => {
    if (zoomScale > 1 || !ready) return;
    const image = zoomWrapperRef.current?.querySelector('img');
    const rect = image?.getBoundingClientRect();
    if (!rect?.height) return;
    const scroller = scrollContainerRef.current;
    const box = scroller?.getBoundingClientRect() || { top: 0, bottom: window.innerHeight, height: window.innerHeight };
    const whole = rect.top >= box.top && rect.bottom <= box.bottom;
    const y = whole ? 0 : viewAnchorY({ imageTop: rect.top, imageHeight: rect.height,
      scrollerTop: box.top, scrollerHeight: scroller?.clientHeight || box.height });
    save({ kind: 'document', page: currentPage, y });
  }, [zoomScale, ready, currentPage, save, zoomWrapperRef, scrollContainerRef]);

  return { ...reading, saveAtPoint, saveAtView };
}
