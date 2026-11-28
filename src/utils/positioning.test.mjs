import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('./positioning.ts', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'node',
});
const { placeAnchoredMenu } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

// 800px screen, 50px bottom bar → usable band is [12, 738].
const base = { viewportHeight: 800, bottomInset: 50, margin: 12, gap: 12 };

test('keeps the preferred side when the menu fits there', () => {
  const r = placeAnchoredMenu({ ...base, anchor: { top: 100, bottom: 120 }, menuHeight: 300, preferred: 'below' });
  assert.equal(r.placement, 'below');
  assert.equal(r.top, 132);
  assert.equal(r.detached, false);
});

test('flips above when a tall menu would run off the bottom', () => {
  // 250px below the word passed the old fixed "200px" check, but a 450px idiom
  // list does not fit there; it does fit above.
  const r = placeAnchoredMenu({ ...base, anchor: { top: 480, bottom: 500 }, menuHeight: 450, preferred: 'below' });
  assert.equal(r.placement, 'above');
  assert.equal(r.top, 480 - 12 - 450);
  assert.ok(r.top >= 12);
  assert.equal(r.detached, false);
});

test('caps height to the roomier side when neither side fits', () => {
  const r = placeAnchoredMenu({ ...base, anchor: { top: 380, bottom: 400 }, menuHeight: 900, preferred: 'below' });
  // below: 738 - 412 = 326, above: 368 - 12 = 356 → above wins, body scrolls.
  assert.equal(r.placement, 'above');
  assert.equal(r.maxHeight, 356);
  assert.equal(r.top, 12);
  assert.equal(r.detached, false);
});

test('never leaves the screen even when squeezed below minHeight', () => {
  // Huge anchor (zoomed in): almost no room either side → overlap the anchor
  // but stay on screen, and report that the arrow no longer points at it.
  const r = placeAnchoredMenu({ ...base, anchor: { top: 40, bottom: 720 }, menuHeight: 400, preferred: 'below' });
  assert.equal(r.maxHeight, 160);
  assert.ok(r.top >= 12);
  assert.ok(r.top + Math.min(400, r.maxHeight) <= 738);
  assert.equal(r.detached, true);
});

test('a loading menu picks the side its content will need, not the loader size', () => {
  // 226px below the word: the 110px loader fits, but the answer will not.
  const r = placeAnchoredMenu({ ...base, anchor: { top: 480, bottom: 500 }, menuHeight: 110, sideHeight: 260, preferred: 'below' });
  assert.equal(r.placement, 'above');
  // Top and height still follow the real (loader) height, hugging the word.
  assert.equal(r.top, 480 - 12 - 110);
  assert.equal(r.detached, false);
});

test('a latched side holds when the content grows past it; the body scrolls', () => {
  // Opened below; a 450px idiom list arrives. Unlatched it would flip above.
  const r = placeAnchoredMenu({ ...base, anchor: { top: 480, bottom: 500 }, menuHeight: 450, preferred: 'below', lockedPlacement: 'below' });
  assert.equal(r.placement, 'below');
  assert.equal(r.top, 512);
  assert.equal(r.maxHeight, 738 - 512);
  assert.equal(r.detached, false);
});

test('a latched side is abandoned only when it has less than minHeight of room', () => {
  // The word was dragged near the bottom: 96px below, so staying would cover it.
  const r = placeAnchoredMenu({ ...base, anchor: { top: 610, bottom: 630 }, menuHeight: 300, preferred: 'below', lockedPlacement: 'below' });
  assert.equal(r.placement, 'above');
  assert.equal(r.top, 610 - 12 - 300);
  assert.equal(r.detached, false);
});
