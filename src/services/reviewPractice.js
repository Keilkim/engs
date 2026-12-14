import { parseAnalysis, readGrammarAnalysis } from './grammarAnalysis.js';
import { acceptedForms, wordForm } from '../utils/wordForms.js';

// Pure practice rules: the session is bounded; retrying never reschedules a card.
export const PRACTICE_VERSION = 1;
export const PRACTICE_MODES = ['quiet', 'listen', 'speak'];

const readAnalysis = item => parseAnalysis(item?.annotation?.ai_analysis_json);
const text = value => typeof value === 'string' ? value.trim() : '';

// `infer` (lemma.js, loaded on demand) fills in the base form of cards saved before it was stored.
export function cardContent(item, infer) {
  const analysis = readAnalysis(item);
  const word = text(item?.annotation?.selected_text);
  const { lemma, form, formLabel } = wordForm(analysis, word, infer);
  const card = {
    word,
    lemma,
    form,
    formLabel,
    definition: text(analysis.definition || analysis.translation || item?.annotation?.memo_content),
    sentence: text(analysis.sentence),
    phonetic: text(analysis.phonetic),
    vocabulary: analysis.isVocabulary === true,
    source: text(item?.annotation?.source?.title),
    speech: word,
  };
  return { ...card, answers: acceptedForms(card) };
}

// A saved word whose analysis predates stored base forms (no lemma and no judged form).
export function missingBaseForm(item) {
  const analysis = readAnalysis(item);
  return analysis.isVocabulary === true && !text(analysis.lemma) && !text(analysis.form);
}

// A saved sentence is practiced one checked expression at a time; its schedule stays per sentence.
export function practiceParts(item, infer) {
  const card = cardContent(item, infer);
  const analysis = readAnalysis(item);
  if (analysis.type !== 'grammar') return [{ ...card, kind: 'word' }];
  const { sentence: saved, translation, patterns } = readGrammarAnalysis(analysis, card.word);
  const sentence = saved || card.word;
  const plain = { lemma: '', form: '', formLabel: '', phonetic: '', vocabulary: false };
  const parts = patterns.filter(pattern => pattern.title && pattern.explanation);
  if (!parts.length) {
    return [{ ...card, ...plain, word: sentence, definition: translation || card.definition, sentence: '', speech: sentence, answers: [sentence], kind: 'sentence' }];
  }
  return parts.map(pattern => {
    // Spoken as the sentence says it (slots filled in): real English, never the "a / b" or "x … y" label.
    const speech = patternSpeech(sentence, pattern.spans);
    return { ...card, ...plain, word: pattern.title, definition: pattern.explanation, spans: pattern.spans,
      sentence, translation, speech, answers: [...new Set([speech, ...pattern.words].filter(Boolean))], kind: 'pattern' };
  });
}

// The stretch of the sentence from the expression's first marked words to its last; the whole sentence when unmarked.
export function patternSpeech(sentence, spans = []) {
  const segments = markSpans(sentence, spans);
  const first = segments.findIndex(segment => segment.strong);
  if (first === -1) return sentence;
  const last = segments.findLastIndex(segment => segment.strong);
  return segments.slice(first, last + 1).map(segment => segment.text).join('').trim();
}

const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Whole words only: "go" hides in "go out", not inside "going" or "ago". A word ends where its own
// script does, so a Korean particle attached straight to an English word ("go의", "went는") is a boundary.
const LATIN = /\p{Script=Latin}/u;
const edge = ch => (LATIN.test(ch) ? '\\p{Script=Latin}\\p{N}' : '\\p{L}\\p{N}');
const wholeWord = form => `(?<![${edge([...form][0])}])${escape(form)}(?![${edge([...form].at(-1))}])`;
const wholeWords = forms => new RegExp([...forms].sort((a, b) => b.length - a.length).map(wholeWord).join('|'), 'giu');

// Hides every accepted spelling of the answer inside its own definition.
export function maskAnswer(definition, forms = []) {
  const list = forms.map(text).filter(Boolean);
  return list.length ? text(definition).replace(wholeWords(list), '____') : text(definition);
}

// Splits a sentence so the expression being practiced can be emphasized in place.
export function markSpans(sentence, spans = []) {
  const isWordChar = ch => Boolean(ch) && /[\p{L}\p{N}_]/u.test(ch);
  const lower = sentence.toLowerCase();
  const ranges = [];
  for (const span of spans) {
    const needle = span.toLowerCase();
    for (let index = needle ? lower.indexOf(needle) : -1; index !== -1; index = lower.indexOf(needle, index + needle.length)) {
      const end = index + needle.length;
      // "not" must not light up inside "nothing".
      if ((isWordChar(span[0]) && isWordChar(sentence[index - 1])) || (isWordChar(span.at(-1)) && isWordChar(sentence[end]))) continue;
      ranges.push([index, end]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const segments = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (end <= cursor) continue;
    if (start > cursor) segments.push({ text: sentence.slice(cursor, start), strong: false });
    const last = segments.at(-1);
    if (last?.strong && start <= cursor) last.text += sentence.slice(cursor, end);
    else segments.push({ text: sentence.slice(Math.max(start, cursor), end), strong: true });
    cursor = end;
  }
  if (cursor < sentence.length) segments.push({ text: sentence.slice(cursor), strong: false });
  return segments;
}

// "I remember it" is checked against one look-alike meaning from another saved card.
export function choiceOptions(target, pool, random = Math.random) {
  const answer = text(target?.definition);
  if (!answer) return null;
  const normalize = value => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
  const senses = value => new Set(normalize(value).split(/[,;·/]/).map(sense => sense.trim()).filter(Boolean));
  const own = senses(answer);
  const ending = value => normalize(value).split(/[,;·/(]/)[0].trim().at(-1);
  const word = normalize(text(target.word));
  const seen = new Set([normalize(answer)]);
  const candidates = [];
  for (const part of pool) {
    const definition = text(part?.definition);
    if (!definition || seen.has(normalize(definition)) || [...senses(definition)].some(sense => own.has(sense))) continue;
    seen.add(normalize(definition));
    const other = normalize(text(part.word));
    let prefix = 0;
    while (prefix < Math.min(word.length, other.length) && word[prefix] === other[prefix]) prefix += 1;
    candidates.push({ definition, score: (part.kind === target.kind ? 4 : 0) + (ending(definition) === ending(answer) ? 1.5 : 0)
      + Math.min(prefix, 3) * 0.5 - (Math.abs(definition.length - answer.length) / Math.max(definition.length, answer.length)) * 2 });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);
  const distractor = candidates[Math.floor(random() * Math.min(3, candidates.length))].definition;
  const first = random() < 0.5;
  return { options: first ? [answer, distractor] : [distractor, answer], answer: first ? 0 : 1 };
}

export function isReturning(lastReviewed, now = Date.now()) {
  const last = Date.parse(lastReviewed);
  return Number.isFinite(last) && now - last >= 7 * 86400000;
}

// The batch sizes the review settings offer; a remembered value outside them is ignored.
export const BATCH_SIZES = [3, 5, 10, 20];
export const NEW_LIMITS = [0, 2, 5, 10, 20];

// The way a learner last chose to practice, as remembered for their account. Anything
// unreadable or no longer offered falls back to the defaults (null: not chosen yet).
export function practicePreferences(saved) {
  const offered = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
  return {
    mode: offered(saved?.mode, PRACTICE_MODES, 'quiet'),
    size: offered(saved?.size, BATCH_SIZES, null),
    newLimit: offered(saved?.newLimit, NEW_LIMITS, null),
  };
}

/**
 * The word a card practices, as one comparable key: forms of one word ("went", "goes" → "go")
 * share it. The base form is used when one is stored (or inferred); otherwise the saved text.
 */
export function baseWordKey(lemma, surface) {
  return text(text(lemma) || text(surface)).normalize('NFKC').toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ');
}

export function cardWordKey(item, infer) {
  // Inference reads the saved sentence, so it only runs on rows read with their content.
  const { lemma, word } = cardContent(item, item?.annotation?.ai_analysis_json ? infer : undefined);
  return baseWordKey(lemma, word);
}

// Rows without their saved analysis (the due list) are keyed by their saved text alone;
// `infer` (lemma.js) can supply base forms for rows saved before they were stored.
export function chooseBatch(items, { size = 5, newLimit = 2, sourceId = '', infer } = {}) {
  const eligible = items.filter(item => item.status === 'active' && cardContent(item).word &&
    (!sourceId || String(item.annotation?.source?.id) === String(sourceId)));
  const byDate = (a, b) => String(a.next_review_date).localeCompare(String(b.next_review_date)) || Number(a.id) - Number(b.id);
  const familiar = eligible.filter(item => item.last_reviewed && item.repetitions > 0).sort(byDate);
  const difficult = eligible.filter(item => item.last_reviewed && !item.repetitions).sort(byDate);
  const fresh = eligible.filter(item => !item.last_reviewed).sort(byDate);
  // One familiar item offers a gentle start without starving forgotten cards.
  const ordered = [...familiar.slice(0, 1), ...difficult, ...familiar.slice(1), ...fresh];
  const limit = Math.max(1, Math.min(20, size));
  const allowNew = Math.max(0, newLimit);
  // A word saved more than once (or in several forms) is one word to learn: one card of it per batch,
  // the most urgent one; the others wait for a later batch.
  const seen = new Set();
  const batch = [];
  let newCount = 0;
  for (const item of ordered) {
    if (batch.length >= limit) break;
    const isNew = !item.last_reviewed;
    if (isNew && newCount >= allowNew) break;
    const key = cardWordKey(item, infer);
    if (seen.has(key)) continue;
    seen.add(key);
    batch.push(item);
    if (isNew) newCount += 1;
  }
  return batch;
}

export function createPractice(items, kind = 'daily', now = Date.now()) {
  return {
    version: PRACTICE_VERSION,
    startedAt: now,
    kind,
    ids: items.map(item => String(item.id)),
    answers: {},
    revealedId: null,
    hintedIds: [],
  };
}

export function currentPracticeId(session) {
  return session?.ids.find(id => !session.answers[id]) ?? null;
}

// Offer another pass without changing the recorded answer or its schedule.
export function needsRetry(answer) {
  return answer?.correct === false || answer?.hinted === true;
}

export function reconcilePractice(session, items) {
  const available = new Map(items.filter(item => item.status === 'active').map(item => [String(item.id), item]));
  const ids = session.ids.filter(id => session.answers[id] || available.has(id));
  const answers = { ...session.answers };
  // Recover a successful server write whose response/local checkpoint was lost.
  if (session.kind === 'daily') {
    for (const id of ids) {
      const item = available.get(id);
      if (!answers[id] && item && Date.parse(item.last_reviewed) >= session.startedAt) {
        answers[id] = { correct: item.repetitions > 0, type: 'recovered', at: Date.parse(item.last_reviewed) };
      }
    }
  }
  return { ...session, ids, answers };
}

export function gradePractice(session, id, correct, type = 'self', now = Date.now()) {
  if (currentPracticeId(session) !== String(id)) return session;
  const { [id]: parts, ...pending } = session.parts || {};
  return {
    ...session,
    answers: { ...session.answers, [id]: { correct, type, at: now, hinted: session.hintedIds.includes(String(id)), ...(parts ? { parts } : {}) } },
    parts: pending,
    revealedId: null,
    result: null,
  };
}

export function compareSpokenAnswer(transcript, expected) {
  const normalize = value => String(value || '').normalize('NFKC').toLowerCase()
    .replace(/[’']/g, "'").replace(/[^\p{L}\p{N}'\s-]/gu, '').replace(/\s+/g, ' ').trim();
  const said = normalize(transcript);
  // A mismatch is deliberately NOT an incorrect answer: ASR and synonyms need review.
  return said && [expected].flat().some(form => said === normalize(form)) ? 'match' : 'unconfirmed';
}

/**
 * Whether grading this card now would be a second SM-2 step for the same review: its
 * schedule has already moved past today (a retry, another tab, the same session), or
 * the answer was given earlier (`answeredAt`, e.g. on the iOS widget and recorded when
 * the app opened) and the card has been reviewed at or after that moment.
 */
export function reviewAlreadyRecorded(item, today, answeredAt = null) {
  if (item.next_review_date > today) return true;
  if (!answeredAt || !item.last_reviewed) return false;
  const answered = new Date(answeredAt).getTime();
  const reviewed = new Date(item.last_reviewed).getTime();
  return Number.isFinite(answered) && Number.isFinite(reviewed) && reviewed >= answered;
}

export function nextReviewState(item, correct, now = new Date()) {
  const quality = correct ? 4 : 2;
  const ease = Math.max(1.3, (item.ease_factor || 2.5) + 0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02));
  const repetitions = correct ? (item.repetitions || 0) + 1 : 0;
  const interval = !correct || repetitions === 1 ? 1 : repetitions === 2 ? 6 : Math.round((item.interval_days || 1) * ease);
  const next = new Date(now);
  next.setDate(next.getDate() + interval);
  const localDay = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
  return { repetitions, interval_days: interval, ease_factor: ease, next_review_date: localDay, last_reviewed: now.toISOString() };
}

export function createPracticeStorage(storage, userId) {
  const key = `orange-dust:practice:v1:${userId}`;
  return {
    read() {
      if (!userId) return null;
      try {
        const value = JSON.parse(storage.getItem(key));
        if (value?.version !== PRACTICE_VERSION || !Array.isArray(value.ids) || value.ids.length > 20 ||
          !value.ids.every(id => typeof id === 'string') || !value.answers || Array.isArray(value.answers) ||
          typeof value.answers !== 'object' || !Array.isArray(value.hintedIds) ||
          !['daily', 'retry', 'sample', 'check'].includes(value.kind) || !Number.isFinite(value.startedAt) ||
          (value.parts !== undefined && (!value.parts || typeof value.parts !== 'object' || Array.isArray(value.parts) ||
            !Object.values(value.parts).every(parts => Array.isArray(parts) && parts.every(part => typeof part === 'boolean')))) ||
          (value.result != null && typeof value.result?.correct !== 'boolean') ||
          Date.now() - value.startedAt > 7 * 86400000) return null;
        return value;
      } catch { return null; }
    },
    write(value) {
      if (!userId) return false;
      try { storage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
    },
    clear() { try { storage.removeItem(key); } catch { /* unavailable storage */ } },
  };
}

export const SAMPLE_CARDS = [
  ['postpone', '미루다, 연기하다', 'We had to postpone the meeting.'],
  ['figure out', '알아내다, 이해하다', 'Let’s figure out what happened.'],
  ['reservation', '예약', 'I have a reservation for two.'],
].map(([word, definition, sentence], index) => ({
  id: `sample-${index}`, status: 'active', repetitions: 0,
  annotation: { selected_text: word, ai_analysis_json: JSON.stringify({ isVocabulary: true, word, definition, sentence }) },
}));
