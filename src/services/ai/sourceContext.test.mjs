import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPageContext, buildCaptionContext, sampleEvenly, fillAround, PAGE_CONTEXT_BUDGET } from './sourceContext.js';

const words = (text, y = 50) => text.split(' ').map((word, index, all) => ({ text: word, bbox: { y: y + (index / all.length) } }));
const page = n => ({ words: words(Array.from({ length: 200 }, (_, i) => `p${n}w${i}`).join(' ')) });
const pdf = count => ({ title: 'Doc', ocr_data: { pages: Array.from({ length: count }, (_, i) => page(i + 1)) } });

test('the page being read is sent even deep into a long PDF', () => {
  const context = buildPageContext(pdf(20), { page: 11 });
  assert.ok(context.length <= PAGE_CONTEXT_BUDGET);
  assert.match(context, /now reading p\.12\/20/);
  assert.match(context, /\[Doc, p\.12\/20\]\np12w0 /);
  assert.match(context, /p12w199/);
  // Neighbours on both sides, and excerpts reaching the last page.
  assert.match(context, /\[Doc, p\.13\/20\]/);
  assert.match(context, /\[Doc, p\.11\/20\]/);
  assert.match(context, /p\.20: p20w0/);
  assert.doesNotMatch(context, /\[Doc, p\.1\/20\]/);
});

test('a short document is sent whole', () => {
  const context = buildPageContext(pdf(2), { page: 0 });
  assert.match(context, /p1w199/);
  assert.match(context, /p2w199/);
  assert.doesNotMatch(context, /excerpts/);
});

test('a single very long page keeps the part around the reading spot', () => {
  const lines = Array.from({ length: 4000 }, (_, i) => ({ text: `w${i}`, bbox: { y: (i / 4000) * 100 } }));
  const context = buildPageContext({ title: 'Web', ocr_data: { pages: [{ words: lines }] } }, { page: 0, y: 90 });
  assert.ok(context.length <= PAGE_CONTEXT_BUDGET);
  assert.match(context, / w3600 /);
  assert.doesNotMatch(context, / w100 /);
});

test('without a reading spot a long page is sampled from top to bottom, not cut at the head', () => {
  const lines = Array.from({ length: 4000 }, (_, i) => ({ text: `w${i}` }));
  const context = buildPageContext({ title: 'Web', ocr_data: { pages: [{ words: lines }] } }, { page: 0 });
  assert.ok(context.length <= PAGE_CONTEXT_BUDGET);
  assert.match(context, /w0 /);
  assert.match(context, /w3999/);
});

test('saved articles are sampled across the whole text', () => {
  const content = Array.from({ length: 300 }, (_, i) => `Paragraph ${i} ${'text '.repeat(20)}`).join('\n');
  const context = buildPageContext({ type: 'url', content }, {});
  assert.ok(context.length <= PAGE_CONTEXT_BUDGET);
  assert.match(context, /Paragraph 0 /);
  assert.match(context, /Paragraph 299 /);
});

test('a saved article on one line of HTML still fills the budget with its text', () => {
  const words = Array.from({ length: 4000 }, (_, i) => `w${i}`).join(' ');
  const context = buildPageContext({ type: 'url', content: `<article><p class="lead">${words}</p></article>` }, {});
  assert.ok(context.length <= PAGE_CONTEXT_BUDGET);
  assert.ok(context.length > PAGE_CONTEXT_BUDGET * 0.8, String(context.length));
  assert.doesNotMatch(context, /<|class=/);
  assert.match(context, /w0 /);
  assert.match(context, /w3999/);
  assert.equal(buildPageContext({ type: 'url', content: '<p>Tom &amp; Jerry</p><p>Next</p>' }, {}), 'Tom & Jerry\nNext');
});

test('the video overview reaches the last caption, whatever the caption length', () => {
  const stamp = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  for (const count of [150, 400, 900]) {
    const segments = Array.from({ length: count }, (_, i) => ({ start: i * 4, text: `caption number ${i} with some ordinary spoken words` }));
    const context = buildCaptionContext(segments, 30, { stamp });
    assert.ok(context.length <= 2500, `${count}: ${context.length}`);
    assert.match(context, new RegExp(`caption number ${count - 1} `));
    assert.match(context, /현재 위치\(2:00\)/);
    assert.match(context, /\[2:00\] caption number 30 /);
  }
});

test('even samples always include both ends and never exceed the budget', () => {
  const items = Array.from({ length: 100 }, (_, i) => `item ${i} ${'x'.repeat(i % 50)}`);
  const sample = sampleEvenly(items, 600, { pieceMax: 40 });
  assert.ok(sample.length <= 600);
  assert.match(sample, /^item 0\n/);
  assert.match(sample, /item 99 /);
});

test('the window keeps widening on the side that still fits', () => {
  const units = ['a', 'b', 'focus', 'x'.repeat(50), 'c'];
  assert.deepEqual(fillAround(units, 2, 12), [0, 1, 2]);
});

test('a PDF page is read from its own text layer, with OCR words as the fallback', () => {
  const source = { title: 'Doc', ocr_data: { pages: [
    { text: 'Exact  text\nfrom the PDF', words: words('Exaet tcxt frorn') },
    { words: words('scanned page words') },
  ] } };
  const context = buildPageContext(source, { page: 0 });
  assert.match(context, /\[Doc, p\.1\/2\]\nExact text from the PDF/);
  assert.doesNotMatch(context, /Exaet/);
  assert.match(context, /scanned page words/);
});

test('a long text-layer page without OCR words is still sent, sampled by line', () => {
  const text = Array.from({ length: 3000 }, (_, i) => `line${i} of the page`).join('\n');
  const context = buildPageContext({ title: 'Doc', ocr_data: { pages: [{ text, words: [] }] } }, { page: 0 });
  assert.ok(context.length <= PAGE_CONTEXT_BUDGET);
  assert.match(context, /line0 /);
  assert.match(context, /line2999 /);
});
