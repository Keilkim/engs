import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const owner = { userId: 'a', signal: new AbortController().signal };
let scope = owner;
let row;
let calls;
let switchOnRead;
let conflict;
let dayRows = [];
const mocks = {
  captureSessionScope: async () => scope,
  assertSessionScope: captured => { if (captured !== scope) throw new DOMException('Changed', 'AbortError'); },
  localDateString: () => '2026-10-30',
  supabase: { from(table) {
    const call = { table, filters: [], mutation: null };
    calls.push(call);
    const query = {
      select() { return query; }, abortSignal() { return query; }, maybeSingle() { return query; },
      in() { return query; }, order() { return query; }, not() { return query; },
      eq(key, value) { call.filters.push([key, value]); return query; },
      gte(key, value) { call.filters.push([`${key}>=`, value]); call.days = true; return query; },
      lte(key, value) { call.filters.push([`${key}<=`, value]); return query; },
      update(data) { call.mutation = 'update'; call.data = data; return query; },
      insert(data) { call.mutation = 'insert'; call.data = data; return query; },
      then(resolve) {
        if (call.days) return Promise.resolve({ data: dayRows, error: null }).then(resolve);
        if (!call.mutation) {
          if (switchOnRead) scope = { userId: 'b' };
          return Promise.resolve({ data: row ? { ...row } : null, error: null }).then(resolve);
        }
        if (conflict) {
          conflict = false;
          row = { id: 1, cards_reviewed: (row?.cards_reviewed || 0) + 1, cards_correct: (row?.cards_correct || 0) + 1 };
          return Promise.resolve({ data: null, error: call.mutation === 'insert' ? { code: '23505' } : null }).then(resolve);
        }
        row = { id: 1, ...row, ...call.data };
        return Promise.resolve({ data: { id: 1 }, error: null }).then(resolve);
      },
    };
    return query;
  } },
};
globalThis.__statsMocks = mocks;
const bundle = await build({ entryPoints: [fileURLToPath(new URL('./stats.js', import.meta.url))], bundle: true,
  write: false, format: 'esm', platform: 'node', plugins: [{ name: 'stats-boundaries', setup(builder) {
    builder.onResolve({ filter: /^(\.\/supabase|\.\/sessionScope\.js|\.\.\/utils\/dateUtils)$/ }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const { supabase, captureSessionScope, assertSessionScope, localDateString } = globalThis.__statsMocks;' }));
  } }] });
const { recordReviewStats, getUserStats, getWeeklyStats, getPracticeDays } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
delete globalThis.__statsMocks;
function reset() { scope = owner; row = null; calls = []; switchOnRead = false; conflict = false; dayRows = []; }

test('stats refuse a stale expected user before reading or writing', async () => {
  reset();
  await assert.rejects(recordReviewStats('b', true), { name: 'AbortError' });
  assert.equal(calls.length, 0);
});

test('an account change after the stats read prevents mutation', async () => {
  reset(); switchOnRead = true;
  await assert.rejects(recordReviewStats('a', true), { name: 'AbortError' });
  assert.equal(calls.some(call => call.mutation), false);
});

test('a simultaneous first review retries the unique insert and preserves both counts', async () => {
  reset(); conflict = true;
  await recordReviewStats('a', false);
  assert.equal(row.cards_reviewed, 2);
  assert.equal(row.cards_correct, 1);
  const update = calls.find(call => call.mutation === 'update');
  assert.ok(update.filters.some(([key, value]) => key === 'user_id' && value === 'a'));
});

test('a simultaneous existing-row update rereads instead of losing another review', async () => {
  reset(); row = { id: 1, cards_reviewed: 4, cards_correct: 3 }; conflict = true;
  await recordReviewStats('a', true);
  assert.equal(row.cards_reviewed, 6);
  assert.equal(row.cards_correct, 5);
  assert.ok(calls.filter(call => call.mutation).every(call => call.filters.some(([key]) => key === 'cards_reviewed')));
});

test('stats reads use the captured session account without an Auth server round trip', async () => {
  reset();
  // The supabase mock has no `auth`, so any getUser() call would throw here.
  await getUserStats();
  await getWeeklyStats();
  assert.ok(calls.length > 0);
  assert.ok(calls.every(call => call.filters.some(([key, value]) => key === 'user_id' && value === 'a')));
});

test('the gauges read two columns for one account and date range, as counts by date', async () => {
  reset(); dayRows = [{ date: '2026-11-28', cards_reviewed: 4 }, { date: '2026-11-29', cards_reviewed: null }];
  assert.deepEqual(await getPracticeDays('a', '2026-11-01', '2026-11-29'), { '2026-11-28': 4, '2026-11-29': 0 });
  const [call] = calls;
  assert.equal(call.table, 'user_stats');
  assert.deepEqual(call.filters, [['user_id', 'a'], ['date>=', '2026-11-01'], ['date<=', '2026-11-29']]);
  reset();
  await assert.rejects(getPracticeDays('b', '2026-11-01', '2026-11-29'), { name: 'AbortError' });
  assert.equal(calls.length, 0);
});
