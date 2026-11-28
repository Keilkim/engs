import test from 'node:test';
import assert from 'node:assert/strict';
import {
  rubberband, unrubberband, rubberbandClamp, unrubberbandClamp, project, decayStep,
  springStep, resistScale, unresistScale, releaseVelocity,
} from './gesturePhysics.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('rubber band follows at 0.55 near the edge and never passes the viewport size', () => {
  close(rubberband(1, 400) / 1, 0.55, 1e-2);
  assert.ok(rubberband(10000, 400) < 400);
  assert.equal(rubberband(0, 400), 0);
  close(rubberband(-50, 400), -rubberband(50, 400));
});

test('rubber band inverses round-trip', () => {
  for (const over of [-300, -20, 0, 5, 120, 900]) close(unrubberband(rubberband(over, 375), 375), over, 1e-6);
  for (const raw of [-500, -40, 0, 30, 100, 260]) close(unrubberbandClamp(rubberbandClamp(raw, -100, 100, 375), -100, 100, 375), raw, 1e-6);
  assert.equal(rubberbandClamp(50, -100, 100, 375), 50);
});

test('momentum decay travels exactly the projected distance', () => {
  let v = 1.2, x = 0;
  for (let i = 0; i < 2000; i++) { const s = decayStep(v, 16); x += s.distance; v = s.velocity; }
  close(x, project(1.2), 1);
  close(project(1), 499, 1);
});

test('critically damped spring settles on target without overshoot from rest', () => {
  let x = 100, v = 0, min = Infinity;
  for (let i = 0; i < 120; i++) { ({ x, v } = springStep(x, v, 0, 16)); min = Math.min(min, x); }
  assert.ok(Math.abs(x) < 0.01);
  assert.ok(min >= -1e-9);
});

test('zoom past the limits is resisted and invertible', () => {
  assert.equal(resistScale(3, 1, 6), 3);
  assert.ok(resistScale(12, 1, 6) > 6 && resistScale(12, 1, 6) < 12);
  assert.ok(resistScale(0.5, 1, 6) < 1 && resistScale(0.5, 1, 6) > 0.5);
  for (const raw of [0.3, 0.8, 2, 7, 15]) close(unresistScale(resistScale(raw, 1, 6), 1, 6), raw, 1e-9);
});

test('release velocity ignores a finger that rested before lifting', () => {
  const samples = [{ t: 0, x: 0, y: 0 }, { t: 16, x: 16, y: 8 }, { t: 32, x: 32, y: 16 }];
  assert.deepEqual(releaseVelocity(samples, 40), { x: 1, y: 0.5 });
  assert.deepEqual(releaseVelocity(samples, 200), { x: 0, y: 0 });
  assert.deepEqual(releaseVelocity(samples.slice(0, 1), 20), { x: 0, y: 0 });
});
