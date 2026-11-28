// Resolves once the browser is idle (or after `timeout`), rejects when `signal` aborts.
// Shared by Home's background passes, so none of them competes with a paint.
export function waitForIdle(signal, timeout = 2000) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const hasIdle = typeof requestIdleCallback === 'function';
    const handle = hasIdle ? requestIdleCallback(done, { timeout }) : setTimeout(done, 200);
    function done() {
      signal?.removeEventListener('abort', abort);
      resolve();
    }
    function abort() {
      if (hasIdle) cancelIdleCallback(handle); else clearTimeout(handle);
      reject(signal.reason);
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}
