// Physics shared by every drag in the viewer (page pan, pinch zoom) and the
// word menu's backdrop glide, so a page moves the same way whether or not a
// popup is open. Velocities are px/ms and times are ms.

// How strongly an edge resists (UIScrollView's constant): 0.55 of the finger
// travel right at the edge, less the further past it.
export const RUBBER_BAND = 0.55;
// Momentum lost per ms after a flick (UIScrollView's normal deceleration).
export const DECELERATION = 0.998;
// Below this the motion has stopped (10px/s).
export const REST_VELOCITY = 0.01;

/** Shown overshoot for `over` px past an edge of a `dimension` px viewport. */
export function rubberband(over, dimension, c = RUBBER_BAND) {
  if (!over || !(dimension > 0)) return over;
  return (over * dimension * c) / (dimension + c * Math.abs(over));
}

/** Inverse of rubberband: the finger travel that shows `shown` px of overshoot. */
export function unrubberband(shown, dimension, c = RUBBER_BAND) {
  if (!shown || !(dimension > 0)) return shown;
  const a = Math.min(Math.abs(shown), dimension * 0.999); // rubberband never reaches the dimension
  return Math.sign(shown) * (a * dimension) / (c * (dimension - a));
}

/** `value` inside [min, max] as is; past an edge, resisted toward it. */
export function rubberbandClamp(value, min, max, dimension) {
  if (value < min) return min + rubberband(value - min, dimension);
  if (value > max) return max + rubberband(value - max, dimension);
  return value;
}

/** Inverse of rubberbandClamp. */
export function unrubberbandClamp(shown, min, max, dimension) {
  if (shown < min) return min + unrubberband(shown - min, dimension);
  if (shown > max) return max + unrubberband(shown - max, dimension);
  return shown;
}

/** Where a flick at `velocity` comes to rest, measured from the release point. */
export function project(velocity, rate = DECELERATION) {
  return (velocity * rate) / (1 - rate);
}

/** One step of momentum decay: distance travelled in `dt` and the velocity left. */
export function decayStep(velocity, dt, rate = DECELERATION) {
  const r = Math.pow(rate, dt);
  return { distance: (velocity * (r - 1)) / Math.log(rate), velocity: velocity * r };
}

/**
 * One step of a critically damped spring (no bounce) toward `target`, starting
 * at `x` with velocity `v`. `response` is in seconds, like Apple's spring.
 */
export function springStep(x, v, target, dt, response = 0.35) {
  const w = (2 * Math.PI) / (response * 1000);
  const c1 = x - target;
  const c2 = v + w * c1;
  const e = Math.exp(-w * dt);
  return {
    x: target + (c1 + c2 * dt) * e,
    v: (c2 - w * (c1 + c2 * dt)) * e,
  };
}

/** Zoom past [min, max] keeps following the fingers, with growing resistance. */
export function resistScale(raw, min, max, c = RUBBER_BAND) {
  if (raw > max) return max * (1 + c * Math.log(raw / max));
  if (raw < min) return min / (1 + c * Math.log(min / raw));
  return raw;
}

/** Inverse of resistScale. */
export function unresistScale(shown, min, max, c = RUBBER_BAND) {
  if (shown > max) return max * Math.exp((shown / max - 1) / c);
  if (shown < min) return min * Math.exp(-(min / shown - 1) / c);
  return shown;
}

/**
 * Release velocity from the last few { t, x, y } samples. A finger that rested
 * before lifting has none, so a drag that stops stays stopped.
 */
export function releaseVelocity(samples, endTime, restMs = 80) {
  if (!samples || samples.length < 2) return { x: 0, y: 0 };
  const first = samples[0];
  const last = samples[samples.length - 1];
  const dt = last.t - first.t;
  if (dt <= 0 || endTime - last.t > restMs) return { x: 0, y: 0 };
  return { x: (last.x - first.x) / dt, y: (last.y - first.y) / dt };
}

export function prefersReducedMotion() {
  try {
    return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}
