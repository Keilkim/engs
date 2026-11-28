import test from 'node:test';
import assert from 'node:assert/strict';
import { createWheelPager, canScrollToward, wheelDeltaPx, PAGE_DELTA, QUIET_MS } from './wheelPaging.js';

// A trackpad flick: a few strong events, then a long tail of fading inertia.
const flick = (sign, start, count = 40) => Array.from({ length: count }, (_, i) => ({
  delta: sign * Math.max(1, 60 * Math.pow(0.9, i)), time: start + i * 16,
}));

test('one trackpad flick (with its inertia) turns exactly one page', () => {
  const feed = createWheelPager();
  const results = flick(1, 0).map(event => feed(event));
  assert.equal(results.filter(r => r === 'next').length, 1);
  assert.equal(results.filter(r => r === 'prev').length, 0);
});

test('small deltas add up to one turn; a pause starts a new gesture', () => {
  const feed = createWheelPager();
  assert.equal(feed({ delta: 20, time: 0 }), 'hold');
  assert.equal(feed({ delta: 20, time: 16 }), 'hold');
  assert.equal(feed({ delta: PAGE_DELTA, time: 32 }), 'next');
  assert.equal(feed({ delta: 80, time: 48 }), 'hold');
  // A second notch after a real pause turns again.
  assert.equal(feed({ delta: 100, time: 48 + QUIET_MS + 1 }), 'next');
});

test('turning back the other way is a new gesture at once', () => {
  const feed = createWheelPager();
  assert.equal(feed({ delta: 100, time: 0 }), 'next');
  assert.equal(feed({ delta: -100, time: 20 }), 'prev');
});

test('a gesture that scrolled the page never spills into a page turn', () => {
  const feed = createWheelPager();
  assert.equal(feed({ delta: 60, time: 0, scrollable: true }), 'scroll');
  assert.equal(feed({ delta: 60, time: 16, scrollable: true }), 'scroll');
  // The page reached its end mid-gesture: the rest of the flick is held, not a turn.
  assert.equal(feed({ delta: 60, time: 32 }), 'hold');
  assert.equal(feed({ delta: 60, time: 48 }), 'hold');
  // A fresh gesture at the end turns the page.
  assert.equal(feed({ delta: 100, time: 48 + QUIET_MS + 1 }), 'next');
});

test('a zero delta does nothing', () => {
  assert.equal(createWheelPager()({ delta: 0, time: 0 }), 'hold');
});

test('canScrollToward: room left in that direction', () => {
  const box = { scrollTop: 0, scrollHeight: 1000, clientHeight: 400 };
  assert.equal(canScrollToward(box, 10), true);
  assert.equal(canScrollToward(box, -10), false);
  assert.equal(canScrollToward({ ...box, scrollTop: 600 }, 10), false);
  assert.equal(canScrollToward({ ...box, scrollTop: 600 }, -10), true);
  // Content that fits (or a 1px rounding overflow) cannot scroll.
  assert.equal(canScrollToward({ scrollTop: 0, scrollHeight: 401, clientHeight: 400 }, 10), false);
  assert.equal(canScrollToward(null, 10), false);
  assert.equal(canScrollToward(box, 0), false);
});

test('wheelDeltaPx: lines and pages in px', () => {
  assert.equal(wheelDeltaPx(3, 1), 48);
  assert.equal(wheelDeltaPx(1, 2, 700), 700);
  assert.equal(wheelDeltaPx(-120, 0), -120);
  assert.equal(wheelDeltaPx(Number.NaN, 0), 0);
});
