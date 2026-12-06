import test from 'node:test';
import assert from 'node:assert/strict';
import { largePdfWarning, pdfProxyMessage, withPdfText, failedOcrPageIndices, mergeOcrRetry, assertOcrRan } from './importRules.js';
import { parseSrt } from '../../utils/srt.js';

test('local SRT import preserves real timestamps, numeric dialogue and multiline captions', () => {
  const result = parseSrt('\ufeff1\r\n00:00:08,001 --> 00:00:09,880\r\n42\r\n\r\n2\r\n00:00:03,050 --> 00:00:04,600\r\nAre\r\n<i>you ready?</i>\r\n');
  assert.equal(result.source, 'manual');
  assert.deepEqual(result.segments, [
    { id: 0, start: 3.05, end: 4.6, text: 'Are you ready?' },
    { id: 1, start: 8.001, end: 9.88, text: '42' },
  ]);
  assert.throws(() => parseSrt('Plain text'), /SRT/);
  assert.throws(() => parseSrt('00:01:00,000 --> 00:00:10,000\nHello'), /시간/);
});

test('large PDFs get the same warning wherever they come from', () => {
  assert.equal(largePdfWarning(30), '');
  assert.match(largePdfWarning(31), /31페이지/);
});

test('proxy failures become specific messages instead of a silent screenshot', () => {
  assert.match(pdfProxyMessage(413, { size: 6 * 1024 * 1024 }), /약 6MB/);
  assert.match(pdfProxyMessage(413), /파일 올리기/);
  assert.equal(pdfProxyMessage(429, { error: '한도 초과' }), '한도 초과');
  assert.match(pdfProxyMessage(502), /가져오지 못했어요/);
});

test('PDF text is attached per page and an overview remembers the full length', () => {
  const ocr = { pages: [{ pageIndex: 0, words: [] }, { pageIndex: 1, words: [] }] };
  const out = withPdfText(ocr, { texts: ['First page', ''], totalPages: 12 });
  assert.equal(out.pages[0].text, 'First page');
  assert.equal('text' in out.pages[1], false);
  assert.equal(out.sourcePageCount, 12);
  assert.equal('sourcePageCount' in withPdfText(ocr, { texts: [], totalPages: 2 }), false);
});

test('only pages whose OCR threw are retried, and retries keep the PDF text', () => {
  const ocr = { pages: [
    { pageIndex: 0, words: [{ text: 'ok' }] },
    { pageIndex: 1, words: [], failed: true, text: 'layer' },
    { pageIndex: 2, words: [] },
  ] };
  assert.deepEqual(failedOcrPageIndices(ocr), [1]);
  const merged = mergeOcrRetry(ocr, [1], { pages: [{ pageIndex: 0, words: [{ text: 'fixed' }] }] });
  assert.deepEqual(merged.pages[1], { pageIndex: 1, words: [{ text: 'fixed' }], text: 'layer' });
  assert.equal(merged.pages[0], ocr.pages[0]);
  assert.deepEqual(failedOcrPageIndices(merged), []);
});

test('OCR that threw on every page fails the import; a text-free page does not', () => {
  assert.throws(() => assertOcrRan({ pages: [{ words: [], failed: true }] }), /글자 인식을 시작하지 못했어요/);
  assert.doesNotThrow(() => assertOcrRan({ pages: [{ words: [] }] }));
  assert.doesNotThrow(() => assertOcrRan({ pages: [{ words: [], failed: true }, { words: [] }] }));
});
