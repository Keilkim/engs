import { choiceOptions, chooseBatch, practiceParts, SAMPLE_CARDS } from '../services/reviewPractice.js';
import { progressGauges } from '../utils/practiceProgress.js';

const text = value => (typeof value === 'string' ? value.trim() : '');

/**
 * One widget card for a review item, from the same reading the review screen uses
 * (practiceParts → cardContent/wordForm). A saved word is one card; a saved sentence
 * is practiced one expression at a time, with one schedule for the sentence.
 * Null when there is nothing to ask (no text or no meaning).
 */
export function deckCard(item, infer) {
  const parts = practiceParts(item, infer);
  const first = parts[0];
  if (!first) return null;
  const word = first.kind === 'word' ? text(first.word) : parts.map(part => text(part.word)).filter(Boolean).join(' · ');
  const definition = first.kind === 'word' ? text(first.definition) : parts.map(part => text(part.definition)).filter(Boolean).join(' · ');
  if (!word || !definition) return null;
  const card = {
    reviewId: String(item.id),
    annotationId: String(item.annotation?.id ?? item.annotation_id ?? ''),
    word,
    lemma: first.kind === 'word' && text(first.lemma) !== word ? text(first.lemma) : '',
    definition,
    kind: first.kind === 'word' ? 'word' : 'pattern',
  };
  if (parts.length > 1) {
    card.parts = parts.map(part => ({ word: part.word, definition: part.definition, kind: part.kind }));
  }
  return card;
}

/** Today's part of Home's 오늘 gauge: done against the day's target. */
export function todayProgress(days, size, left, now = new Date()) {
  const [today] = progressGauges(days, size, now, { left });
  return { done: today.done, target: today.target };
}

// Start with the same batch as quiet practice. Cache the rest of the eligible backlog
// behind it, then the learner's other active words for practice between scheduled reviews.
export function widgetBatches(active, due, preferences, infer) {
  const rows = new Map(active.map(row => [String(row.id), row]));
  const scheduled = due.map(row => rows.get(String(row.id))).filter(row =>
    row && (row.last_reviewed || preferences.newLimit !== 0));
  const first = chooseBatch(scheduled, { ...preferences, infer });
  const firstIds = new Set(first.map(row => String(row.id)));
  const dueIds = new Set(due.map(row => String(row.id)));
  return {
    daily: [...first, ...scheduled.filter(row => !firstIds.has(String(row.id)))],
    practice: active.filter(row => !dueIds.has(String(row.id))),
    infer,
  };
}

export function buildDeck(items, progress, { practice = [], ownerId, infer, now = new Date(), dueCount } = {}) {
  const seen = new Set();
  const read = list => list.flatMap(item => {
    const card = deckCard(item, infer);
    if (!card || seen.has(card.reviewId)) return [];
    seen.add(card.reviewId);
    return [card];
  });
  const cards = read(items);
  let practiceCards = read(practice);
  const sample = !cards.length && !practiceCards.length;
  if (sample) practiceCards = read(SAMPLE_CARDS);

  const all = [...cards, ...practiceCards];
  // The same two-meaning check as the review screen. Keep the pool small on a large
  // library; only the alternate meaning travels with each prompt.
  const pool = all.slice(0, 40).flatMap(card =>
    (card.parts || [card]).map(part => ({ ...part, reviewId: card.reviewId })));
  for (const card of all) {
    const others = pool.filter(other => other.reviewId !== card.reviewId);
    for (const part of card.parts || [card]) {
      const choice = choiceOptions(part, others);
      if (choice) part.distractor = choice.options[1 - choice.answer];
    }
  }
  const due = Number.isFinite(dueCount) ? Math.max(Math.trunc(dueCount), cards.length) : cards.length;
  return {
    cards, practiceCards, sample, ownerId,
    progress: { done: progress?.done || 0, target: progress?.target || 0 },
    dueCount: due,
    signedIn: true,
    updatedAt: now.toISOString(),
  };
}

/** What the widget gets on sign-out: no cards, and "signed out" rather than "all done". */
export function signedOutDeck(now = new Date()) {
  return { cards: [], progress: { done: 0, target: 0 }, dueCount: 0, signedIn: false, updatedAt: now.toISOString() };
}

/**
 * Records answers given on the widget, oldest first, one per card (a card answered
 * twice counts its first answer). `record(answer)` resolves to:
 * - 'recorded': saved now; 'already': the schedule had moved on (another device, a
 *   retry, the review screen) and nothing changed; 'gone': the card left review
 *   or belongs to no one here; all three are done with and may be cleared.
 * - 'retry': not saved (offline, a failed request); the answer stays for next time.
 * Resolves to { settled: reviewIds safe to clear, recorded: reviewIds saved now }.
 * Running it again over the same answers changes nothing more: the review write itself
 * refuses to advance a card twice.
 */
export async function reconcileAnswers(answers, record) {
  const first = new Map();
  const valid = (Array.isArray(answers) ? answers : [])
    .filter(answer => answer && answer.reviewId !== undefined && answer.reviewId !== null && String(answer.reviewId) && typeof answer.correct === 'boolean')
    .map(answer => ({ ...answer, reviewId: String(answer.reviewId) }))
    .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
  valid.forEach(answer => { if (!first.has(answer.reviewId)) first.set(answer.reviewId, answer); });
  const settled = [];
  const recorded = [];
  for (const answer of first.values()) {
    let outcome;
    try {
      outcome = await record(answer);
    } catch {
      outcome = 'retry';
    }
    if (outcome === 'retry') continue;
    settled.push(answer.reviewId);
    if (outcome === 'recorded') recorded.push(answer.reviewId);
  }
  return { settled, recorded };
}
