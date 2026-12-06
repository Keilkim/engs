// Pure rules for moving through caption lines (no React, no DOM).

/**
 * The line playing at `time`: the right-most line that has started (overlapping
 * captions follow the newest one; a gap keeps the previous line). -1 before the first.
 */
export function segmentIndexAt(segments, time) {
  if (!segments?.length || !(time >= segments[0].start)) return -1;
  let lo = 0;
  let hi = segments.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segments[mid].start <= time) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** Schedule an actual player sample at the next caption boundary, even at 0.5×. */
export function nextCaptionPollMs(segments, time, rate) {
  if (!segments?.length || !Number.isFinite(time) || !(rate > 0)) return 200;
  const index = segmentIndexAt(segments, time);
  const end = segments[index]?.end;
  const next = segments[index + 1]?.start ?? Infinity;
  const boundary = Math.min(end > time ? end : Infinity, next);
  return Math.max(16, Math.min(200, Math.ceil((boundary - time) * 1000 / rate)));
}

// Past this far into a line, "previous" first goes back to its own start (as a
// player's previous-track button does), so the line can be heard again.
export const RESTART_GRACE_SEC = 2;

/** The time ←/→ (dir -1 / +1) moves playback to, or null when there is no such line. */
export function lineStepTime(segments, time, dir) {
  if (!segments?.length || !dir) return null;
  const index = segmentIndexAt(segments, time);
  if (dir > 0) {
    const next = segments[index + 1];
    return next ? next.start : null;
  }
  if (index < 0) return null;
  if (time - segments[index].start > RESTART_GRACE_SEC) return segments[index].start;
  return index > 0 ? segments[index - 1].start : segments[0].start;
}

/**
 * Auto-follow after the learner scrolled the list themselves. `state` is
 * { paused, away }: away = the playing line has left the view since following paused.
 * It follows again once that line is back in view (`lineVisible`).
 */
export function followAfterView(state, lineVisible) {
  if (!state?.paused) return { paused: false, away: false };
  if (!lineVisible) return { paused: true, away: true };
  return state.away ? { paused: false, away: false } : { paused: true, away: false };
}
