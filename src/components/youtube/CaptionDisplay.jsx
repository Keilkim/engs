import { useCallback, useEffect, useRef, useState } from 'react';
import CaptionLine from './CaptionLine';
import useCaptionSync from '../../hooks/useCaptionSync';
import useCaptionTranslations from '../../hooks/useCaptionTranslations';
import { followAfterView } from '../../utils/captionSteps';

// Finger travel inside the list that means "I'm scrolling", same as a tap's slop.
const SCROLL_INTENT_PX = 10;
// Keys that scroll the list. Space is not one: it plays and pauses the video (page shortcut).
const SCROLL_KEYS = new Set(['PageUp', 'PageDown']);
// How much of the playing line must be on screen to count as "back at the current line".
const LINE_VISIBLE_RATIO = 0.5;

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export default function CaptionDisplay({
  segments,
  currentTime,
  isPlaying,
  clockRate,
  scrubbing = false,
  sentenceTiming = false,
  onSeek,
  onWordLongPress,
  onLineLongPress,
  onPressStart,
  onPressEndNoMenu,
  savedWords,
  showTranslation = false,
  translationLang = 'ko',
  // { time, text }: a saved word to point out once, on the line that holds `time`
  // while that line is the playing one; onFocusShown runs when the glow is over.
  focus = null,
  onFocusShown,
}) {
  const scrollContainerRef = useRef(null);
  const { currentSegmentIndex, isActiveIndex } = useCaptionSync(segments, currentTime);
  const { translations, requestTranslation } = useCaptionTranslations({
    segments,
    enabled: showTranslation,
    targetLang: translationLang,
  });

  // Auto-follow yields to the learner: once they scroll the list themselves
  // (real input only: a finger drag, wheel or scroll keys; never our own
  // scrollTo), the list stays where they put it and a pill offers the way back.
  // Scrolling back to the playing line follows again on its own.
  const [followPaused, setFollowPaused] = useState(false);
  const touchStartRef = useRef(null);
  // Whether the playing line has left the view since following paused (see followAfterView).
  const awayRef = useRef(false);
  // Scrubbing the timeline is an explicit "take me there": follow again.
  const [wasScrubbing, setWasScrubbing] = useState(scrubbing);
  if (scrubbing !== wasScrubbing) {
    setWasScrubbing(scrubbing);
    if (scrubbing) setFollowPaused(false);
  }

  const lineAt = useCallback((index) => scrollContainerRef.current
    ?.querySelector(`[data-segment-index="${index}"]`) || null, []);

  const scrollToActive = useCallback((behavior) => {
    const container = scrollContainerRef.current;
    if (currentSegmentIndex < 0 || !container) return;
    const activeElement = lineAt(currentSegmentIndex);
    if (!activeElement) return;
    const containerRect = container.getBoundingClientRect();
    const elementRect = activeElement.getBoundingClientRect();
    const offsetTop = elementRect.top - containerRect.top;
    const targetScroll = container.scrollTop + offsetTop - containerRect.height / 2 + elementRect.height / 2;
    container.scrollTo({ top: Math.max(0, targetScroll), behavior });
  }, [currentSegmentIndex, lineAt]);

  // Auto-scroll to the active segment. While scrubbing, jump (a smooth scroll
  // per index change would lurch behind the thumb); reduced motion always jumps.
  useEffect(() => {
    if (followPaused) return;
    scrollToActive(scrubbing || prefersReducedMotion() ? 'auto' : 'smooth');
  }, [followPaused, scrollToActive, scrubbing]);

  // While paused, watch the playing line: once it has left the view and comes back
  // (the learner scrolled back, or playback reached where they are reading), follow again.
  useEffect(() => {
    if (!followPaused) {
      awayRef.current = false;
      return undefined;
    }
    const container = scrollContainerRef.current;
    const line = lineAt(currentSegmentIndex);
    if (!container || !line || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry) return;
      const next = followAfterView({ paused: true, away: awayRef.current },
        entry.isIntersecting && entry.intersectionRatio >= LINE_VISIBLE_RATIO);
      awayRef.current = next.away;
      if (!next.paused) setFollowPaused(false);
    }, { root: container, threshold: [0, LINE_VISIBLE_RATIO] });
    observer.observe(line);
    return () => observer.disconnect();
  }, [followPaused, currentSegmentIndex, lineAt]);

  const pauseFollow = useCallback(() => setFollowPaused(true), []);
  const handleTouchStart = useCallback((e) => {
    const touch = e.touches?.[0];
    touchStartRef.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
  }, []);
  const handleTouchMove = useCallback((e) => {
    const start = touchStartRef.current;
    const touch = e.touches?.[0];
    if (!start || !touch) return;
    if (Math.abs(touch.clientX - start.x) > SCROLL_INTENT_PX || Math.abs(touch.clientY - start.y) > SCROLL_INTENT_PX) {
      touchStartRef.current = null;
      pauseFollow();
    }
  }, [pauseFollow]);

  // Tapping a line is choosing where to be, so the list follows again.
  const handleSeek = useCallback((t) => {
    setFollowPaused(false);
    onSeek?.(t);
  }, [onSeek]);

  // Keyboard: lines are a list (roving focus). ↑/↓ (Home/End) move between lines,
  // Enter plays from the focused line, Shift+Enter opens its grammar (a long press).
  // Space and ←/→ are the page's own keys (play/pause, previous/next line).
  const [focusedIndex, setFocusedIndex] = useState(null);
  const tabStop = focusedIndex ?? Math.max(0, currentSegmentIndex);
  const focusLine = useCallback((index) => {
    const line = lineAt(index);
    if (!line) return;
    pauseFollow();
    line.focus({ preventScroll: true });
    line.scrollIntoView?.({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }, [lineAt, pauseFollow]);
  const handleKeyDown = useCallback((e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (SCROLL_KEYS.has(e.key)) { pauseFollow(); return; }
    const line = e.target instanceof Element ? e.target.closest('[data-segment-index]') : null;
    if (!line || !segments?.length) return;
    const index = Number(line.dataset.segmentIndex);
    const segment = segments[index];
    if (!segment) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const last = segments.length - 1;
      const to = e.key === 'Home' ? 0 : e.key === 'End' ? last
        : Math.min(last, Math.max(0, index + (e.key === 'ArrowDown' ? 1 : -1)));
      focusLine(to);
    } else if (e.key === 'Enter' && !e.repeat) {
      e.preventDefault();
      if (e.shiftKey) {
        onPressStart?.();
        onLineLongPress?.(segment.text, line.getBoundingClientRect(), index, segment.start, line);
      } else {
        handleSeek(segment.start);
      }
    }
  }, [segments, pauseFollow, focusLine, handleSeek, onPressStart, onLineLongPress]);
  const handleFocus = useCallback((e) => {
    const index = Number(e.target?.dataset?.segmentIndex);
    if (Number.isInteger(index)) setFocusedIndex(index);
  }, []);
  const handleBlur = useCallback((e) => {
    if (!e.currentTarget.contains(e.relatedTarget)) setFocusedIndex(null);
  }, []);

  // Translate the currently-playing line first so it's ready as it scrolls in.
  useEffect(() => {
    if (showTranslation && currentSegmentIndex >= 0) {
      requestTranslation(currentSegmentIndex, true);
    }
  }, [showTranslation, currentSegmentIndex, requestTranslation]);

  // Translate lines as they scroll into view (covers free scrolling + playback)
  // so we never burst-translate the whole transcript at once.
  useEffect(() => {
    if (!showTranslation) return;
    const container = scrollContainerRef.current;
    if (!container || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const idx = Number(entry.target.dataset.segmentIndex);
          if (!Number.isNaN(idx)) requestTranslation(idx);
        }
      },
      { root: container, rootMargin: '200px 0px' }
    );

    container.querySelectorAll('.caption-line').forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [showTranslation, segments, requestTranslation]);

  if (!segments || segments.length === 0) {
    return (
      <div className="caption-display empty">
        <p>서재에 저장된 자막이 없어요. 유튜브에서 자막을 제공하면 영상 안에 표시돼요.</p>
      </div>
    );
  }

  return (
    <div
      className="caption-display"
      ref={scrollContainerRef}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onWheel={pauseFollow}
    >
      <div
        role="listbox"
        aria-label="자막"
        onKeyDown={handleKeyDown}
        onFocus={handleFocus}
        onBlur={handleBlur}
      >
        {segments.map((segment, index) => {
          const active = isActiveIndex(index) && (!sentenceTiming || currentTime < segment.end);
          const focused = !!focus && active && segment.start <= focus.time && focus.time < segment.end;
          return (
          <CaptionLine
            key={segment.id ?? index}
            segment={segment}
            sentenceTiming={sentenceTiming}
            index={index}
            isActive={active}
            isPlaying={isPlaying}
            tabbable={index === tabStop}
            // Only the active line needs the ticking currentTime; inactive lines
            // get a stable `undefined` so React.memo skips re-rendering them.
            currentTime={active ? currentTime : undefined}
            clockRate={active ? clockRate : undefined}
            onSeek={handleSeek}
            onWordLongPress={onWordLongPress}
            onLineLongPress={onLineLongPress}
            onPressStart={onPressStart}
            onPressEndNoMenu={onPressEndNoMenu}
            savedWords={savedWords}
            translation={showTranslation ? translations[index] : undefined}
            focusText={focused ? focus.text : undefined}
            onFocusShown={focused ? onFocusShown : undefined}
          />
          );
        })}
      </div>
      {followPaused && currentSegmentIndex >= 0 && (
        <button
          type="button"
          className="caption-follow-pill"
          onClick={() => setFollowPaused(false)}
        >
          현재 줄로
        </button>
      )}
    </div>
  );
}
