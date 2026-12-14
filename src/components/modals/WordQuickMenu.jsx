import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { calculateModalPosition, getArrowClass, getMobileSafeAreaBottom, placeAnchoredMenu } from '../../utils/positioning';
import { cleanDisplayText } from '../../utils/textUtils';
import { useTranslation } from '../../i18n';
import { useWordLookup } from './useWordLookup';
import { useGrammarAnalysis } from './useGrammarAnalysis';
import { useDismissable } from '../../hooks/useDismissable';
import { DECELERATION, REST_VELOCITY, prefersReducedMotion } from '../../pages/viewer/hooks/gesturePhysics';
import VocabModeContent from './VocabModeContent';
import GrammarModeContent from './GrammarModeContent';

// Finger travel that turns a touch on the backdrop from a tap into a drag.
const DRAG_THRESHOLD = 10;

// How long the menu stays mounted after close so it can fade back toward its
// word (matches the closing transition in word-quick-menu.css).
const EXIT_MS = 140;

// While the lookup is loading the menu is only loader-sized; the side is chosen
// as if the answer had arrived, so the menu doesn't jump across the word when
// the definition or idiom list lands a second later.
const LOADING_SIDE_HEIGHT = 260;

// What would scroll at (x, y) if the backdrop weren't covering it.
function findScrollerAt(backdrop, x, y) {
  backdrop.style.pointerEvents = 'none';
  const below = document.elementFromPoint(x, y);
  backdrop.style.pointerEvents = '';
  for (let node = below; node && node !== document.documentElement; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node;
  }
  return document.scrollingElement;
}

/**
 * Keeps the menu on screen for a short exit after `isOpen` goes false: it
 * renders the last open props (callers clear the word on close) without the
 * backdrop, and only then lets the menu reset. Reopening mid-exit goes straight
 * back to open, and the transition retargets from wherever it is.
 */
export default function WordQuickMenu(props) {
  const [lastOpen, setLastOpen] = useState(props.isOpen ? props : null);
  const [closing, setClosing] = useState(false);
  if (props.isOpen) {
    if (lastOpen !== props) setLastOpen(props);
    if (closing) setClosing(false);
  } else if (lastOpen && !closing) {
    setClosing(true);
  }

  useEffect(() => {
    if (!closing) return undefined;
    const timer = setTimeout(() => {
      setClosing(false);
      setLastOpen(null);
    }, EXIT_MS);
    return () => clearTimeout(timer);
  }, [closing]);

  const shown = closing && lastOpen ? { ...lastOpen, isOpen: true } : props;
  return <WordQuickMenuView {...shown} closing={closing} />;
}

function WordQuickMenuView({
  isOpen,
  // True during the exit: no backdrop, no input, content frozen.
  closing,
  position,
  placement = 'below',
  // The tapped word/row element, for callers without a wordBbox. The menu
  // tracks it, so it can flip sides without covering the word and follow it
  // when the content scrolls.
  anchorEl,
  // Viewer only: move the zoomed page by (dx, dy) when the user drags the
  // backdrop (there is no native scroll to forward to while zoomed).
  onBackdropPan,
  word,
  wordBbox,
  sentenceWords,
  sourceId,
  currentPage,
  existingAnnotation,
  isGrammarMode,
  containerRef,
  zoomScale,
  panOffset,
  onClose,
  onSaved,
  onDeleted,
  // YouTube-specific props (completely separate from Viewer's touch system)
  sourceType,
  segmentIndex,
  wordIndex,
  timestamp,
  // Authoritative scene bounds of the tapped row (pause chunk or cue).
  sceneStart,
  sceneEnd,
  // Optional source sentence for context/recall (omitted when unavailable)
  sentence,
}) {
  const { ko } = useTranslation();

  // Vocabulary tokens arrive straight from OCR / caption text and often carry
  // surrounding punctuation ("time:", "hello,"). Normalize ONCE here so the word
  // we look up, save (selected_text), display, and speak are all identical —
  // previously only the display was cleaned, so punctuation leaked into the DB
  // and the definition query. Grammar mode operates on a whole sentence, so it
  // is left untouched.
  const vocabWord = isGrammarMode ? word : cleanDisplayText(word);

  // Context sentence for the saved card: prefer an explicit `sentence`, else
  // reconstruct one from the tapped line's words (Viewer passes sentenceWords).
  const contextSentence = sentence
    || (Array.isArray(sentenceWords) && sentenceWords.length > 0
      ? sentenceWords.map((w) => (typeof w === 'string' ? w : w?.text || '')).join(' ').replace(/\s+/g, ' ').trim()
      : undefined);
  const [dynamicAnchor, setDynamicAnchor] = useState(null);
  // Natural (unconstrained) height of the menu, measured before paint. Drives
  // the above/below choice instead of a fixed guess, so a long idiom list never
  // runs off the bottom of the screen.
  const [menuHeight, setMenuHeight] = useState(null);
  const [, setViewportTick] = useState(0);
  // 'entering' paints the start pose with no transition; 'open' transitions to rest.
  const [phase, setPhase] = useState('entering');
  // The side chosen for this word + anchor, kept while its content loads and
  // grows (see placeAnchoredMenu's lockedPlacement).
  const [latch, setLatch] = useState(null);
  // Each open starts from a fresh measurement, so the enter transition always
  // has a start pose and never flashes the previous word's spot.
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      setPhase('entering');
      setMenuHeight(null);
      setDynamicAnchor(null);
      setLatch(null);
    }
  }
  const rafRef = useRef(null);
  const modalRef = useRef(null);
  const backdropRef = useRef(null);
  const openTimeRef = useRef(0);
  const lastTouchRef = useRef(0); // timestamp of the most recent touch (to reject synthetic mouse)

  // Track when menu opens (to ignore synthetic mouse events from the long-press touch)
  useEffect(() => {
    if (isOpen) openTimeRef.current = Date.now();
  }, [isOpen]);

  // Latest callbacks for the native backdrop listeners below, which must not
  // re-subscribe (and lose an in-progress drag) when a parent re-renders.
  const onCloseRef = useRef(onClose);
  const onBackdropPanRef = useRef(onBackdropPan);
  useEffect(() => {
    onCloseRef.current = onClose;
    onBackdropPanRef.current = onBackdropPan;
  });

  // Escape closes the menu like a tap outside does (the app's shared dismiss layer).
  useDismissable(isOpen && !closing, () => onCloseRef.current?.());

  // Outside the menu: a tap closes it; a drag moves the content underneath
  // (scrolls it, or pans the zoomed Viewer page) and the menu follows its
  // word, so a long menu near the bottom can be brought fully into view. A
  // flick keeps gliding like native scrolling. A second finger (pinch) closes
  // the menu so it doesn't ride along the zoom and land in a weird spot; we
  // don't preventDefault that, so the browser's native zoom still runs.
  // Closing on touchend with preventDefault also stops the synthetic
  // mouse/click from landing on the page and starting a fresh lookup.
  // (React 19 registers delegated touch listeners as passive, hence native.)
  useEffect(() => {
    const el = backdropRef.current;
    if (!isOpen || closing || !el) return;
    let gesture = null;
    let glideFrame = null;

    const stopGlide = () => {
      if (glideFrame) cancelAnimationFrame(glideFrame);
      glideFrame = null;
    };
    const moveContent = (scroller, dx, dy) => {
      if (onBackdropPanRef.current) onBackdropPanRef.current(dx, dy);
      else scroller?.scrollBy(-dx, -dy);
    };

    const onTouchStart = (e) => {
      e.stopPropagation();
      // A touch that stops a glide only stops it (as in native scrolling); it
      // doesn't count as the tap that closes the menu.
      const caught = glideFrame != null;
      stopGlide();
      if (e.touches.length > 1) {
        gesture = null;
        onCloseRef.current();
        return;
      }
      const t = e.touches[0];
      gesture = {
        startX: t.clientX, startY: t.clientY,
        x: t.clientX, y: t.clientY, time: e.timeStamp,
        vx: 0, vy: 0, dragging: false, caught,
        scroller: findScrollerAt(el, t.clientX, t.clientY),
      };
    };
    const onTouchMove = (e) => {
      if (!gesture || e.touches.length > 1) return;
      const t = e.touches[0];
      if (!gesture.dragging) {
        if (Math.hypot(t.clientX - gesture.startX, t.clientY - gesture.startY) < DRAG_THRESHOLD) return;
        gesture.dragging = true;
      }
      if (e.cancelable) e.preventDefault();
      const dx = t.clientX - gesture.x;
      const dy = t.clientY - gesture.y;
      const dt = Math.max(1, e.timeStamp - gesture.time);
      gesture.vx = dx / dt;
      gesture.vy = dy / dt;
      gesture.x = t.clientX;
      gesture.y = t.clientY;
      gesture.time = e.timeStamp;
      moveContent(gesture.scroller, dx, dy);
    };
    const onTouchEnd = (e) => {
      if (!gesture) return;
      const g = gesture;
      gesture = null;
      if (e.cancelable) e.preventDefault();
      if (!g.dragging) {
        if (!g.caught) onCloseRef.current();
        return;
      }
      // Glide only after a flick (finger still moving when it lifted), and
      // not at all when the system asks for reduced motion.
      if (prefersReducedMotion() || e.timeStamp - g.time > 80 || Math.hypot(g.vx, g.vy) < 0.2) return;
      let { vx, vy } = g;
      let last = performance.now();
      const step = (now) => {
        const dt = Math.max(0, Math.min(64, now - last));
        last = now;
        moveContent(g.scroller, vx * dt, vy * dt);
        // The same deceleration as the Viewer page's own pan glide.
        const decay = Math.pow(DECELERATION, dt);
        vx *= decay;
        vy *= decay;
        glideFrame = Math.hypot(vx, vy) > REST_VELOCITY ? requestAnimationFrame(step) : null;
      };
      glideFrame = requestAnimationFrame(step);
    };
    const onTouchCancel = () => { gesture = null; };
    // Desktop: the wheel over the backdrop scrolls what's underneath too.
    const onWheel = (e) => {
      e.preventDefault();
      const scale = e.deltaMode === 1 ? 16 : 1; // lines → px
      findScrollerAt(el, e.clientX, e.clientY)?.scrollBy(e.deltaX * scale, e.deltaY * scale);
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: false });
    el.addEventListener('touchcancel', onTouchCancel);
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      stopGlide();
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchCancel);
      el.removeEventListener('wheel', onWheel);
    };
  }, [isOpen, closing]);

  // Record the most recent touch anywhere on the page so the backdrop's mouse
  // handler can reject the synthetic mouse events that follow a touch. Without
  // this, a long-press (which opens the menu while the finger is still down)
  // fires a synthetic mousedown on the finger-lift that closes the menu it just
  // opened ("손 떼면 사라진다"). Real touch taps close via the native touch
  // listeners above; real desktop clicks (no preceding touch) still close.
  useEffect(() => {
    if (!isOpen) return;
    const mark = () => { lastTouchRef.current = Date.now(); };
    window.addEventListener('touchstart', mark, { passive: true, capture: true });
    window.addEventListener('touchend', mark, { passive: true, capture: true });
    return () => {
      window.removeEventListener('touchstart', mark, { capture: true });
      window.removeEventListener('touchend', mark, { capture: true });
    };
  }, [isOpen]);

  const vocab = useWordLookup({ word: vocabWord, wordBbox, sourceId, currentPage, onSaved, onClose, sourceType, segmentIndex, wordIndex, timestamp, sceneStart, sceneEnd, sentence: contextSentence });
  const grammar = useGrammarAnalysis({ word, wordBbox, sentenceWords, sourceId, currentPage, onSaved, onClose, sourceType, segmentIndex, wordIndex, timestamp, sceneStart, sceneEnd });
  const { reset: resetVocab, loadExisting: loadVocab, handleLookup } = vocab;
  const { reset: resetGrammar, loadExisting: loadGrammar, handleAnalyze } = grammar;
  // Closing or replacing the menu stops reads and retries. A save the learner
  // already requested has its own lifetime and must finish.
  const lookup = useRef(null);
  const runLookup = useCallback(() => {
    lookup.current?.abort();
    const controller = new AbortController();
    lookup.current = controller;
    if (isGrammarMode) handleAnalyze(controller.signal);
    else handleLookup(controller.signal);
  }, [isGrammarMode, handleAnalyze, handleLookup]);

  // Anchor update: the tracked element's rect, or wordBbox % → viewport coords
  // of the word's top/bottom edges.
  const updatePosition = useCallback(() => {
    if (anchorEl) {
      // A re-rendered list may have replaced the element; keep the last anchor.
      if (!anchorEl.isConnected) return;
      const rect = anchorEl.getBoundingClientRect();
      setDynamicAnchor({ x: rect.left + rect.width / 2, top: rect.top, bottom: rect.bottom });
      return;
    }
    if (!wordBbox || !containerRef?.current) {
      setDynamicAnchor(null);
      return;
    }

    const containerRect = containerRef.current.getBoundingClientRect();
    const centerX = wordBbox.x + wordBbox.width / 2;

    setDynamicAnchor({
      x: containerRect.left + (centerX * containerRect.width / 100),
      top: containerRect.top + (wordBbox.y * containerRect.height / 100),
      bottom: containerRect.top + ((wordBbox.y + wordBbox.height) * containerRect.height / 100),
    });
  }, [anchorEl, wordBbox, containerRef]);

  // The transformed DOM bounds are only available after commit. Measure before
  // paint so opening/repositioning the menu cannot flash its previous location.
  useLayoutEffect(() => {
    if (!isOpen) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Synchronize measured DOM geometry before paint.
    updatePosition();
  }, [isOpen, updatePosition, zoomScale, panOffset]);

  // Natural height = rendered height plus whatever the capped body hides, so
  // the measurement doesn't depend on the cap. The 1px tolerance lets it settle.
  const measureMenu = useCallback(() => {
    const el = modalRef.current;
    if (!el) return;
    const body = el.querySelector('.word-menu-body');
    const natural = el.offsetHeight + (body ? body.scrollHeight - body.clientHeight : 0);
    setMenuHeight((prev) => (prev === null || Math.abs(natural - prev) > 1 ? natural : prev));
  }, []);

  // Re-measure after every render (content grows when the lookup/analysis
  // arrives) and whenever the content reflows on its own — e.g. the Korean
  // web font swapping in after the first measurement.
  useLayoutEffect(() => {
    const el = modalRef.current;
    if (!el) return;
    measureMenu();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measureMenu);
    observer.observe(el);
    el.querySelectorAll('.word-menu-body > *').forEach((child) => observer.observe(child));
    return () => observer.disconnect();
  });

  // Callers without an anchor to track still need a re-layout when the
  // viewport changes (e.g. the mobile browser bar collapsing).
  useEffect(() => {
    if (!isOpen) return;
    const handleResize = () => setViewportTick((t) => t + 1);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [isOpen]);

  // Update position on scroll/resize
  useEffect(() => {
    if (!isOpen || (!anchorEl && (!wordBbox || !containerRef?.current))) return;

    const handleUpdate = (e) => {
      // Scrolling the menu's own body doesn't move the word.
      if (e?.target instanceof Node && modalRef.current?.contains(e.target)) return;
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(updatePosition);
    };

    window.addEventListener('scroll', handleUpdate, true);
    window.addEventListener('resize', handleUpdate);

    return () => {
      window.removeEventListener('scroll', handleUpdate, true);
      window.removeEventListener('resize', handleUpdate);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [isOpen, anchorEl, wordBbox, containerRef, updatePosition]);

  // Load data on open / reset on close
  useEffect(() => {
    if (closing) return;
    if (!isOpen) {
      resetVocab();
      resetGrammar();
      return;
    }

    if (existingAnnotation) {
      // Drop anything still in flight for a previous word before showing the saved one.
      resetVocab();
      resetGrammar();
      try {
        const data = JSON.parse(existingAnnotation.ai_analysis_json || '{}');
        if (data.type === 'grammar') {
          const controller = new AbortController();
          loadGrammar(data, controller.signal);
          return () => controller.abort();
        } else {
          loadVocab(data, existingAnnotation.selected_text);
        }
      } catch {
        // Existing annotation data corrupt - no-op
      }
      return;
    }

    if (word) runLookup();
    return () => lookup.current?.abort();
  }, [isOpen, closing, word, existingAnnotation, resetVocab, resetGrammar, loadVocab, loadGrammar, runLookup]);

  // Position calculation
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const menuWidth = isGrammarMode ? Math.min(340, vw - 24) : Math.min(300, vw - 24);
  const gap = 12;
  // Until the anchor is measured, the caller's position is already offset by
  // `gap` from the word's near edge; the far edge is unknown.
  const fallbackEdge = position && (placement === 'below' ? position.y - gap : position.y + gap);
  const anchor = dynamicAnchor || (position && { x: position.x, top: fallbackEdge, bottom: fallbackEdge });
  const positionReady = Boolean(anchor) && menuHeight !== null;

  const { left, arrowLeft } = calculateModalPosition({
    position: { x: anchor?.x ?? 0, y: 0 },
    menuWidth,
    margin: 12,
  });

  const loading = isGrammarMode ? grammar.loading : vocab.loading;
  const measured = menuHeight ?? 0;
  // The word and what it was tapped on; a new one picks its side afresh. Boxes
  // and points compare by value (callers may pass a fresh object each render).
  const anchorKey = anchorEl ? '' : wordBbox
    ? `b:${wordBbox.x},${wordBbox.y},${wordBbox.width},${wordBbox.height}`
    : position ? `p:${position.x},${position.y}` : '';
  const latched = latch && latch.word === word && latch.el === (anchorEl || null) && latch.key === anchorKey
    ? latch.placement
    : null;

  const vertical = placeAnchoredMenu({
    anchor: anchor || { top: 0, bottom: 0 },
    menuHeight: measured,
    sideHeight: loading ? Math.max(measured, LOADING_SIDE_HEIGHT) : measured,
    lockedPlacement: latched,
    preferred: placement,
    viewportHeight: vh,
    bottomInset: getMobileSafeAreaBottom(),
    margin: 12,
    gap,
  });

  // Remember the side once the menu is placed. If the remembered side ran out
  // of room (the word was dragged toward an edge), the menu re-enters on the
  // other side with the enter fade instead of cutting across the word.
  useLayoutEffect(() => {
    if (!isOpen || closing || !positionReady) return;
    if (latched === vertical.placement) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Latch the measured side before paint.
    setLatch({ word, el: anchorEl || null, key: anchorKey, placement: vertical.placement });
    if (latched) setPhase('entering');
  }, [isOpen, closing, positionReady, latched, vertical.placement, word, anchorEl, anchorKey]);

  // Paint-free enter: commit the start pose, then move to rest in the same
  // frame so the CSS transition runs from it.
  useLayoutEffect(() => {
    if (!isOpen || closing || phase !== 'entering' || !positionReady) return;
    modalRef.current?.getBoundingClientRect();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Start the enter transition before paint.
    setPhase('open');
  }, [isOpen, closing, phase, positionReady]);

  if (!isOpen) return null;

  const menuStyle = {
    position: 'fixed',
    left,
    top: vertical.top,
    zIndex: 1000,
    width: menuWidth,
    // Unmeasured: let the menu take its natural height so it can be measured.
    maxHeight: menuHeight === null ? 'none' : vertical.maxHeight,
    '--arrow-left': `${arrowLeft}%`,
    visibility: positionReady ? 'visible' : 'hidden',
  };

  const arrowClass = vertical.detached ? 'no-arrow' : getArrowClass(vertical.placement);
  const grammarClass = isGrammarMode ? ' grammar' : '';
  const existingClass = existingAnnotation ? ' existing' : '';

  return (
    <>
    {!closing && <div
      ref={backdropRef}
      className="word-quick-menu-backdrop"
      onMouseDown={(e) => {
        // Reject synthetic mouse events that follow a touch (real touch taps are
        // handled by the native touchstart listener above). This is what keeps a
        // long-press's finger-lift from closing the menu it just opened.
        if (Date.now() - lastTouchRef.current < 700) return;
        // Also ignore the opening click's own synthetic tail on desktop.
        if (Date.now() - openTimeRef.current < 300) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    />}
    <div
      ref={modalRef}
      className={`word-quick-menu${grammarClass}${existingClass} ${arrowClass}`}
      style={menuStyle}
      data-phase={closing ? 'closing' : phase}
      aria-hidden={closing || undefined}
    >
      {isGrammarMode ? (
        <GrammarModeContent
          grammarData={grammar.grammarData}
          checkedPatterns={grammar.checkedPatterns}
          savedPatterns={grammar.savedPatterns}
          checking={grammar.checking}
          retryCheck={grammar.retryCheck}
          onPatternSaved={grammar.notePatternSaved}
          loading={grammar.loading}
          saving={grammar.saving}
          saveError={grammar.saveError}
          error={grammar.error}
          existingAnnotation={existingAnnotation}
          onSave={grammar.handleSave}
          onDelete={onDeleted}
          onClose={onClose}
          onRetry={runLookup}
          onTogglePattern={grammar.togglePattern}
          ko={ko}
        />
      ) : (
        <VocabModeContent
          word={vocabWord}
          definition={vocab.definition}
          phonetic={vocab.phonetic}
          lemma={vocab.lemma}
          form={vocab.form}
          loading={vocab.loading}
          error={vocab.error}
          saving={vocab.saving}
          saveError={vocab.saveError}
          speaking={vocab.speaking}
          canSave={vocab.canSave}
          alreadySaved={vocab.alreadySaved}
          checking={vocab.checking}
          retryCheck={vocab.retryCheck}
          existingAnnotation={existingAnnotation}
          onSave={vocab.handleSave}
          onRetry={runLookup}
          onDelete={String(existingAnnotation?.source_id) === String(sourceId) ? onDeleted : undefined}
          onClose={onClose}
          onSpeak={vocab.speak}
          onStopSpeaking={vocab.stopSpeaking}
          ko={ko}
        />
      )}
    </div>
    </>
  );
}
