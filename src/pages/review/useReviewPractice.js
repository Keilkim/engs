import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { isVideoSource } from '../../lib/mediaUrl';
import { recordReviewStats } from '../../services/stats';
import { updateProfile } from '../../services/auth';
import { markIntroSeen } from '../../services/intro';
import { getReviewSummary, getTodayReviewItems, getReviewItemsByIds, getReviewChoicePool, getReviewScenes, updateReviewResult,
  setReviewStatus, defaultReviewOptions, practiceResumeIds, takeTodayReviewPrefetch, chooseReviewBatch, loadReviewInfer } from '../../services/review';
import { choiceOptions, createPractice, createPracticeStorage, currentPracticeId, gradePractice, missingBaseForm,
  practiceParts, practicePreferences, reconcilePractice, needsRetry, SAMPLE_CARDS } from '../../services/reviewPractice';
import { getUserSetting, setUserSetting, USER_SETTINGS_KEYS } from '../../services/settings';
import { syncReviewSurfaces } from '../../native/index.js';

// How long '되돌리기' stays offered after a card is set aside.
const UNDO_MS = 5000;

// `navigator.onLine === false` reliably means "no network" (true only means "maybe").
const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

// `checkIds`: review cards picked in 내 단어장 to practice on their own ('check'), in that order.
// The first load starts them instead of today's batch; every later load is the daily one.
export default function useReviewPractice({ checkIds = null } = {}) {
  const { user } = useAuth();
  const [items, setItems] = useState([]);
  const [dueItems, setDueItems] = useState([]);
  const [savedItems, setSavedItems] = useState([]);
  const [overview, setOverview] = useState({ due: 0, total: 0, lastReviewed: null });
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const chosenIds = useRef(checkIds?.length ? checkIds.map(String) : null);
  // Video timing by item id, fetched behind the first card (it only gates the scene button).
  const [scenes, setScenes] = useState({});
  const scenesAsked = useRef(new Set());
  // Base-form inference for cards saved before lemmas were stored; its NLP chunk loads only if needed.
  const [inferLemma, setInferLemma] = useState(null);
  // Once loaded, it also lets a later batch tell two forms of one legacy word apart ("went", "goes").
  const inferRef = useRef(null);
  useEffect(() => { inferRef.current = inferLemma; }, [inferLemma]);
  const poolFor = useRef(null);
  const [error, setError] = useState('');
  // A reload that failed while the batch on screen could carry on: said quietly, not full screen.
  const [notice, setNotice] = useState('');
  const [saveError, setSaveError] = useState('');
  const [busy, setBusy] = useState(false);
  const [storageWarning, setStorageWarning] = useState(false);
  // The card just set aside with '이 단어 잠시 빼기', kept briefly so the slip can be undone in place.
  const [lastSuspended, setLastSuspended] = useState(null);
  const [options, setOptions] = useState({ size: 5, newLimit: 5, sourceId: '' });
  // Review results whose save failed, by item id → the answer to save; kept across batches.
  const [unsaved, setUnsaved] = useState(0);
  const failed = useRef({});
  const inFlight = useRef(false);
  const alive = useRef(true);
  const loadVersion = useRef(0);
  const sessionRef = useRef(null);
  // The cards in memory: what a failed reload can keep showing (their text is never stored locally).
  const itemsRef = useRef(items);
  useEffect(() => { itemsRef.current = items; }, [items]);
  const saving = useRef(new Map());
  const graded = useRef(null);
  const userId = user?.id;
  const storage = useMemo(() => createPracticeStorage({
    getItem: key => (localStorage.getItem('autoLogin') === 'false' ? sessionStorage : localStorage).getItem(key),
    setItem: (key, value) => (localStorage.getItem('autoLogin') === 'false' ? sessionStorage : localStorage).setItem(key, value),
    removeItem: key => { localStorage.removeItem(key); sessionStorage.removeItem(key); },
  }, user?.id), [user?.id]);
  // How this account last chose to practice (mode, batch size, new cards), read fresh each time.
  const readPreferences = useCallback(() => practicePreferences(getUserSetting(userId, USER_SETTINGS_KEYS.REVIEW_PRACTICE)), [userId]);
  const preferredMode = useMemo(() => readPreferences().mode, [readPreferences]);
  const remember = useCallback(changes => {
    const { mode, size, newLimit } = { ...readPreferences(), ...changes };
    setUserSetting(userId, USER_SETTINGS_KEYS.REVIEW_PRACTICE, { mode, size, newLimit });
  }, [readPreferences, userId]);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const checkpoint = useCallback(next => {
    sessionRef.current = next;
    setSession(next);
    if (next && userId && !storage.write(next)) setStorageWarning(true);
  }, [storage, userId]);

  // Saving runs behind the practice: the next card never waits for it, and a lost or failed save
  // stays marked `pending` in the checkpoint so it is retried rather than silently dropped.
  const markFailed = useCallback((id, correct) => {
    const { [id]: _previous, ...rest } = failed.current;
    failed.current = correct === undefined ? rest : { ...rest, [id]: correct };
    if (alive.current) setUnsaved(Object.keys(failed.current).length);
  }, []);

  const persist = useCallback((id, correct) => {
    if (saving.current.has(id)) return saving.current.get(id);
    const startedAt = sessionRef.current?.startedAt;
    markFailed(id);
    const task = updateReviewResult(id, correct).then(saved => {
      if (!saved.alreadyRecorded) {
        // Aggregate counters must not block or fail practice.
        recordReviewStats(userId, correct).catch(() => {});
        if (alive.current) setOverview(previous => ({ ...previous, due: Math.max(0, previous.due - 1) }));
      }
      if (alive.current) setDueItems(previous => previous.filter(item => String(item.id) !== id));
      const live = sessionRef.current;
      const answer = live?.startedAt === startedAt && live.answers[id];
      if (!answer) return;
      const { pending: _pending, ...settled } = answer;
      const next = { ...live, answers: { ...live.answers, [id]: saved.alreadyRecorded
        ? { ...settled, correct: saved.item.repetitions > 0, type: 'recovered' } : settled } };
      if (alive.current) checkpoint(next);
      else { sessionRef.current = next; storage.write(next); }
    }, failure => {
      if (failure.name !== 'AbortError') markFailed(id, correct);
    }).finally(() => saving.current.delete(id));
    saving.current.set(id, task);
    return task;
  }, [checkpoint, markFailed, storage, userId]);

  const retrySaves = useCallback(() => {
    Object.entries(failed.current).forEach(([id, correct]) => persist(id, correct));
  }, [persist]);

  // Finish every outstanding save, e.g. before the server is asked which cards are still due.
  const flushSaves = useCallback(() => {
    retrySaves();
    const live = sessionRef.current;
    if (live?.kind === 'daily') {
      Object.entries(live.answers).forEach(([id, answer]) => { if (answer.pending) persist(id, answer.correct); });
    }
    return Promise.allSettled([...saving.current.values()]);
  }, [persist, retrySaves]);

  const load = useCallback(async (fresh = false, selectedOptions = null) => {
    const version = ++loadVersion.current;
    const stale = () => !alive.current || version !== loadVersion.current;
    setLoading(true);
    setError('');
    setNotice('');
    setLastSuspended(null);
    try {
      await flushSaves();
      if (stale()) return;
      // Cards picked in 내 단어장, with the schedule behind them (the finish screen offers the next
      // due batch). Only those still in review are practiced; if none is, today's batch loads instead.
      const chosen = chosenIds.current;
      if (chosen) {
        const [summary, due, picked] = await Promise.all([getReviewSummary(), getTodayReviewItems(), getReviewItemsByIds(chosen)]);
        if (stale()) return;
        chosenIds.current = null;
        setOverview({ ...summary, due: due.length });
        setDueItems(due);
        setOptions(defaultReviewOptions(summary.lastReviewed, readPreferences()));
        const order = new Map(chosen.map((id, index) => [id, index]));
        const active = picked.filter(item => item.status === 'active' && order.has(String(item.id)))
          .sort((a, b) => order.get(String(a.id)) - order.get(String(b.id)));
        if (active.length) {
          setItems(active);
          checkpoint(createPractice(active, 'check'));
          return;
        }
      }
      // A resumed batch's ids are known now, so its cards arrive with the due list instead of after it.
      const saved = !fresh && storage.read();
      const resuming = Boolean(saved && currentPracticeId(saved));
      // Home may have read this exact start already (after the saves above settled:
      // any review write drops it). A failed or mismatched prefetch just means reading now.
      const warm = !fresh && !selectedOptions
        ? await takeTodayReviewPrefetch(userId, { resumeIds: practiceResumeIds(saved) })?.catch(() => null)
        : null;
      if (stale()) return;
      const [summary, due, restored] = warm
        ? [warm.summary, warm.due, resuming ? (saved.kind === 'sample' ? SAMPLE_CARDS : warm.resumed) : null]
        : await Promise.all([getReviewSummary(), getTodayReviewItems(),
          resuming ? (saved.kind === 'sample' ? SAMPLE_CARDS : getReviewItemsByIds(saved.ids)) : null]);
      if (stale()) return;
      setOverview({ ...summary, due: due.length });
      setDueItems(due);
      const nextOptions = selectedOptions || defaultReviewOptions(summary.lastReviewed, readPreferences());
      setOptions(nextOptions);
      if (resuming) {
        const reconciled = reconcilePractice(saved, restored);
        if (reconciled.ids.length) {
          setItems(restored);
          checkpoint(reconciled);
          flushSaves(); // answers whose save was cut off when the page closed
          return;
        }
      }
      if (!fresh && summary.total === 0 && new URLSearchParams(window.location.search).get('sample') === '1') {
        setItems(SAMPLE_CARDS);
        checkpoint(createPractice(SAMPLE_CARDS, 'sample'));
        return;
      }
      // The due list only schedules; content is read for the chosen few, never the whole backlog.
      // Cards Home already read count as read; one word saved in several forms gets one card.
      const batch = await chooseReviewBatch(due, nextOptions, { known: warm?.cards || [], infer: inferRef.current || undefined });
      if (stale()) return;
      setItems(batch);
      checkpoint(batch.length ? createPractice(batch) : null);
      if (!batch.length) storage.clear();
    } catch (failure) {
      if (stale() || failure.name === 'AbortError') return;
      // Everything the batch on screen needs is already in memory: keep it and say so in one line.
      const live = sessionRef.current;
      const inMemory = new Set(itemsRef.current.map(item => String(item.id)));
      if (live?.ids.length && live.ids.every(id => inMemory.has(id))) {
        setNotice('연결이 불안정해 새로 불러오지 못했어요. 지금 화면은 그대로 이어가도 돼요.');
        return;
      }
      setError(offline()
        ? '오프라인 상태예요. 연결되면 자동으로 다시 불러올게요.'
        : '복습을 불러오지 못했어요. 연결을 확인하고 다시 시도해 주세요.');
    } finally { if (!stale()) setLoading(false); }
  }, [checkpoint, flushSaves, readPreferences, storage, userId]);

  useEffect(() => { load(); }, [load]);

  // In the iOS app the icon badge, the reminder and the widget follow today's due list as it
  // loads and as each answer is saved (no-op on the web). A failed load says nothing new.
  useEffect(() => {
    if (!loading && !error) syncReviewSurfaces(userId, { due: dueItems });
  }, [userId, dueItems, loading, error]);

  useEffect(() => {
    if (!lastSuspended) return undefined;
    const timer = setTimeout(() => setLastSuspended(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [lastSuspended]);

  // After a reload failed and left the batch on screen, the schedule behind it (the finish screen's
  // next due batch, the range picker's sources) is read again on its own.
  const scheduleVersion = useRef(0);
  const refreshSchedule = useCallback(async () => {
    const version = ++scheduleVersion.current;
    try {
      const [summary, due] = await Promise.all([getReviewSummary(), getTodayReviewItems()]);
      if (!alive.current || version !== scheduleVersion.current) return false;
      setOverview({ ...summary, due: due.length });
      setDueItems(due);
      return true;
    } catch { return false; /* only extras depend on it; the practice itself is already running */ }
  }, []);

  // A connection that comes back, or the screen shown again, sends what is still waiting
  // (failed or cut-off saves) and re-reads what failed to load, without a tap. The manual
  // '다시 저장' / '다시 불러오기' stay as the fallback.
  const reconnect = useEffectEvent(() => {
    if (!userId || offline()) return;
    flushSaves();
    if (loading) return;
    if (error) load();
    else if (notice) refreshSchedule().then(ok => { if (ok && alive.current) setNotice(''); });
  });
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') reconnect(); };
    window.addEventListener('online', reconnect);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', reconnect);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // Look-alike meanings are only needed at the first "기억나요", so they load once a card is up;
  // until then the batch is the pool (due rows carry schedule fields only, no meanings).
  const ready = !loading && Boolean(session);
  useEffect(() => {
    if (!userId || !ready || poolFor.current === userId) return;
    poolFor.current = userId;
    getReviewChoicePool().then(rows => { if (alive.current && poolFor.current === userId) setSavedItems(rows); })
      .catch(() => { if (poolFor.current === userId) poolFor.current = null; });
  }, [userId, ready]);

  useEffect(() => {
    if (loading) return;
    const ids = items.filter(item => isVideoSource(item.annotation?.source) && !scenesAsked.current.has(String(item.id)))
      .map(item => String(item.id));
    if (!ids.length) return;
    ids.forEach(id => scenesAsked.current.add(id));
    getReviewScenes(ids).then(found => { if (alive.current) setScenes(previous => ({ ...previous, ...found })); })
      .catch(() => ids.forEach(id => scenesAsked.current.delete(id)));
  }, [items, loading]);

  useEffect(() => {
    if (loading || inferLemma || !items.some(missingBaseForm)) return undefined;
    let live = true;
    loadReviewInfer().then(infer => { if (live) setInferLemma(() => infer); }).catch(() => {});
    return () => { live = false; };
  }, [items, loading, inferLemma]);

  const currentId = currentPracticeId(session);
  const current = items.find(item => String(item.id) === currentId);
  const revealed = Boolean(currentId && session?.revealedId === currentId);
  const parts = useMemo(() => practiceParts(current, inferLemma || undefined), [current, inferLemma]);
  const done = session?.parts?.[currentId] || [];
  const partIndex = Math.min(done.length, parts.length - 1);
  const result = revealed ? session.result || null : null;
  const pool = useMemo(() => {
    const unique = new Map([...savedItems, ...items].map(item => [String(item.id), item]));
    return [...unique.values()].flatMap(item => practiceParts(item).map(part => ({ ...part, itemId: String(item.id) })));
  }, [savedItems, items]);
  // Other expressions from the same sentence would leak answers still to come.
  const choices = () => choiceOptions(parts[partIndex], pool.filter(part => part.itemId !== currentId));
  const reveal = (outcome = null) => {
    if (inFlight.current || !session) return;
    // Answering the next card settles the earlier removal.
    if (outcome) setLastSuspended(null);
    checkpoint({ ...session, revealedId: currentId, result: outcome });
  };
  const hint = () => {
    if (session && !session.hintedIds.includes(currentId)) checkpoint({ ...session, hintedIds: [...session.hintedIds, currentId] });
  };

  // Records the result on screen and moves on. It reads the live session, not this render's copy:
  // a tap, the auto-advance timer and '되돌리기' can all land before the next render.
  function evaluate() {
    const live = sessionRef.current;
    const outcome = live?.result;
    // One answer per rendered card, and only while its feedback is still up (not taken back).
    if (inFlight.current || !current || !outcome || currentPracticeId(live) !== currentId || live.revealedId !== currentId
      || graded.current === live) return;
    graded.current = live;
    const results = [...(live.parts?.[currentId] || []), outcome.correct];
    // Earlier expressions only move within the sentence; the sentence is scheduled once, after the last.
    if (results.length < parts.length) {
      checkpoint({ ...live, parts: { ...live.parts, [currentId]: results }, revealedId: null, result: null });
      return;
    }
    const withParts = results.length > 1 ? { ...live, parts: { ...live.parts, [currentId]: results } } : live;
    const correct = results.every(Boolean);
    const next = gradePractice(withParts, currentId, correct, outcome.type);
    if (live.kind !== 'daily') {
      checkpoint(next);
      // Finishing the sample is the first visit's introduction; the guide has nothing left to offer.
      if (live.kind === 'sample' && !currentPracticeId(next)) markIntroSeen(user, updateProfile);
      return;
    }
    checkpoint({ ...next, answers: { ...next.answers, [currentId]: { ...next.answers[currentId], pending: true } } });
    persist(currentId, correct);
  }

  // Takes back a self-check while its feedback is still up, so a mis-tap can be answered again.
  // Nothing has been recorded yet (that happens in evaluate), so there is no save to cancel.
  function undoResult() {
    const live = sessionRef.current;
    if (inFlight.current || !live?.result || live.result.type !== 'self' || live.revealedId !== currentPracticeId(live)) return false;
    checkpoint({ ...live, result: null });
    return true;
  }

  // Starts a batch on chosen options and remembers them as this account's default.
  function startWith(selectedOptions) {
    remember({ size: selectedOptions.size, newLimit: selectedOptions.newLimit });
    return load(true, selectedOptions);
  }

  function practice(selectedItems, kind) {
    if (inFlight.current) return;
    flushSaves(); // the old batch's unsaved answers still reach the server
    setLastSuspended(null);
    setItems(selectedItems);
    checkpoint(createPractice(selectedItems, kind));
    setSaveError('');
    setNotice('');
  }

  async function suspend() {
    if (!current || inFlight.current || session.kind === 'sample') return;
    inFlight.current = true;
    setBusy(true);
    setSaveError('');
    setLastSuspended(null);
    // Where it sat, so an undo puts it back in the same turn of the batch.
    const index = session.ids.indexOf(currentId);
    const dueIndex = dueItems.findIndex(item => String(item.id) === currentId);
    const word = parts.length > 1 ? parts.map(part => part.word).join(' · ') : parts[0]?.word || '';
    try {
      await setReviewStatus(current.id, 'suspended');
      if (!alive.current) return;
      checkpoint({ ...session, ids: session.ids.filter(id => id !== currentId), revealedId: null, result: null });
      if (dueIndex >= 0) setOverview(previous => ({ ...previous, due: Math.max(0, previous.due - 1) }));
      setDueItems(previous => previous.filter(item => String(item.id) !== currentId));
      setLastSuspended({ id: currentId, rawId: current.id, index, dueItem: dueIndex >= 0 ? dueItems[dueIndex] : null, dueIndex,
        startedAt: session.startedAt, word });
    } catch (failure) {
      if (alive.current && failure.name !== 'AbortError') setSaveError('변경하지 못했어요. 다시 시도해 주세요.');
    } finally { inFlight.current = false; if (alive.current) setBusy(false); }
  }

  async function undoSuspend() {
    const removed = lastSuspended;
    if (!removed || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setSaveError('');
    try {
      await setReviewStatus(removed.rawId, 'active');
      if (!alive.current) return;
      const live = sessionRef.current;
      // Back into the batch it left (a different batch started since only gets the status back).
      if (live?.startedAt === removed.startedAt && !live.ids.includes(removed.id)) {
        const ids = [...live.ids];
        ids.splice(Math.min(Math.max(removed.index, 0), ids.length), 0, removed.id);
        checkpoint({ ...live, ids, revealedId: null, result: null });
      }
      if (removed.dueItem) {
        setOverview(previous => ({ ...previous, due: previous.due + 1 }));
        setDueItems(previous => {
          if (previous.some(item => String(item.id) === removed.id)) return previous;
          const next = [...previous];
          next.splice(Math.min(removed.dueIndex, next.length), 0, removed.dueItem);
          return next;
        });
      }
      setLastSuspended(null);
    } catch (failure) {
      if (alive.current && failure.name !== 'AbortError') setSaveError('되돌리지 못했어요. 다시 시도해 주세요.');
    } finally { inFlight.current = false; if (alive.current) setBusy(false); }
  }

  const retryItems = items.filter(item => needsRetry(session?.answers[String(item.id)]));
  return { loading, error, notice, saveError, busy, unsaved, retrySaves, storageWarning, overview, session, current, currentId, revealed,
    parts, partIndex, result, choices, scene: scenes[currentId] || null,
    options, setOptions, load, startWith, reveal, hint, evaluate, undoResult, suspend, undoSuspend, lastSuspended, dueItems, retryItems,
    preferredMode, rememberMode: mode => remember({ mode }),
    startRetry: () => practice(retryItems, 'retry'),
    startSample: () => practice(SAMPLE_CARDS, 'sample'),
  };
}
