import test from 'node:test';
import assert from 'node:assert/strict';
import { createReadingPositionStore, LOCAL_POSITION_LIMIT } from './readingPositionStore.js';
import { READING_BOOKMARK_TYPE } from '../utils/readingBookmark.js';

function memoryCache() {
  const data = new Map();
  return {
    data,
    read: (userId, name, fallback) => (data.has(`${userId}:${name}`) ? structuredClone(data.get(`${userId}:${name}`)) : fallback),
    write: (userId, name, value) => { data.set(`${userId}:${name}`, structuredClone(value)); },
  };
}

function fixture({ start = Date.parse('2026-11-28T00:00:00Z') } = {}) {
  const rows = [];
  const requests = [];
  let userId = 'a';
  let nextId = 1;
  let failure = false;
  let time = start;
  let gate = null;
  const cache = memoryCache();
  const store = createReadingPositionStore({
    cache,
    currentUserId: () => userId,
    now: () => new Date(time),
    captureScope: async () => ({ userId }),
    assertScope: scope => { if (scope.userId !== userId) throw new Error('Account changed'); },
    client: { from(table) {
      assert.equal(table, 'annotations');
      const filters = [];
      let operation = 'read', input;
      let range = null;
      return {
        select() { return this; },
        insert(value) { operation = 'insert'; input = value; return this; },
        update(value) { operation = 'update'; input = value; return this; },
        eq(key, value) { filters.push(row => String(row[key]) === String(value)); return this; },
        ilike(key, value) { filters.push(row => row[key]?.includes(value.replaceAll('%', ''))); return this; },
        order() { return this; }, limit() { return this; }, abortSignal() { return this; },
        range(from, to) { range = [from, to]; return this; },
        async then(resolve, reject) {
          try {
            requests.push(operation);
            if (gate) await gate;
            if (failure) throw new Error('offline');
            let matched = rows.filter(row => filters.every(filter => filter(row)));
            if (operation === 'insert') {
              const row = { ...input, id: nextId++ };
              rows.push(row);
              matched = [row];
            } else if (operation === 'update') matched.forEach(row => Object.assign(row, input));
            else matched = [...matched].reverse();
            if (range) matched = matched.slice(range[0], range[1] + 1);
            resolve({ data: structuredClone(matched), error: null });
          } catch (error) { reject(error); }
        },
      };
    } },
  });
  return {
    store, rows, requests, cache,
    switchUser: value => { userId = value; },
    fail: (value = true) => { failure = value; },
    tick: ms => { time += ms; },
    hold() { let open; gate = new Promise(resolve => { open = resolve; }); return () => { gate = null; open(); }; },
  };
}

test('a saved position reloads, keeps one row per source, and never touches the bookmark row', async () => {
  const f = fixture();
  f.rows.push({ id: 99, source_id: 1, user_id: 'a', type: 'highlight',
    ai_analysis_json: JSON.stringify({ type: READING_BOOKMARK_TYPE, kind: 'video', time: 12 }), created_at: '2026-11-01T00:00:00Z' });
  assert.equal(await f.store.load(1), null);
  await f.store.save(1, { kind: 'video', time: 72.5, duration: 600 });
  f.tick(10000);
  await f.store.save(1, { kind: 'video', time: 110, duration: 600 });
  const own = f.rows.filter(row => row.id !== 99);
  assert.equal(own.length, 1);
  assert.equal(own[0].selection_rect, null);
  assert.equal(own[0].selected_text, null);
  assert.equal(JSON.parse(f.rows.find(row => row.id === 99).ai_analysis_json).time, 12);
  f.cache.data.clear(); // Another device: only the server copy.
  assert.deepEqual(await f.store.load(1), { kind: 'video', time: 110, duration: 600, savedAt: '2026-11-28T00:00:10.000Z' });
});

test('the local copy is written before any request, and stands in while offline', async () => {
  const f = fixture();
  f.fail();
  const saving = f.store.save(1, { kind: 'document', page: 2, y: 40, seen: 80, pages: 5 });
  assert.deepEqual(f.store.peekAll()['1'], { kind: 'document', page: 2, y: 40, seen: 80, pages: 5, savedAt: '2026-11-28T00:00:00.000Z' });
  await saving; // Never rejects.
  assert.equal(f.rows.length, 0);
  assert.equal((await f.store.load(1)).page, 2);
  assert.equal((await f.store.loadAll())['1'].page, 2);
});

test('whichever copy was saved last wins, local or server', async () => {
  const f = fixture();
  await f.store.save(1, { kind: 'video', time: 30 });
  // Another device moved on later: its server copy is newer than this browser's.
  f.rows[0].ai_analysis_json = JSON.stringify({ type: 'reading_position', kind: 'video', time: 400 });
  f.rows[0].created_at = '2026-11-28T05:00:00Z';
  assert.equal((await f.store.load(1)).time, 400);
  assert.equal((await f.store.loadAll())['1'].time, 400);
  // This browser saves later still, while the server is unreachable.
  f.fail();
  f.tick(6 * 3600 * 1000);
  await f.store.save(1, { kind: 'video', time: 20 });
  assert.equal((await f.store.load(1)).time, 20);
});

test('positions noted while a write is in flight collapse into the newest', async () => {
  const f = fixture();
  await f.store.save(1, { kind: 'video', time: 1 });
  f.requests.length = 0;
  const release = f.hold();
  const writes = [2, 3, 4].map(time => f.store.save(1, { kind: 'video', time }));
  release();
  await Promise.all(writes);
  assert.deepEqual(f.requests, ['update', 'update']); // The first, then only the newest.
  assert.equal(JSON.parse(f.rows[0].ai_analysis_json).time, 4);
});

test('positions stay with their account, locally and on the server', async () => {
  const f = fixture();
  await f.store.save(1, { kind: 'video', time: 50 });
  f.switchUser('b');
  assert.equal(await f.store.load(1), null);
  assert.deepEqual(await f.store.loadAll(), {});
  await f.store.save(1, { kind: 'video', time: 7 });
  f.switchUser('a');
  assert.equal((await f.store.load(1)).time, 50);
  assert.deepEqual(f.rows.map(row => row.user_id).sort(), ['a', 'b']);
});

test('invalid positions are not saved, and the local copy keeps only the most recent sources', async () => {
  const f = fixture();
  assert.equal(await f.store.save(1, { kind: 'video', time: -3 }), null);
  assert.equal(await f.store.save(1, { kind: 'document', page: 1.5, y: 0 }), null);
  assert.equal(f.rows.length, 0);
  f.fail();
  for (let id = 1; id <= LOCAL_POSITION_LIMIT + 5; id += 1) {
    f.tick(1000);
    await f.store.save(id, { kind: 'video', time: id });
  }
  const kept = Object.keys(f.store.peekAll());
  assert.equal(kept.length, LOCAL_POSITION_LIMIT);
  assert.equal(kept.includes('1'), false);
  assert.equal(kept.includes(String(LOCAL_POSITION_LIMIT + 5)), true);
});
