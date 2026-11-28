// What the review widget shows and how its answers come back. Pure rules, tested in
// deck.test.mjs; reviewSync.js feeds them the app's own review data.
import { practiceParts } from '../services/reviewPractice.js';
import { progressGauges } from '../utils/practiceProgress.js';

export const DECK_SIZE = 20;

const text = value => (typeof value === 'string' ? value.trim() : '');

/**
 * One widget card for a review item, from the same reading the review screen uses
 * (practiceParts → cardContent/wordForm). A saved word is one card; a saved sentence
 * is practiced by its expressions, shown together (its schedule is per sentence).
 * Null when there is nothing to ask (no text or no meaning).
 */
export function deckCard(item, infer) {
  const parts = practiceParts(item, infer);
  const first = parts[0];
  if (!first) return null;
  const word = first.kind === 'word' ? text(first.word) : parts.map(part => text(part.word)).filter(Boolean).join(' · ');
  const definition = first.kind === 'word' ? text(first.definition) : parts.map(part => text(part.definition)).filter(Boolean).join(' · ');
  if (!word || !definition) return null;
  return {
    reviewId: String(item.id),
    annotationId: String(item.annotation?.id ?? item.annotation_id ?? ''),
    word,
    lemma: first.kind === 'word' && text(first.lemma) !== word ? text(first.lemma) : '',
    definition,
    kind: first.kind === 'word' ? 'word' : 'pattern',
  };
}

/** Today's part of Home's 오늘 gauge: done against the day's target. */
export function todayProgress(days, size, left, now = new Date()) {
  const [today] = progressGauges(days, size, now, { left });
  return { done: today.done, target: today.target };
}

/**
 * The widget's deck: up to DECK_SIZE cards in the order given, today's progress, and
 * `dueCount`, all of today's due cards (the badge's number). The deck holds fewer when
 * more are due or the new-card allowance leaves some out; the widget counts what is
 * left from dueCount and, once its cards run out, sends the learner to the app.
 */
export function buildDeck(items, progress, { infer, now = new Date(), dueCount } = {}) {
  const cards = [];
  const seen = new Set();
  for (const item of items) {
    if (cards.length >= DECK_SIZE) break;
    const card = deckCard(item, infer);
    if (!card || seen.has(card.reviewId)) continue;
    seen.add(card.reviewId);
    cards.push(card);
  }
  const due = Number.isFinite(dueCount) ? Math.max(Math.trunc(dueCount), cards.length) : cards.length;
  return {
    cards,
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
