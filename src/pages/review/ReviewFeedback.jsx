import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef } from 'react';
import Buddy from '../../components/Buddy';
import { feedbackFor } from './practiceFeedback';

// The full-screen continue target appears under the finger that answered; the rest of that tap must not skip it.
const SETTLE_MS = 400;

// A wrong answer is a study moment: the screen dims, the bubble pops and a tap moves on.
// A right one is a light word beside the card that moves on by itself; `held` (a pointer on the
// bubble, a finger on '되돌리기') stops that clock, and it resumes with the time that was left.
// What it says is announced by the practice screen's always-present live region
// (resultAnnouncement): a region mounted together with its words is often not read at all.
export default function ReviewFeedback({ result, answer, onAdvance, held = false, holdProps = {} }) {
  const feedback = feedbackFor(result);
  const answerId = useId();
  const continueButton = useRef(null);
  const shownAt = useRef(0);
  const left = useRef(feedback.holdMs);
  // Stamped before paint, so it precedes any input event that could reach the button.
  useLayoutEffect(() => { shownAt.current = performance.now(); }, [result]);
  const autoAdvance = useEffectEvent(() => { if (!document.hidden) onAdvance(); });

  useEffect(() => {
    if (feedback.study) continueButton.current?.focus({ preventScroll: true });
  }, [feedback.study]);

  useEffect(() => {
    if (!feedback.holdMs || held) return undefined;
    const started = performance.now();
    const timer = setTimeout(autoAdvance, Math.max(0, left.current));
    return () => {
      clearTimeout(timer);
      left.current -= performance.now() - started;
    };
  }, [feedback.holdMs, held]);

  function advance(event) {
    event.stopPropagation();
    if (performance.now() - shownAt.current < SETTLE_MS) return;
    if (!document.hidden) onAdvance();
  }

  return <>
    {feedback.study && <>
      <div className="practice-feedback-shade" aria-hidden="true" />
      <button ref={continueButton} type="button" className="practice-feedback-continue"
        onClick={advance} onKeyDown={event => { if (event.repeat) event.preventDefault(); }}
        aria-label="확인하고 터치! 다음 카드로 넘어가기" aria-describedby={answerId} />
    </>}
    <div className={`practice-feedback ${feedback.study ? 'is-incorrect' : 'is-correct'}`}
      {...(feedback.study ? {} : holdProps)}>
      <Buddy pose={result.correct ? 'correct' : 'surprised'} className="practice-feedback-buddy" animated={false} />
      <div className="practice-feedback-copy">
        <div className="practice-feedback-heading">
          <strong>{feedback.heading}</strong>
          {Number.isInteger(result.score) && <span>{result.score}/10점</span>}
        </div>
        <span>{feedback.detail}</span>
        <span className="sr-only" id={answerId}>정답: {answer}.</span>
      </div>
      {feedback.holdMs && <span className={`practice-feedback-timer ${held ? 'is-held' : ''}`} aria-hidden="true"
        style={{ animationDuration: `${feedback.holdMs}ms` }} />}
    </div>
  </>;
}
