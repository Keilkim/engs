// Home's content search as plain state, without React or the network: what was
// asked, what came back, and what to show while the answer is on its way. Typing
// waits a moment (debounce) before asking, a newer query aborts the older request,
// and "더 찾기" appends the next page. The caller injects fetchPage, so the rules
// here are tested on their own (searchSession.test.mjs).
import { clampSearchQuery } from '../../utils/searchIndex.js';

export const SEARCH_DEBOUNCE_MS = 300;
export const SEARCH_PAGE_SIZE = 4;

/**
 * status: 'idle' (no query) | 'pending' (waiting or loading the first page) |
 * 'ready' | 'error' (first page failed; `error` is the kind). A failed "더 찾기"
 * keeps the results and sets `moreError` instead.
 * terms: highlighted anywhere; words: base forms, highlighted as whole words.
 * semantic / queryVector: how the first page was ranked, sent with every later
 * page so "더 찾기" continues the same list.
 */
export const IDLE_SEARCH = Object.freeze({
  query: '',
  pinnedOnly: false,
  status: 'idle',
  results: [],
  terms: [],
  words: [],
  semantic: null,
  queryVector: null,
  offset: 0,
  hasMore: false,
  loadingMore: false,
  error: null,
  moreError: null,
});

const ERROR_KINDS = new Set(['offline', 'quota', 'auth', 'query', 'error']);

export function errorKindOf(error) {
  return ERROR_KINDS.has(error?.kind) ? error.kind : 'error';
}

const isAbort = error => error?.name === 'AbortError';

// The words to highlight: what was typed, plus whatever forms the server matched on.
export function termsOf(query, serverTerms = []) {
  const seen = new Set();
  const terms = [];
  for (const term of [query, ...serverTerms]) {
    const clean = typeof term === 'string' ? term.trim() : '';
    const key = clean.toLowerCase();
    if (clean && !seen.has(key)) {
      seen.add(key);
      terms.push(clean);
    }
  }
  return terms;
}

// Base forms to highlight as whole words, minus any already highlighted as typed.
export function wordsOf(terms, serverWords = []) {
  const seen = new Set((terms || []).map(term => String(term).toLowerCase()));
  const words = [];
  for (const word of serverWords) {
    const clean = typeof word === 'string' ? word.trim() : '';
    const key = clean.toLowerCase();
    if (clean && !seen.has(key)) {
      seen.add(key);
      words.push(clean);
    }
  }
  return words;
}

/** A page appended to the state it was asked from; rows already shown are not repeated. */
export function mergeSearchPage(state, page, offset) {
  const base = offset > 0 ? state.results : [];
  const seen = new Set(base.map(row => String(row.sourceId)));
  const added = page.results.filter(row => {
    const key = String(row.sourceId);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const terms = termsOf(state.query, [...(offset > 0 ? state.terms : []), ...(page.terms || [])]);
  return {
    ...state,
    status: 'ready',
    results: [...base, ...added],
    terms,
    words: wordsOf(terms, [...(offset > 0 ? state.words : []), ...(page.words || [])]),
    // How page 1 was ranked holds for the whole list.
    semantic: offset > 0 ? state.semantic : page.semantic === true,
    queryVector: offset > 0 ? state.queryVector : page.queryVector || null,
    // The server pages over its own ranking, so the next offset counts its rows.
    offset: offset + page.results.length,
    // A page that adds nothing new ends the list, so "더 찾기" never spins in place.
    hasMore: !!page.hasMore && added.length > 0,
    loadingMore: false,
    error: null,
    moreError: null,
  };
}

export function createSearchSession({
  fetchPage,
  delay = SEARCH_DEBOUNCE_MS,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = handle => clearTimeout(handle),
} = {}) {
  let state = IDLE_SEARCH;
  let timer = null;
  let controller = null;
  let run = 0;
  const listeners = new Set();

  function set(next) {
    state = next;
    listeners.forEach(listener => listener());
  }

  function stop() {
    if (timer !== null) clearTimer(timer);
    timer = null;
    controller?.abort();
    controller = null;
    run += 1;
  }

  async function load(offset) {
    const mine = ++run;
    const request = new AbortController();
    controller = request;
    const { query, pinnedOnly } = state;
    const ranking = offset > 0 ? { semantic: state.semantic === true, queryVector: state.queryVector } : {};
    try {
      const page = await fetchPage({ query, offset, pinnedOnly, limit: SEARCH_PAGE_SIZE, signal: request.signal, ...ranking });
      if (mine !== run) return;
      controller = null;
      set(mergeSearchPage(state, page, offset));
    } catch (error) {
      if (mine !== run || request.signal.aborted || isAbort(error)) return;
      controller = null;
      const kind = errorKindOf(error);
      set(offset > 0
        ? { ...state, loadingMore: false, moreError: kind }
        : { ...state, status: 'error', error: kind, results: [], hasMore: false });
    }
  }

  function startFirstPage(immediately) {
    stop();
    set({ ...IDLE_SEARCH, query: state.query, pinnedOnly: state.pinnedOnly, status: 'pending' });
    if (immediately) {
      load(0);
      return;
    }
    timer = setTimer(() => {
      timer = null;
      load(0);
    }, delay);
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** A new query or favorites filter; the same one again changes nothing. */
    setQuery(query, { pinnedOnly = false } = {}) {
      // A pasted paragraph is searched by its start, never refused for its length.
      const trimmed = clampSearchQuery(query);
      if (trimmed === state.query && !!pinnedOnly === state.pinnedOnly && state.status !== 'idle') return;
      if (!trimmed) {
        stop();
        if (state !== IDLE_SEARCH) set(IDLE_SEARCH);
        return;
      }
      state = { ...state, query: trimmed, pinnedOnly: !!pinnedOnly };
      startFirstPage(false);
    },
    /** Enter in the field: ask now instead of waiting out the debounce. */
    flush() {
      if (timer === null) return;
      clearTimer(timer);
      timer = null;
      load(0);
    },
    loadMore() {
      if (state.status !== 'ready' || !state.hasMore || state.loadingMore) return;
      set({ ...state, loadingMore: true, moreError: null });
      load(state.offset);
    },
    retry() {
      if (!state.query) return;
      if (state.status === 'error') startFirstPage(true);
      else if (state.moreError) {
        set({ ...state, loadingMore: true, moreError: null });
        load(state.offset);
      }
    },
    /** Back online: a search that failed only for the connection asks again. */
    reconnect() {
      if (state.status === 'error' && state.error === 'offline') startFirstPage(true);
      else if (state.status === 'ready' && state.moreError === 'offline') {
        set({ ...state, loadingMore: true, moreError: null });
        load(state.offset);
      }
    },
    /** Unmount: nothing in flight survives, and a later setQuery starts afresh. */
    dispose() {
      stop();
      state = IDLE_SEARCH;
    },
  };
}

// ---- display helpers ----

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Letters, digits and marks in any script: what a whole word is made of.
const WORD_CHAR = '[\\p{L}\\p{M}\\p{N}_]';

// One pattern for both kinds: terms anywhere, words only between non-word characters.
function matcher(terms, words, flags) {
  const items = [
    ...(terms || []).map(term => ({ text: String(term).trim(), whole: false })),
    ...(words || []).map(word => ({ text: String(word).trim(), whole: true })),
  ].filter(item => item.text);
  if (!items.length) return null;
  const seen = new Set();
  const sources = items
    .sort((a, b) => b.text.length - a.text.length)
    .map(item => (item.whole ? `(?<!${WORD_CHAR})${escapeRegExp(item.text)}(?!${WORD_CHAR})` : escapeRegExp(item.text)))
    .filter(source => !seen.has(source) && seen.add(source));
  return new RegExp(`(?:${sources.join('|')})`, flags);
}

/**
 * `text` split into plain and matched parts, case-insensitively, longest first.
 * `terms` match anywhere; `words` (base forms) only as whole words, so "go" from
 * "went" lights up in "go home" but not in "good".
 */
export function highlightParts(text, terms, words = []) {
  const value = String(text ?? '');
  const pattern = value ? matcher(terms, words, 'giu') : null;
  if (!value || !pattern) return value ? [{ text: value, hit: false }] : [];
  const parts = [];
  let last = 0;
  for (const match of value.matchAll(pattern)) {
    if (!match[0]) continue;
    if (match.index > last) parts.push({ text: value.slice(last, match.index), hit: false });
    parts.push({ text: match[0], hit: true });
    last = match.index + match[0].length;
  }
  if (last < value.length) parts.push({ text: value.slice(last), hit: false });
  return parts;
}

/**
 * A snippet that fits one line on a phone still shows its match: when the first
 * hit sits past `lead` characters, the start is cut at a word boundary before it.
 */
export function focusSnippet(snippet, terms, { lead = 18, words = [] } = {}) {
  const text = String(snippet ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const pattern = matcher(terms, words, 'iu');
  const first = pattern ? text.search(pattern) : -1;
  if (first < 0 || first <= lead) return text;
  let start = first - lead;
  // Start on a whole word when one begins shortly before the cut.
  const space = text.lastIndexOf(' ', start);
  if (space > 0 && start - space <= 12) start = space + 1;
  return `…${text.slice(start)}`;
}
