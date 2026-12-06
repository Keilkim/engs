import test from 'node:test';
import assert from 'node:assert/strict';
import { nextCaptionPollMs, segmentIndexAt, lineStepTime, followAfterView, RESTART_GRACE_SEC } from './captionSteps.js';

const rows = [{ start: 1, end: 4 }, { start: 5, end: 9 }, { start: 9, end: 14 }];

test('segmentIndexAt: the right-most started line; gaps keep the previous one', () => {
  assert.equal(segmentIndexAt(rows, 0), -1);
  assert.equal(segmentIndexAt(rows, 1), 0);
  assert.equal(segmentIndexAt(rows, 4.5), 0);
  assert.equal(segmentIndexAt(rows, 9), 2);
  assert.equal(segmentIndexAt(rows, 99), 2);
  assert.equal(segmentIndexAt([], 3), -1);
  assert.equal(segmentIndexAt(rows, undefined), -1);
});

test('lineStepTime: → goes to the next line, none after the last', () => {
  assert.equal(lineStepTime(rows, 0, 1), 1);
  assert.equal(lineStepTime(rows, 2, 1), 5);
  assert.equal(lineStepTime(rows, 10, 1), null);
});

test('lineStepTime: ← goes to the previous line, or back to this line\'s start when well into it', () => {
  assert.equal(lineStepTime(rows, 5.5, -1), 1);
  assert.equal(lineStepTime(rows, 5 + RESTART_GRACE_SEC + 0.5, -1), 5);
  assert.equal(lineStepTime(rows, 1.5, -1), 1);
  assert.equal(lineStepTime(rows, 0, -1), null);
  assert.equal(lineStepTime([], 3, 1), null);
});

test('followAfterView: follows again only after the line left the view and came back', () => {
  let state = { paused: true, away: false };
  // Just paused: the playing line is still on screen, so it stays paused.
  state = followAfterView(state, true);
  assert.deepEqual(state, { paused: true, away: false });
  state = followAfterView(state, false);
  assert.deepEqual(state, { paused: true, away: true });
  state = followAfterView(state, true);
  assert.deepEqual(state, { paused: false, away: false });
  assert.deepEqual(followAfterView({ paused: false, away: true }, false), { paused: false, away: false });
});

test('the player samples real sentence starts and ends at the active playback rate', () => {
  const lines = [{ start: 1, end: 2 }, { start: 4, end: 5 }];
  assert.equal(nextCaptionPollMs(lines, 0.875, 1), 125);
  assert.equal(nextCaptionPollMs(lines, 1.9375, 0.5), 125);
  assert.equal(nextCaptionPollMs(lines, 3.999, 1), 16);
  assert.equal(nextCaptionPollMs(lines, 2.5, 1), 200);
  assert.equal(nextCaptionPollMs([], 0, 1), 200);
});
