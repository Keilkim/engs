// Display helper for a saved word's base form. Kept free of the NLP library so
// light screens (review, dictionary) can use stored lemmas without loading it;
// pass `infer` (from ./lemma.js, loaded on demand) to fill in legacy rows.
import { WORD_FORMS } from './lemmaForms.js';

export { WORD_FORMS };

export const FORM_LABEL = {
  ko: {
    past: '과거형',
    pastParticiple: '과거분사',
    presentParticiple: '-ing형',
    thirdPerson: '3인칭 단수',
    plural: '복수형',
    comparative: '비교급',
    superlative: '최상급',
  },
};

const text = value => (typeof value === 'string' ? value.trim() : '');

/**
 * @param {object} analysis parsed ai_analysis_json
 * @param {string} surface the form the user saved (selected_text)
 * @param {(word: string, sentence: string) => {lemma: string, form: string}} [infer]
 * @returns {{ surface: string, lemma: string, form: string, formLabel: string }}
 */
export function wordForm(analysis, surface, infer) {
  const word = text(surface) || text(analysis?.word);
  let lemma = text(analysis?.lemma);
  let form = WORD_FORMS.includes(analysis?.form) ? analysis.form : '';
  // `form` present means the AI already judged it; only legacy rows are inferred.
  if (!form && !lemma && infer && word) ({ lemma, form } = infer(word, text(analysis?.sentence)));
  if (form === 'base' || !lemma || lemma.toLowerCase() === word.toLowerCase()) return { surface: word, lemma: '', form: '', formLabel: '' };
  return { surface: word, lemma, form, formLabel: FORM_LABEL.ko[form] || '' };
}

// Every spelling that should count as "the same word" when checking an answer.
export function acceptedForms(card) {
  return [...new Set([text(card?.word), text(card?.lemma)].filter(Boolean))];
}
