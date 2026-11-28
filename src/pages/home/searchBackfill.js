// Indexes sources that have no finished index yet, a couple per Home visit, after
// Home has painted and while the browser is idle: sources saved before search
// existed, one whose add-time index failed, one whose description failed (the
// server then asks for just that), and one indexed under an older index version.
// Sequential and abortable; a failure, or a run that still leaves the index
// unfinished, only sets that source aside for a while (so nothing is redone every
// visit), and a run that cannot work right now (offline, the day's quota, a
// signed-out session) simply ends. Nothing here ever blocks the screen, and
// without the index table it does nothing at all.
import { indexSource, loadSearchMeta } from '../../services/search';
import { peekHomeCache } from '../../services/homeCache';
import { userCacheKey } from '../../utils/userCache.js';
import { waitForIdle } from './idle';

export const SEARCH_BACKFILL_PER_VISIT = 2;
// A source that failed to index is tried again after this long.
export const SEARCH_BACKFILL_SKIP_MS = 3 * 86400000;
// Kinds that say "not now" for every source, not "this source".
const STOP_KINDS = new Set(['offline', 'quota', 'auth']);
// Server codes that say the same: try again on a later visit, set nothing aside.
const STOP_CODES = new Set(['busy', 'timeout', 'not_configured']);

const SKIP_NAME = 'search-backfill:skip';

function readStoredSkips(userId) {
  try {
    const raw = localStorage.getItem(userCacheKey(userId, SKIP_NAME));
    const value = raw ? JSON.parse(raw) : null;
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

function writeStoredSkips(userId, skips) {
  try {
    localStorage.setItem(userCacheKey(userId, SKIP_NAME), JSON.stringify(skips));
  } catch { /* storage unavailable: the source is simply tried again next visit */ }
}

/** Skips still in force at `now` (older ones are forgotten). */
export function activeSearchSkips(skips, now) {
  return Object.fromEntries(Object.entries(skips || {}).filter(([, at]) => Number.isFinite(at) && now - at < SEARCH_BACKFILL_SKIP_MS));
}

/** This visit's sources: in list order (newest first), not fully indexed, not set aside. */
export function chooseSearchBackfill(sources, indexed, skipped, limit = SEARCH_BACKFILL_PER_VISIT) {
  const skip = new Set(Object.keys(skipped || {}));
  return (sources || [])
    .map(source => String(source.id))
    .filter(id => !indexed.has(id) && !skip.has(id))
    .slice(0, limit);
}

// The list Home has on screen (the cached rows), newest first.
const cachedSources = userId => peekHomeCache(userId)?.sources || [];

export async function runSearchBackfill(userId, signal, {
  listSources = cachedSources,
  idle = waitForIdle,
  loadMeta = loadSearchMeta,
  index = indexSource,
  readSkips = readStoredSkips,
  writeSkips = writeStoredSkips,
  now = Date.now,
} = {}) {
  if (!userId) return [];
  await idle(signal);
  const sources = listSources(userId);
  if (!sources.length) return [];
  const meta = await loadMeta();
  signal?.throwIfAborted();
  if (!meta || meta.userId !== userId) return [];
  let skips = activeSearchSkips(readSkips(userId), now());
  const ids = chooseSearchBackfill(sources, meta.indexed, skips);
  const done = [];
  const setAside = id => {
    skips = { ...activeSearchSkips(readSkips(userId), now()), [id]: now() };
    writeSkips(userId, skips);
  };
  for (const id of ids) {
    await idle(signal);
    try {
      // A back-fill sends no autoTitle: the server decides the title (keeping the old one to revert).
      const result = await index(id, { signal });
      done.push(id);
      // Indexed, but still unfinished (e.g. the description failed again): not every visit.
      if (result?.complete === false) setAside(id);
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') return done;
      if (STOP_KINDS.has(error?.kind) || STOP_CODES.has(error?.code)) return done;
      console.warn('[search backfill] skipped', id, error);
      setAside(id);
    }
  }
  return done;
}
