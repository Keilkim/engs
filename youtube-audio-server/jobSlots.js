// Global cap on concurrent yt-dlp work across all users. Requests beyond the
// queue limit get `false` (→ 503) instead of piling up processes until the box
// falls over. A caller that disconnects while queued gives its place up, so a
// burst of superseded requests never runs jobs nobody will read.
function createJobSlots({ maxConcurrent, maxQueue }) {
  let active = 0;
  const waiting = [];

  function acquire(signal) {
    if (signal?.aborted) return Promise.resolve(false);
    if (active < maxConcurrent) {
      active++;
      return Promise.resolve(true);
    }
    if (waiting.length >= maxQueue) return Promise.resolve(false);
    return new Promise((resolve) => {
      const leave = () => {
        const i = waiting.indexOf(grant);
        if (i >= 0) waiting.splice(i, 1);
        resolve(false);
      };
      function grant() {
        signal?.removeEventListener('abort', leave);
        resolve(true);
      }
      waiting.push(grant);
      signal?.addEventListener('abort', leave, { once: true });
    });
  }

  function release() {
    const next = waiting.shift();
    if (next) next(); // hand the slot straight to the next waiter
    else active--;
  }

  return { acquire, release, stats: () => ({ active, queued: waiting.length }) };
}

module.exports = { createJobSlots };
