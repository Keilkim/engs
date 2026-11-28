import { baseWordOf, sameVocabulary, vocabularyKey } from '../../services/vocabularyKey.js';

const text = value => (typeof value === 'string' ? value.trim() : '');
const lower = value => text(value).toLowerCase();

// The entry a row is, by the same rule saving uses (services/vocabularyKey.js): the base word
// plus the part of speech its definition leads with, the stored key first. So "book" the noun
// and "book" the verb stay two entries here too, as they have two review cards.
function rowKey(row, surface) {
  const analysis = { ...(row.analysis || {}), definition: row.definition ?? row.analysis?.definition };
  const lemma = text(row.form?.lemma);
  return vocabularyKey(analysis, surface, () => ({ lemma, form: '' }));
}

/**
 * Saved words grouped by the dictionary entry they are forms of: "went" and "goes" (base form
 * "go") are one entry, as is the same word saved from several places. Rows stay in the order
 * given (newest first), and each group sits where its newest row was.
 *
 * @param {{ item: object, analysis?: object, definition: string, form: { surface: string, lemma: string, formLabel: string } }[]} rows
 * @returns {{ key: string, head: string, rows: object[], forms: { surface: string, formLabel: string }[],
 *   definition: string, sources: string[], latest: object }[]}
 */
export function groupWordRows(rows) {
  const groups = [];
  const byWord = new Map();
  for (const row of rows) {
    const surface = text(row.form?.surface) || text(row.item?.selected_text);
    const key = rowKey(row, surface);
    if (!key) continue;
    const word = baseWordOf(key);
    const sameWord = byWord.get(word) || [];
    // A key naming no part of speech joins either entry; once a group meets one, it keeps it.
    let group = sameWord.find(candidate => sameVocabulary(candidate.match, key));
    if (!group) {
      group = { key, match: key, rows: [] };
      groups.push(group);
      byWord.set(word, [...sameWord, group]);
    } else if (!group.match.includes('|') && key.includes('|')) {
      group.match = key;
    }
    group.rows.push({ ...row, surface });
  }
  return groups.map(group => {
    const lemma = group.rows.map(row => text(row.form?.lemma)).find(Boolean);
    const base = baseWordOf(group.match);
    const head = lemma || group.rows.find(row => lower(row.surface) === base)?.surface || group.rows[0].surface;
    // The saved forms that differ from the headword, each once ("went · goes").
    const forms = [];
    const seen = new Set([lower(head)]);
    for (const row of group.rows) {
      if (seen.has(lower(row.surface))) continue;
      seen.add(lower(row.surface));
      forms.push({ surface: row.surface, formLabel: text(row.form?.formLabel) });
    }
    // The base form's own meaning reads best under the base form; otherwise the newest meaning.
    const own = group.rows.find(row => lower(row.surface) === lower(head) && text(row.definition));
    const definition = text((own || group.rows.find(row => text(row.definition)))?.definition);
    const sources = [...new Set(group.rows.map(row => sourceLabel(row.item)))];
    return { key: group.key, head, rows: group.rows, forms, definition, sources, latest: group.rows[0].item };
  });
}

export function sourceLabel(item) {
  return text(item?.sources?.title) || (item?.source_id ? '알 수 없는 자료' : '직접 추가');
}

/** "자료 이름" or "자료 이름 외 2곳". */
export function sourcesSummary(sources) {
  if (!sources.length) return '';
  return sources.length === 1 ? sources[0] : `${sources[0]} 외 ${sources.length - 1}곳`;
}
