import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { getSources, getSourceThumbnails, updateSource } from '../../services/source';
import { getReviewOverview } from '../../services/review';
import { getPracticeDays } from '../../services/stats';
import { mergeProgressDays, progressRange } from '../../utils/practiceProgress';
import {
  holdSourcePatch, homeLibraryWriteMark, loadHomeCache, peekHomeCache, previewOf, reconcileHomeSources, subscribeHomeCache,
  thumbnailIdsToFetch, updateHomeCache, withHeldPatches,
} from '../../services/homeCache';

// A list read that overlapped a local write is read again, a bounded number of times.
const LIST_READS = 3;

// Previews are read in list order, a screenful at a time, so the top cards fill first.
const PREVIEW_BATCH = 24;

// Once no inline previews are left (the backfill says so), the thumbnail column holds
// short file URLs only, so the list can carry it: a preview replaced on another
// device then shows on the next visit instead of at its weekly re-check. Rows that
// came back without the column (an older shared request) take the per-id path.
function takeListedPreviews(userId, rows) {
  const listed = rows.filter(row => typeof row.thumbnail === 'string' && row.thumbnail);
  if (listed.length) {
    const at = Date.now();
    updateHomeCache(userId, entry => ({
      ...entry,
      thumbs: { ...entry.thumbs, ...Object.fromEntries(listed.map(row => [String(row.id), { src: row.thumbnail, at }])) },
    }));
  }
  const taken = new Set(listed.map(row => String(row.id)));
  return {
    rows: rows.map(row => {
      const { thumbnail: _listedThumbnail, ...rest } = row;
      return rest;
    }),
    pending: rows.filter(row => !taken.has(String(row.id))),
  };
}

async function loadPreviews(userId, rows, live) {
  const ids = thumbnailIdsToFetch(rows, peekHomeCache(userId)?.thumbs);
  for (let i = 0; i < ids.length && live(); i += PREVIEW_BATCH) {
    const batch = ids.slice(i, i + PREVIEW_BATCH);
    const found = await getSourceThumbnails(batch).catch(() => null);
    if (!live()) return;
    const at = Date.now();
    if (!found) {
      // Show the neutral placeholder for now; `at: 0` makes the next visit ask again.
      const rest = ids.slice(i);
      updateHomeCache(userId, entry => ({
        ...entry, thumbs: { ...Object.fromEntries(rest.map(id => [id, { src: null, at: 0 }])), ...entry.thumbs },
      }));
      return;
    }
    updateHomeCache(userId, entry => ({
      ...entry,
      thumbs: { ...entry.thumbs, ...Object.fromEntries(batch.filter(id => id in found).map(id => [id, { src: found[id], at }])) },
    }));
  }
}

/**
 * Home's library and review counts, stale-while-revalidate: paints from the
 * per-account cache (memory, else IndexedDB), then revalidates quietly and
 * reconciles added, changed and deleted rows. The list query carries text only;
 * previews are read just for rows the cache does not know yet.
 */
export default function useHomeLibrary(userId) {
  const getSnapshot = useCallback(() => peekHomeCache(userId), [userId]);
  const entry = useSyncExternalStore(subscribeHomeCache, getSnapshot, getSnapshot);
  const [listFailed, setListFailed] = useState(false);
  const [reviewFailed, setReviewFailed] = useState(false);
  const [progressFailed, setProgressFailed] = useState(false);
  const [listSettled, setListSettled] = useState(false);
  const listVersion = useRef(0);
  const reviewVersion = useRef(0);
  const progressVersion = useRef(0);

  // Each resolves to 'ok' | 'failed' | 'stale' (a newer run or unmount took over);
  // callers apply the outcome, so no state is set inside these runs.
  const revalidateList = useCallback(async () => {
    const run = ++listVersion.current;
    const live = () => run === listVersion.current;
    const cacheLoad = loadHomeCache(userId);
    try {
      for (let read = 1; ; read += 1) {
        // A pin, rename, add or delete made while this read is in flight is newer
        // than its rows: read again rather than undo it on screen. source.ts drops
        // its shared request on every write, so the next read is a new one.
        const mark = homeLibraryWriteMark();
        const listing = getSources({ withThumbnails: !!peekHomeCache(userId)?.backfill?.doneAt });
        listing.catch(() => {});
        await cacheLoad;
        const listed = await listing;
        if (!live()) return 'stale';
        if (mark !== homeLibraryWriteMark()) {
          if (read < LIST_READS) continue;
          // Writes keep landing; each already patched the cache, so keep it as is.
          return 'ok';
        }
        const { rows, pending } = takeListedPreviews(userId, listed);
        const fresh = withHeldPatches(userId, rows);
        updateHomeCache(userId, current => reconcileHomeSources(current, fresh));
        loadPreviews(userId, pending, live);
        return 'ok';
      }
    } catch {
      return live() ? 'failed' : 'stale';
    }
  }, [userId]);

  const revalidateReview = useCallback(async () => {
    const run = ++reviewVersion.current;
    try {
      const overview = await getReviewOverview();
      if (run !== reviewVersion.current) return 'stale';
      updateHomeCache(userId, current => ({ ...current, review: overview }));
      return 'ok';
    } catch {
      return run === reviewVersion.current ? 'failed' : 'stale';
    }
  }, [userId]);

  // The gauges' days (this month, and this week's days before it). Merged by the
  // larger count, so a card graded a moment ago is not taken back by this read.
  const revalidateProgress = useCallback(async () => {
    const run = ++progressVersion.current;
    const range = progressRange();
    try {
      const fresh = await getPracticeDays(userId, range.from, range.to);
      await loadHomeCache(userId);
      if (run !== progressVersion.current) return 'stale';
      updateHomeCache(userId, current => ({
        ...current, progress: { from: range.from, days: mergeProgressDays(current.progress?.days, fresh, range.from) },
      }));
      return 'ok';
    } catch {
      return run === progressVersion.current ? 'failed' : 'stale';
    }
  }, [userId]);

  // With a cached copy on screen, a failed refresh stays quiet (it is retried next visit).
  const refreshList = useCallback(() => revalidateList().then(result => {
    if (result === 'stale') return;
    setListFailed(result === 'failed');
    setListSettled(true);
  }), [revalidateList]);

  const refreshReview = useCallback(() => revalidateReview().then(result => {
    if (result !== 'stale') setReviewFailed(result === 'failed');
  }), [revalidateReview]);

  const refreshProgress = useCallback(() => revalidateProgress().then(result => {
    if (result !== 'stale') setProgressFailed(result === 'failed');
  }), [revalidateProgress]);

  useEffect(() => {
    refreshList();
    refreshReview();
    refreshProgress();
    return () => {
      listVersion.current += 1;
      reviewVersion.current += 1;
      progressVersion.current += 1;
    };
  }, [refreshList, refreshReview, refreshProgress]);

  const retryList = useCallback(() => {
    setListFailed(false);
    refreshList();
  }, [refreshList]);

  const retryReview = useCallback(() => {
    setReviewFailed(false);
    refreshReview();
  }, [refreshReview]);

  // Optimistic write (pin, rename): the cache changes at once and is restored
  // from its snapshot if the server refuses. A success is patched again by
  // source.ts with the same values (which also moves the write mark).
  // Resolves true when saved, false when rolled back, so the caller can say so.
  const patchSource = useCallback(async (sourceId, updates) => {
    const key = String(sourceId);
    const snapshot = peekHomeCache(userId)?.sources?.find(row => String(row.id) === key) || null;
    const apply = row => updateHomeCache(userId, current => ({
      ...current,
      sources: current.sources?.map(item => (String(item.id) === key ? row(item) : item)) || null,
    }));
    // Held until the server answers, so a list read that lands first keeps the edit.
    const release = holdSourcePatch(userId, key, updates);
    apply(item => ({ ...item, ...updates }));
    try {
      await updateSource(key, updates);
      release();
      return true;
    } catch {
      release();
      if (snapshot) apply(item => ({ ...item, ...Object.fromEntries(Object.keys(updates).map(field => [field, snapshot[field]])) }));
      return false;
    }
  }, [userId]);

  const revalidate = useCallback(() => Promise.all([refreshList(), refreshReview()]), [refreshList, refreshReview]);

  const sources = useMemo(
    () => entry?.sources?.map(row => ({ ...row, preview: previewOf(row, entry.thumbs) })) ?? null,
    [entry],
  );

  return {
    sources: sources || [],
    // Skeletons only while nothing (not even a cached copy) can be shown.
    loading: !sources && !listFailed,
    loadError: listFailed && !sources,
    listSettled,
    review: entry?.review || null,
    reviewLoading: !entry?.review && !reviewFailed,
    reviewError: reviewFailed && !entry?.review,
    // Reviewed cards per local date; null when unknown. A failed read with nothing
    // cached hides the gauges instead of drawing zeros.
    progress: entry?.progress?.days || null,
    progressLoading: !entry?.progress && !progressFailed,
    retryList,
    retryReview,
    revalidate,
    patchSource,
  };
}
