// A zone with daylight saving, so a week that crosses a clock change is covered too
// (2026-11-01 and 2027-03-14 in New York). Set before any date is made.
process.env.TZ = 'America/New_York';

const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { build } = await import('esbuild');
const { fileURLToPath } = await import('node:url');

const bundle = await build({ entryPoints: [fileURLToPath(new URL('./practiceProgress.js', import.meta.url))], bundle: true,
  write: false, format: 'esm', platform: 'node' });
const { progressTargets, progressRange, progressGauges, mergeProgressDays } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const fills = segments => segments.map(segment => Math.round(segment.fill * 100) / 100);
const laps = segments => segments.map(segment => Math.round(segment.lap * 100) / 100);
const byKey = (gauges, key) => gauges.find(gauge => gauge.key === key);

test('targets follow the batch size: a day, five days, twenty days; 5 when none is chosen', () => {
  assert.deepEqual(progressTargets(5), { day: 5, week: 25, month: 100 });
  assert.deepEqual(progressTargets(10), { day: 10, week: 50, month: 200 });
  assert.deepEqual(progressTargets(null), { day: 5, week: 25, month: 100 });
  assert.deepEqual(progressTargets(0), { day: 5, week: 25, month: 100 });
  // A fraction below one still asks for one card, never an empty gauge.
  assert.deepEqual(progressTargets(0.3), { day: 1, week: 5, month: 20 });
});

test('the read covers this month, reaching back to Monday when the week began last month', () => {
  assert.deepEqual(progressRange(new Date(2026, 10, 29, 23, 59)), { from: '2026-11-01', to: '2026-11-29' });
  assert.deepEqual(progressRange(new Date(2026, 11, 2, 0, 5)), { from: '2026-11-30', to: '2026-12-02' });
  // A month that starts on a Monday reads from its first day.
  assert.deepEqual(progressRange(new Date(2027, 1, 1, 8)), { from: '2027-02-01', to: '2027-02-01' });
});

test('today has one segment per card; cards past the target go round as a second lap', () => {
  const now = new Date(2026, 10, 29, 23, 30);
  const partial = byKey(progressGauges({ '2026-11-29': 3 }, 5, now), 'day');
  assert.deepEqual(fills(partial.segments), [1, 1, 1, 0, 0]);
  assert.deepEqual(laps(partial.segments), [0, 0, 0, 0, 0]);
  assert.equal(partial.text, '60%');
  assert.equal(partial.ariaLabel, '오늘 5개 중 3개, 60%');

  const over = byKey(progressGauges({ '2026-11-29': 7 }, 5, now), 'day');
  assert.deepEqual(fills(over.segments), [1, 1, 1, 1, 1]);
  assert.deepEqual(laps(over.segments), [1, 1, 0, 0, 0]);
  assert.equal(over.percent, 140);
  assert.equal(over.text, '+40%');
  assert.equal(over.over, true);

  // The second lap fills at most once; the label keeps counting.
  const far = byKey(progressGauges({ '2026-11-29': 17 }, 5, now), 'day');
  assert.deepEqual(laps(far.segments), [1, 1, 1, 1, 1]);
  assert.equal(far.text, '+240%');

  assert.equal(byKey(progressGauges({ '2026-11-29': 5 }, 5, now), 'day').text, '100%');
  assert.equal(byKey(progressGauges({ '2026-11-29': 4 }, 10, now), 'day').segments.length, 10);
});

test('a day that offers fewer cards than the target asks only for those', () => {
  const now = new Date(2026, 10, 29, 20);
  // Three were due and all three are done: the day is finished, so 100%.
  const finished = byKey(progressGauges({ '2026-11-29': 3 }, 5, now, { left: 0 }), 'day');
  assert.equal(finished.target, 3);
  assert.deepEqual(fills(finished.segments), [1, 1, 1]);
  assert.equal(finished.text, '100%');
  // Cards still on offer keep the usual target, and so does an unknown offer.
  assert.equal(byKey(progressGauges({ '2026-11-29': 3 }, 5, now, { left: 2 }), 'day').text, '60%');
  assert.equal(byKey(progressGauges({ '2026-11-29': 3 }, 5, now, { left: 9 }), 'day').target, 5);
  assert.equal(byKey(progressGauges({ '2026-11-29': 3 }, 5, now), 'day').target, 5);
  // Nothing done and nothing offered is not a 0 of 0.
  assert.equal(byKey(progressGauges({}, 5, now, { left: 0 }), 'day').target, 5);
});

test('the week runs Monday to Sunday, each day 1/7 of the weekly target', () => {
  const now = new Date(2026, 10, 29, 12); // Sunday
  const week = byKey(progressGauges({ '2026-11-22': 9, '2026-11-23': 5, '2026-11-24': 10, '2026-11-25': 2, '2026-11-29': 1 }, 5, now), 'week');
  // 25 / 7 ≈ 3.57 a day: 5 and 10 are full, 2 is 56%, 1 is 28%. Below 100% there is no deeper lap.
  assert.deepEqual(fills(week.segments), [1, 1, 0.56, 0, 0, 0, 0.28]);
  assert.deepEqual(laps(week.segments), [0, 0, 0, 0, 0, 0, 0]);
  assert.equal(week.done, 18); // the Sunday before (11-22) belongs to last week
  assert.equal(week.percent, 72);

  // Past 100% the whole bar is full and the extra goes round from the left.
  const over = byKey(progressGauges({ '2026-11-23': 10, '2026-11-24': 10, '2026-11-25': 8 }, 5, now), 'week');
  assert.equal(over.ariaLabel, '이번 주 25개 중 28개, 112%');
  assert.equal(over.text, '+12%');
  assert.deepEqual(fills(over.segments), [1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(laps(over.segments), [0.84, 0, 0, 0, 0, 0, 0]);

  // Five a day, every day: 140%, so 40% of a second lap (2.8 of 7 segments).
  const daily = Object.fromEntries(Array.from({ length: 7 }, (_, index) => [`2026-11-${23 + index}`, 5]));
  const steady = byKey(progressGauges(daily, 5, now), 'week');
  assert.equal(steady.text, '+40%');
  assert.deepEqual(laps(steady.segments), [1, 1, 0.8, 0, 0, 0, 0]);

  // All of it on one day still reads as a full bar once the week's target is met.
  const oneDay = byKey(progressGauges({ '2026-11-23': 28 }, 5, now), 'week');
  assert.deepEqual(fills(oneDay.segments), [1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(laps(oneDay.segments), [0.84, 0, 0, 0, 0, 0, 0]);
});

test('a week that began last month counts its first days, the month does not', () => {
  const now = new Date(2026, 11, 2, 9); // Wednesday, 2 December
  const gauges = progressGauges({ '2026-11-30': 5, '2026-12-01': 3, '2026-12-02': 1 }, 5, now);
  assert.equal(byKey(gauges, 'week').done, 9);
  assert.deepEqual(fills(byKey(gauges, 'week').segments), [1, 0.84, 0.28, 0, 0, 0, 0]);
  assert.equal(byKey(gauges, 'month').done, 4);
});

test('the month has one segment per calendar week, each asking for its days’ part', () => {
  // November 2026 starts on a Sunday: weeks of 1, 7, 7, 7, 7 and 1 days, of 30.
  const now = new Date(2026, 10, 29, 12);
  const month = byKey(progressGauges({ '2026-11-01': 5, '2026-11-02': 25, '2026-11-20': 10, '2026-11-30': 1 }, 5, now), 'month');
  assert.equal(month.segments.length, 6);
  // 1 day asks 100 × 1/30 ≈ 3.33 and 7 days ≈ 23.33.
  assert.deepEqual(fills(month.segments), [1, 1, 0, 0.43, 0, 0.3]);
  assert.deepEqual(laps(month.segments), [0, 0, 0, 0, 0, 0]);
  assert.equal(month.done, 41);
  assert.equal(month.ariaLabel, '이번 달 100개 중 41개, 41%');

  // A steady pace fills every week alike, short ones too: 3 a day is 90% everywhere.
  const steady = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`2026-11-${String(index + 1).padStart(2, '0')}`, 3]));
  const pace = byKey(progressGauges(steady, 5, now), 'month');
  assert.deepEqual(fills(pace.segments), [0.9, 0.9, 0.9, 0.9, 0.9, 0.9]);
  assert.equal(pace.text, '90%');
  // 4 a day is 120%: full, with a fifth of a lap over six segments.
  const ahead = byKey(progressGauges(Object.fromEntries(Object.keys(steady).map(date => [date, 4])), 5, now), 'month');
  assert.deepEqual(fills(ahead.segments), [1, 1, 1, 1, 1, 1]);
  assert.deepEqual(laps(ahead.segments), [1, 0.2, 0, 0, 0, 0]);
  assert.equal(ahead.text, '+20%');

  // February 2027 starts on a Monday and has exactly four weeks.
  assert.equal(byKey(progressGauges({}, 5, new Date(2027, 1, 10)), 'month').segments.length, 4);
  // August 2026 starts on a Saturday and spans six calendar weeks.
  assert.equal(byKey(progressGauges({}, 5, new Date(2026, 7, 10)), 'month').segments.length, 6);
});

test('the percent never says 100% before the target is met', () => {
  const now = new Date(2026, 10, 29, 12);
  const almost = byKey(progressGauges({ '2026-11-10': 199 }, 10, now), 'month');
  assert.equal(almost.target, 200);
  assert.equal(almost.text, '99%');
  assert.equal(almost.ariaLabel, '이번 달 200개 중 199개, 99%');
  assert.equal(byKey(progressGauges({ '2026-11-10': 200 }, 10, now), 'month').text, '100%');
  // Whole percents stay whole (29 of 100 is 29%, not 28%).
  assert.equal(byKey(progressGauges({ '2026-11-10': 29 }, 5, now), 'month').text, '29%');
});

test('local dates hold across a daylight-saving change', () => {
  // Monday 8 to Sunday 14 March 2027; clocks go forward on the 14th.
  const now = new Date(2027, 2, 14, 22);
  const days = Object.fromEntries(Array.from({ length: 7 }, (_, index) => [`2027-03-${String(8 + index).padStart(2, '0')}`, index + 1]));
  // 28 done of 35 (size 7): 5 a day per segment, so day n fills n/5 until full.
  const week = byKey(progressGauges(days, 7, now), 'week');
  assert.deepEqual(fills(week.segments), [0.2, 0.4, 0.6, 0.8, 1, 1, 1]);
  assert.equal(byKey(progressGauges(days, 7, now), 'day').done, 7);
  // The week after the November change still starts on Monday the 2nd.
  assert.equal(progressRange(new Date(2026, 10, 4, 1)).from, '2026-11-01');
  assert.equal(byKey(progressGauges({ '2026-11-02': 5 }, 5, new Date(2026, 10, 8, 23)), 'week').segments[0].fill, 1);
});

test('no data, or unreadable counts, read as nothing done', () => {
  const gauges = progressGauges(null, 5, new Date(2026, 10, 29));
  assert.deepEqual(gauges.map(gauge => gauge.text), ['0%', '0%', '0%']);
  assert.equal(byKey(progressGauges({ '2026-11-29': 'x' }, 5, new Date(2026, 10, 29)), 'day').done, 0);
});

test('fresh counts merge over the cache by the larger number, and old dates are dropped', () => {
  const cached = { '2026-10-31': 4, '2026-11-01': 2, '2026-11-29': 6 };
  const fresh = { '2026-11-01': 3, '2026-11-29': 5, '2026-11-28': 1 };
  assert.deepEqual(mergeProgressDays(cached, fresh, '2026-11-01'), { '2026-11-01': 3, '2026-11-29': 6, '2026-11-28': 1 });
  assert.deepEqual(mergeProgressDays(null, fresh, '2026-11-02'), { '2026-11-29': 5, '2026-11-28': 1 });
});
