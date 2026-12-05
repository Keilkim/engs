import test from 'node:test';
import assert from 'node:assert/strict';
import { createPositionRecorder, isFinishedVideo, latestPosition, navigationBookmark, readingProgress, resumeTarget } from './resumePosition.js';

const at = (iso, position) => ({ ...position, savedAt: iso });

test('Home hands off an exact bookmark only for the active account and requested source', () => {
  const position = { kind: 'video', time: 598, duration: 600 };
  const handoff = { userId: 'A', sourceId: 42, position };
  assert.deepEqual(navigationBookmark(handoff, 'A', '42'), position);
  assert.equal(navigationBookmark(handoff, 'B', '42'), null);
  assert.equal(navigationBookmark(handoff, 'A', '37'), null);
  assert.equal(navigationBookmark(handoff, null, '42'), null);
  assert.equal(navigationBookmark({ ...handoff, position: { kind: 'video', time: -1 } }, 'A', '42'), null);
});

test('the more recently saved of the bookmark and the automatic position wins', () => {
  const bookmark = at('2026-11-20T10:00:00Z', { kind: 'video', time: 30 });
  const position = at('2026-11-27T10:00:00Z', { kind: 'video', time: 300 });
  assert.equal(latestPosition(bookmark, position), position);
  // A bookmark saved after the last automatic save wins in turn.
  const newer = at('2026-11-28T09:00:00Z', { kind: 'video', time: 45 });
  assert.equal(latestPosition(newer, position), newer);
  // Unknown save times count as oldest; a tie keeps the first candidate.
  assert.equal(latestPosition({ kind: 'video', time: 5 }, position), position);
  assert.equal(latestPosition(bookmark, { ...bookmark, time: 99 }), bookmark);
  assert.equal(latestPosition(null, undefined), null);
});

test('a video watched to its last seconds counts as finished and starts over', () => {
  assert.equal(isFinishedVideo({ kind: 'video', time: 595, duration: 600 }), true);
  assert.equal(isFinishedVideo({ kind: 'video', time: 590, duration: 600 }), false);
  // A short clip's tail shrinks with it: 10 seconds into a 20-second clip is not the end.
  assert.equal(isFinishedVideo({ kind: 'video', time: 10, duration: 20 }), false);
  assert.equal(isFinishedVideo({ kind: 'video', time: 19.5, duration: 20 }), true);
  // Without a known length nothing is assumed finished.
  assert.equal(isFinishedVideo({ kind: 'video', time: 5000 }), false);

  assert.equal(resumeTarget({ kind: 'video', time: 598, duration: 600 }), null);
  assert.deepEqual(resumeTarget({ kind: 'video', time: 120.5, duration: 600 }), { kind: 'video', time: 120.5 });
  assert.equal(resumeTarget({ kind: 'video', time: 0 }), null);
  assert.deepEqual(resumeTarget({ kind: 'document', page: 3, y: 41, pages: 9, seen: 70 }), { kind: 'document', page: 3, y: 41 });
  assert.equal(resumeTarget(null), null);
});

test('progress comes from the remembered position, and is unknown without a length', () => {
  assert.equal(readingProgress({ kind: 'video', time: 150, duration: 600 }), 0.25);
  assert.equal(readingProgress({ kind: 'video', time: 597, duration: 600 }), 1);
  assert.equal(readingProgress({ kind: 'video', time: 150 }), null);
  // Page 3 of 4 (0-based 2) scrolled halfway: (2 + 0.5) / 4.
  assert.equal(readingProgress({ kind: 'document', page: 2, y: 30, seen: 50, pages: 4 }), 0.625);
  // A page that fits the screen is seen whole: the last page reads as done.
  assert.equal(readingProgress({ kind: 'document', page: 3, y: 0, seen: 100, pages: 4 }), 1);
  assert.equal(readingProgress({ kind: 'document', page: 2, y: 30 }), null);
  assert.equal(readingProgress(undefined), null);
});

function clock() {
  let time = 0;
  const timers = new Map();
  let next = 1;
  return {
    now: () => time,
    schedule: (callback, ms) => { const id = next++; timers.set(id, { at: time + ms, callback }); return id; },
    cancel: id => timers.delete(id),
    advance(ms) {
      time += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= time) { timers.delete(id); timer.callback(); }
      }
    },
    pending: () => timers.size,
  };
}

test('positions are written at most once per interval while moving, then once more when they settle', () => {
  const c = clock();
  const saved = [];
  const recorder = createPositionRecorder({ save: p => saved.push(p.time), interval: 10000, ...c });
  recorder.note({ kind: 'video', time: 1 });
  assert.deepEqual(saved, [1]); // The first spot is written at once.
  for (let t = 2; t <= 9; t += 1) { c.advance(1000); recorder.note({ kind: 'video', time: t }); }
  assert.deepEqual(saved, [1]);
  c.advance(2000); // The trailing write lands the latest spot.
  assert.deepEqual(saved, [1, 9]);
  assert.equal(c.pending(), 0);
});

test('flush writes the pending spot right away, and an unchanged spot is never written twice', () => {
  const c = clock();
  const saved = [];
  const recorder = createPositionRecorder({ save: p => saved.push(p.time), interval: 10000, ...c });
  recorder.note({ kind: 'video', time: 3 });
  c.advance(500);
  recorder.note({ kind: 'video', time: 4 });
  recorder.flush(); // e.g. pause or the tab going to the background
  assert.deepEqual(saved, [3, 4]);
  assert.equal(c.pending(), 0);
  recorder.flush();
  c.advance(20000);
  recorder.note({ kind: 'video', time: 4 });
  assert.deepEqual(saved, [3, 4]);
  recorder.note(null);
  recorder.dispose();
  assert.deepEqual(saved, [3, 4]);
});
