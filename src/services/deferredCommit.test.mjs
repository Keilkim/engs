import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeferredCommits, flushDeferredCommits } from './deferredCommit.js';

function fakeTimers() {
  const timers = new Map();
  let next = 1;
  return {
    setTimer: (fn) => { const id = next++; timers.set(id, fn); return id; },
    clearTimer: (id) => timers.delete(id),
    fire: () => { const fns = [...timers.values()]; timers.clear(); fns.forEach(fn => fn()); },
    count: () => timers.size,
  };
}

test('a commit waits for the window, then runs once', async () => {
  const timers = fakeTimers();
  const commits = createDeferredCommits(timers);
  let runs = 0;
  commits.schedule('a', { commit: () => { runs += 1; } });
  assert.equal(runs, 0);
  assert.equal(commits.has('a'), true);
  timers.fire();
  await commits.flush();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runs, 1);
  assert.equal(commits.has('a'), false);
  assert.equal(await commits.commitNow('a'), false);
  assert.equal(runs, 1);
});

test('undo cancels the commit and restores', async () => {
  const timers = fakeTimers();
  const commits = createDeferredCommits(timers);
  const events = [];
  commits.schedule('a', { commit: () => events.push('commit'), undo: () => events.push('undo') });
  assert.equal(commits.undo('a'), true);
  assert.equal(timers.count(), 0);
  await commits.flush();
  assert.deepEqual(events, ['undo']);
  assert.equal(commits.undo('a'), false);
});

test('flush commits everything pending (leaving the page), and a failing commit never rejects', async () => {
  const commits = createDeferredCommits(fakeTimers());
  const done = [];
  commits.schedule('a', { commit: () => done.push('a') });
  commits.schedule('b', { commit: async () => { done.push('b'); throw new Error('offline'); } });
  await commits.flush();
  assert.deepEqual(done.sort(), ['a', 'b']);
  assert.equal(commits.has('a') || commits.has('b'), false);
});

test('scheduling the same key again commits the earlier one first', async () => {
  const commits = createDeferredCommits(fakeTimers());
  const done = [];
  commits.schedule('a', { commit: () => done.push(1) });
  commits.schedule('a', { commit: () => done.push(2) });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(done, [1]);
  await commits.flush();
  assert.deepEqual(done, [1, 2]);
});

test('holding stops the window; letting go runs only what was left of it', async () => {
  const scheduled = [];
  let clock = 0;
  const commits = createDeferredCommits({
    delay: 5000,
    now: () => clock,
    setTimer: (fn, ms) => { scheduled.push({ fn, ms, live: true }); return scheduled.length - 1; },
    clearTimer: id => { if (scheduled[id]) scheduled[id].live = false; },
  });
  let runs = 0;
  commits.schedule('a', { commit: () => { runs += 1; } });
  clock = 4000;
  commits.hold('a', true);
  assert.equal(scheduled[0].live, false);
  clock = 60000; // read for a long while: still waiting
  assert.equal(commits.has('a'), true);
  commits.hold('a', false);
  assert.equal(scheduled[1].ms, 1000);
  scheduled[1].fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runs, 1);
  commits.hold('a', true); // nothing waiting: a no-op
  assert.equal(scheduled.length, 2);
});

test('flushDeferredCommits runs what every screen still has waiting (signing out)', async () => {
  const first = createDeferredCommits(fakeTimers());
  const second = createDeferredCommits(fakeTimers());
  const done = [];
  first.schedule('a', { commit: () => done.push('a') });
  second.schedule('b', { commit: () => done.push('b') });
  second.schedule('c', { commit: () => done.push('c'), undo: () => done.push('undo c') });
  second.undo('c');
  await flushDeferredCommits();
  assert.deepEqual(done.sort(), ['a', 'b', 'undo c']);
  assert.equal(first.has('a') || second.has('b'), false);
  await flushDeferredCommits();
  assert.equal(done.length, 3);
});
