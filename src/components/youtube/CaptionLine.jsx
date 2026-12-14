import { memo, useRef, useEffect, useCallback, useMemo, useState } from 'react';
import { formatTime } from '../../services/ai/youtube';

const LONG_PRESS_DURATION = 500;
const TAP_MOVE_THRESHOLD = 10;
// A finger that stays put this long is a press, not the start of a scroll, so
// the word shows it is held. Quicker taps answer with the seek itself.
const PRESS_FEEDBACK_DELAY = 80;
// The playback clock is polled (200ms). Between polls the active line projects
// it forward at the playback rate, but never more than this far past the last
// real reading, so a stalled player can't run the highlight ahead.
const MAX_PROJECTION_SEC = 0.25;
const PUNCT_RE = /^[.,;:!?"'()[\]{}]+|[.,;:!?"'()[\]{}]+$/g;

// Normalize a token for text-based matching between the caption text and the
// Whisper word list (strips punctuation/spacing, lowercases).
const normalizeToken = (s) => (s || '').toLowerCase().replace(/[^a-z0-9']/g, '');

/**
 * Individual caption line component
 * Touch handling is completely separate from Viewer's touch system:
 * - Short press on word: seek to that word's timestamp
 * - Long press on word: show word definition menu
 * Keyboard (handled by the list, CaptionDisplay): Enter = seek, Shift+Enter = grammar.
 * Playback is only paused once the gesture is known to be a tap or a hold, so a
 * swipe that scrolls the transcript never stops (or, in slow mode, replays) it.
 *
 * `clockRate`: set on the active line when the clock is the polled player clock
 * (normal mode); the word highlight then projects between polls. Undefined when
 * the clock already ticks finely (slow mode engine) or the line is inactive.
 */
function CaptionLine({
  segment,
  sentenceTiming,
  index,
  isActive,
  isPlaying,
  // The one line of the list that Tab lands on (roving focus, see CaptionDisplay).
  tabbable = false,
  currentTime,
  clockRate,
  onSeek,
  onWordLongPress,
  onLineLongPress,
  onPressStart,
  onPressEndNoMenu,
  savedWords,
  translation,
  focusText,
  onFocusShown,
}) {
  const touchStateRef = useRef(null);
  const timerRef = useRef(null);
  const pressTimerRef = useRef(null);
  // Word index (or -1 for the line itself) under a finger that is holding still.
  const [pressedIndex, setPressedIndex] = useState(null);
  // Projected word index for the clock sample `base` (see clockRate).
  const [projected, setProjected] = useState({ base: null, index: -1 });
  const lastTouchEndRef = useRef(0); // Prevent synthetic mouse events after touch

  // Word timings aligned 1:1 with the rendered words (punctuation stripped).
  // This is the single source of truth for both seeking and highlighting, so
  // it MUST stay index-aligned with renderWords() below.
  const wordTimings = useMemo(() => {
    if (!segment?.text || (sentenceTiming && !segment.words?.length)) return [];

    // Rendered words = whitespace-split tokens with surrounding punctuation
    // removed and empty (punctuation-only) tokens dropped.
    const tokens = segment.text
      .split(/\s+/)
      .map(t => t.replace(PUNCT_RE, ''))
      .filter(t => t.length > 0);
    if (tokens.length === 0) return [];

    const segStart = segment.start;
    const segEnd = segment.end || segment.start + 3;
    const estimate = (i) => ({
      word: tokens[i],
      start: segStart + ((segEnd - segStart) * i) / tokens.length,
      end: segStart + ((segEnd - segStart) * (i + 1)) / tokens.length,
      index: i,
    });

    const whisper = segment.words;
    if (!whisper || whisper.length === 0) {
      // Fallback: estimate by uniform distribution
      return tokens.map((_, i) => estimate(i));
    }

    // Align Whisper words to rendered tokens by text (not raw index) so a
    // dropped/extra Whisper word or a punctuation-only token cannot shift every
    // subsequent timestamp. A short look-ahead absorbs minor mismatches; when
    // nothing lines up we fall back to a positional/estimated timing.
    const timings = [];
    let wi = 0;
    for (let ti = 0; ti < tokens.length; ti++) {
      const tnorm = normalizeToken(tokens[ti]);
      let matched = null;
      for (let scan = wi; scan < whisper.length && scan <= wi + 2; scan++) {
        if (normalizeToken(whisper[scan].word) === tnorm) {
          matched = whisper[scan];
          wi = scan + 1;
          break;
        }
      }
      if (!matched && wi < whisper.length) {
        matched = whisper[wi];
        wi += 1;
      }
      timings.push(
        matched
          ? { word: tokens[ti], start: matched.start, end: matched.end, index: ti }
          : estimate(ti)
      );
    }
    return timings;
  }, [segment, sentenceTiming]);

  // Find which word is currently active based on currentTime
  const wordIndexAt = useCallback((t) => {
    for (let i = 0; i < wordTimings.length; i++) {
      if (t >= wordTimings[i].start && t < wordTimings[i].end) return i;
    }
    return -1;
  }, [wordTimings]);
  const sampledWordIndex = useMemo(() => {
    if (!isActive || currentTime === undefined) return -1;
    return wordIndexAt(currentTime);
  }, [isActive, currentTime, wordIndexAt]);

  // Between clock polls, follow speech on display frames: t + elapsed * rate,
  // capped, restarted from every new sample (a seek is a new sample too).
  const projecting = wordTimings.length > 0 && isActive && isPlaying && clockRate > 0 && currentTime !== undefined;
  useEffect(() => {
    if (!projecting) return undefined;
    const base = currentTime;
    const wall = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const t = Math.min(base + ((now - wall) / 1000) * clockRate, base + MAX_PROJECTION_SEC);
      const index = wordIndexAt(t);
      setProjected(prev => (prev.base === base && prev.index === index ? prev : { base, index }));
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [projecting, currentTime, clockRate, wordIndexAt]);
  const currentWordIndex = projecting && projected.base === currentTime ? projected.index : sampledWordIndex;

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (pressTimerRef.current) {
      clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
    setPressedIndex(null);
  }, []);

  // Clear a pending long-press timer if the component unmounts mid-press
  // (e.g. user navigates back) so the stale callback never fires.
  useEffect(() => () => {
    clearTimeout(timerRef.current);
    clearTimeout(pressTimerRef.current);
  }, []);

  const handlePointerDown = useCallback((e) => {
    // Ignore synthetic mouse events after touch
    if (e.type === 'mousedown' && Date.now() - lastTouchEndRef.current < 500) return;

    const target = e.target;
    const word = target.dataset?.word;
    const wordIdx = target.dataset?.wordIndex;
    const clientX = e.touches?.[0]?.clientX ?? e.clientX;
    const clientY = e.touches?.[0]?.clientY ?? e.clientY;

    touchStateRef.current = {
      startX: clientX,
      startY: clientY,
      startTime: Date.now(),
      word: word || null,
      wordIndex: wordIdx !== undefined ? parseInt(wordIdx, 10) : undefined,
      target,
      moved: false,
      executed: false,
    };

    // No pause here: a touch-down may be the start of a scroll. The tap and
    // long-press branches below pause once the intent is clear.
    const pressed = touchStateRef.current.wordIndex ?? -1;
    pressTimerRef.current = setTimeout(() => {
      pressTimerRef.current = null;
      setPressedIndex(pressed);
      // Start fetching the menu during the hold, after quick taps and swipes.
      import('../modals/WordQuickMenu').catch(() => {});
    }, PRESS_FEEDBACK_DELAY);

    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (touchStateRef.current && !touchStateRef.current.moved && !touchStateRef.current.executed) {
        touchStateRef.current.executed = true;
        setPressedIndex(null);
        // Remember whether it was playing and pause before the menu opens.
        onPressStart?.();
        if (word) {
          // Word long-press → vocab search
          const wIdx = touchStateRef.current.wordIndex;
          const timestamp = wordTimings[wIdx]?.start ?? segment.start;
          onWordLongPress?.(word, target.getBoundingClientRect(), index, wIdx, timestamp, target);
        } else {
          // Line long-press (non-word area) → grammar search
          const lineEl = target.closest('.caption-line');
          const anchor = lineEl || target;
          onLineLongPress?.(segment.text, anchor.getBoundingClientRect(), index, segment.start, anchor);
        }
      }
    }, LONG_PRESS_DURATION);
  }, [onWordLongPress, onLineLongPress, onPressStart, index, wordTimings, segment]);

  const handlePointerMove = useCallback((e) => {
    if (!touchStateRef.current) return;
    const clientX = e.touches?.[0]?.clientX ?? e.clientX;
    const clientY = e.touches?.[0]?.clientY ?? e.clientY;
    const dx = Math.abs(clientX - touchStateRef.current.startX);
    const dy = Math.abs(clientY - touchStateRef.current.startY);
    if (dx > TAP_MOVE_THRESHOLD || dy > TAP_MOVE_THRESHOLD) {
      touchStateRef.current.moved = true;
      clearTimer();
    }
  }, [clearTimer]);

  const handlePointerUp = useCallback((e) => {
    // Track touch end time to suppress synthetic mouse events
    if (e.type === 'touchend') lastTouchEndRef.current = Date.now();
    // Ignore synthetic mouse events after touch
    if (e.type === 'mouseup' && Date.now() - lastTouchEndRef.current < 500) return;

    clearTimer();
    if (!touchStateRef.current) return;

    const { moved, executed, startTime, wordIndex } = touchStateRef.current;
    const duration = Date.now() - startTime;

    // Long press already fired (menu opened) → prevent synthetic mouse events
    if (executed) {
      e.preventDefault?.();
      touchStateRef.current = null;
      return;
    }

    if (!moved && duration < LONG_PRESS_DURATION) {
      // Short tap → pause, seek, resume if it was playing, all in this one
      // gesture (slow mode applies a pending seek on that pause → play).
      onPressStart?.();
      if (wordIndex !== undefined && wordIndex >= 0 && wordTimings[wordIndex]) {
        onSeek?.(wordTimings[wordIndex].start);
      } else {
        onSeek?.(segment.start);
      }
      onPressEndNoMenu?.();
    }
    // A drag (scroll) never paused anything, so there is nothing to resume.

    touchStateRef.current = null;
  }, [clearTimer, segment.start, onSeek, wordTimings, onPressStart, onPressEndNoMenu]);

  const handlePointerCancel = useCallback(() => {
    clearTimer();
    touchStateRef.current = null;
  }, [clearTimer]);

  const renderWords = (text) => {
    if (!text) return null;
    const parts = text.split(/(\s+)/);
    let wordIdx = 0;

    return parts.map((part, i) => {
      if (/^\s+$/.test(part)) return <span key={i}>{part}</span>;

      const cleanWord = part.replace(PUNCT_RE, '');
      // Punctuation-only token (e.g. a leading "-"): render as plain text and
      // do NOT consume a word index, otherwise every following word's index
      // (and its timestamp) would be shifted by one.
      if (!cleanWord) return <span key={i}>{part}</span>;

      const thisWordIdx = wordIdx;
      wordIdx++;

      const isCurrentWord = isActive && isPlaying && thisWordIdx === currentWordIndex;
      const isSavedWord = savedWords?.has(cleanWord.toLowerCase());
      const isFocusWord = focusText !== undefined && cleanWord.toLowerCase() === focusText.trim().toLowerCase();
      const isPressed = pressedIndex === thisWordIdx;

      return (
        <span
          key={i}
          className={`caption-word ${isCurrentWord ? 'reading' : ''} ${isSavedWord ? 'saved' : ''} ${isPressed ? 'pressing' : ''}${isFocusWord ? ' focused' : ''}`}
          data-word={cleanWord}
          data-word-index={thisWordIdx}
        >
          {part}
        </span>
      );
    });
  };

  return (
    <div
      className={`caption-line ${isActive ? 'active' : ''} ${pressedIndex === -1 ? 'pressing' : ''}${focusText !== undefined ? ' focused' : ''}`}
      onAnimationEnd={onFocusShown && (event => { if (event.animationName === 'caption-focus') onFocusShown(); })}
      data-segment-index={index}
      role="option"
      aria-selected={isActive}
      tabIndex={tabbable ? 0 : -1}
      onMouseDown={handlePointerDown}
      onMouseMove={handlePointerMove}
      onMouseUp={handlePointerUp}
      onMouseLeave={handlePointerCancel}
      onTouchStart={handlePointerDown}
      onTouchMove={handlePointerMove}
      onTouchEnd={handlePointerUp}
      onTouchCancel={handlePointerCancel}
    >
      <span className="caption-time">{formatTime(segment.start)}</span>
      <div className="caption-text">
        <div className="caption-original" lang="en">{renderWords(segment.text)}</div>
        {translation && <div className="caption-translation">{translation}</div>}
      </div>
    </div>
  );
}

// Memoized so the 200ms playback poll only re-renders the active line.
// Inactive lines receive a stable `currentTime={undefined}` (see CaptionDisplay)
// and stable callback/props, so shallow comparison skips their re-render.
export default memo(CaptionLine);
