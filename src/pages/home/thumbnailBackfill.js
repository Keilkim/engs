// Moves card previews that are still stored inline (rows saved before previews
// were files) to small files in Storage, a few per Home visit, after Home has
// painted and while the browser is idle. Sequential, abortable, and a failure
// only skips that row for a while; nothing here ever blocks the screen.
import { findLegacyThumbnailIds, readLegacyPreview, replaceLegacyThumbnail } from '../../services/source';
import { makeThumbnailBlob } from '../../components/modals/sourceHelpers';
import { peekHomeCache, updateHomeCache } from '../../services/homeCache';

export const BACKFILL_PER_VISIT = 4;
// After a visit finds nothing left, look again only after this long.
export const BACKFILL_RECHECK_MS = 86400000;
// A row that failed (e.g. an undecodable image) is retried after this long.
export const BACKFILL_SKIP_MS = 7 * 86400000;
const MAX_LOOKUP = 100;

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

function activeSkips(backfill, now) {
  return Object.entries(backfill?.skip || {})
    .filter(([, at]) => now - at < BACKFILL_SKIP_MS)
    .map(([id]) => id);
}

function remember(userId, patch) {
  updateHomeCache(userId, entry => ({ ...entry, backfill: patch(entry.backfill) }));
}

/** Pick this visit's rows: newest first, skipping ones that failed recently. */
export function chooseBackfillIds(ids, skipped, limit = BACKFILL_PER_VISIT) {
  const skip = new Set(skipped.map(String));
  return ids.map(String).filter(id => !skip.has(id)).slice(0, limit);
}

export async function runThumbnailBackfill(userId, signal, {
  idle = waitForIdle,
  makeBlob = makeThumbnailBlob,
  now = Date.now,
} = {}) {
  if (!userId) return;
  const state = peekHomeCache(userId)?.backfill;
  if (state?.doneAt && now() - state.doneAt < BACKFILL_RECHECK_MS) return;
  await idle(signal);
  const skipped = activeSkips(state, now());
  const found = await findLegacyThumbnailIds(Math.min(MAX_LOOKUP, BACKFILL_PER_VISIT + skipped.length));
  signal?.throwIfAborted();
  // "Nothing left" only when the lookup found no inline rows at all; rows on the
  // skip list are still inline, so the list must keep reading without previews.
  if (!found.length) {
    remember(userId, backfill => ({ ...backfill, doneAt: now() }));
    return;
  }
  if (state?.doneAt) remember(userId, backfill => ({ ...backfill, doneAt: null }));
  const ids = chooseBackfillIds(found, skipped);
  if (!ids.length) return;
  for (const id of ids) {
    await idle(signal);
    try {
      const legacy = await readLegacyPreview(id);
      signal?.throwIfAborted();
      if (!legacy) continue; // replaced meanwhile (another device, or a recovery)
      const blob = await makeBlob(legacy.image, signal);
      if (!blob) throw new Error('Preview could not be decoded');
      await replaceLegacyThumbnail(id, legacy.from, blob, signal);
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') return;
      console.warn('[thumbnail backfill] skipped', id, err);
      const at = now();
      remember(userId, backfill => ({
        ...backfill,
        skip: { ...Object.fromEntries(activeSkips(backfill, at).map(key => [key, backfill.skip[key]])), [id]: at },
      }));
    }
  }
}
