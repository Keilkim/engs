import { normalizeReadingPosition, parseReadingBookmark, READING_POSITION_TYPE } from '../utils/readingBookmark.js';
import { latestPosition } from '../utils/resumePosition.js';

// The automatically remembered spot in each source ("하던 곳"). Stored like the manual
// reading bookmark (an annotation row with no selection geometry or review data, one per
// source), so every device sees it without a schema change. Every write lands in this
// browser's per-account cache first: it is there synchronously for a closing tab, it
// keeps working offline, and a server that cannot be reached only means another device
// sees an older spot. Reads take whichever copy was saved last.

const CACHE_NAME = 'reading-positions';
// Enough for a whole library; the least recently read fall off first.
export const LOCAL_POSITION_LIMIT = 300;
const PAGE = 500;
const ROW_COLUMNS = 'id, source_id, ai_analysis_json, created_at';

const timeOf = entry => {
  const time = entry?.savedAt ? Date.parse(entry.savedAt) : NaN;
  return Number.isFinite(time) ? time : -Infinity;
};
const withoutId = position => {
  if (!position) return null;
  const { id: _id, ...rest } = position;
  return rest;
};

export function createReadingPositionStore({ client, captureScope, assertScope, currentUserId, cache,
  now = () => new Date() }) {
  const marker = `%"type":"${READING_POSITION_TYPE}"%`;
  const rowsOf = (query, userId) => query.eq('user_id', userId).eq('type', 'highlight').ilike('ai_analysis_json', marker);

  const readLocal = userId => {
    const all = userId ? cache.read(userId, CACHE_NAME, {}) : {};
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  };
  const localEntry = (all, sourceId) => {
    const value = all[String(sourceId)];
    const position = normalizeReadingPosition(value);
    return position ? { ...position, savedAt: typeof value.savedAt === 'string' ? value.savedAt : null } : null;
  };
  const writeLocal = (userId, sourceId, entry) => {
    const all = { ...readLocal(userId), [String(sourceId)]: entry };
    const keys = Object.keys(all);
    if (keys.length > LOCAL_POSITION_LIMIT) {
      keys.sort((a, b) => timeOf(all[b]) - timeOf(all[a]))
        .slice(LOCAL_POSITION_LIMIT).forEach(key => { delete all[key]; });
    }
    cache.write(userId, CACHE_NAME, all);
  };
  const peekAll = userId => {
    const all = readLocal(userId);
    const result = {};
    for (const key of Object.keys(all)) {
      const entry = localEntry(all, key);
      if (entry) result[key] = entry;
    }
    return result;
  };

  // One row per source: update it in place, insert only when there is none yet.
  async function push(userId, sourceId, entry) {
    const scope = await captureScope();
    if (scope.userId !== userId) return; // Signed into another account meanwhile.
    const { savedAt, ...position } = entry;
    const input = {
      source_id: sourceId, user_id: userId, type: 'highlight',
      selected_text: null, selection_rect: null,
      ai_analysis_json: JSON.stringify({ type: READING_POSITION_TYPE, ...position }),
      created_at: savedAt,
    };
    const table = () => client.from('annotations');
    const updated = await rowsOf(table().update(input), userId).eq('source_id', sourceId)
      .select('id').abortSignal(scope.signal);
    assertScope(scope);
    if (updated.error) throw updated.error;
    if (updated.data?.length) return;
    const inserted = await table().insert(input).select('id').abortSignal(scope.signal);
    assertScope(scope);
    if (inserted.error) throw inserted.error;
  }

  // At most one request per source in flight; positions noted meanwhile collapse into
  // the newest, sent once the current one settles.
  const syncing = new Map();
  function sync(userId, sourceId, entry) {
    const key = `${userId}:${sourceId}`;
    const running = syncing.get(key);
    if (running) {
      running.next = entry;
      return running.done;
    }
    const slot = { next: null };
    slot.done = (async () => {
      for (let current = entry; current; current = slot.next, slot.next = null) {
        try {
          await push(userId, sourceId, current);
        } catch {
          // Offline, signed out, or the server refused: the local copy still holds it.
        }
      }
      syncing.delete(key);
    })();
    syncing.set(key, slot);
    return slot.done;
  }

  return {
    /** Position for one source ({ kind, …, savedAt }) or null. Never rejects. */
    async load(sourceId) {
      const local = localEntry(readLocal(currentUserId()), sourceId);
      let remote = null;
      try {
        const scope = await captureScope();
        const { data, error } = await rowsOf(client.from('annotations').select(ROW_COLUMNS), scope.userId)
          .eq('source_id', sourceId).order('created_at', { ascending: false }).limit(1).abortSignal(scope.signal);
        assertScope(scope);
        if (error) throw error;
        remote = parseReadingBookmark(data?.[0], READING_POSITION_TYPE);
      } catch {
        // No server copy reachable: this device's copy stands.
      }
      return withoutId(latestPosition(local, remote));
    },
    /** This browser's copies only, synchronously: { [sourceId]: position }. */
    peekAll() {
      return peekAll(currentUserId());
    },
    /** Every source's position, merging this browser's and the server's copies. Never rejects. */
    async loadAll() {
      const result = peekAll(currentUserId());
      try {
        const scope = await captureScope();
        for (let offset = 0; ; offset += PAGE) {
          const { data, error } = await rowsOf(client.from('annotations').select(ROW_COLUMNS), scope.userId)
            .order('id', { ascending: true }).range(offset, offset + PAGE - 1).abortSignal(scope.signal);
          assertScope(scope);
          if (error) throw error;
          for (const row of data || []) {
            const key = String(row.source_id);
            const remote = withoutId(parseReadingBookmark(row, READING_POSITION_TYPE));
            if (remote) result[key] = latestPosition(result[key], remote);
          }
          if (!data || data.length < PAGE) break;
        }
      } catch {
        // Keep what this device knows.
      }
      return result;
    },
    /**
     * Remember a position now. The local copy is written before this returns (safe in
     * pagehide); the returned promise settles once the server copy was tried.
     */
    save(sourceId, position) {
      const normalized = normalizeReadingPosition(position);
      const userId = currentUserId();
      if (!normalized || !userId || sourceId == null) return Promise.resolve(null);
      const entry = { ...normalized, savedAt: now().toISOString() };
      writeLocal(userId, sourceId, entry);
      return sync(userId, sourceId, entry).then(() => entry);
    },
  };
}
