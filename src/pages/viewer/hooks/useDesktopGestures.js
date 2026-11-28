import { useCallback, useRef, useEffect } from 'react';
import { resistScale, unresistScale } from './gesturePhysics';
import { MIN_ZOOM, MAX_ZOOM } from './useViewTransform';

// Get coordinates from mouse or touch event
function getEventCoords(e) {
  if (e.touches && e.touches.length > 0) {
    return { clientX: e.touches[0].clientX, clientY: e.touches[0].clientY };
  }
  if (e.changedTouches && e.changedTouches.length > 0) {
    return { clientX: e.changedTouches[0].clientX, clientY: e.changedTouches[0].clientY };
  }
  return { clientX: e.clientX, clientY: e.clientY };
}

// Calculate distance between two touch points
function getTouchDistance(touches) {
  if (touches.length < 2) return 0;
  const dx = touches[0].clientX - touches[1].clientX;
  const dy = touches[0].clientY - touches[1].clientY;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Hook for desktop pointer gestures (mouse click/drag, spacebar pan, pinch zoom)
 * Also handles 2-finger touch events delegated from the touch state machine
 */
export function useDesktopGestures({
  imageContainerRef,
  handleWordTap,
  // From useViewTransform
  clampPanOffset, transformRef, showTransform, cancelMotion,
  // Shared refs (owned by Viewer.jsx)
  isPanning: isPanningRef, spacebarHeld, panStartRef,
  pinchStartRef, twoFingerPanRef, touchStartRef,
}) {
  const mouseClickStart = useRef(null);
  const mouseTimer = useRef(null);

  // Timestamp of the most recent touch anywhere. Used to reject the synthetic
  // mouse events the browser emits after a touch (tap/long-press). Real touch is
  // handled by useTouchStateMachine; real desktop mouse never sets this. Without
  // it, a tap that closes the word menu would leak a synthetic mousedown into the
  // container and start a fresh lookup (the "tap-outside also searches" bug).
  const lastTouchRef = useRef(0);
  useEffect(() => {
    const mark = () => { lastTouchRef.current = Date.now(); };
    window.addEventListener('touchstart', mark, { passive: true, capture: true });
    window.addEventListener('touchend', mark, { passive: true, capture: true });
    return () => {
      window.removeEventListener('touchstart', mark, { capture: true });
      window.removeEventListener('touchend', mark, { capture: true });
    };
  }, []);

  // Trigger shake animation for boundary feedback
  const triggerShake = useCallback((setIsShaking) => {
    setIsShaking(true);
    setTimeout(() => setIsShaking(false), 300);
  }, []);

  // Mouse/Touch pointer down
  const handleImagePointerDown = useCallback((e) => {
    if (!imageContainerRef.current) return;
    if (e.target.closest?.('[data-reading-bookmark]')) return;

    // Middle mouse button - start panning
    if (e.button === 1) {
      e.preventDefault();
      cancelMotion();
      isPanningRef.current = true;
      panStartRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        startPanX: transformRef.current.x,
        startPanY: transformRef.current.y,
      };
      return;
    }

    // Spacebar held + left click - start panning
    if (spacebarHeld.current && e.button === 0) {
      e.preventDefault();
      cancelMotion();
      isPanningRef.current = true;
      panStartRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        startPanX: transformRef.current.x,
        startPanY: transformRef.current.y,
      };
      return;
    }

    // Two-finger touch - start pinch zoom OR pan
    if (e.touches && e.touches.length >= 2) {
      touchStartRef.current = null;

      const rect = imageContainerRef.current.getBoundingClientRect();
      const centerX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const centerY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      // Start from what is on screen (a settle the fingers just caught may be
      // past the zoom limits), not from the last rendered state.
      const live = transformRef.current;

      pinchStartRef.current = {
        distance: getTouchDistance(e.touches),
        // The unresisted scale the fingers have asked for; `scale` is shown.
        rawScale: unresistScale(live.s, MIN_ZOOM, MAX_ZOOM),
        scale: live.s,
        imageX: (centerX - rect.left - live.x) / live.s,
        imageY: (centerY - rect.top - live.y) / live.s,
        focalX: centerX - rect.left,
        focalY: centerY - rect.top,
      };
      twoFingerPanRef.current = {
        centerX,
        centerY,
        startPanX: live.x,
        startPanY: live.y,
      };
      return;
    }

    // Left mouse button - start click/long-press detection
    if (e.button === 0 && !e.touches) {
      // Ignore synthetic mouse events that follow a touch (tap / long-press
      // finger-lift). Real touch is handled by the touch state machine; a real
      // desktop click has no recent touch so it proceeds normally.
      if (Date.now() - lastTouchRef.current < 700) return;
      const { clientX, clientY } = getEventCoords(e);
      mouseClickStart.current = {
        x: clientX,
        y: clientY,
        time: Date.now(),
        moved: false,
      };

      mouseTimer.current = setTimeout(() => {
        if (mouseClickStart.current && !mouseClickStart.current.moved) {
          const clickData = mouseClickStart.current;
          mouseClickStart.current = null;
          mouseTimer.current = null;
          handleWordTap(clickData.x, clickData.y, true);
        }
      }, 500);
    }
  }, [imageContainerRef, transformRef, cancelMotion, handleWordTap, isPanningRef, spacebarHeld, panStartRef, pinchStartRef, twoFingerPanRef, touchStartRef]);

  // Mouse/Touch pointer move
  const handleImagePointerMove = useCallback((e) => {
    // Desktop panning (middle button or spacebar + drag)
    if (isPanningRef.current && panStartRef.current) {
      const { clientX, clientY } = getEventCoords(e);
      const deltaX = clientX - panStartRef.current.clientX;
      const deltaY = clientY - panStartRef.current.clientY;
      const scale = transformRef.current.s;
      const newOffset = clampPanOffset(
        panStartRef.current.startPanX + deltaX,
        panStartRef.current.startPanY + deltaY,
        scale
      );
      showTransform({ s: scale, x: newOffset.x, y: newOffset.y });
      return;
    }

    // Two-finger touch - handle pinch zoom AND pan
    if (e.touches && e.touches.length >= 2) {
      touchStartRef.current = null;

      const rect = imageContainerRef.current.getBoundingClientRect();
      const currentDistance = getTouchDistance(e.touches);
      const centerX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const centerY = (e.touches[0].clientY + e.touches[1].clientY) / 2;

      const pinch = pinchStartRef.current;
      if (pinch && pinch.distance > 0) {
        // Past 1x or 6x the page keeps following the fingers with growing
        // resistance and springs back on release, instead of freezing.
        const rawScale = pinch.rawScale * (currentDistance / pinch.distance);
        const newScale = resistScale(rawScale, MIN_ZOOM, MAX_ZOOM);
        const focalX = centerX - rect.left;
        const focalY = centerY - rect.top;

        const newPanX = focalX - pinch.imageX * newScale;
        const newPanY = focalY - pinch.imageY * newScale;
        // Below the fitted size the page is only shown smaller (never stored),
        // so there is nothing to clamp against.
        const newOffset = newScale >= MIN_ZOOM
          ? clampPanOffset(newPanX, newPanY, newScale)
          : { x: newPanX, y: newPanY };
        showTransform({ s: newScale, x: newOffset.x, y: newOffset.y });

        pinch.distance = currentDistance;
        pinch.rawScale = rawScale;
        pinch.scale = newScale;
        pinch.focalX = focalX;
        pinch.focalY = focalY;
        pinch.imageX = (focalX - newOffset.x) / newScale;
        pinch.imageY = (focalY - newOffset.y) / newScale;
      }
      return;
    }

    // Mouse movement detection - cancel click if moved too much
    if (mouseClickStart.current && !e.touches) {
      const { clientX, clientY } = getEventCoords(e);
      const deltaX = Math.abs(clientX - mouseClickStart.current.x);
      const deltaY = Math.abs(clientY - mouseClickStart.current.y);

      if (deltaX > 10 || deltaY > 10) {
        mouseClickStart.current.moved = true;
        if (mouseTimer.current) {
          clearTimeout(mouseTimer.current);
          mouseTimer.current = null;
        }
      }
    }
  }, [imageContainerRef, clampPanOffset, showTransform, transformRef, isPanningRef, panStartRef, pinchStartRef, touchStartRef]);

  // Mouse/Touch pointer up
  const handleImagePointerUp = useCallback((e) => {
    // Reset panning state
    if (isPanningRef.current) {
      isPanningRef.current = false;
      panStartRef.current = null;
      return;
    }

    // Reset pinch zoom and two-finger pan tracking
    pinchStartRef.current = null;
    twoFingerPanRef.current = null;

    // Clear long-press timer
    if (mouseTimer.current) {
      clearTimeout(mouseTimer.current);
      mouseTimer.current = null;
    }

    // Mouse click detection (desktop)
    if (mouseClickStart.current && !e.touches) {
      const clickData = mouseClickStart.current;
      mouseClickStart.current = null;

      if (!clickData.moved) {
        const deltaTime = Date.now() - clickData.time;
        if (deltaTime < 500) {
          handleWordTap(clickData.x, clickData.y, false);
        }
      }
      return;
    }

    touchStartRef.current = null;
  }, [handleWordTap, isPanningRef, panStartRef, pinchStartRef, twoFingerPanRef, touchStartRef]);

  return {
    handleImagePointerDown,
    handleImagePointerMove,
    handleImagePointerUp,
    triggerShake,
    getEventCoords,
    getTouchDistance,
  };
}
