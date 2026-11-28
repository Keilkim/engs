import test from 'node:test';
import assert from 'node:assert/strict';
import { CORRECT_HOLD_MS, feedbackFor, practiceKeyAction, resultAnnouncement, SELF_HOLD_MS } from './practiceFeedback.js';

test('a self-check says the learner decided, and stays long enough to be undone', () => {
  const self = feedbackFor({ correct: true, type: 'self' });
  assert.equal(self.heading, '맞혔다고 체크했어요');
  assert.equal(self.undoable, true);
  assert.equal(self.study, false);
  assert.equal(self.holdMs, SELF_HOLD_MS);
  assert.ok(SELF_HOLD_MS > CORRECT_HOLD_MS);
  const missed = feedbackFor({ correct: false, type: 'self' });
  assert.equal(missed.undoable, true);
  assert.equal(missed.study, true);
  assert.equal(missed.holdMs, null, 'a wrong answer waits for a tap');
});

test('answers the app checked keep the quick auto-advance and cannot be undone', () => {
  for (const type of ['choice', 'speech', 'typed']) {
    const feedback = feedbackFor({ correct: true, type });
    assert.equal(feedback.heading, '맞았어요!');
    assert.equal(feedback.undoable, false);
    assert.equal(feedback.holdMs, CORRECT_HOLD_MS);
  }
  assert.notEqual(feedbackFor({ correct: true, type: 'speech' }).detail, feedbackFor({ correct: true, type: 'choice' }).detail);
  for (const type of ['choice', 'forgot']) {
    const feedback = feedbackFor({ correct: false, type });
    assert.equal(feedback.study, true);
    assert.equal(feedback.undoable, false, 'the answer was already shown: no taking it back');
  }
});

const press = (key, extra = {}) => ({ key, repeat: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false, target: null, ...extra });
const at = (step, extra = {}) => ({ step, choiceCount: 0, settingsOpen: false, busy: false, ...extra });

test('number keys pick only an offered meaning', () => {
  assert.deepEqual(practiceKeyAction(press('2'), at('choice', { choiceCount: 2 })), { type: 'pick', index: 1 });
  assert.equal(practiceKeyAction(press('3'), at('choice', { choiceCount: 2 })), null);
  assert.equal(practiceKeyAction(press('1'), at('question')), null);
  // A focused button does nothing with a digit, so the pick still applies.
  assert.deepEqual(practiceKeyAction(press('1', { target: 'control' }), at('choice', { choiceCount: 2 })), { type: 'pick', index: 0 });
});

test('Space and Enter take the main step, except where a control or choosing owns them', () => {
  for (const step of ['question', 'revealed', 'feedback']) {
    assert.deepEqual(practiceKeyAction(press('Enter'), at(step)), { type: 'primary' });
    assert.deepEqual(practiceKeyAction(press(' '), at(step)), { type: 'primary' });
  }
  assert.equal(practiceKeyAction(press('Enter'), at('choice', { choiceCount: 2 })), null);
  assert.equal(practiceKeyAction(press('Enter', { target: 'control' }), at('question')), null);
  assert.equal(practiceKeyAction(press('Enter', { repeat: true }), at('feedback')), null, 'a held key does not skip cards');
});

test('typing, shortcuts with modifiers and busy moments are left alone', () => {
  assert.equal(practiceKeyAction(press('1', { target: 'field' }), at('choice', { choiceCount: 2 })), null);
  assert.equal(practiceKeyAction(press('Enter', { target: 'field' }), at('question')), null);
  assert.equal(practiceKeyAction(press('Escape', { target: 'field' }), at('question')), null);
  assert.equal(practiceKeyAction(press('1', { metaKey: true }), at('choice', { choiceCount: 2 })), null);
  assert.equal(practiceKeyAction(press('Enter', { isComposing: true }), at('question')), null);
  assert.equal(practiceKeyAction(press('Enter'), at('question', { busy: true })), null);
});

test('Esc closes the open settings first, then pauses (not in the middle of feedback)', () => {
  assert.deepEqual(practiceKeyAction(press('Escape'), at('question', { settingsOpen: true })), { type: 'close-settings' });
  assert.deepEqual(practiceKeyAction(press('Escape'), at('revealed')), { type: 'pause' });
  assert.equal(practiceKeyAction(press('Escape'), at('feedback')), null);
});

test('resultAnnouncement: the verdict, the answer and what happens next; nothing without a result', () => {
  assert.equal(resultAnnouncement(null, '회복력 있는'), '');
  assert.equal(resultAnnouncement({ correct: true, type: 'choice' }, '회복력 있는'),
    '맞았어요! 정답: 회복력 있는. 잠시 후 다음 카드로 넘어가요.');
  assert.match(resultAnnouncement({ correct: false, type: 'choice' }, '회복력 있는'), /^앗, 이 뜻이었어요! 정답: 회복력 있는\. 화면 아무 곳이나/);
  assert.equal(resultAnnouncement({ correct: true, type: 'self' }, ''), '맞혔다고 체크했어요. 잠시 후 다음 카드로 넘어가요.');
});
