// Keeps the app's surfaces outside the page in step with review: the icon badge
// (today's remaining due count), the daily reminder, and the widget's deck. Also
// brings answers given on the widget back through the app's own review write.
// Dependencies are passed in (reviewSync.js wires the real ones), so the flow is
// tested without a device or a server.
import { buildDeck, reconcileAnswers, signedOutDeck } from './deck.js';

/**
 * deps:
 * - readDue(userId): today's due rows (scheduling fields only)
 * - chooseCards(userId, dueRows, { fresh }): scheduled and extra practice cards with their content
 * - progressFor(userId, left): { done, target } for today
 * - recordAnswer(userId, answer): 'recorded' | 'already' | 'gone' | 'retry' (see reconcileAnswers)
 * - scheduleReminders(dueToday, { off }): plans (or, with off, cancels) the reminder
 * - widget: { hasDeck(), setDeck(deck), getPendingAnswers(), clearPendingAnswers(ids), setBadge(count) }
 * - today(): the local date, so answers handled here are forgotten at midnight
 */
export function createReviewSurfaces({ readDue, chooseCards, progressFor, recordAnswer, scheduleReminders, widget, today,
  isCurrentUser = () => true, now = () => new Date() }) {
  let wanted = null;
  let running = null;
  let refreshing = Promise.resolve();
  // Cards answered on the widget and settled here today, per account: a due list read
  // before they were recorded (the review screen's) must not count them again.
  let handled = { key: '', ids: new Set() };
  const handledFor = userId => {
    const key = `${userId}|${today()}`;
    if (handled.key !== key) handled = { key, ids: new Set() };
    return handled.ids;
  };

  async function syncOnce({ userId, due }) {
    if (!isCurrentUser(userId)) return null;
    if (!userId) {
      // Signed out: nothing of the account stays on the widget, the icon or the lock screen.
      await widget.setBadge(0);
      await scheduleReminders(0, { off: true });
      if (widget.hasDeck() && isCurrentUser(null)) await widget.setDeck(signedOutDeck(now()));
      return null;
    }
    const skip = handledFor(userId);
    const rows = (due ?? await readDue(userId)).filter(row => !skip.has(String(row.id)));
    if (!isCurrentUser(userId)) return null;
    const count = rows.length;
    await widget.setBadge(count);
    await scheduleReminders(count);
    if (!widget.hasDeck() || !isCurrentUser(userId)) return null;
    const [{ daily, practice, infer }, progress] = await Promise.all([
      chooseCards(userId, rows, { fresh: !due }), progressFor(userId, count),
    ]);
    if (!isCurrentUser(userId)) return null;
    const deck = buildDeck(daily, progress, { practice, infer, now: now(), ownerId: userId, dueCount: count });
    const saved = await widget.setDeck(deck);
    return saved && { userId, sample: deck.sample };
  }

  // One sync at a time; calls made meanwhile collapse into one more run with the latest arguments.
  function sync(userId, { due } = {}) {
    wanted = { userId: userId || null, due: Array.isArray(due) ? due : undefined };
    running ||= drain();
    return running;
  }

  // The loop's last check and `running = null` happen in one step, so a call can never
  // land between them and be left waiting.
  async function drain() {
    let result = null;
    try {
      while (wanted) {
        const job = wanted;
        wanted = null;
        try { result = await syncOnce(job); } catch { result = null; }
      }
      return result;
    } finally {
      running = null;
    }
  }

  // Widget answers are recorded first (oldest first, each once), everything is drawn
  // again from the server's state, and only then are the settled answers cleared.
  // The widget counts a pending answer only for a card still in its deck and hides
  // that card, so this order never shows an answered card again or counts it twice.
  // Runs one at a time.
  function refresh(userId) {
    refreshing = refreshing.then(async () => {
      let settled = [];
      if (userId) {
        try {
          const answers = await widget.getPendingAnswers(userId);
          if (answers.length) {
            ({ settled } = await reconcileAnswers(answers, answer => isCurrentUser(userId) ? recordAnswer(userId, answer) : 'retry'));
            const skip = handledFor(userId);
            settled.forEach(id => skip.add(id));
          }
        } catch { /* answers stay on the device for the next visit */ }
      }
      const saved = await sync(userId);
      if (saved?.userId === userId && settled.length) {
        try { await widget.clearPendingAnswers(settled, userId); } catch { /* retried on the next visit */ }
      }
      return saved;
    });
    return refreshing;
  }

  return { sync, refresh };
}
