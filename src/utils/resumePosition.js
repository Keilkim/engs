// Where to pick a source back up, from the automatically remembered position and
// the learner's own bookmark. Pure, so the viewers, Home and the tests share one rule.
import { normalizeReadingPosition } from './readingBookmark.js';

/** A bookmark passed from Home is usable only for the same account and source. */
export function navigationBookmark(handoff, userId, sourceId) {
  if (!userId || !handoff || handoff.userId !== userId || sourceId == null
      || handoff.sourceId == null || String(handoff.sourceId) !== String(sourceId)) return null;
  return normalizeReadingPosition(handoff.position);
}

// The last few seconds of a video (credits, end cards) count as watched to the end.
// Short clips get a proportionally smaller tail, so a 20-second clip is not "done" at 10s.
export const FINISH_TAIL_SECONDS = 8;
const FINISH_TAIL_SHARE = 0.05;

// Opening waits at most this long for the server's copy of where the learner was; after
// that it goes on with what this device knows, so a slow connection never moves the page
// (or seeks the video) once the learner has started.
export const RESUME_WAIT_MS = 1500;

const timeOf = value => {
  const time = value?.savedAt ? Date.parse(value.savedAt) : NaN;
  return Number.isFinite(time) ? time : -Infinity;
};

/** The more recently saved of the candidates; the earlier one in the list wins a tie. */
export function latestPosition(...candidates) {
  let best = null;
  for (const candidate of candidates) {
    if (candidate && (!best || timeOf(candidate) > timeOf(best))) best = candidate;
  }
  return best;
}

/** True for a video position at (or within the closing seconds of) its end. */
export function isFinishedVideo(position) {
  if (position?.kind !== 'video' || !(position.duration > 0)) return false;
  const tail = Math.min(FINISH_TAIL_SECONDS, position.duration * FINISH_TAIL_SHARE);
  return position.time >= position.duration - tail;
}

/**
 * Where to open: { kind: 'video', time } or { kind: 'document', page, y }, or null to
 * open at the start. A video watched to the end starts over from the beginning.
 */
export function resumeTarget(position) {
  if (position?.kind === 'video') {
    const time = isFinishedVideo(position) ? 0 : position.time;
    return time > 0 ? { kind: 'video', time } : null;
  }
  if (position?.kind === 'document') return { kind: 'document', page: position.page, y: position.y };
  return null;
}

/** 0-1 through the source, or null when the position cannot tell (no length known). */
export function readingProgress(position) {
  if (position?.kind === 'video' && position.duration > 0) {
    return isFinishedVideo(position) ? 1 : Math.min(1, position.time / position.duration);
  }
  if (position?.kind === 'document' && position.pages > 0) {
    const seen = position.seen ?? position.y;
    return Math.min(1, (position.page + seen / 100) / position.pages);
  }
  return null;
}

const samePosition = (a, b) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b);

/**
 * Throttles position writes: at most one per `interval` ms while the position keeps
 * changing, a trailing write once it settles, and `flush()` to write right away
 * (pause, the page going to the background, leaving). An unchanged position is
 * never written twice.
 */
export function createPositionRecorder({ save, interval, now = () => Date.now(),
  schedule = (callback, ms) => setTimeout(callback, ms), cancel = handle => clearTimeout(handle) }) {
  let pending = null;
  let written = null;
  let lastWrite = -Infinity;
  let timer = null;

  const clearTimer = () => {
    if (timer !== null) cancel(timer);
    timer = null;
  };
  const write = () => {
    clearTimer();
    const position = pending;
    pending = null;
    if (!position || samePosition(position, written)) return;
    written = position;
    lastWrite = now();
    save(position);
  };

  return {
    note(position) {
      if (!position) return;
      pending = position;
      const wait = lastWrite + interval - now();
      if (wait <= 0) write();
      else if (timer === null) timer = schedule(write, wait);
    },
    flush: write,
    dispose: clearTimer,
  };
}
