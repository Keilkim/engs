// Searching the library by words and meaning (/api/search), indexing a source for
// it (/api/index-source), and the little the screens need from the search index
// itself: which sources are indexed, and which titles were set by the AI (so a
// card can offer "원래 제목으로"). Every call runs as the signed-in user (RLS).
import { supabase } from './supabase';
import { apiFetch } from './apiFetch';
import { captureSessionScope, assertSessionScope } from './sessionScope';
import { noteSourceChange, peekHomeCache } from './homeCache.js';
import { SEARCH_INDEX_VERSION, clampSearchQuery } from '../utils/searchIndex.js';

/** A search/index failure with a kind the screen words for itself. */
export class SearchError extends Error {
  constructor(kind, message, { status = 0, code = null, cause } = {}) {
    super(message, { cause });
    this.name = 'SearchError';
    this.kind = kind; // 'offline' | 'quota' | 'auth' | 'query' | 'error'
    this.status = status;
    this.code = code;
  }
}

const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

/** The kind of a failed response, from its status and the server's error code. */
export function searchErrorKind(status, body) {
  const code = String(body?.code || '').toLowerCase();
  // The query itself: asking again the same way cannot help.
  if (code === 'query_too_long' || code === 'empty_query') return 'query';
  if (status === 429 || code.includes('quota')) return 'quota';
  if (status === 401 || status === 403 || code.includes('auth')) return 'auth';
  return 'error';
}

async function postJson(path, payload, signal) {
  if (isOffline()) throw new SearchError('offline', '인터넷 연결이 끊겼어요.');
  let response;
  try {
    response = await apiFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError' || signal?.aborted) throw error;
    throw new SearchError('offline', '인터넷 연결을 확인해 주세요.', { cause: error });
  }
  const body = await response.json().catch(() => null);
  signal?.throwIfAborted();
  if (!response.ok) {
    throw new SearchError(searchErrorKind(response.status, body), body?.error || '검색하지 못했어요.', {
      status: response.status,
      code: body?.code || null,
    });
  }
  return body;
}

const text = value => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');

const strings = value => (Array.isArray(value) ? value.filter(term => typeof term === 'string') : []);

/**
 * A /api/search answer in the shape the screen reads, whatever extra it carries.
 * `terms` matched anywhere, `words` (base forms) only as whole words; `semantic`
 * and `queryVector` are handed back with the next page so it ranks the same way.
 */
export function normalizeSearchPage(body) {
  const rows = Array.isArray(body?.results) ? body.results : [];
  return {
    results: rows
      .filter(row => row && (typeof row.sourceId === 'number' || typeof row.sourceId === 'string') && String(row.sourceId))
      .map(row => ({
        sourceId: String(row.sourceId),
        exact: row.exact === true,
        score: Number.isFinite(row.score) ? row.score : null,
        snippet: text(row.snippet),
      })),
    hasMore: body?.hasMore === true,
    terms: strings(body?.terms),
    words: strings(body?.words),
    semantic: body?.semantic === true,
    queryVector: typeof body?.queryVector === 'string' && body.queryVector ? body.queryVector : null,
  };
}

/**
 * One page of ranked matches for `query` (see searchSession.js for paging). A
 * later page passes the first page's `semantic` and `queryVector`.
 */
export async function searchSources({ query, offset = 0, pinnedOnly = false, semantic, queryVector, signal } = {}) {
  const payload = { query: clampSearchQuery(query), offset, pinnedOnly: !!pinnedOnly };
  if (offset > 0 && typeof semantic === 'boolean') {
    payload.semantic = semantic;
    if (semantic && queryVector) payload.queryVector = queryVector;
  }
  const body = await postJson('/api/search', payload, signal);
  return normalizeSearchPage(body);
}

// ---- the index's own rows (source_search_meta) ----

const META_PAGE = 1000;
const META_COLUMNS = 'source_id, original_title, content_hash, summary, index_version';
// { userId, indexed: Set<id>, originals: Map<id, original title> } or null
// (not read yet, or the table is not there / could not be read: then nothing is offered).
// `indexed` holds only finished rows; Home's back-fill takes care of the rest.
let meta = null;
let metaLoad = null;
const metaListeners = new Set();

/**
 * Whether a source_search_meta row is a finished index. Not yet: a row that only
 * records the learner's own title (no hash), one whose description failed (no
 * summary: the next call asks for just that), or one from an older index version.
 */
export function isIndexComplete(row) {
  return Boolean(row)
    && typeof row.content_hash === 'string' && row.content_hash !== ''
    && row.summary != null
    && Number(row.index_version) >= SEARCH_INDEX_VERSION;
}

function notifyMeta() {
  metaListeners.forEach(listener => listener());
}

export function subscribeSearchMeta(listener) {
  metaListeners.add(listener);
  return () => metaListeners.delete(listener);
}

/** The loaded index state for `userId`, or null. A stable snapshot until it changes. */
export function peekSearchMeta(userId) {
  return meta && meta.userId === userId ? meta : null;
}

/**
 * Which of the user's sources are fully indexed, and their AI-replaced original
 * titles. Resolves null when the table cannot be read (e.g. not created yet):
 * callers then do nothing. One read is shared by everyone asking at the same time.
 */
export async function loadSearchMeta() {
  const scope = await captureSessionScope();
  assertSessionScope(scope);
  if (metaLoad?.userId === scope.userId) return metaLoad.promise;
  const promise = (async () => {
    const indexed = new Set();
    const originals = new Map();
    for (let from = 0; ; from += META_PAGE) {
      const { data, error } = await supabase
        .from('source_search_meta')
        .select(META_COLUMNS)
        .eq('user_id', scope.userId)
        .order('source_id', { ascending: true })
        .range(from, from + META_PAGE - 1)
        .abortSignal(scope.signal);
      assertSessionScope(scope);
      if (error) return null;
      for (const row of data || []) {
        const id = String(row.source_id);
        if (isIndexComplete(row)) indexed.add(id);
        if (text(row.original_title)) originals.set(id, row.original_title);
      }
      if (!data || data.length < META_PAGE) break;
    }
    meta = { userId: scope.userId, indexed, originals };
    notifyMeta();
    return meta;
  })().catch(error => {
    if (error?.name === 'AbortError') throw error;
    return null;
  });
  const entry = { userId: scope.userId, promise };
  metaLoad = entry;
  promise.finally(() => { if (metaLoad === entry) metaLoad = null; }).catch(() => {});
  return promise;
}

function patchMeta(userId, id, row) {
  if (!meta || meta.userId !== userId) return;
  const indexed = new Set(meta.indexed);
  if (isIndexComplete(row)) indexed.add(id);
  else indexed.delete(id);
  const originals = new Map(meta.originals);
  if (text(row?.original_title)) originals.set(id, row.original_title);
  meta = { ...meta, indexed, originals };
  notifyMeta();
}

// After an index run the server may have renamed the row (an AI title): read the
// row's title and its meta back, and patch Home's cached list and the meta state.
async function syncIndexed(scope, id) {
  const [sourceRow, metaRow] = await Promise.all([
    supabase.from('sources').select('title').eq('id', id).eq('user_id', scope.userId)
      .abortSignal(scope.signal).maybeSingle(),
    supabase.from('source_search_meta').select(META_COLUMNS).eq('source_id', id)
      .abortSignal(scope.signal).maybeSingle(),
  ]);
  assertSessionScope(scope);
  const title = sourceRow.data?.title;
  const cached = peekHomeCache(scope.userId)?.sources?.find(row => String(row.id) === id);
  if (typeof title === 'string' && title && cached && cached.title !== title) {
    noteSourceChange(scope.userId, id, { title });
  }
  if (!metaRow.error) patchMeta(scope.userId, id, metaRow.data);
  return {
    title: title ?? null,
    originalTitle: metaRow.data?.original_title ?? null,
    complete: !metaRow.error && isIndexComplete(metaRow.data),
  };
}

// One index run per source at a time (the add flow, a text change and the
// back-fill can meet). key -> { run, autoTitle, refresh, started }
const indexing = new Map();

/**
 * Build or refresh a source's search index. `autoTitle`, right after an import:
 * true when the learner did not name it (the server may give it a clearer title and
 * keeps the original to revert), false when they did. Left out for a back-fill of
 * an existing source, which the server decides itself (never a video's title).
 * Resolves { title, originalTitle, complete } once Home's cache reflects the result.
 *
 * A call joins the run already going for the source, unless it carries a title
 * choice that run does not, or `refresh` (the text changed since that run read
 * it): then it runs again right after.
 */
export async function indexSource(sourceId, { autoTitle, signal, refresh = false } = {}) {
  const scope = await captureSessionScope();
  assertSessionScope(scope);
  const id = String(sourceId);
  const key = `${scope.userId}|${id}`;
  const current = indexing.get(key);
  const choice = typeof autoTitle === 'boolean' ? autoTitle : undefined;
  if (current) {
    const sameChoice = choice === undefined || current.autoTitle === choice;
    // A queued run that has not started yet reads the text when it does.
    if (sameChoice && (!refresh || !current.started)) return current.run;
  }
  const entry = { run: null, autoTitle: choice, refresh, started: false };
  const previous = current ? current.run.catch(() => {}) : Promise.resolve();
  entry.run = previous.then(async () => {
    entry.started = true;
    const requestSignal = signal ? AbortSignal.any([signal, scope.signal]) : scope.signal;
    const payload = choice === undefined ? { sourceId: Number(id) } : { sourceId: Number(id), autoTitle: choice };
    await postJson('/api/index-source', payload, requestSignal);
    assertSessionScope(scope);
    return syncIndexed(scope, id);
  });
  indexing.set(key, entry);
  entry.run.finally(() => { if (indexing.get(key) === entry) indexing.delete(key); }).catch(() => {});
  return entry.run;
}

/**
 * A source's text changed (source.ts updateSource): index it again in the
 * background. Unchanged text is free on the server; any failure is left to
 * Home's back-fill.
 */
export function refreshSourceIndex(sourceId) {
  indexSource(sourceId, { refresh: true }).catch(error => {
    if (error?.name !== 'AbortError') console.warn('[search index] not refreshed yet', error);
  });
}
