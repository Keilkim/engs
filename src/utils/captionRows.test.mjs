import test from 'node:test';
import assert from 'node:assert/strict';
import { captionWordTimings, reelSentenceBounds, studyCaptionRows } from './captionRows.js';
import { lineStepTime, segmentIndexAt } from './captionSteps.js';

const cue = (start, end, text, words) => ({ start, end, text, words });
const whisper = segments => studyCaptionRows({ source: 'whisper', segments });
const reel = [
  cue(0, 2.6, 'So that means that the only solution to not going bankrupt'),
  cue(2.6, 4.3, 'is superintelligence robots.', [
    { word: 'is', start: 2.6, end: 2.8 },
    { word: 'superintelligence', start: 2.8, end: 3.8 },
    { word: 'robots', start: 3.8, end: 4.3 },
  ]),
  cue(4.5, 7, 'Even if you deleted all of the fraud and waste,'),
  cue(7, 9, 'would you have a sound economy in the future'),
  cue(9.1, 10.8, 'in America or Europe?'),
  cue(11, 14, 'The answer is no, because the birth rate has been too low.'),
];

test('the six Reel cues form three seekable sentences without changing stored captions', () => {
  const original = structuredClone(reel);
  const rows = whisper(reel);
  assert.deepEqual(rows.map(r => [r.start, r.end, r.sourceSegmentIndex, r.text]), [
    [0, 4.3, 0, reel[0].text + ' ' + reel[1].text],
    [4.5, 10.8, 2, reel.slice(2, 5).map(c => c.text).join(' ')],
    [11, 14, 5, reel[5].text],
  ]);
  assert.equal(segmentIndexAt(rows, 2.6), 0);
  assert.equal(segmentIndexAt(rows, 9.1), 1);
  assert.equal(lineStepTime(rows, 2, 1), 4.5);
  assert.equal(lineStepTime(rows, 9.1, -1), 4.5);
  assert.deepEqual(reel, original);
  assert.deepEqual(rows[0].wordTimings.at(-1),
    { word: 'robots', start: 3.8, end: 4.3, index: 2, sourceSegmentIndex: 1 });
  assert.equal(rows[0].wordTimings[0].start, undefined);
});

test('an unaligned or repeated token cannot shift the next cue, even after punctuation', () => {
  const rows = whisper([
    cue(0, 1, 'I thought,', [{ word: 'I', start: 0, end: 0.5 }]),
    cue(1, 2, '"I really did."', [
      { word: 'I', start: 1.05, end: 1.2 },
      { word: 'really', start: 1.2, end: 1.7 },
      { word: 'did', start: 1.7, end: 2 },
    ]),
    cue(2, 3, 'That is all!'),
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].wordTimings.map(w => [w.word, w.start, w.index]), [
    ['I', 0, 0], ['thought', 0.5, 1], ['I', 1.05, 0], ['really', 1.2, 1], ['did', 1.7, 2],
  ]);
});

test('keep speaker changes, music, pauses and long runs apart, but join titles', () => {
  const lines = whisper([
    cue(0, 1, 'Ask Dr.'), cue(1, 2, 'Smith'),
    cue(2, 3, '>> go ahead'), cue(3, 4, 'Joe: wait'), cue(4, 5, '[music]'),
    cue(5, 6, 'we should'), cue(8, 9, 'try this'), cue(9, 27, 'one more time'),
  ]);
  assert.deepEqual(lines.map(row => row.text),
    ['Ask Dr. Smith', '>> go ahead', 'Joe: wait', '[music]', 'we should', 'try this', 'one more time']);
});

test('authored cues keep their original timing and untimed generated words do not invent a clock', () => {
  for (const source of ['youtube', 'manual']) {
    assert.equal(studyCaptionRows({ source, segments: reel }), reel);
  }
  const rows = studyCaptionRows({ source: 'gemini', segments: reel.slice(2) });
  assert.equal(rows.length, 2);
  assert.ok(rows[0].wordTimings.every(w => w.start == null));
  assert.deepEqual(captionWordTimings(rows[1], true), []);
  assert.equal(captionWordTimings(cue(0, 2, 'Hi there.'), false)[1].start, 1);
  assert.deepEqual(studyCaptionRows(null), []);
});

test('old Reel review scenes expand in both directions only when the original cue matches', () => {
  const captions = { source: 'whisper', segments: reel };
  assert.deepEqual(reelSentenceBounds(captions, 0, 0, 2.6), { start: 0, end: 4.3 });
  assert.deepEqual(reelSentenceBounds(captions, 3, 7, 9), { start: 4.5, end: 10.8 });
  assert.equal(reelSentenceBounds(captions, 3, 7.5, 9), null);
  assert.equal(reelSentenceBounds(captions, 6, 11, 12), null);
  assert.equal(reelSentenceBounds({ ...captions, source: 'manual' }, 3, 7, 9), null);
});
