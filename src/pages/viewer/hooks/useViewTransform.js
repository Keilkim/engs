import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  REST_VELOCITY, decayStep, springStep, prefersReducedMotion,
} from './gesturePhysics';

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 6;
// Spring used to settle the page back inside its limits (critically damped).
const SETTLE_RESPONSE = 0.35;
// Longest frame step: a frame after a stall must not teleport the page.
const MAX_FRAME_MS = 64;

const clampTo = (v, min, max) => Math.max(min, Math.min(max, v));

/**
 * The page's zoom/pan transform: the limits it must stay inside, what is shown
 * right now, and the momentum/spring motion that brings it back to rest.
 *
 * zoomScale/panOffset state stays the source of truth for everything that
 * gates on zoom. `gestureTransform` is only set while a pinch shows the page
 * smaller than its fitted size: state stays at 1 then, so nothing else ever
 * sees a sub-1 zoom. `transformRef` is what is on screen now, readable by
 * gesture handlers between renders.
 */
export function useViewTransform({ imageContainerRef, zoomWrapperRef, zoomScale, setZoomScale, panOffset, setPanOffset }) {
  const [gestureTransform, setGestureTransform] = useState(null);
  const transformRef = useRef({ s: zoomScale, x: panOffset.x, y: panOffset.y });
  // Kept in sync with state written by anything else (page change, wheel,
  // web capture recovery) before the next frame can read it.
  useLayoutEffect(() => {
    transformRef.current = gestureTransform || { s: zoomScale, x: panOffset.x, y: panOffset.y };
  });

  // Clamp pan offset so the zoomed image fills the visible viewport.
  // Accounts for container being centered within screenshot-main.
  const clampPanOffset = useCallback((offsetX, offsetY, scale) => {
    if (scale <= 1) return { x: 0, y: 0 };

    const container = imageContainerRef.current;
    if (!container) return { x: offsetX, y: offsetY };

    const w = container.offsetWidth;
    const h = container.offsetHeight;

    // Find the visible viewport (screenshot-main) and container's offset within it
    const parent = container.closest('.screenshot-main');
    if (!parent) {
      // Fallback: simple clamp
      return {
        x: Math.max(w - w * scale, Math.min(0, offsetX)),
        y: Math.max(h - h * scale, Math.min(0, offsetY)),
      };
    }

    const containerRect = container.getBoundingClientRect();
    const parentRect = parent.getBoundingClientRect();
    const offsetLeft = containerRect.left - parentRect.left;
    const offsetTop = containerRect.top - parentRect.top;

    // Image left edge in parent coords: offsetLeft + panX
    // Image right edge: offsetLeft + panX + w * scale
    // Constraints: left edge <= 0, right edge >= parentWidth
    const maxX = -offsetLeft;
    const minX = parentRect.width - offsetLeft - w * scale;
    const maxY = -offsetTop;
    const minY = parentRect.height - offsetTop - h * scale;

    return {
      x: minX > maxX ? 0 : Math.max(minX, Math.min(maxX, offsetX)),
      y: minY > maxY ? 0 : Math.max(minY, Math.min(maxY, offsetY)),
    };
  }, [imageContainerRef]);

  // The pan range at `scale` plus the viewport size the rubber band is
  // measured against.
  const getPanBounds = useCallback((scale) => {
    const lo = clampPanOffset(-Infinity, -Infinity, scale);
    const hi = clampPanOffset(Infinity, Infinity, scale);
    const container = imageContainerRef.current;
    const viewport = container?.closest('.screenshot-main') || container;
    const width = viewport?.clientWidth || window.innerWidth;
    const height = viewport?.clientHeight || window.innerHeight;
    return { minX: lo.x, maxX: hi.x, minY: lo.y, maxY: hi.y, width, height };
  }, [clampPanOffset, imageContainerRef]);

  // Put `t` on screen. Zoom below the fitted size is shown only, never stored.
  // The page's transform is written straight away, in this frame, so it never
  // waits for React to render the state below (which carries the same value and
  // keeps the minimap, highlights and menus in step).
  const showTransform = useCallback((t) => {
    transformRef.current = t;
    zoomWrapperRef?.current?.style.setProperty('transform', `translate(${t.x}px, ${t.y}px) scale(${t.s})`);
    if (t.s >= MIN_ZOOM) {
      setGestureTransform(null);
      setZoomScale(t.s);
      setPanOffset({ x: t.x, y: t.y });
    } else {
      setGestureTransform(t);
      setZoomScale(MIN_ZOOM);
      setPanOffset({ x: 0, y: 0 });
    }
  }, [setZoomScale, setPanOffset, zoomWrapperRef]);

  const frameRef = useRef(null);
  /** Stop any glide/settle where it is. True if something was moving. */
  const cancelMotion = useCallback(() => {
    if (frameRef.current == null) return false;
    cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    return true;
  }, []);
  useEffect(() => cancelMotion, [cancelMotion]);

  // Run `step(dt)` every frame until it returns true.
  const run = useCallback((step) => {
    cancelMotion();
    let last = performance.now();
    const tick = (now) => {
      const dt = clampTo(now - last, 0, MAX_FRAME_MS);
      last = now;
      frameRef.current = step(dt) ? null : requestAnimationFrame(tick);
    };
    frameRef.current = requestAnimationFrame(tick);
  }, [cancelMotion]);

  /**
   * After a one-finger pan: glide on with the release velocity (px/ms), like
   * native scrolling. An edge reached on the way, or already passed by the
   * rubber band, springs back carrying the velocity it had.
   */
  const releasePan = useCallback((velocity = { x: 0, y: 0 }) => {
    const { s, x, y } = transformRef.current;
    const b = getPanBounds(s);
    const rest = { s, x: clampTo(x, b.minX, b.maxX), y: clampTo(y, b.minY, b.maxY) };
    if (prefersReducedMotion()) {
      if (rest.x !== x || rest.y !== y) showTransform(rest);
      return;
    }
    const axis = (pos, v, min, max) => {
      const outside = pos < min || pos > max;
      if (!outside && Math.abs(v) < REST_VELOCITY) return { pos, v: 0, done: true };
      return { pos, v, min, max, mode: outside ? 'spring' : 'decay', target: clampTo(pos, min, max), done: false };
    };
    const axes = [axis(x, velocity.x, b.minX, b.maxX), axis(y, velocity.y, b.minY, b.maxY)];
    if (axes.every(a => a.done)) return;
    run((dt) => {
      for (const a of axes) {
        if (a.done) continue;
        if (a.mode === 'decay') {
          const d = decayStep(a.v, dt);
          a.pos += d.distance;
          a.v = d.velocity;
          if (a.pos < a.min || a.pos > a.max) {
            a.mode = 'spring';
            a.target = clampTo(a.pos, a.min, a.max);
          } else if (Math.abs(a.v) < REST_VELOCITY) {
            a.done = true;
          }
        } else {
          const n = springStep(a.pos, a.v, a.target, dt, SETTLE_RESPONSE);
          a.pos = n.x;
          a.v = n.v;
          if (Math.abs(a.pos - a.target) < 0.25 && Math.abs(a.v) < REST_VELOCITY) {
            a.pos = a.target;
            a.done = true;
          }
        }
      }
      showTransform({ s, x: axes[0].pos, y: axes[1].pos });
      return axes.every(a => a.done);
    });
  }, [getPanBounds, run, showTransform]);

  /**
   * Spring the zoom to `target`. With a `focal` point (container px) that
   * point stays put, as under the fingers of a pinch; without one the pan
   * moves in step with the zoom to where it ends at `target`.
   */
  const zoomTo = useCallback((target, focal = null) => {
    const { s: s0, x: x0, y: y0 } = transformRef.current;
    const fit = (s, x, y) => (s >= MIN_ZOOM ? clampPanOffset(x, y, s) : { x, y });
    const imageX = focal ? (focal.x - x0) / s0 : 0;
    const imageY = focal ? (focal.y - y0) / s0 : 0;
    const endPan = focal
      ? fit(target, focal.x - imageX * target, focal.y - imageY * target)
      : fit(target, x0, y0);
    const panAt = (s) => {
      if (focal) return fit(s, focal.x - imageX * s, focal.y - imageY * s);
      const k = (s - s0) / (target - s0);
      return fit(s, x0 + (endPan.x - x0) * k, y0 + (endPan.y - y0) * k);
    };
    if (prefersReducedMotion() || Math.abs(s0 - target) < 1e-4) {
      cancelMotion();
      showTransform({ s: target, ...endPan });
      return;
    }
    let s = s0;
    let v = 0;
    run((dt) => {
      const n = springStep(s, v, target, dt, SETTLE_RESPONSE);
      s = n.x;
      v = n.v;
      const done = Math.abs(s - target) < 1e-3 && Math.abs(v) < 1e-5;
      showTransform(done ? { s: target, ...endPan } : { s, ...panAt(s) });
      return done;
    });
  }, [cancelMotion, clampPanOffset, run, showTransform]);

  /**
   * Once every finger is up: anything left past a limit (a cancelled settle, a
   * pinch past the zoom range) springs back. No-op while already moving.
   */
  const settle = useCallback((focal = null) => {
    if (frameRef.current != null) return;
    const { s, x, y } = transformRef.current;
    if (s < MIN_ZOOM) return zoomTo(MIN_ZOOM);
    if (s > MAX_ZOOM) {
      // Without a pinch to anchor to, keep the middle of the screen still.
      const container = imageContainerRef.current;
      const viewport = container?.closest('.screenshot-main') || container;
      const c = container?.getBoundingClientRect();
      const v = viewport?.getBoundingClientRect();
      const center = c && v ? { x: v.left + v.width / 2 - c.left, y: v.top + v.height / 2 - c.top } : { x: 0, y: 0 };
      return zoomTo(MAX_ZOOM, focal || center);
    }
    const b = getPanBounds(s);
    if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) releasePan();
  }, [getPanBounds, imageContainerRef, releasePan, zoomTo]);

  return {
    transformRef, gestureTransform, setGestureTransform,
    showTransform, clampPanOffset, getPanBounds,
    cancelMotion, releasePan, zoomTo, settle,
  };
}
