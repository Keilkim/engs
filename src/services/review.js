import { supabase } from './supabase';
import { localDateString } from '../utils/dateUtils';
import { captureSessionScope, assertSessionScope } from './sessionScope.js';
import { chooseBatch, currentPracticeId, isReturning, missingBaseForm, nextReviewState, reviewAlreadyRecorded } from './reviewPractice.js';
import { noteReviewItemsChanged, noteReviewRecorded, reviewItemsWriteMark } from './homeCache.js';

// What a card shows. selection_rect stays out: on PDF/image saves it holds every word's OCR box,
// and only the YouTube scene button reads it (getReviewScenes, after the card is up).
const CARD_SELECT = `*, annotation:annotations(id, source_id, selected_text, ai_analysis_json, memo_content,
  source:sources(id, title, type, file_path, video_id:youtube_data->>video_id))`;
// Enough to pick a batch (chooseBatch) and list its sources, for the whole due backlog.
const SCHEDULE_SELECT = `id, status, next_review_date, last_reviewed, repetitions,
  annotation:annotations(id, source_id, selected_text, source:sources(id, title, type))`;
// What 내 단어장 shows beside each saved item: whose card it is, and where it stands.
const STATUS_SELECT = 'id, annotation_id, status, next_review_date';
// Look-alike meanings for "which one?" need only the text.
const POOL_SELECT = 'id, status, annotation:annotations(selected_text, ai_analysis_json, memo_content)';
const PAGE = 500;
const POOL_SIZE = 500;

async function scopedResult(query, scope) {
  assertSessionScope(scope);
  const result = await query.abortSignal(scope.signal);
  assertSessionScope(scope);
  if (result.error) throw result.error;
  return result;
}

async function readCards({ due = false, active = false, ids, select = CARD_SELECT, limit = Infinity, newest = false } = {}) {
  const scope = await captureSessionScope();
  const items = [];
  // Paginate so a large backlog does not silently turn into "all finished".
  for (let offset = 0; offset < limit; offset += PAGE) {
    const size = Math.min(PAGE, limit - offset);
    let query = supabase.from('review_items').select(select).eq('user_id', scope.userId).order('id', { ascending: !newest });
    if (active || due) query = query.eq('status', 'active');
    if (due) query = query.lte('next_review_date', localDateString());
    if (ids) query = query.in('id', ids);
    const { data } = await scopedResult(query.range(offset, offset + size - 1), scope);
    items.push(...(data || []));
    if (!data || data.length < size) return items;
  }
  return items;
}

// Due rows carry scheduling fields only; fetch the chosen cards' content with getReviewItemsByIds.
export const getTodayReviewItems = () => readCards({ due: true, select: SCHEDULE_SELECT });
// Every card's state (no content): 내 단어장 joins it to the saved items it lists.
export const getReviewStatuses = () => readCards({ select: STATUS_SELECT });
export const getReviewItemsByIds = ids => ids.length ? readCards({ ids }) : Promise.resolve([]);
// The newest saved cards, as distractor meanings; a sample is enough for a two-option choice.
export const getReviewChoicePool = () => readCards({ select: POOL_SELECT, limit: POOL_SIZE, newest: true });
// Active prompts the widget can keep practicing offline, including days with nothing due.
export const getActivePracticeItems = () => readCards({ active: true,
  select: 'id, annotation_id, status, next_review_date, last_reviewed, repetitions, annotation:annotations(selected_text, ai_analysis_json, memo_content)' });

// Scene timing for YouTube cards, by review item id → parsed selection_rect.
export async function getReviewScenes(ids) {
  if (!ids.length) return {};
  const rows = await readCards({ ids, select: 'id, annotation:annotations(selection_rect)' });
  return Object.fromEntries(rows.map(row => [String(row.id), row.annotation?.selection_rect || null]));
}

async function countReviews(due) {
  const scope = await captureSessionScope();
  let query = supabase.from('review_items').select('id', { count: 'exact', head: true }).eq('user_id', scope.userId);
  if (due) query = query.eq('status', 'active').lte('next_review_date', localDateString());
  const { count } = await scopedResult(query, scope);
  return count || 0;
}

export const getTodayReviewCount = () => countReviews(true);
export const getTotalReviewCount = () => countReviews(false);

// Total and last review time; the review screen counts due cards from its own due list.
export async function getReviewSummary() {
  const scope = await captureSessionScope();
  const [total, latest] = await Promise.all([
    getTotalReviewCount(),
    scopedResult(supabase.from('review_items').select('last_reviewed').eq('user_id', scope.userId)
      .not('last_reviewed', 'is', null).order('last_reviewed', { ascending: false }).limit(1), scope),
  ]);
  assertSessionScope(scope);
  return { total, lastReviewed: latest.data?.[0]?.last_reviewed || null };
}

export async function getReviewOverview() {
  const [due, summary] = await Promise.all([getTodayReviewCount(), getReviewSummary()]);
  return { due, ...summary };
}

// The batch a daily practice starts with when nothing else was chosen: the learner's remembered
// size and new-card allowance (practicePreferences), still starting small after a long break.
export function defaultReviewOptions(lastReviewed, { size = null, newLimit = null } = {}) {
  const chosen = size ?? 5;
  return { size: isReturning(lastReviewed) ? Math.min(3, chosen) : chosen, newLimit: newLimit ?? 5, sourceId: '' };
}

// Base-form inference (lemma.js, with its NLP chunk) for cards saved before base forms were
// stored. Loaded once, only when such a card is read; batch picking and the card display share it.
let inferLoader = null;
export function loadReviewInfer() {
  inferLoader ??= import('../utils/lemma.js').then(module => module.inferLemma)
    .catch(err => { inferLoader = null; throw err; });
  return inferLoader;
}

/**
 * Picks a batch from the due list and reads its cards. Due rows carry no saved analysis, so two
 * cards of one word saved in different forms ("went", "goes", both stored as "go") look different
 * until their content arrives: the choice is made again with what was read, and only cards it
 * newly picks are read. Usually one read; a few at most. `known` holds cards already read.
 * Rows saved before base forms were stored ("went" with no lemma) get one inferred, so they
 * also share a card with "go" — from the first batch, not only after the screen loads.
 */
export async function chooseReviewBatch(due, options, { known = [], read = getReviewItemsByIds, infer, loadInfer = loadReviewInfer } = {}) {
  const rows = new Map(known.map(row => [String(row.id), row]));
  const gone = new Set();
  let wantInfer = !infer && loadInfer;
  for (let round = 0; ; round += 1) {
    if (wantInfer && [...rows.values()].some(missingBaseForm)) {
      wantInfer = null;
      // Without inference the batch still works; it may just hold two forms of one old word.
      infer = await loadInfer().catch(() => undefined);
    }
    const candidates = due.filter(item => !gone.has(String(item.id))).map(item => rows.get(String(item.id)) || item);
    const chosen = chooseBatch(candidates, { ...options, infer }).map(item => String(item.id));
    const missing = chosen.filter(id => !rows.has(id));
    if (!missing.length || round === 3) return chosen.map(id => rows.get(id)).filter(Boolean);
    const found = await read(missing);
    found.forEach(row => rows.set(String(row.id), row));
    // A card deleted since the due list was read is passed over rather than asked for again.
    missing.forEach(id => { if (!rows.has(id)) gone.add(id); });
  }
}

// Ids a saved checkpoint resumes with (a sample batch needs no server read).
export function practiceResumeIds(saved) {
  return saved && currentPracticeId(saved) && saved.kind !== 'sample' ? saved.ids : null;
}

// Home reads today's practice ahead of the tap, so the review screen can show its
// first card without another round of requests. Short-lived, used once, for one
// account, day and resume batch; any review write drops it. The key carries the
// review-items write mark, so adding, editing or deleting a saved word, grammar card
// or source (anywhere in the app) also retires a start read before it.
const PREFETCH_FRESH_MS = 60_000;
let warm = null;

const prefetchKey = (userId, resumeIds) =>
  `${userId}|${localDateString()}|${reviewItemsWriteMark()}|${(resumeIds || []).join(',')}`;

// `preferences`: the account's remembered batch choices, so the read matches the batch the screen picks.
export function prefetchTodayReview(userId, { resumeIds = null, preferences } = {}) {
  if (!userId) return null;
  const key = prefetchKey(userId, resumeIds);
  if (warm?.key === key && Date.now() - warm.at < PREFETCH_FRESH_MS) return warm.promise;
  const entry = { key, at: Date.now(), promise: null };
  entry.promise = (async () => {
    const scope = await captureSessionScope();
    if (scope.userId !== userId) throw new DOMException('Account changed', 'AbortError');
    const [summary, due, resumed] = await Promise.all([getReviewSummary(), getTodayReviewItems(),
      resumeIds?.length ? getReviewItemsByIds(resumeIds) : null]);
    const options = defaultReviewOptions(summary.lastReviewed, preferences);
    const cards = await chooseReviewBatch(due, options);
    assertSessionScope(scope);
    return { summary, due, resumed, options, chosen: cards.map(item => String(item.id)), cards };
  })();
  entry.promise.catch(() => { if (warm === entry) warm = null; });
  warm = entry;
  return entry.promise;
}

/** The prefetched practice for exactly this account/day/resume batch, if fresh; consumed. */
export function takeTodayReviewPrefetch(userId, { resumeIds = null } = {}) {
  const entry = warm;
  warm = null;
  if (!entry || !userId || entry.key !== prefetchKey(userId, resumeIds) || Date.now() - entry.at >= PREFETCH_FRESH_MS) return null;
  return entry.promise;
}

function dropReviewPrefetch() {
  warm = null;
}

export async function setReviewStatus(id, status) {
  if (!['active', 'suspended'].includes(status)) throw new Error('잘못된 복습 상태입니다.');
  const scope = await captureSessionScope();
  dropReviewPrefetch();
  const { data } = await scopedResult(supabase.from('review_items').update({ status })
    .eq('id', id).eq('user_id', scope.userId).select('id, status').single(), scope);
  dropReviewPrefetch();
  // Home's due count no longer holds: it reads again next time instead of painting it.
  noteReviewItemsChanged(scope.userId);
  return data;
}

/**
 * Grades a card once. `answeredAt` (ISO time) is for an answer given earlier than now,
 * as on the iOS widget: it is not recorded when the card was reviewed since.
 */
export async function updateReviewResult(id, isCorrect, { answeredAt = null } = {}) {
  dropReviewPrefetch();
  const scope = await captureSessionScope();
  const read = () => scopedResult(supabase.from('review_items').select('*')
    .eq('id', id).eq('user_id', scope.userId).single(), scope);
  const { data: item } = await read();
  if (item.status !== 'active') throw new Error('이 항목은 복습에서 빠졌어요. 목록을 새로 불러와 주세요.');
  const today = localDateString();
  // Network retries / another tab / same-session practice must not advance SM-2 twice.
  if (reviewAlreadyRecorded(item, today, answeredAt)) return { item, alreadyRecorded: true };
  const updates = nextReviewState(item, isCorrect);
  let query = supabase.from('review_items').update(updates).eq('id', id)
    .eq('user_id', scope.userId).eq('status', 'active').eq('next_review_date', item.next_review_date);
  query = item.last_reviewed ? query.eq('last_reviewed', item.last_reviewed) : query.is('last_reviewed', null);
  const { data } = await scopedResult(query.select().maybeSingle(), scope);
  dropReviewPrefetch();
  if (data) {
    noteReviewRecorded(scope.userId, data.last_reviewed || undefined, today);
    return { item: data, alreadyRecorded: false };
  }
  const { data: current } = await read();
  if (current.status === 'active' && reviewAlreadyRecorded(current, today, answeredAt)) return { item: current, alreadyRecorded: true };
  throw new Error('다른 화면에서 항목이 바뀌었어요. 다시 불러와 주세요.');
}
