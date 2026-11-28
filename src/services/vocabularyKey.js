// Which dictionary entry a saved word stands for, so "went" and "goes" count as one entry
// ("go") and get one review card. Kept free of the NLP library: callers that need a base
// form inferred for legacy rows pass `infer` (utils/lemma.js inferLemma, loaded on demand).
import { wordForm } from '../utils/wordForms.js';

const SEPARATOR = '|';
const text = value => (typeof value === 'string' ? value.trim() : '');
const normalize = value => text(value)
  .toLowerCase()
  .replace(/[‘’]/g, "'")
  .replace(/[^\p{L}\p{N}\s'-]/gu, '')
  .replace(/\s+/g, ' ')
  .trim();

/**
 * Part of speech from a stored definition, which leads with it in brackets
 * ("[동사] 가다", "[noun] a book"); '' when the definition names none.
 */
export function partOfSpeechOf(definition) {
  const match = /^\s*\[([^\]\n]{1,24})\]/.exec(text(definition));
  return match ? match[1].trim().toLowerCase() : '';
}

/**
 * Whether the base form of this analysis is unknown without inference: no stored key,
 * no lemma and no AI judgement of the form (rows saved before lookups stored them).
 */
export function needsInference(analysis) {
  return !text(analysis?.lemmaKey) && !text(analysis?.lemma) && !text(analysis?.form);
}

/**
 * Normalized entry key: the base word (lemma, else the saved surface form), plus the
 * part of speech when the definition gives one. "went" saved as a verb → 'go|동사'.
 * A stored `lemmaKey` (new saves) wins over inference.
 * @param {object} analysis parsed ai_analysis_json
 * @param {string} surface the saved selected_text
 * @param {(word: string, sentence: string) => {lemma: string, form: string}} [infer]
 */
export function vocabularyKey(analysis, surface, infer) {
  const stored = text(analysis?.lemmaKey);
  if (stored) return stored;
  const { surface: word, lemma } = wordForm(analysis, surface, infer);
  const base = normalize(lemma || word);
  if (!base) return '';
  const pos = partOfSpeechOf(analysis?.definition).replaceAll(SEPARATOR, ' ');
  return pos ? `${base}${SEPARATOR}${pos}` : base;
}

/** The base word in a key, for telling the learner which entry it already is. */
export function baseWordOf(key) {
  return text(key).split(SEPARATOR)[0];
}

/**
 * Same entry: the same base word, and the same part of speech when both name one
 * ("book" the noun and "book" the verb stay apart; a key without one matches either).
 */
export function sameVocabulary(a, b) {
  if (!a || !b) return false;
  const [wordA, posA = ''] = a.split(SEPARATOR);
  const [wordB, posB = ''] = b.split(SEPARATOR);
  return wordA === wordB && (!posA || !posB || posA === posB);
}

function parsedVocabulary(row) {
  let analysis = row?.ai_analysis_json;
  if (typeof analysis === 'string') {
    try { analysis = JSON.parse(analysis); } catch { return null; }
  }
  return analysis && analysis.isVocabulary === true ? analysis : null;
}

/**
 * Every saved row that is the same entry as `key`, in the order given. `rows` are
 * { id, selected_text, ai_analysis_json } (JSON text or an object). `cache` (a Map by
 * row id) keeps the keys inferred for legacy rows, so repeated saves infer each once.
 */
export function filterSameVocabulary(key, rows, infer, cache, { first = false } = {}) {
  const found = [];
  if (!key) return found;
  for (const row of rows || []) {
    const analysis = parsedVocabulary(row);
    if (!analysis) continue;
    const inferred = infer && needsInference(analysis);
    const cacheKey = inferred && cache && row.id != null ? String(row.id) : null;
    let rowKey = cacheKey ? cache.get(cacheKey) : undefined;
    if (rowKey === undefined) {
      rowKey = vocabularyKey(analysis, row.selected_text, inferred ? infer : undefined);
      if (cacheKey) cache.set(cacheKey, rowKey);
    }
    if (sameVocabulary(key, rowKey)) {
      found.push(row);
      if (first) break;
    }
  }
  return found;
}

/** The first saved row that is the same entry as `key`, or null (see filterSameVocabulary). */
export function findSameVocabulary(key, rows, infer, cache) {
  return filterSameVocabulary(key, rows, infer, cache, { first: true })[0] || null;
}

/**
 * Only the first save of an entry owns its review card ("went" after "go" gets none). When the
 * row `id` that owns an active card is deleted, the card should move to another save of the
 * same entry, so the word stays in review with its schedule. Returns that row: the oldest save
 * of the entry with no card of its own — or null when none is left, or when another save
 * already has an active card. `rows` are the learner's vocabulary rows, oldest first; `cards`
 * their review items ({ annotation_id, status }); `leaving` the ids being deleted too.
 * @param {string} key
 * @param {string | number} id
 * @param {any[]} rows
 * @param {{ annotation_id: string | number, status: string }[]} cards
 * @param {{ leaving?: Iterable<string>, infer?: (word: string, sentence: string) => { lemma: string, form: string }, cache?: Map<string, string> }} [options]
 */
export function reviewCardHeir(key, id, rows, cards, { leaving = [], infer, cache } = {}) {
  const gone = new Set([...leaving].map(String).concat(String(id)));
  const siblings = filterSameVocabulary(key, (rows || []).filter(row => !gone.has(String(row.id))), infer, cache);
  if (!siblings.length) return null;
  const carded = new Map();
  for (const card of cards || []) {
    const owner = String(card.annotation_id);
    if (card.status === 'active' || !carded.has(owner)) carded.set(owner, card.status);
  }
  if (siblings.some(row => carded.get(String(row.id)) === 'active')) return null;
  return siblings.find(row => !carded.has(String(row.id))) || null;
}
