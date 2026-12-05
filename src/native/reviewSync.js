// The real wiring for surfaces.js: the app's review services on one side, the
// installed app's ReviewWidget plugin on the other. Loaded only inside the app
// (src/native/index.js imports it on demand).
import { chooseReviewBatch, defaultReviewOptions, getActivePracticeItems, getReviewItemsByIds, getTodayReviewItems,
  loadReviewInfer, updateReviewResult } from '../services/review.js';
import { missingBaseForm, practicePreferences } from '../services/reviewPractice.js';
import { getPracticeDays, recordReviewStats } from '../services/stats.js';
import { peekHomeCache, reviewItemsWriteMark } from '../services/homeCache.js';
import { assertSessionScope, captureSessionScope, getSessionScopeSnapshot } from '../services/sessionScope.js';
import { apiFetch } from '../services/apiFetch';
import { supabase } from '../services/supabase';
import { getUserSetting, USER_SETTINGS_KEYS } from '../services/settings.js';
import { localDateString } from '../utils/dateUtils';
import { todayProgress, widgetBatches } from './deck.js';
import { callPlugin, isPluginAvailable, loadPlugin } from './platform.js';
import { createVoiceSessionReader } from './voiceSession.js';
import { readReminder, scheduleReminders } from './reminders.js';
import { createReviewSurfaces } from './surfaces.js';

const preferences = userId => practicePreferences(getUserSetting(userId, USER_SETTINGS_KEYS.REVIEW_PRACTICE));
const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

// Refresh on foreground and library edits. Grading in the app already supplies a new due list.
let library = null;
async function chooseCards(userId, due, { fresh }) {
  const prefs = preferences(userId);
  if (!isPluginAvailable('ReviewWidget', 'setAccount')) {
    // The earlier extension can only display a small due deck.
    return { daily: await chooseReviewBatch(due, { size: 20, newLimit: prefs.newLimit ?? 5 }), practice: [] };
  }
  const mark = reviewItemsWriteMark();
  if (fresh || library?.userId !== userId || library.mark !== mark) {
    const rows = await getActivePracticeItems();
    const infer = rows.some(missingBaseForm) ? await loadReviewInfer().catch(() => undefined) : undefined;
    const lastReviewed = rows.reduce((last, row) => row.last_reviewed > last ? row.last_reviewed : last, '');
    library = { userId, mark, rows, infer, lastReviewed };
  }
  return widgetBatches(library.rows, due, defaultReviewOptions(library.lastReviewed, prefs), library.infer);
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
  getPendingAnswers: async userId => {
    const result = await callPlugin('ReviewWidget', 'getPendingAnswers', { userId }, null);
    return Array.isArray(result?.answers) ? result.answers : [];
  },
  clearPendingAnswers: (reviewIds, userId) => callPlugin('ReviewWidget', 'clearPendingAnswers', { reviewIds, userId }),
  setBadge: count => callPlugin('ReviewWidget', 'setBadge', { count }),
};

const surfaces = createReviewSurfaces({
  isCurrentUser: userId => getSessionScopeSnapshot().userId === userId,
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
let voiceReader;
async function fetchVoiceSession(url, init) {
  const scope = init.sessionScope;
  const { data: { session } } = await supabase.auth.getSession();
  assertSessionScope(scope);
  if (session?.user?.id !== scope.userId) return new Response(null, { status: 401 });
  // The scoped capability cannot outlive the access JWT that backs its per-user quota.
  // Renew that session in the web app before asking for another nearly-expired capability.
  if (session.expires_at * 1000 - Date.now() < 120_000) {
    const { data, error } = await supabase.auth.refreshSession();
    assertSessionScope(scope);
    if (error || data.session?.user?.id !== scope.userId) return new Response(null, { status: 401 });
  }
  return apiFetch(url, init);
}

function refreshVoiceSession() {
  if (!isPluginAvailable('ReviewWidget', 'getVoiceSessionRequest') ||
      !isPluginAvailable('ReviewWidget', 'finishVoiceSession')) return;
  voiceReader ??= loadPlugin('ReviewWidget').then(async ({ plugin }) => {
    const read = createVoiceSessionReader({ plugin, captureScope: captureSessionScope, assertScope: assertSessionScope, fetchSession: fetchVoiceSession });
    await plugin.addListener('widgetVoiceSessionChanged', read);
    return read;
  }).catch(() => { voiceReader = null; });
  // Replay after subscribing even if the microphone opened the app before the web bridge was ready.
  void voiceReader.then(read => read?.());
}

export async function refreshReviewSurfaces(userId) {
  if (getSessionScopeSnapshot().userId !== userId) return null;
  if (library?.userId !== userId) library = null;
  await callPlugin('ReviewWidget', 'setAccount', { userId });
  refreshVoiceSession();
  return surfaces.refresh(userId);
}
