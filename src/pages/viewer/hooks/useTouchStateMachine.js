import { useEffect, useRef } from 'react';
import { isBookmarkSwipe } from '../../../utils/readingBookmark';
import { rubberbandClamp, unrubberbandClamp, releaseVelocity, prefersReducedMotion } from './gesturePhysics';

// Press feedback timings (ms from touch-down). The word lights up only after a
// beat, so a touch that turns into a scroll never flashes a highlight; the
// sentence then fades in toward the long-press, so the finger sees grammar
// mode coming before it lands.
const PRESS_WORD_DELAY = 90;
const PRESS_SENTENCE_DELAY = 200;
// Finger samples kept for the release velocity.
const VELOCITY_SAMPLES = 4;

/**
 * Hook for mobile touch state machine
 * Handles: single tap (vocab), long press (grammar), double tap (zoom reset),
 * single-finger pan (when zoomed), two-finger pinch/pan, swipe page navigation
 */
export function useTouchStateMachine({
  imageContainerRef,
  containerNode, // published by Viewer's callback ref; changes when the container mounts/swaps
  zoomScale,
  // From useViewTransform
  transformRef, showTransform, getPanBounds,
  cancelMotion, releasePan, zoomTo, settle,
  activeModal,
  penModeActive,
  handleWordTap,
  // Press feedback: (clientX, clientY) → { word, sentence } rects in page %,
  // drawn through pressHighlightRef ({ show, grow, clear }).
  getPressPreview, pressHighlightRef,
  onBookmarkSwipe,
  handleImagePointerDown,
  handleImagePointerMove,
  // Shared refs (owned by Viewer.jsx)
  singleFingerPanRef,
  pinchStartRef,
  twoFingerPanRef,
  triggerShake,
  // Page navigation
  getPages, currentPage, setCurrentPage,
}) {
  // Owned by this hook
  const touchState = useRef({
    startTime: 0,
    startX: 0,
    startY: 0,
    moved: false,
    actionExecuted: false,
    timer: null,
  });
  const lastTapRef = useRef(null);

  // Mirror all frequently-changing inputs into a single ref so the touch
  // listeners can be registered ONCE on mount and read fresh values from the
  // ref. Previously pinch/pan (which change zoomScale/panOffset every frame)
  // forced the effect to tear down and re-add listeners on every frame.
  // The ref is updated in an effect (after render) so the touch handlers, which
  // only run on user interaction, always see the latest props. What is on
  // screen right now is read from transformRef instead, which never lags.
  const latestProps = {
    zoomScale,
    transformRef, showTransform, getPanBounds,
    cancelMotion, releasePan, zoomTo, settle,
    activeModal,
    penModeActive,
    handleWordTap,
    getPressPreview, pressHighlightRef,
    onBookmarkSwipe,
    handleImagePointerDown,
    handleImagePointerMove,
    singleFingerPanRef,
    pinchStartRef,
    twoFingerPanRef,
    triggerShake,
    getPages, currentPage, setCurrentPage,
  };
  const propsRef = useRef(latestProps);
  useEffect(() => {
    propsRef.current = latestProps;
  });

  useEffect(() => {
    const container = imageContainerRef.current;
    if (!container) return;
    const gestureState = touchState.current;

    const LONG_PRESS_DURATION = 500;
    const TAP_MOVE_THRESHOLD = 10;
    const DOUBLE_TAP_DELAY = 300;
    const DOUBLE_TAP_DISTANCE = 50;

    // ---- Press feedback -------------------------------------------------
    const clearPress = (state) => {
      clearTimeout(state.pressTimer);
      clearTimeout(state.growTimer);
      state.pressTimer = null;
      state.growTimer = null;
      state.preview = null;
      propsRef.current.pressHighlightRef?.current?.clear();
    };
    const showPressWord = (state, x, y) => {
      const preview = propsRef.current.getPressPreview?.(x, y);
      if (!preview) return null;
      state.preview = preview;
      propsRef.current.pressHighlightRef?.current?.show(preview.word);
      return preview;
    };
    const schedulePress = (state, x, y) => {
      clearPress(state);
      state.pressTimer = setTimeout(() => {
        state.pressTimer = null;
        const preview = showPressWord(state, x, y);
        if (!preview?.sentence?.length || prefersReducedMotion()) return;
        state.growTimer = setTimeout(() => {
          state.growTimer = null;
          propsRef.current.pressHighlightRef?.current?.grow(preview.sentence);
        }, PRESS_SENTENCE_DELAY - PRESS_WORD_DELAY);
      }, PRESS_WORD_DELAY);
    };

    const handleTouchStart = (e) => {
      const p = propsRef.current;
      const state = touchState.current;
      clearPress(state);
      // A touch that lands while the page is still gliding or springing back
      // just stops it where it is, like native scrolling: it never counts as a
      // tap or a long-press.
      const caughtMotion = p.cancelMotion();
      if (e.target.closest?.('[data-reading-bookmark]')) {
        clearTimeout(state.timer);
        state.timer = null;
        state.ignored = true;
        return;
      }
      state.ignored = false;

      // 2손가락 → pinch zoom
      if (e.touches.length >= 2) {
        lastTapRef.current = null;
        state.multiTouch = true;
        state.actionExecuted = true;
        e.preventDefault();
        if (state.timer) {
          clearTimeout(state.timer);
          state.timer = null;
        }
        p.singleFingerPanRef.current = null;
        p.handleImagePointerDown(e);
        return;
      }

      const touch = e.touches[0];
      const live = p.transformRef.current;

      // 확대 상태면 패닝 준비 (from what is on screen, which a caught glide or
      // the rubber band may have left past the edge)
      if (live.s > 1) {
        const bounds = p.getPanBounds(live.s);
        p.singleFingerPanRef.current = {
          startX: touch.clientX,
          startY: touch.clientY,
          scale: live.s,
          bounds,
          rawStartX: unrubberbandClamp(live.x, bounds.minX, bounds.maxX, bounds.width),
          rawStartY: unrubberbandClamp(live.y, bounds.minY, bounds.maxY, bounds.height),
          samples: [{ t: e.timeStamp, x: touch.clientX, y: touch.clientY }],
          active: false,
        };
      }

      // 모달 열려있으면 탭 감지 안함
      if (p.activeModal.type) {
        clearTimeout(state.timer);
        state.timer = null;
        state.ignored = true;
        return;
      }

      // 이전 타이머 정리 & 새 터치 시작
      if (state.timer) clearTimeout(state.timer);
      state.timer = null;
      state.startTime = Date.now();
      state.startX = touch.clientX;
      state.startY = touch.clientY;
      state.moved = false;
      state.actionExecuted = false;
      state.multiTouch = false;
      state.startZoomScale = p.zoomScale;
      state.caughtMotion = caughtMotion;
      if (caughtMotion) {
        lastTapRef.current = null;
        return;
      }

      if (!p.penModeActive) schedulePress(state, touch.clientX, touch.clientY);

      // 롱프레스 타이머 (500ms)
      state.timer = setTimeout(() => {
        if (!state.moved) {
          state.actionExecuted = true;
          state.timer = null;
          // Haptic tick on the frame grammar mode commits (Android; iOS
          // Safari has no vibration API), only when there is a word under it.
          if (state.preview) navigator.vibrate?.(8);
          clearPress(state);
          propsRef.current.handleWordTap(state.startX, state.startY, true);
        }
      }, LONG_PRESS_DURATION);
    };

    const handleTouchMove = (e) => {
      const p = propsRef.current;
      const state = touchState.current;
      if (state.ignored) return;

      // 2손가락 → pinch zoom
      if (e.touches.length >= 2) {
        clearPress(state);
        state.multiTouch = true;
        state.actionExecuted = true;
        e.preventDefault();
        p.singleFingerPanRef.current = null;
        p.handleImagePointerMove(e);
        return;
      }

      const touch = e.touches[0];

      // 확대 상태 패닝: 1:1 with the finger; past an edge the page follows
      // with growing resistance (rubber band) instead of stopping dead.
      const pan = p.singleFingerPanRef.current;
      if (pan) {
        const deltaX = touch.clientX - pan.startX;
        const deltaY = touch.clientY - pan.startY;

        if (pan.active || Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3) {
          e.preventDefault();
          pan.active = true;
          state.moved = true;
          lastTapRef.current = null;
          clearPress(state);
          if (state.timer) {
            clearTimeout(state.timer);
            state.timer = null;
          }
          pan.samples.push({ t: e.timeStamp, x: touch.clientX, y: touch.clientY });
          if (pan.samples.length > VELOCITY_SAMPLES) pan.samples.shift();
          const b = pan.bounds;
          p.showTransform({
            s: pan.scale,
            x: rubberbandClamp(pan.rawStartX + deltaX, b.minX, b.maxX, b.width),
            y: rubberbandClamp(pan.rawStartY + deltaY, b.minY, b.maxY, b.height),
          });
          return;
        }
      }

      // 움직임 감지 → 탭/롱프레스 취소
      const deltaX = Math.abs(touch.clientX - state.startX);
      const deltaY = Math.abs(touch.clientY - state.startY);
      if (!state.multiTouch && state.startZoomScale <= 1 && p.zoomScale <= 1 && deltaX > 10 && deltaX > deltaY * 2) {
        e.preventDefault();
      }
      if (deltaX > TAP_MOVE_THRESHOLD || deltaY > TAP_MOVE_THRESHOLD) {
        lastTapRef.current = null;
        state.moved = true;
        clearPress(state);
        if (state.timer) {
          clearTimeout(state.timer);
          state.timer = null;
        }
      }
    };

    const endTouch = (e) => {
      const p = propsRef.current;
      const state = touchState.current;
      if (state.ignored) return;

      // 타이머 취소
      if (state.timer) {
        clearTimeout(state.timer);
        state.timer = null;
      }

      // 2손가락 pinch 종료 → 남은 손가락의 후속 이벤트 차단
      if (p.pinchStartRef.current || p.twoFingerPanRef.current) {
        const pinch = p.pinchStartRef.current;
        p.pinchStartRef.current = null;
        p.twoFingerPanRef.current = null;
        state.actionExecuted = true;
        clearPress(state);
        // A pinch past the zoom limits springs back around where the fingers were.
        p.settle(pinch ? { x: pinch.focalX, y: pinch.focalY } : null);
        return;
      }

      // 확대 패닝 종료 → the page keeps the finger's velocity and glides to a
      // stop, springing back from any edge it passed.
      const pan = p.singleFingerPanRef.current;
      p.singleFingerPanRef.current = null;
      if (pan?.active) {
        clearPress(state);
        e.preventDefault();
        p.releasePan(releaseVelocity(pan.samples, e.timeStamp));
        return;
      }

      // 이미 롱프레스 실행됨 → 무시
      if (state.actionExecuted) {
        e.preventDefault();
        clearPress(state);
        return;
      }

      // The touch only stopped a glide: not a tap.
      if (state.caughtMotion && !state.moved) {
        e.preventDefault();
        clearPress(state);
        return;
      }

      // 움직임 없이 짧은 탭 (< 500ms)
      if (!state.moved) {
        const duration = Date.now() - state.startTime;

        if (duration < LONG_PRESS_DURATION) {
          // 탭을 처리하면 뒤따르는 synthetic mouse 이벤트를 막아 이중 트리거 방지
          e.preventDefault();

          const now = Date.now();
          const isZoomed = p.zoomScale > 1;

          // 더블탭 줌 리셋은 확대 상태에서만 활성화한다.
          // 비확대 시에는 더블탭 대기 없이 탭을 즉시 처리한다.
          if (isZoomed) {
            if (lastTapRef.current) {
              const timeSince = now - lastTapRef.current.time;
              const distX = Math.abs(state.startX - lastTapRef.current.x);
              const distY = Math.abs(state.startY - lastTapRef.current.y);

              if (timeSince < DOUBLE_TAP_DELAY && distX < DOUBLE_TAP_DISTANCE && distY < DOUBLE_TAP_DISTANCE) {
                lastTapRef.current = null;
                clearPress(state);
                p.zoomTo(1);
                return;
              }
            }

            // 첫 탭 기록 & 딜레이 후 단일 탭 처리 (더블탭 여부 확인 대기).
            // Keep the tapped word lit through the wait so the tap visibly
            // landed (a quick tap lifts before the press delay).
            clearTimeout(state.pressTimer);
            clearTimeout(state.growTimer);
            state.pressTimer = null;
            state.growTimer = null;
            if (!state.preview && !p.penModeActive) showPressWord(state, state.startX, state.startY);
            lastTapRef.current = { time: now, x: state.startX, y: state.startY };
            const tapX = state.startX;
            const tapY = state.startY;

            setTimeout(() => {
              if (lastTapRef.current && Date.now() - lastTapRef.current.time >= DOUBLE_TAP_DELAY) {
                lastTapRef.current = null;
                clearPress(touchState.current);
                propsRef.current.handleWordTap(tapX, tapY, false);
              }
            }, DOUBLE_TAP_DELAY);
          } else {
            // 비확대: 즉시 단어 탭 처리
            lastTapRef.current = null;
            clearPress(state);
            p.handleWordTap(state.startX, state.startY, false);
          }
          return;
        }
      }

      clearPress(state);

      // 스와이프 감지 (움직임 있고, 확대 안된 상태)
      const end = e.changedTouches?.[0];
      if (state.moved && end && isBookmarkSwipe({
        dx: end.clientX - state.startX, dy: end.clientY - state.startY,
        elapsed: Date.now() - state.startTime,
        zoomScale: Math.max(state.startZoomScale, p.zoomScale), multiTouch: state.multiTouch,
      })) {
        e.preventDefault();
        lastTapRef.current = null;
        p.onBookmarkSwipe?.(state.startX, state.startY);
        return;
      }
      const pages = p.getPages();
      const isMultiPage = pages && pages.length > 1;
      if (state.moved && isMultiPage && p.zoomScale <= 1) {
        const touch = e.changedTouches?.[0];
        if (touch) {
          const deltaY = touch.clientY - state.startY;
          const deltaTime = Date.now() - state.startTime;
          const deltaX = touch.clientX - state.startX;
          if (deltaTime < 300 && Math.abs(deltaY) > 50 && Math.abs(deltaY) > Math.abs(deltaX)) {
            if (deltaY > 0 && p.currentPage > 0) {
              p.setCurrentPage(p.currentPage - 1);
            } else if (deltaY < 0 && pages && p.currentPage < pages.length - 1) {
              p.setCurrentPage(p.currentPage + 1);
            } else {
              p.triggerShake();
            }
          }
        }
      }
    };

    const handleTouchEnd = (e) => {
      endTouch(e);
      // With every finger up, nothing may stay past a limit (e.g. a touch that
      // caught a settle mid-way and lifted without moving).
      if (e.touches.length === 0) propsRef.current.settle();
    };

    const handleTouchCancel = () => {
      const state = touchState.current;
      clearTimeout(state.timer);
      state.timer = null;
      state.actionExecuted = true;
      clearPress(state);
      lastTapRef.current = null;
      const p = propsRef.current;
      p.singleFingerPanRef.current = null;
      p.pinchStartRef.current = null;
      p.twoFingerPanRef.current = null;
      p.settle();
    };

    container.addEventListener('touchstart', handleTouchStart, { passive: false });
    container.addEventListener('touchmove', handleTouchMove, { passive: false });
    container.addEventListener('touchend', handleTouchEnd, { passive: false });
    container.addEventListener('touchcancel', handleTouchCancel, { passive: false });

    return () => {
      container.removeEventListener('touchstart', handleTouchStart);
      container.removeEventListener('touchmove', handleTouchMove);
      container.removeEventListener('touchend', handleTouchEnd);
      container.removeEventListener('touchcancel', handleTouchCancel);
      clearTimeout(gestureState.timer);
      clearPress(gestureState);
      lastTapRef.current = null;
    };
    // Re-register when the container node mounts or the layout swaps it.
    // (Keyed on containerNode, not the stable ref object, so listeners actually
    // attach after the source finishes loading — otherwise long-press is dead.)
    // All other mutable inputs are still read via propsRef.
  }, [imageContainerRef, containerNode]);
}
