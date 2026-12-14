import { supabase } from './supabase';
import { safeJsonParse } from '../utils/errors';
import { localDateString } from '../utils/dateUtils';
import { captureSessionScope, assertSessionScope } from './sessionScope.js';
import { createAnnotationWriter } from './annotationWriter.js';
import { noteReviewItemsChanged, reviewItemsWriteMark } from './homeCache.js';
import { expressionKey, savedPatternKeys } from './savedPatterns.js';
import { vocabularyKey, needsInference, findSameVocabulary, baseWordOf, reviewCardHeir } from './vocabularyKey.js';
import type { Annotation, SelectionRect } from '../types';

function parseAnalysis(value: string | null | undefined): Record<string, unknown> {
  const parsed = safeJsonParse<unknown>(value, {});
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : {};
}

// Writes re-check the login with the Auth server. Reads use the local session snapshot:
// RLS already scopes every row to the caller, and getUser() holds the auth lock for a
// network round trip, which serialized the parallel dictionary/viewer reads behind it.
async function requireSessionUser() {
  const scope = await captureSessionScope();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error) throw error;
  if (!user) throw new Error('로그인이 만료되었습니다. 다시 로그인해 주세요.');
  assertSessionScope(scope);
  if (user.id !== scope.userId) throw new Error('로그인 계정이 변경되었습니다. 다시 시도해 주세요.');
  return scope;
}

const writeAnnotation = createAnnotationWriter({
  captureScope: requireSessionUser,
  assertScope: assertSessionScope,
  async insertAnnotation(annotation: CreateAnnotationInput, userId: string) {
    const { data, error } = await supabase
      .from('annotations')
      .insert({ ...annotation, user_id: userId })
      .select()
      .single();
    if (error) throw error;
    return data as Annotation;
  },
  insertReview: createReviewItem,
  async removeAnnotation(id: number, userId: string) {
    // The FK cascades to any review row whose insert committed before its
    // response failed. Keep the original owner filter throughout compensation.
    const { error } = await supabase.from('annotations').delete().eq('id', id).eq('user_id', userId);
    if (error) throw error;
  },
});

// 복습 카드로 만들 수 있는 분석 데이터가 있는지 판단.
// isVocabulary 단어 또는 grammar 분석만 플래시카드로 렌더링되므로,
// ai_analysis_json이 없거나(펜 스트로크 등) 해당 데이터가 없으면 review_item을 만들지 않는다.
// (질문=답이 되는 '분석 없는' 카드가 복습 큐에 들어가는 것을 근절)
function hasReviewableAnalysis(aiAnalysisJson: string | null | undefined): boolean {
  if (!aiAnalysisJson) return false;
  const json = parseAnalysis(aiAnalysisJson);
  if (json.isVocabulary === true) return true;
  if (json.type === 'grammar') {
    // Grammar cards are only reviewable when there's a real, bold-able target:
    // at least one pattern with a validated span. Degraded (patterns: []) or
    // span-less grammar (Gemini unavailable at save time) is saved as a note
    // but does NOT enter the review queue.
    const patterns = Array.isArray(json.patterns) ? json.patterns : [];
    return patterns.some(
      (p) => Array.isArray((p as { spans?: unknown })?.spans) && (p as { spans: unknown[] }).spans.length > 0
    );
  }
  return false;
}

// Pen strokes and reading bookmarks share this table, so a fixed cap would push a
// busy source's newest highlights out of the window. Read every row in pages
// (each page stays under the server's max-rows cap) until a short page arrives.
const ANNOTATION_PAGE = 500;

export async function getAnnotations(sourceId: string, signal?: AbortSignal): Promise<Annotation[]> {
  const rows: Annotation[] = [];
  for (let offset = 0; ; offset += ANNOTATION_PAGE) {
    signal?.throwIfAborted();
    const query = supabase
      .from('annotations')
      .select('*')
      .eq('source_id', sourceId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true }) // stable order across page boundaries
      .range(offset, offset + ANNOTATION_PAGE - 1);
    if (signal) query.abortSignal(signal);
    const { data, error } = await query;
    if (error) throw error;
    rows.push(...((data || []) as Annotation[]));
    if (!data || data.length < ANNOTATION_PAGE) return rows;
  }
}

interface CreateAnnotationInput {
  source_id: string | number | null;
  type: string;
  selected_text: string | null;
  selection_rect: string | null;
  ai_analysis_json?: string | null;
  memo_content?: string | null;
}

type InferLemma = (word: string, sentence: string) => { lemma: string; form: string };

// The NLP tagger is loaded only when a row predates stored base forms.
let inferLoader: Promise<InferLemma> | null = null;
const loadInfer = () => {
  inferLoader ??= import('../utils/lemma.js').then(module => module.inferLemma as InferLemma);
  return inferLoader;
};
// Base-form keys inferred for legacy rows, by annotation id (they never change).
const inferredKeys = new Map<string, string>();

const SCAN_PAGE = 500;

// Annotations hidden on screen while their delete waits out the undo window
// (useUndoableDelete). Until the delete runs or is taken back, they are not the learner's
// entry for a word: saving that word again gets its own review card, and a card one of
// them owns is not handed to another of them.
const pendingDeletes = new Set<string>();

/** Marks (`on`) or clears annotations whose undoable delete is waiting. */
export function markAnnotationDeletesPending(ids: Array<string | number>, on: boolean) {
  clearMenuKeys();
  for (const id of ids) {
    if (on) pendingDeletes.add(String(id));
    else pendingDeletes.delete(String(id));
  }
}

// One indexed read for the requested base word and any pre-lemmaKey saves.
// Keep the final comparison on the device: a missing part of speech matches
// either one, and legacy inflections can depend on the original sentence.
let candidatesFunctionMissing = false;
async function readIndexedWords(base: string, activeOnly: boolean, signal?: AbortSignal) {
  if (candidatesFunctionMissing) return null;
  try {
    return await readAll(() => supabase.rpc('vocabulary_candidates', {
      p_base: base, p_active_only: activeOnly,
    }), signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (error?.code === 'PGRST202') candidatesFunctionMissing = true;
    return null;
  }
}

async function readVocabularyAndCards(
  key: string,
  scope: { userId: string; signal?: AbortSignal },
  { activeOnly = true } = {},
) {
  const words = await readIndexedWords(baseWordOf(key), activeOnly, scope.signal);
  if (words) {
    const cards = words.filter(row => row.card_status != null)
      .map(row => ({ annotation_id: row.id, status: row.card_status }));
    return [words, cards] as const;
  }

  // During a rolling deploy (or a failed RPC), repeat the full check rather
  // than mistaking a missing or incomplete response for a new word.
  return Promise.all([
    readAll(() => supabase
      .from('annotations')
      .select('id, selected_text, ai_analysis_json')
      .eq('user_id', scope.userId)
      .eq('type', 'highlight')
      .ilike('ai_analysis_json', '%"isVocabulary":true%'), scope.signal),
    readAll(() => {
      const query = supabase
        .from('review_items')
        .select('annotation_id, status')
        .eq('user_id', scope.userId);
      return activeOnly ? query.eq('status', 'active') : query;
    }, scope.signal),
  ]);
}

// Only the short-lived menu hint is cached. Actual writes keep their own
// fresh check. Never keep original sentences/definitions or share across logins.
const menuWords = new Map<string, Set<string>>();
const menuPatterns = new Map<string, ReturnType<typeof savedPatternKeys>>();
let menuSession: AbortSignal | undefined;
let menuExpires = 0;
let menuRevision = -1;
let menuGeneration = 0;

function clearMenuKeys() {
  menuGeneration++;
  menuWords.clear();
  menuPatterns.clear();
}

async function menuScope(signal: AbortSignal) {
  const scope = await captureSessionScope();
  assertSessionScope(scope);
  signal.throwIfAborted();
  const revision = reviewItemsWriteMark();
  if (menuSession !== scope.signal || revision !== menuRevision || Date.now() >= menuExpires) {
    clearMenuKeys();
    if (menuSession !== scope.signal) {
      menuSession = scope.signal;
      menuSession.addEventListener('abort', clearMenuKeys, { once: true });
    }
    menuRevision = revision;
    menuExpires = Date.now() + 60_000;
  }
  return { userId: scope.userId, generation: menuGeneration,
    signal: AbortSignal.any([scope.signal, signal, AbortSignal.timeout(3500)]) };
}

// The dictionary also includes completed/suspended entries without an active card.
export async function getSavedWordKeys(base: string, signal: AbortSignal) {
  const scope = await menuScope(signal);
  const cached = menuWords.get(base);
  if (cached) return cached;
  const rows = await readIndexedWords(base, false, scope.signal) ?? await readAll(() => {
    // Older databases have no RPC. Only interpolate a literal token in the
    // PostgREST filter and keep unkeyed legacy forms for local comparison.
    const token = base.match(/[a-z0-9]+/g)?.sort((a, b) => b.length - a.length)[0];
    const query = supabase.from('annotations').select('id, selected_text, ai_analysis_json')
      .eq('user_id', scope.userId).eq('type', 'highlight').ilike('ai_analysis_json', '%"isVocabulary":true%');
    return token ? query.or(`ai_analysis_json.ilike.%lemmaKey%${token}%,ai_analysis_json.not.like.%lemmaKey%`) : query;
  }, scope.signal);
  const keys = new Set<string>();
  for (const row of rows) {
    if (pendingDeletes.has(String(row.id))) continue;
    const analysis = parseAnalysis(row.ai_analysis_json);
    if (analysis.isVocabulary !== true) continue;
    let key = vocabularyKey(analysis, row.selected_text);
    if (needsInference(analysis)) {
      const id = String(row.id);
      key = inferredKeys.get(id) ?? vocabularyKey(analysis, row.selected_text, await loadInfer());
      scope.signal.throwIfAborted();
      inferredKeys.set(id, key);
    }
    if (baseWordOf(key) === base) keys.add(key);
  }
  if (menuGeneration === scope.generation) {
    if (menuWords.size >= 128) menuWords.delete(menuWords.keys().next().value);
    menuWords.set(base, keys);
  }
  return keys;
}

// One round trip for all the expressions in the analysis. A single entry
// can match in thousands of sentences; SQL returns it once.
let expressionsFunctionMissing = false;
export async function getSavedPatternKeys(patterns: unknown[], signal: AbortSignal) {
  const names = [...new Set(patterns.map(expressionKey).filter(Boolean))].sort();
  if (!names.length) return savedPatternKeys([]);
  const scope = await menuScope(signal);
  const requestKey = JSON.stringify(names);
  const cached = menuPatterns.get(requestKey);
  if (cached) return cached;
  const keys = savedPatternKeys([]);
  let matched = false;
  if (!expressionsFunctionMissing) {
    const { data, error } = await supabase.rpc('saved_expression_matches', {
      p_keys: names, p_ignored: [...pendingDeletes],
    }).abortSignal(scope.signal);
    scope.signal.throwIfAborted();
    if (error?.code === 'PGRST202') expressionsFunctionMissing = true;
    if (!error && Array.isArray(data)) {
      for (const row of data) (row.standalone ? keys.standalone : keys.grammar).add(row.expression_key);
      matched = true;
    }
  }
  if (!matched) {
    // Older servers: narrow by one literal token per expression, then verify
    // exact normalized names. Never put arbitrary source text into .or().
    const tokens = names.map(name => name.match(/[a-z0-9]+/g)?.sort((a, b) => b.length - a.length)[0]);
    const rows = await readAll(() => {
      const query = supabase.from('annotations').select('id, selected_text, ai_analysis_json')
        .eq('user_id', scope.userId).eq('type', 'highlight')
        .or('ai_analysis_json.ilike.%grammar%,ai_analysis_json.ilike.%sentence_pattern%,and(ai_analysis_json.ilike.%isVocabulary%,selected_text.like."% %")');
      return tokens.every(Boolean) ? query.or(tokens.flatMap(token => [
        `ai_analysis_json.ilike.%${token}%`, `selected_text.ilike.%${token}%`,
      ]).join(',')) : query;
    }, scope.signal);
    const found = savedPatternKeys(rows.filter(row => !pendingDeletes.has(String(row.id))));
    for (const name of names) {
      if (found.standalone.has(name)) keys.standalone.add(name);
      else if (found.grammar.has(name)) keys.grammar.add(name);
    }
  }
  if (menuGeneration === scope.generation) {
    if (menuPatterns.size >= 64) menuPatterns.delete(menuPatterns.keys().next().value);
    menuPatterns.set(requestKey, keys);
  }
  return keys;
}

// Every row of a small per-user listing, in stable pages.
async function readAll(query: () => any, signal?: AbortSignal): Promise<any[]> {
  const rows = [];
  for (let offset = 0; ; offset += SCAN_PAGE) {
    signal?.throwIfAborted();
    let request = query().order('id', { ascending: true }).range(offset, offset + SCAN_PAGE - 1);
    if (signal) request = request.abortSignal(signal);
    const { data, error } = await request;
    signal?.throwIfAborted();
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error('단어 목록을 확인하지 못했어요.');
    rows.push(...data);
    if (data.length < SCAN_PAGE) return rows;
  }
}

/**
 * A saved word of this learner that is the same dictionary entry as `key` and still
 * has an active review card, or null.
 */
async function findActiveVocabulary(key: string, scope: { userId: string; signal?: AbortSignal }) {
  const [words, reviews] = await readVocabularyAndCards(key, scope);
  const active = new Set(reviews.map(review => String(review.annotation_id)));
  const candidates = words.filter(row => active.has(String(row.id)) && !pendingDeletes.has(String(row.id)));
  // Stored keys and plain spellings first; the tagger only for what is left.
  const direct = findSameVocabulary(key, candidates);
  if (direct) return direct;
  const legacy = candidates.filter(row => needsInference(parseAnalysis(row.ai_analysis_json)));
  if (!legacy.length) return null;
  return findSameVocabulary(key, legacy, await loadInfer(), inferredKeys);
}

export interface SaveAnnotationResult {
  annotation: Annotation;
  /** Base word of the entry the dictionary already had; '' when this save made a new one. */
  alreadySaved: string;
}

/**
 * Saves the annotation. A vocabulary word whose base word ("went" → go) is already in the
 * learner's dictionary with an active review card is still saved, so it is marked on this
 * page, but gets no second review card. New words store their key as analysis.lemmaKey.
 */
export async function saveAnnotation(annotation: CreateAnnotationInput): Promise<SaveAnnotationResult> {
  const reviewable = annotation.type === 'highlight' && hasReviewableAnalysis(annotation.ai_analysis_json);
  const analysis = reviewable ? parseAnalysis(annotation.ai_analysis_json) : null;
  let input = annotation;
  let key = '';
  if (analysis?.isVocabulary === true) {
    key = vocabularyKey(analysis, annotation.selected_text, needsInference(analysis) ? await loadInfer() : undefined);
    if (key && analysis.lemmaKey !== key) {
      input = { ...annotation, ai_analysis_json: JSON.stringify({ ...analysis, lemmaKey: key }) };
    }
  }
  let alreadySaved = '';
  const needsReview = key
    ? async (scope: { userId: string; signal?: AbortSignal }) => {
      let match = null;
      try {
        match = await findActiveVocabulary(key, scope);
      } catch (error) {
        // An unanswered check must not lose the card: save as a new entry.
        if (scope.signal?.aborted) throw error;
      }
      alreadySaved = match ? baseWordOf(key) : '';
      return !match;
    }
    : reviewable;
  try {
    const saved = await writeAnnotation(input, needsReview);
    if (!reviewable && annotation.type === 'highlight') clearMenuKeys();
    return { annotation: saved, alreadySaved };
  } finally {
    // Even a failed save may have added (then compensated) a review card.
    if (reviewable) noteReviewItemsChanged();
  }
}

export async function createAnnotation(annotation: CreateAnnotationInput): Promise<Annotation> {
  return (await saveAnnotation(annotation)).annotation;
}

/**
 * Only the first save of a word owns its review card, and the card cascades with it. Before
 * that save is deleted, move an active card to the oldest other save of the same entry, so
 * "went" keeps "go"'s review (and its schedule) when "go" is deleted. Best effort: when it
 * cannot run, the delete goes ahead as before.
 */
async function handOverReviewCard(id: string) {
  const scope = await captureSessionScope();
  const { data: card, error: cardError } = await supabase
    .from('review_items')
    .select('id')
    .eq('user_id', scope.userId)
    .eq('annotation_id', id)
    .eq('status', 'active')
    .limit(1)
    .maybeSingle();
  if (cardError) throw cardError;
  if (!card) return;
  const { data: row, error: rowError } = await supabase
    .from('annotations')
    .select('id, type, selected_text, ai_analysis_json')
    .eq('id', id)
    .maybeSingle();
  if (rowError) throw rowError;
  const analysis = parseAnalysis(row?.ai_analysis_json);
  if (!row || row.type !== 'highlight' || analysis.isVocabulary !== true) return;
  const key = vocabularyKey(analysis, row.selected_text, needsInference(analysis) ? await loadInfer() : undefined);
  if (!key) return;
  const [words, cards] = await readVocabularyAndCards(key, scope, { activeOnly: false });
  const infer = words.some(word => needsInference(parseAnalysis(word.ai_analysis_json))) ? await loadInfer() : undefined;
  const heir = reviewCardHeir(key, id, words, cards, { leaving: pendingDeletes, infer, cache: inferredKeys });
  if (!heir) return;
  assertSessionScope(scope);
  const { error } = await supabase
    .from('review_items')
    .update({ annotation_id: heir.id })
    .eq('id', card.id)
    .eq('user_id', scope.userId);
  if (error) throw error;
}

// Review cards show the annotation and cascade with it, so both writes below
// retire anything read from the review queue before them.
export async function deleteAnnotation(id: string): Promise<void> {
  try {
    try {
      await handOverReviewCard(String(id));
    } catch (error) {
      console.warn('[annotation] review card was not handed over:', error);
    }
    // Row security turns a delete without a valid login into "nothing matched" with no
    // error, so the deleted row is read back: no row means the word is still there.
    const { data, error } = await supabase
      .from('annotations')
      .delete()
      .eq('id', id)
      .select('id');

    noteReviewItemsChanged();
    if (error) throw error;
    if (!data?.length) throw new Error('The annotation was not deleted.');
  } finally {
    pendingDeletes.delete(String(id));
  }
}

export async function updateAnnotation(id: string, updates: Partial<Annotation>) {
  const { data, error } = await supabase
    .from('annotations')
    .update(updates)
    .eq('id', id)
    .select()
    .single();

  noteReviewItemsChanged();
  if (error) throw error;
  return data as Annotation;
}

async function createReviewItem(annotationId: number, userId: string): Promise<void> {
  // Each new annotation is owned by one serialized save operation. Retrying a
  // failed save removes that row (and its reviews) before creating another.
  const today = localDateString();

  const { error } = await supabase
    .from('review_items')
    .insert({
      user_id: userId,
      annotation_id: annotationId,
      next_review_date: today,
      interval_days: 1,
      ease_factor: 2.5,
      repetitions: 0,
      status: 'active',
    });

  if (error) throw error;
}

export async function getVocabulary({ limit = 200, summaryOnly = false } = {}) {
  const scope = await captureSessionScope();

  // 서버측에서 vocabulary만 필터: 펜 스트로크(ai_analysis_json=null) 등이
  // limit 창을 잠식해 저장 단어가 사전에서 사라지는 것을 방지한다.
  const table = supabase.from('annotations');
  const query = summaryOnly ? table.select('selected_text, ai_analysis_json, created_at') : table.select('*');
  const { data, error } = await query
    .eq('user_id', scope.userId)
    .eq('type', 'highlight')
    .ilike('ai_analysis_json', '%"isVocabulary":true%')
    .order('created_at', { ascending: false })
    .limit(limit);

  assertSessionScope(scope);
  if (error) throw error;

  return (data || []).filter(item => {
    const json = parseAnalysis(item.ai_analysis_json);
    return json.isVocabulary === true;
  });
}

export async function createVocabularyItem(
  word: string,
  definition: string,
  sourceId: string | null = null,
  selectionRect: SelectionRect | null = null
) {
  return createAnnotation({
    source_id: sourceId,
    type: 'highlight',
    selected_text: word,
    ai_analysis_json: JSON.stringify({ isVocabulary: true, definition }),
    selection_rect: selectionRect ? JSON.stringify(selectionRect) : null,
  });
}

// The dictionary lists show text only — never selection_rect, which on a grammar save holds
// every word's OCR box — and read to the end: a fixed cap silently hid the oldest saves.
const DICTIONARY_COLUMNS = 'id, source_id, selected_text, ai_analysis_json, memo_content, created_at, sources(title)';
const DICTIONARY_PAGE = 500;

// Newest first, in stable pages; `limit` is for callers that only want the newest few.
async function readDictionary(query: () => any, limit = Infinity): Promise<any[]> {
  const rows = [];
  for (let offset = 0; offset < limit; offset += DICTIONARY_PAGE) {
    const size = Math.min(DICTIONARY_PAGE, limit - offset);
    const { data, error } = await query()
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + size - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < size) break;
  }
  return rows;
}

export async function getVocabularyWithSource({ limit = Infinity }: { limit?: number } = {}) {
  const scope = await captureSessionScope();

  // 서버측에서 vocabulary만 필터 (getVocabulary와 동일한 이유)
  const data = await readDictionary(() => supabase
    .from('annotations')
    .select(DICTIONARY_COLUMNS)
    .eq('user_id', scope.userId)
    .eq('type', 'highlight')
    .ilike('ai_analysis_json', '%"isVocabulary":true%'), limit);

  assertSessionScope(scope);

  return data.filter(item => {
    const json = parseAnalysis(item.ai_analysis_json);
    return json.isVocabulary === true;
  });
}

export async function getGrammarPatterns({ limit = Infinity }: { limit?: number } = {}) {
  const scope = await captureSessionScope();

  const data = await readDictionary(() => supabase
    .from('annotations')
    .select(DICTIONARY_COLUMNS)
    .eq('user_id', scope.userId)
    .eq('type', 'highlight')
    .ilike('ai_analysis_json', '%"type":"grammar"%'), limit);

  assertSessionScope(scope);

  return data.filter(item => {
    const json = parseAnalysis(item.ai_analysis_json);
    return json.type === 'grammar';
  });
}

export interface DictionaryCounts {
  /**
   * Word entries ("went" and "goes" are one, "go") by the base forms the rows store, or null
   * when only a row count is known. An estimate: legacy rows group by base forms the device
   * infers later, so the list's own count is the final one.
   */
  words: number | null;
  /** Saved word rows, before grouping. */
  wordRows: number;
  grammar: number;
  patterns: number;
  /**
   * Whether grammar and patterns are counted by the lists' own rule (the analysis's top-level
   * type). The fallback counts by the lists' server filter, which a nested
   * `"type":"grammar"` (a word's examples) also matches, so it can be a little high.
   */
  exact: boolean;
}

/**
 * How many rows each dictionary list holds, without any row travelling, so the tab numbers
 * show long before the lists (which carry every analysis) arrive. One call to the
 * dictionary_counts function (supabase/migrations/20261129_dictionary_counts.sql), which
 * reads each row's analysis as JSON the way the lists do. Until that function is on the
 * database, head-only count queries with each list's server filter stand in.
 */
// Set when the database answers that dictionary_counts does not exist (PostgREST PGRST202),
// so later visits this session go straight to the stand-in counts.
let countsFunctionMissing = false;

export async function getDictionaryCounts(): Promise<DictionaryCounts> {
  const scope = await captureSessionScope();
  const { data, error: rpcError } = countsFunctionMissing
    ? { data: null, error: null }
    : await supabase.rpc('dictionary_counts');
  if (rpcError?.code === 'PGRST202') countsFunctionMissing = true;
  const row = Array.isArray(data) ? data[0] : data;
  if (!rpcError && row) {
    assertSessionScope(scope);
    const number = (value: unknown) => Number(value) || 0;
    return {
      words: number(row.words),
      wordRows: number(row.word_rows),
      grammar: number(row.grammar),
      patterns: number(row.patterns),
      exact: true,
    };
  }
  const count = async (filter: (query: any) => any): Promise<number> => {
    const { count: rows, error } = await filter(supabase
      .from('annotations')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', scope.userId)
      .eq('type', 'highlight'));
    if (error) throw error;
    return rows ?? 0;
  };
  const [wordRows, grammar, patterns] = await Promise.all([
    count(query => query.ilike('ai_analysis_json', '%"isVocabulary":true%')),
    count(query => query.ilike('ai_analysis_json', '%"type":"grammar"%')),
    count(query => query.is('source_id', null).ilike('ai_analysis_json', '%"type":"sentence_pattern"%')),
  ]);
  assertSessionScope(scope);
  // No rows means no entries; any other row count says little about how many entries they make.
  return { words: wordRows === 0 ? 0 : null, wordRows, grammar, patterns, exact: false };
}

export async function addManualVocabulary(word: string, definition: string) {
  return createVocabularyItem(word, definition, null);
}

// Sentence pattern functions

export async function getSentencePatterns(): Promise<Annotation[]> {
  const scope = await captureSessionScope();

  // Filtered on the server: manually added words are source-less too and used to fill
  // a fixed window before the patterns were even looked at.
  const data = await readDictionary(() => supabase
    .from('annotations')
    .select('*')
    .eq('user_id', scope.userId)
    .eq('type', 'highlight')
    .is('source_id', null)
    .ilike('ai_analysis_json', '%"type":"sentence_pattern"%'));

  assertSessionScope(scope);

  return data.filter(item => {
    const json = parseAnalysis(item.ai_analysis_json);
    return json.type === 'sentence_pattern';
  }) as Annotation[];
}

export async function createSentencePattern(
  pattern: string,
  parts: string[],
  explanation: string,
  example: string,
): Promise<Annotation> {
  return createAnnotation({
    source_id: null,
    type: 'highlight',
    selected_text: pattern,
    selection_rect: null,
    ai_analysis_json: JSON.stringify({
      type: 'sentence_pattern', pattern, parts, explanation, example,
    }),
  });
}

export async function deleteSentencePattern(id: string): Promise<void> {
  return deleteAnnotation(id);
}
