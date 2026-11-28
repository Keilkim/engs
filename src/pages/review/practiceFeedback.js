// Pure rules for the moment after an answer and for the desktop keys (no React, no DOM).

// A right answer the app checked (a picked meaning, a matching spoken or typed answer) only needs a
// moment to sink in. A self-check stays a little longer, so a slip of the thumb can still be undone.
export const CORRECT_HOLD_MS = 1100;
export const SELF_HOLD_MS = 2600;

const CHECKED = {
  speech: '말한 표현이 저장한 표현과 같아요',
  typed: '입력한 표현이 저장한 표현과 같아요',
};

/**
 * What the feedback says and does for one result. It says who decided: the app ('맞았어요!')
 * or the learner ('맞혔다고 체크했어요'), as the finish screen does.
 * - study: a wrong answer dims the screen and waits for a tap, so the answer can be studied.
 * - holdMs: how long a right answer stays before moving on by itself (null: waits for a tap).
 * - undoable: a self-check can be taken back before it is recorded.
 */
export function feedbackFor(result) {
  const self = result?.type === 'self';
  if (result?.correct) {
    return self
      ? { heading: '맞혔다고 체크했어요', detail: '스스로 확인한 결과로 남겨요', prompt: '좋아요, 다음 카드로 넘어갈게요.',
        study: false, undoable: true, holdMs: SELF_HOLD_MS }
      : { heading: '맞았어요!', detail: CHECKED[result.type] || '기억이 하나 더 쌓였어요', prompt: '잘 기억하고 있네요!',
        study: false, undoable: false, holdMs: CORRECT_HOLD_MS };
  }
  return self
    ? { heading: '다시 볼 표현으로 체크했어요', detail: '정답을 한 번 더 눈에 담아요', prompt: '표시된 정답을 한 번 더 봐요.',
      study: true, undoable: true, holdMs: null }
    : { heading: '앗, 이 뜻이었어요!', detail: '괜찮아요, 한 번 더 눈에 담아요', prompt: '표시된 정답을 한 번 더 봐요.',
      study: true, undoable: false, holdMs: null };
}

/**
 * What a screen reader hears when an answer lands: who decided, the right answer, and what
 * comes next. Said by the practice screen's one always-present live region ('' clears it).
 */
export function resultAnnouncement(result, answer) {
  if (!result) return '';
  const feedback = feedbackFor(result);
  const next = feedback.study
    ? '화면 아무 곳이나 터치하거나 Enter 키를 누르면 다음 카드로 넘어가요.'
    : '잠시 후 다음 카드로 넘어가요.';
  const verdict = /[.!?]$/.test(feedback.heading) ? feedback.heading : `${feedback.heading}.`;
  return [verdict, answer ? `정답: ${answer}.` : '', next].filter(Boolean).join(' ');
}

/**
 * The practice action a key press asks for, or null to leave the key alone.
 * `key`: { key, repeat, altKey, ctrlKey, metaKey, isComposing, target } where target is
 * 'field' (typing goes there), 'control' (a focused button presses itself on Space/Enter) or null.
 * `state`: { step: 'question' | 'choice' | 'revealed' | 'feedback', choiceCount, settingsOpen, busy }.
 */
export function practiceKeyAction(key, state) {
  if (!key || key.altKey || key.ctrlKey || key.metaKey || key.isComposing || key.repeat || key.target === 'field') return null;
  if (state.busy) return null;
  if (key.key === 'Escape') {
    if (state.settingsOpen) return { type: 'close-settings' };
    return state.step === 'feedback' ? null : { type: 'pause' };
  }
  if (/^[1-9]$/.test(key.key)) {
    const index = Number(key.key) - 1;
    return state.step === 'choice' && index < state.choiceCount ? { type: 'pick', index } : null;
  }
  if (key.key === 'Enter' || key.key === ' ') {
    // Choosing between meanings has no main action: Enter must not mean "I don't know".
    if (key.target === 'control' || state.step === 'choice') return null;
    return { type: 'primary' };
  }
  return null;
}
