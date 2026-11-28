// The real wiring for surfaces.js: the app's review services on one side, the
// installed app's ReviewWidget plugin on the other. Loaded only inside the app
// (src/native/index.js imports it on demand).
import { chooseReviewBatch, getReviewItemsByIds, getTodayReviewItems, updateReviewResult } from '../services/review.js';
import { practicePreferences } from '../services/reviewPractice.js';
import { getPracticeDays, recordReviewStats } from '../services/stats.js';
import { peekHomeCache } from '../services/homeCache.js';
import { getUserSetting, USER_SETTINGS_KEYS } from '../services/settings.js';
import { localDateString } from '../utils/dateUtils';
import { DECK_SIZE, todayProgress } from './deck.js';
import { callPlugin, isPluginAvailable } from './platform.js';
import { readReminder, scheduleReminders } from './reminders.js';
import { createReviewSurfaces } from './surfaces.js';

const preferences = userId => practicePreferences(getUserSetting(userId, USER_SETTINGS_KEYS.REVIEW_PRACTICE));
const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

// Cards already read with their content, per account, so a deck redrawn after each
// answer reads only cards it has not seen.
let known = { userId: null, rows: new Map() };
function knownFor(userId) {
  if (known.userId !== userId || known.rows.size > 200) known = { userId, rows: new Map() };
  return known.rows;
}

// The same picking the review screen uses (one card per word, the learner's new-card
// allowance), just up to the widget's 20.
async function chooseCards(userId, due) {
  const rows = knownFor(userId);
  const newLimit = preferences(userId).newLimit ?? 5;
  const cards = await chooseReviewBatch(due, { size: DECK_SIZE, newLimit, sourceId: '' }, { known: [...rows.values()] });
  cards.forEach(row => rows.set(String(row.id), row));
  return cards;
}

// Home's 오늘 gauge: its cached days when Home has them, else today's count from the server.
async function progressFor(userId, left) {
  let days = peekHomeCache(userId)?.progress?.days;
  if (!days) {
    const date = localDateString();
    days = await getPracticeDays(userId, date, date).catch(() => ({}));
  }
  return todayProgress(days, preferences(userId).size ?? 5, left);
}

// Through the same write as the review screen: it refuses to advance a card twice
// (alreadyRecorded), also when the card was reviewed elsewhere after the widget answer
// (`at`), and only a fresh write counts toward the day's stats.
async function recordAnswer(userId, { reviewId, correct, at }) {
  try {
    const saved = await updateReviewResult(reviewId, correct, { answeredAt: at || null });
    if (saved.alreadyRecorded) return 'already';
    recordReviewStats(userId, correct).catch(() => {});
    return 'recorded';
  } catch (error) {
    if (error?.name === 'AbortError' || offline()) return 'retry';
    // Kept for later unless the card is really out of review (set aside, deleted, another account's).
    try {
      const [row] = await getReviewItemsByIds([reviewId]);
      return row?.status === 'active' ? 'retry' : 'gone';
    } catch {
      return 'retry';
    }
  }
}

const widget = {
  hasDeck: () => isPluginAvailable('ReviewWidget', 'setDeck'),
  setDeck: deck => callPlugin('ReviewWidget', 'setDeck', deck),
  getPendingAnswers: async () => {
    const result = await callPlugin('ReviewWidget', 'getPendingAnswers', undefined, null);
    return Array.isArray(result?.answers) ? result.answers : [];
  },
  clearPendingAnswers: reviewIds => callPlugin('ReviewWidget', 'clearPendingAnswers', { reviewIds }),
  setBadge: count => callPlugin('ReviewWidget', 'setBadge', { count }),
};

const surfaces = createReviewSurfaces({
  readDue: () => getTodayReviewItems(),
  chooseCards,
  progressFor,
  recordAnswer,
  scheduleReminders: (dueToday, { off = false } = {}) => scheduleReminders(dueToday, {
    settings: off ? { ...readReminder(), enabled: false } : readReminder(),
  }),
  widget,
  today: () => localDateString(),
});

export const syncReviewSurfaces = surfaces.sync;
export const refreshReviewSurfaces = surfaces.refresh;
