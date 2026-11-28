// A destructive action that reaches the server only after a short window, so a slip can be
// taken back (Apple's "forgiveness"): the screen hides the thing at once, "되돌리기" brings it
// back, and the real delete runs when the window closes or the page goes away.

export const UNDO_WINDOW_MS = 5000;

// Every set of commits that has one waiting, so signing out can run them all while the
// login they need is still valid (flushDeferredCommits).
const waiting = new Set();

/** Runs every waiting commit of every screen now; resolves once they have settled. */
export function flushDeferredCommits() {
  return Promise.all([...waiting].map(commits => commits.flush()));
}

/**
 * Pending commits by key. `schedule(key, { commit, undo })` starts the window (a second
 * schedule for the same key commits the first one now); `undo(key)` cancels it and runs
 * `undo`; `commitNow(key)` / `flush()` run the commit early. `hold(key, true)` stops the
 * window's clock (the learner is reading or reaching for 되돌리기) and `hold(key, false)`
 * lets the rest of it run. Each commit runs at most once.
 */
export function createDeferredCommits({
  delay = UNDO_WINDOW_MS,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = id => clearTimeout(id),
  now = () => Date.now(),
} = {}) {
  const pending = new Map();
  let api = null;

  function start(key, entry, ms) {
    entry.left = ms;
    entry.startedAt = now();
    entry.timer = setTimer(() => { void commitNow(key); }, Math.max(0, ms));
  }

  function take(key) {
    const entry = pending.get(key);
    if (!entry) return null;
    pending.delete(key);
    if (!pending.size) waiting.delete(api);
    clearTimer(entry.timer);
    return entry;
  }

  function commitNow(key) {
    const entry = take(key);
    if (!entry) return Promise.resolve(false);
    // A commit reports its own failure (and restores what it hid); it never rejects here.
    return Promise.resolve().then(entry.commit).then(() => true, () => true);
  }

  function schedule(key, { commit, undo }) {
    if (pending.has(key)) void commitNow(key);
    const entry = { commit, undo, timer: null, held: false };
    pending.set(key, entry);
    waiting.add(api);
    start(key, entry, delay);
  }

  function hold(key, on) {
    const entry = pending.get(key);
    if (!entry || entry.held === Boolean(on)) return;
    entry.held = Boolean(on);
    if (entry.held) {
      clearTimer(entry.timer);
      entry.timer = null;
      entry.left -= now() - entry.startedAt;
    } else {
      start(key, entry, entry.left);
    }
  }

  function undo(key) {
    const entry = take(key);
    if (!entry) return false;
    entry.undo?.();
    return true;
  }

  function flush() {
    return Promise.all([...pending.keys()].map(commitNow));
  }

  api = {
    schedule,
    undo,
    hold,
    commitNow,
    flush,
    has: key => pending.has(key),
  };
  return api;
}
