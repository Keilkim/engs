// Keeps the app's surfaces outside the page in step with review: the icon badge
// (today's remaining due count), the daily reminder, and the widget's deck. Also
// brings answers given on the widget back through the app's own review write.
// Dependencies are passed in (reviewSync.js wires the real ones), so the flow is
// tested without a device or a server.
import { buildDeck, reconcileAnswers, signedOutDeck } from './deck.js';

/**
 * deps:
 * - readDue(userId): today's due rows (scheduling fields only)
 * - chooseCards(userId, dueRows): up to 20 of them, read with their content, in practice order
 * - progressFor(userId, left): { done, target } for today
 * - recordAnswer(userId, answer): 'recorded' | 'already' | 'gone' | 'retry' (see reconcileAnswers)
 * - scheduleReminders(dueToday, { off }): plans (or, with off, cancels) the reminder
 * - widget: { hasDeck(), setDeck(deck), getPendingAnswers(), clearPendingAnswers(ids), setBadge(count) }
 * - today(): the local date, so answers handled here are forgotten at midnight
 */
export function createReviewSurfaces({ readDue, chooseCards, progressFor, recordAnswer, scheduleReminders, widget, today, now = () => new Date() }) {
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
    if (!userId) {
      // Signed out: nothing of the account stays on the widget, the icon or the lock screen.
      await widget.setBadge(0);
      await scheduleReminders(0, { off: true });
      if (widget.hasDeck()) await widget.setDeck(signedOutDeck(now()));
      return;
    }
    const skip = handledFor(userId);
    const rows = (due ?? await readDue(userId)).filter(row => !skip.has(String(row.id)));
    const count = rows.length;
    await widget.setBadge(count);
    await scheduleReminders(count);
    if (!widget.hasDeck()) return;
    const cards = count ? await chooseCards(userId, rows) : [];
    const progress = await progressFor(userId, count);
    await widget.setDeck(buildDeck(cards, progress, { now: now(), dueCount: count }));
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
    try {
      while (wanted) {
        const job = wanted;
        wanted = null;
        try { await syncOnce(job); } catch { /* best effort: the next visit tries again */ }
      }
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
          const answers = await widget.getPendingAnswers();
          if (answers.length) {
            ({ settled } = await reconcileAnswers(answers, answer => recordAnswer(userId, answer)));
            const skip = handledFor(userId);
            settled.forEach(id => skip.add(id));
          }
        } catch { /* answers stay on the device for the next visit */ }
      }
      await sync(userId);
      if (settled.length) {
        try { await widget.clearPendingAnswers(settled); } catch { /* cleared on the next visit; recording again changes nothing */ }
      }
    });
    return refreshing;
  }

  return { sync, refresh };
}
