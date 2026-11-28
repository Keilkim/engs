// Home's three review gauges (오늘, 이번 주, 이번 달) as plain numbers. Days are the
// learner's local calendar dates (dateUtils), weeks run Monday to Sunday, and the
// counts are user_stats.cards_reviewed per date. Pure, so the math is tested alone.
import { localDateString } from './dateUtils';

/**
 * The calm defaults, from the batch size the learner picked for review (5 when
 * none is chosen): a day asks for one batch, a week for five days of it, a month
 * for four such weeks. A skipped day or two still reaches 100%.
 */
export function progressTargets(size) {
  const day = Number.isFinite(size) && size > 0 ? Math.max(1, Math.round(size)) : 5;
  return { day, week: day * 5, month: day * 20 };
}

// Built from calendar parts, so a step is one local day even across a DST change.
const startOfDay = date => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const addDays = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
const mondayIndex = date => (date.getDay() + 6) % 7;
const mondayOf = date => addDays(startOfDay(date), -mondayIndex(date));

/** The local dates the gauges read: this month and the days of this week before it. */
export function progressRange(now = new Date()) {
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const weekStart = mondayOf(now);
  return { from: localDateString(weekStart < monthStart ? weekStart : monthStart), to: localDateString(now) };
}

/**
 * Fresh server counts over a cached copy. The counters only ever grow, so for each
 * date the larger number wins: a card graded here a moment ago (bumped locally)
 * is never taken back by a read that left before its write landed. Dates before
 * the range are dropped, so the cache holds about a month.
 */
export function mergeProgressDays(cached, fresh, from) {
  const days = {};
  for (const [date, count] of Object.entries(cached || {})) {
    if (date >= from) days[date] = count;
  }
  for (const [date, count] of Object.entries(fresh || {})) {
    if (date >= from) days[date] = Math.max(days[date] || 0, count || 0);
  }
  return days;
}

const clamp01 = value => Math.min(1, Math.max(0, value));
const countOn = (days, date) => Math.max(0, Number(days?.[date]) || 0);

/**
 * One gauge from what was done against its target. The bar always follows the
 * percent, read from the whole gauge:
 * - Below the target, each segment fills by `parts[i]` (its own count) against
 *   `shares[i]`, and the shares add up to the target, so every segment is full
 *   only once the target is met. A segment that alone did more than its share
 *   is simply full: the deeper orange means the whole gauge went past 100%.
 * - At or past the target every segment is full, and what went beyond goes round
 *   once more in the deeper orange, left to right across the segments, at most
 *   one more lap. The label keeps counting: "+13%".
 * The percent is floored, so it never says 100% before the target is met.
 */
function gauge(key, label, done, target, parts, shares) {
  const percent = target > 0 ? Math.floor((done * 100) / target) : 0;
  const reached = target > 0 && done >= target;
  const laps = reached ? clamp01((done - target) / target) * shares.length : 0;
  const segments = shares.map((share, index) => ({
    fill: reached ? 1 : share > 0 ? clamp01(parts[index] / share) : 0,
    lap: clamp01(laps - index),
  }));
  return {
    key,
    label,
    done,
    target,
    percent,
    segments,
    text: percent > 100 ? `+${percent - 100}%` : `${percent}%`,
    over: percent > 100,
    ariaLabel: `${label} ${target}개 중 ${done}개, ${percent}%`,
  };
}

/**
 * The three gauges for `now`.
 * - 오늘: one segment per card of the daily target, filled in order. `left` is how
 *   many cards today still offers (null when unknown): a day that offers fewer
 *   than the target asks only for those, so finishing them reads as 100%.
 * - 이번 주: Monday to Sunday, one segment a day, each 1/7 of the weekly target.
 * - 이번 달: one segment per calendar week of the month, each asking for its days'
 *   part of the monthly target (a week of 2 of 30 days: 2/30 of it), so a short
 *   first or last week can fill too.
 */
export function progressGauges(days, size, now = new Date(), { left = null } = {}) {
  const targets = progressTargets(size);

  const doneToday = countOn(days, localDateString(now));
  const offered = Number.isFinite(left) && left >= 0 ? doneToday + left : Infinity;
  // Nothing done and nothing offered keeps the usual target rather than a 0 of 0.
  const dayTarget = offered > 0 ? Math.min(targets.day, offered) : targets.day;
  const cards = Array.from({ length: dayTarget }, (_, index) => clamp01(doneToday - index));

  const monday = mondayOf(now);
  const weekCounts = Array.from({ length: 7 }, (_, index) => countOn(days, localDateString(addDays(monday, index))));

  const year = now.getFullYear();
  const month = now.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const lead = mondayIndex(new Date(year, month, 1));
  const weeks = Math.ceil((daysInMonth + lead) / 7);
  const weekDone = Array(weeks).fill(0);
  const weekDays = Array(weeks).fill(0);
  let doneMonth = 0;
  for (let day = 1; day <= daysInMonth; day += 1) {
    const index = Math.floor((day - 1 + lead) / 7);
    const count = countOn(days, localDateString(new Date(year, month, day)));
    weekDone[index] += count;
    weekDays[index] += 1;
    doneMonth += count;
  }

  return [
    gauge('day', '오늘', doneToday, dayTarget, cards, cards.map(() => 1)),
    gauge('week', '이번 주', weekCounts.reduce((sum, count) => sum + count, 0), targets.week,
      weekCounts, weekCounts.map(() => targets.week / 7)),
    gauge('month', '이번 달', doneMonth, targets.month,
      weekDone, weekDays.map(count => (targets.month * count) / daysInMonth)),
  ];
}
