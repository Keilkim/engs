import nlp from 'compromise';

export { WORD_FORMS } from './lemmaForms.js';

const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
const tokens = value => clean(value).split(' ').filter(Boolean).length;
const NONE = Object.freeze({ lemma: '', form: '' });
const plain = value => clean(value).toLowerCase().replace(/[’]/g, "'");

// Finds the tapped word inside its sentence so tags reflect how it was actually used
// ("left" in "He left" is a verb, in "Turn left" an adjective).
function locate(word, sentence) {
  const target = plain(word).split(' ');
  const inContext = sentence ? nlp(sentence) : null;
  for (const doc of [inContext, nlp(word)].filter(Boolean)) {
    const terms = doc.terms().json().map(entry => plain(entry.terms[0]?.text));
    for (let start = 0; start + target.length <= terms.length; start += 1) {
      if (target.every((part, offset) => terms[start + offset] === part)) {
        // One contiguous match, so a phrasal verb ("gave up") conjugates as a single verb.
        return doc.terms().slice(start, start + target.length).join();
      }
    }
  }
  return null;
}

/**
 * Offline base-form inference driven by part-of-speech tags.
 * Returns { lemma, form } — lemma is '' when the word is already its own base form
 * or when inference is unreliable (e.g. contractions change the token count).
 */
export function inferLemma(word, sentence = '') {
  const surface = clean(word);
  if (!surface || !/[a-z]/i.test(surface)) return NONE;
  // It runs while lists render and while chat context is built, so a tagger failure
  // on odd input must degrade to "no base form", never throw into the caller.
  try { return analyze(surface, clean(sentence)); } catch { return NONE; }
}

const same = (a, b) => Boolean(a) && plain(a) === plain(b);

// A label is kept only when the base form's own inflection spells the tapped word that way:
// tags say how the word was used, the round trip rules out guesses ("are" is not "is",
// "broken" is not a form of "broke", "goes" is not a plural of "go").
function verbForm(match, surface, tags) {
  const conjugated = match.clone().verbs().conjugate()[0];
  if (!conjugated) return NONE;
  const participle = conjugated.Participle || conjugated.PastTense;
  const form = same(conjugated.Gerund, surface) ? 'presentParticiple'
    // Passive and adjectival uses ("was overwhelmed", "is concerned") are participles, not past tense.
    : same(participle, surface) && (tags.has('Participle') || tags.has('Passive') || !same(conjugated.PastTense, surface)) ? 'pastParticiple'
    : same(conjugated.PastTense, surface) ? 'past'
    : same(conjugated.PresentTense, surface) ? 'thirdPerson' : '';
  return { lemma: conjugated.Infinitive || '', form };
}

function pluralForm(surface) {
  const singular = nlp(`the ${surface}`);
  if (!singular.has('#Plural')) return NONE;
  singular.nouns().toSingular();
  const lemma = singular.text().replace(/^the\s+/i, '');
  if (same(lemma, surface)) return NONE;
  const plural = nlp(`the ${lemma}`);
  plural.nouns().toPlural();
  return same(plural.text().replace(/^the\s+/i, ''), surface) ? { lemma, form: 'plural' } : NONE;
}

function analyze(surface, sentence) {
  const match = locate(surface, sentence);
  if (!match || !match.found) return NONE;
  const tags = new Set(match.json().flatMap(entry => entry.terms.flatMap(term => term.tags)));
  if (tags.has('Negative') || tags.has('Contraction')) return NONE;

  // With no sentence there is no usage to read, and a bare saved "-s" word is a noun far more often
  // than a conjugated verb; in a sentence the tagger's reading decides.
  const nounFirst = !sentence || (tags.has('Plural') && tags.has('Noun'));
  let found = nounFirst ? pluralForm(surface) : NONE;
  if (!found.form && tags.has('Verb')) found = verbForm(match, surface, tags);
  else if (!found.form && (tags.has('Comparative') || tags.has('Superlative'))) {
    found = { lemma: match.adjectives().conjugate()[0]?.Adjective || '', form: tags.has('Superlative') ? 'superlative' : 'comparative' };
  }
  const lemma = clean(found.lemma).toLowerCase();
  // A conversion that changes the shape of the phrase is a guess, not a base form.
  if (!lemma || !found.form || plain(lemma) === plain(surface) || tokens(lemma) !== tokens(surface)) return NONE;
  return { lemma, form: found.form };
}
