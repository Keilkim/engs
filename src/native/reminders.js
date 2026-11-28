// The daily review reminder (iOS app only): a local notification at the time the
// learner chose. The rules (what to say, when) are pure and tested; scheduling goes
// through the installed app's LocalNotifications plugin and asks for permission only
// when the learner turns the reminder on.
import { callPlugin, isPluginAvailable } from './platform.js';

export const REMINDER_KEY = 'orange-dust:review-reminder:v1';
export const REMINDER_DEFAULTS = Object.freeze({ enabled: false, time: '20:00' });
// One notification per day for this many days ahead. Each app visit plans them again
// with the latest count, so the nearest one says how many are waiting.
export const REMINDER_DAYS = 7;
// Ids this reminder owns (one per planned day), so cancelling never touches other notifications.
const FIRST_ID = 7100;
export const REMINDER_IDS = Array.from({ length: REMINDER_DAYS }, (_, index) => FIRST_ID + index);

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** A stored choice, or the defaults for anything unreadable. */
export function normalizeReminder(value) {
  return {
    enabled: value?.enabled === true,
    time: typeof value?.time === 'string' && TIME.test(value.time) ? value.time : REMINDER_DEFAULTS.time,
  };
}

export function readReminder(storage = globalThis.localStorage) {
  try {
    return normalizeReminder(JSON.parse(storage?.getItem(REMINDER_KEY) || 'null'));
  } catch {
    return { ...REMINDER_DEFAULTS };
  }
}

export function writeReminder(value, storage = globalThis.localStorage) {
  const next = normalizeReminder(value);
  try { storage?.setItem(REMINDER_KEY, JSON.stringify(next)); } catch { /* unavailable storage */ }
  return next;
}

/** What the notification says: today's count when known, otherwise a gentle nudge. */
export function reminderText(count) {
  return Number.isFinite(count) && count > 0 ? `오늘 복습 ${count}개가 기다려요` : '오늘의 복습이 기다려요';
}

/**
 * The notifications to plan from `now`: one per day at the chosen time, for
 * REMINDER_DAYS days. Today's is left out once its time has passed or when nothing
 * is due today (the day is done); with today's count unknown (null) it nudges gently,
 * as later days do, since their count is not known yet. Off plans nothing.
 */
export function reminderPlan(settings, dueToday, now = new Date()) {
  const { enabled, time } = normalizeReminder(settings);
  if (!enabled) return [];
  const [hour, minute] = time.split(':').map(Number);
  const plan = [];
  for (let day = 0; day < REMINDER_DAYS; day += 1) {
    // Built from calendar parts, so the hour stays put across a daylight-saving change.
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, hour, minute, 0, 0);
    if (at <= now) continue;
    if (day === 0 && Number.isFinite(dueToday) && dueToday <= 0) continue;
    plan.push({ id: REMINDER_IDS[day], at, title: 'Orange Dust', body: reminderText(day === 0 ? dueToday : null) });
  }
  return plan;
}

export const remindersSupported = () => isPluginAvailable('LocalNotifications', 'schedule');

const granted = status => status?.display === 'granted';

/** Cancels this reminder's notifications, then plans them again (only with permission already given). */
export async function scheduleReminders(dueToday, { settings = readReminder(), now = new Date() } = {}) {
  if (!remindersSupported()) return false;
  await callPlugin('LocalNotifications', 'cancel', { notifications: REMINDER_IDS.map(id => ({ id })) });
  const plan = reminderPlan(settings, dueToday, now);
  if (!plan.length) return true;
  // schedule() would ask for permission by itself; the question belongs to the moment the learner turns it on.
  if (!granted(await callPlugin('LocalNotifications', 'checkPermissions', undefined, null))) return false;
  const result = await callPlugin('LocalNotifications', 'schedule', {
    notifications: plan.map(({ id, at, title, body }) => ({ id, title, body, schedule: { at, allowWhileIdle: true }, extra: { route: '/review' } })),
  }, null);
  return Boolean(result);
}

/**
 * Turning the reminder on asks for permission (once, here); a refusal leaves it off.
 * Resolves to { settings, denied }.
 */
export async function changeReminder(changes, dueToday) {
  const wanted = normalizeReminder({ ...readReminder(), ...changes });
  if (wanted.enabled) {
    let status = await callPlugin('LocalNotifications', 'checkPermissions', undefined, null);
    if (!granted(status) && status?.display !== 'denied') status = await callPlugin('LocalNotifications', 'requestPermissions', undefined, null);
    if (!granted(status)) {
      const settings = writeReminder({ ...wanted, enabled: false });
      await scheduleReminders(dueToday, { settings });
      return { settings, denied: true };
    }
  }
  const settings = writeReminder(wanted);
  await scheduleReminders(dueToday, { settings });
  return { settings, denied: false };
}
