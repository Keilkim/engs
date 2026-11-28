// Home's stale-while-revalidate cache: the light source list, each card's preview,
// the review counts and the reviewed cards per day (the gauges), kept per account so Home can paint before the network
// answers. Memory is the source of truth while the app runs (useSyncExternalStore
// reads it); IndexedDB keeps a copy for the next visit, because card previews do
// not fit in localStorage. Every key goes through userCacheKey, so the same
// retention rule as the Web Storage caches decides what a signed-out or switched
// browser keeps.
import { isForeignUserCacheKey, userCacheKey } from '../utils/userCache.js';

const NAME = 'home:v1';
const DB_NAME = 'orange-dust-cache';
const STORE = 'entries';
const WRITE_DELAY_MS = 250;
// A stored image URL (or "no preview") is re-checked after this long, so a preview
// replaced on another device eventually shows here too. Inline (legacy) previews
// are not: the backfill replaces them and patches this cache when it does.
export const THUMB_RECHECK_MS = 7 * 86400000;

const memory = new Map();
const listeners = new Set();
const writeTimers = new Map();
const loads = new Map();
let dbPromise = null;
// The account allowed to hold entries (undefined until the first retain call).
let retainedUser;
let generation = 0;

const EMPTY = Object.freeze({ sources: null, thumbs: {}, review: null, progress: null, backfill: { skip: {}, doneAt: null } });

function keyOf(userId) {
  return userCacheKey(userId, NAME);
}

function allowed(userId) {
  return !!userId && (retainedUser === undefined || retainedUser === userId);
}

// Same rule as sessionScope's userCache: without auto-login the caches end with
// the browser session, so nothing is written to disk.
function canPersist() {
  try {
    return typeof indexedDB !== 'undefined' && localStorage.getItem('autoLogin') !== 'false';
  } catch {
    return false;
  }
}

function openDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  dbPromise ||= new Promise(resolve => {
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function withStore(mode, work) {
  const db = await openDb();
  if (!db) return undefined;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE, mode);
      const request = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request?.result);
      tx.onerror = () => resolve(undefined);
      tx.onabort = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

function normalize(value) {
  if (!value || typeof value !== 'object') return null;
  return {
    sources: Array.isArray(value.sources) ? value.sources : null,
    thumbs: value.thumbs && typeof value.thumbs === 'object' ? value.thumbs : {},
    review: value.review && typeof value.review === 'object' ? value.review : null,
    // { from: 'YYYY-MM-DD', days: { 'YYYY-MM-DD': cards reviewed } } — see utils/practiceProgress.
    progress: value.progress?.days && typeof value.progress.days === 'object' ? value.progress : null,
    backfill: {
      skip: value.backfill?.skip && typeof value.backfill.skip === 'object' ? value.backfill.skip : {},
      doneAt: Number.isFinite(value.backfill?.doneAt) ? value.backfill.doneAt : null,
    },
  };
}

function notify() {
  listeners.forEach(listener => listener());
}

function scheduleWrite(key) {
  if (!canPersist()) return;
  clearTimeout(writeTimers.get(key));
  writeTimers.set(key, setTimeout(() => {
    writeTimers.delete(key);
    const value = memory.get(key);
    if (value) withStore('readwrite', store => store.put(value, key));
  }, WRITE_DELAY_MS));
}

export function subscribeHomeCache(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The in-memory entry (a stable, immutable snapshot) or null. Never touches disk. */
export function peekHomeCache(userId) {
  if (!allowed(userId)) return null;
  return memory.get(keyOf(userId)) || null;
}

/**
 * Memory first, then IndexedDB. A disk copy that arrives after fresh data was
 * already written only contributes the previews the fresh entry lacks.
 */
export function loadHomeCache(userId) {
  if (!allowed(userId)) return Promise.resolve(null);
  const key = keyOf(userId);
  if (!canPersist()) return Promise.resolve(memory.get(key) || null);
  if (loads.has(key)) return loads.get(key).then(() => memory.get(key) || null);
  const started = generation;
  const load = withStore('readonly', store => store.get(key)).then(stored => {
    const value = normalize(stored);
    if (!value || started !== generation || !allowed(userId)) return memory.get(key) || null;
    const current = memory.get(key);
    const next = current ? mergeEntries(current, value) : value;
    memory.set(key, next);
    notify();
    return next;
  });
  loads.set(key, load);
  return load;
}

// What is already in memory is newer than the disk copy; the disk copy only fills gaps.
function mergeEntries(current, stored) {
  const sources = current.sources ?? stored.sources;
  const pristine = !current.backfill.doneAt && !Object.keys(current.backfill.skip).length;
  return {
    sources,
    thumbs: { ...pick(stored.thumbs, sources), ...current.thumbs },
    review: current.review || stored.review,
    progress: current.progress || stored.progress,
    backfill: pristine ? stored.backfill : current.backfill,
  };
}

function pick(thumbs, rows) {
  if (!rows) return thumbs;
  const ids = new Set(rows.map(row => String(row.id)));
  return Object.fromEntries(Object.entries(thumbs).filter(([id]) => ids.has(id)));
}

/** Replace the entry with update(current) and persist it shortly after. */
export function updateHomeCache(userId, update) {
  if (!allowed(userId)) return null;
  const key = keyOf(userId);
  const next = normalize(update(memory.get(key) || EMPTY));
  if (!next) return null;
  memory.set(key, next);
  scheduleWrite(key);
  notify();
  return next;
}

/** Fresh list rows replace the cached list; previews of rows that are gone are dropped. */
export function reconcileHomeSources(entry, rows) {
  return { ...entry, sources: rows, thumbs: pick(entry.thumbs || {}, rows) };
}

// Every local write to the library moves this mark. A list read only replaces the
// cached list when the mark has not moved since it was sent; otherwise it may
// predate the write and would undo it on screen (useHomeLibrary reads again).
let libraryWrites = 0;
export function homeLibraryWriteMark() {
  return libraryWrites;
}

// Optimistic edits not yet confirmed by the server, per account and row. A list
// read lands with these applied on top, so it cannot flip a pin back mid-flight.
const heldPatches = new Map();

/** Hold `updates` over row `id` until the returned release() is called. */
export function holdSourcePatch(userId, id, updates) {
  const key = `${keyOf(userId)}|${String(id)}`;
  const held = { updates };
  heldPatches.set(key, [...(heldPatches.get(key) || []), held]);
  libraryWrites += 1;
  return () => {
    const rest = (heldPatches.get(key) || []).filter(item => item !== held);
    if (rest.length) heldPatches.set(key, rest);
    else heldPatches.delete(key);
  };
}

/** `rows` with this account's held optimistic edits applied, in the order they were made. */
export function withHeldPatches(userId, rows) {
  if (!heldPatches.size) return rows;
  const prefix = `${keyOf(userId)}|`;
  return rows.map(row => {
    const held = heldPatches.get(prefix + String(row.id));
    return held ? held.reduce((next, { updates }) => ({ ...next, ...updates }), row) : row;
  });
}

/** A source was created: a list read already in flight does not have it yet. */
export function noteSourceCreated() {
  libraryWrites += 1;
}

// Review cards hang off annotations, which hang off sources, so anything that adds,
// changes or removes either moves this mark too. review.js keys its prefetched
// practice by it, so a start read before such a write is never served after it.
let reviewWrites = 0;
export function reviewItemsWriteMark() {
  return reviewWrites;
}

/**
 * Review items were added, changed or removed outside a graded answer. Given the
 * account (a bulk change), its cached review counts are dropped too, so Home
 * reads them again instead of painting numbers that no longer hold.
 */
export function noteReviewItemsChanged(recountFor = null) {
  reviewWrites += 1;
  if (recountFor && peekHomeCache(recountFor)?.review) updateHomeCache(recountFor, entry => ({ ...entry, review: null }));
}

/** The whole library is gone (Settings reset): nothing cached is shown again. */
export function noteLibraryCleared(userId) {
  libraryWrites += 1;
  reviewWrites += 1;
  if (!allowed(userId)) return;
  // Written even without an entry in memory, and the disk copy (the deleted
  // library) is never merged back: a read in flight is ignored, later ones skip it.
  generation += 1;
  loads.set(keyOf(userId), Promise.resolve());
  updateHomeCache(userId, entry => ({ ...entry, sources: [], thumbs: {}, review: null }));
}

// Called by source.ts after a successful write, so a rename, pin, preview change
// or deletion anywhere in the app is already reflected when Home paints next.
export function noteSourceChange(userId, id, updates) {
  const cached = peekHomeCache(userId);
  if (!cached) return;
  // Only a field the list itself carries can be undone by a list read; a new
  // preview (thumbs) or a column the list never reads cannot.
  const sample = cached.sources?.[0];
  if (sample && Object.keys(updates).some(field => field in sample)) libraryWrites += 1;
  const key = String(id);
  updateHomeCache(userId, entry => {
    const sources = entry.sources?.map(row => {
      if (String(row.id) !== key) return row;
      const patch = Object.fromEntries(Object.entries(updates).filter(([field]) => field in row));
      return Object.keys(patch).length ? { ...row, ...patch } : row;
    }) || null;
    const thumbs = 'thumbnail' in updates
      ? { ...entry.thumbs, [key]: { src: updates.thumbnail || null, at: Date.now() } }
      : entry.thumbs;
    return { ...entry, sources, thumbs };
  });
}

export function noteSourceDeleted(userId, id) {
  libraryWrites += 1;
  // Its annotations, and the review cards on them, went with it (FK cascade).
  reviewWrites += 1;
  if (!peekHomeCache(userId)) return;
  const key = String(id);
  updateHomeCache(userId, entry => {
    const { [key]: _removed, ...thumbs } = entry.thumbs;
    return { ...entry, sources: entry.sources?.filter(row => String(row.id) !== key) || null, thumbs };
  });
}

// A graded due card (review.js): Home's count is already right when it paints next,
// and so is the gauges' count for `day` (the local date stats.js records it under).
export function noteReviewRecorded(userId, reviewedAt = new Date().toISOString(), day = null) {
  const cached = peekHomeCache(userId);
  const bumpDay = day && cached?.progress ? day : null;
  if (!cached?.review && !bumpDay) return;
  updateHomeCache(userId, entry => ({
    ...entry,
    review: entry.review
      ? { ...entry.review, due: Math.max(0, (entry.review.due || 0) - 1), lastReviewed: reviewedAt }
      : entry.review,
    progress: bumpDay
      ? { ...entry.progress, days: { ...entry.progress.days, [bumpDay]: (Number(entry.progress.days[bumpDay]) || 0) + 1 } }
      : entry.progress,
  }));
}

/**
 * Keep only the signed-in account's entry (none when signed out), in memory and
 * on disk. Without auto-login the own entry leaves the disk as well.
 */
export async function retainHomeCache(userId) {
  retainedUser = userId || null;
  generation += 1;
  loads.clear();
  let changed = false;
  for (const key of [...memory.keys()]) {
    if (isForeignUserCacheKey(key, retainedUser)) {
      memory.delete(key);
      changed = true;
    }
  }
  for (const [key, timer] of writeTimers) {
    if (isForeignUserCacheKey(key, retainedUser)) {
      clearTimeout(timer);
      writeTimers.delete(key);
    }
  }
  if (changed) notify();
  const keepOwnOnDisk = canPersist();
  // Start reading the account's copy now, so it is in memory before Home's code arrives.
  if (retainedUser && keepOwnOnDisk) loadHomeCache(retainedUser);
  const keys = await withStore('readonly', store => store.getAllKeys());
  const doomed = (keys || []).filter(key => isForeignUserCacheKey(key, retainedUser) || !keepOwnOnDisk);
  if (doomed.length) await withStore('readwrite', store => { doomed.forEach(key => store.delete(key)); });
}

// ---- pure helpers (tested in homeCache.test.mjs) ----

const YOUTUBE_ID = /^[\w-]{6,20}$/;

// 320×180, the smallest YouTube still that fills a 16:10 card at 2x.
export function youtubeThumbnailUrl(videoId) {
  return typeof videoId === 'string' && YOUTUBE_ID.test(videoId)
    ? `https://img.youtube.com/vi/${videoId}/mqdefault.jpg`
    : null;
}

/** A card's preview: a URL/data URL, null for "none", undefined while still unknown. */
export function previewOf(row, thumbs) {
  const video = youtubeThumbnailUrl(row.video_id);
  if (video) return video;
  const cached = thumbs?.[String(row.id)];
  return cached ? cached.src || null : undefined;
}

/** Rows whose preview has to be read: never seen, or a URL/none due for a re-check. */
export function thumbnailIdsToFetch(rows, thumbs, now = Date.now()) {
  return rows.filter(row => {
    if (youtubeThumbnailUrl(row.video_id)) return false;
    const cached = thumbs?.[String(row.id)];
    if (!cached) return true;
    return !/^data:/i.test(cached.src || '') && now - (cached.at || 0) > THUMB_RECHECK_MS;
  }).map(row => String(row.id));
}
