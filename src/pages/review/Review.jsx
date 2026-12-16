import { instagramSource, sourceViewerPath } from '../../lib/mediaUrl';
import { lazy, Suspense, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import Buddy from '../../components/Buddy';
import BuddyLoader from '../../components/BuddyLoader';
import usePracticeAudio from '../../hooks/usePracticeAudio';
import useOnlineStatus from '../../hooks/useOnlineStatus';
import { hasOpenLayer } from '../../hooks/useDismissable';
import { BATCH_SIZES, compareSpokenAnswer, markSpans, maskAnswer, NEW_LIMITS } from '../../services/reviewPractice';
import { safeJsonParse } from '../../utils/errors';
import useReviewPractice from './useReviewPractice';
import ReviewFeedback from './ReviewFeedback';
import TapToContinueHint from './TapToContinueHint';
import { feedbackFor, practiceKeyAction, resultAnnouncement } from './practiceFeedback';
import { answerFeedback } from '../../native/index.js';
import { useAuth } from '../../contexts/AuthContext';
import { gradePracticeSpeech } from '../../services/ai/practiceSpeech';

// The YouTube player only loads when a saved scene is opened.
const ScenePlayer = lazy(() => import('../../containers/flashcard/ScenePlayer'));
const MODES = [['quiet', '조용히'], ['listen', '듣기'], ['speak', '말하기']];
// A control that just appeared under the finger ignores the rest of the tap that summoned it (a bounce or double tap).
const SETTLE_MS = 350;
const justArmed = armedAt => performance.now() - armedAt < SETTLE_MS;
const scrollBehavior = () => (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
// Where a key press lands decides whether the practice may take it (see practiceKeyAction).
const keyTarget = target => (!(target instanceof Element) ? null
  : target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') ? 'field'
    : target.closest('button, a[href], summary, [role="button"]') ? 'control' : null);
// Shown only where there is a keyboard to press it (fine pointer, see practice.css).
const Key = ({ children }) => <kbd className="practice-key" aria-hidden="true">{children}</kbd>;

// The saved form, with its base form once the answer is shown: "went → go 과거형".
function Headword({ card }) {
  return <><strong className="practice-word" lang="en">{card.word}</strong>
    {card.lemma && <span className="practice-base-form"><span aria-hidden="true">→ </span><span className="sr-only">기본형 </span><span lang="en">{card.lemma}</span>
      {card.formLabel && <span className="practice-form-chip">{card.formLabel}</span>}</span>}</>;
}

export default function Review() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  // Cards picked in 내 단어장 arrive in the navigation state, read once: the practice keeps its own
  // checkpoint from there, so the state is dropped and a reload resumes rather than starts over.
  const [checkIds] = useState(() => location.state?.practiceIds ?? null);
  const practice = useReviewPractice({ checkIds });
  useEffect(() => {
    if (location.state?.practiceIds) navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
  }, [location, navigate]);
  const online = useOnlineStatus();
  // The way of practicing chosen last time, for this account.
  const [mode, setMode] = useState(() => practice.preferredMode);
  const [paused, setPaused] = useState(false);
  const [settings, setSettings] = useState(false);
  const [spoken, setSpoken] = useState(null);
  const [hintOpen, setHintOpen] = useState(false);
  const [sceneOpen, setSceneOpen] = useState(false);
  const [listened, setListened] = useState(false);
  const [typedAnswer, setTypedAnswer] = useState('');
  const [choice, setChoice] = useState(null);
  const card = practice.parts[practice.partIndex];
  const cardKey = `${practice.session?.startedAt}:${practice.currentId}:${practice.partIndex}`;
  const answeredCard = useRef(null);
  const gradeRequest = useRef(null);
  useLayoutEffect(() => () => {
    if (gradeRequest.current) {
      gradeRequest.current.abort();
      gradeRequest.current = null;
      setSpoken(previous => previous?.result === 'grading' ? null : previous);
    }
  }, [cardKey, mode, paused, practice.revealed, user?.id]);
  // Speaking already produces an answer; every other mode asks "remembered?" before showing one.
  const recall = mode !== 'speak';
  // The recognizer answers later; it reaches the handler of the card on screen then.
  const heard = useRef(null);
  const audio = usePracticeAudio(text => heard.current?.(text));
  const { reset: resetAudio, stop: stopAudio } = audio;
  const heading = useRef(null);
  const choicesRef = useRef(null);
  const settingsRef = useRef(null);
  const settingsToggle = useRef(null);
  const [displayedId, setDisplayedId] = useState(null);

  // Reset card-local input before rendering the next card, never after paint.
  if (displayedId !== cardKey) {
    setDisplayedId(cardKey);
    setChoice(null);
    setSpoken(null);
    setTypedAnswer('');
    setHintOpen(false);
    setSceneOpen(false);
    setListened(false);
  }

  // Listen mode keeps playing: every new card (auto-advance included) and a resumed screen speak on their own,
  // but only once a tap in this visit of the app asked for sound (that tap is also what unlocks speech on iOS):
  // reopening on a remembered '듣기' never speaks up on the subway. Entering listen mode plays inside its tap.
  const playOrReset = useEffectEvent(() => {
    if (audio.soundAsked() && mode === 'listen' && practice.current && !practice.revealed && !practice.loading && !paused) {
      audio.play(card.speech);
      setListened(true);
    } else resetAudio();
  });
  useEffect(() => {
    playOrReset();
    heading.current?.focus({ preventScroll: true });
  }, [cardKey, paused]);

  useEffect(() => {
    // Fetch both poses before the first answer so the reaction can appear immediately.
    ['/images/orange-dust-buddy-correct.webp', '/images/orange-dust-buddy-surprised.webp'].forEach(src => {
      const image = new Image();
      image.src = src;
    });
  }, []);

  // Every swap of the answer controls (next card, choices shown, answer revealed) re-arms the settle window.
  // A layout effect stamps it before the browser can deliver the next input event.
  const armedAt = useRef(0);
  const hasChoice = Boolean(choice);
  const hasResult = Boolean(practice.result);
  useLayoutEffect(() => { armedAt.current = performance.now(); }, [cardKey, hasChoice, practice.revealed, hasResult]);
  const settling = () => justArmed(armedAt.current);

  useEffect(() => {
    if (!choice) return;
    heading.current?.focus({ preventScroll: true });
    // On a short phone the options can sit under the sticky answer bar; bring them up, not the whole page.
    choicesRef.current?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
  }, [choice]);

  // The range picker opens at the end of the page; show it where the tap happened instead of off-screen.
  useEffect(() => {
    if (!settings) return undefined;
    const frame = requestAnimationFrame(() => {
      settingsRef.current?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
      settingsRef.current?.querySelector('h2')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [settings]);

  useEffect(() => {
    const hide = () => {
      if (document.hidden) { setPaused(true); setSceneOpen(false); }
    };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);

  function changeMode(next) {
    if (practice.result || practice.busy) return;
    resetAudio();
    setSceneOpen(false);
    setChoice(null);
    setSpoken(null);
    setTypedAnswer('');
    setMode(next);
    practice.rememberMode(next);
    if (next === 'listen' && practice.current && !practice.revealed) playByTap(card.speech);
  }
  function playByTap(text) {
    audio.play(text, { byTap: true });
    setListened(true);
  }

  function reveal() { if (settling()) return; stopAudio(); practice.reveal(); }
  function respond(outcome) {
    if (practice.busy || practice.result || answeredCard.current === cardKey) return;
    answeredCard.current = cardKey;
    stopAudio();
    setSceneOpen(false);
    answerFeedback(); // a light tap in the iOS app; nothing on the web
    practice.reveal({ ...outcome, ...(choice ? { choices: choice } : {}) });
  }
  function forget() { if (settling()) return; respond({ correct: false, type: 'forgot' }); }
  function remember() {
    if (settling()) return;
    stopAudio();
    const options = practice.choices();
    // With no other saved meaning to compare against, fall back to checking it yourself.
    if (options) setChoice(options); else practice.reveal();
  }
  function pick(index) {
    if (settling()) return;
    respond({ correct: index === choice.answer, type: 'choice', picked: choice.options[index] });
  }
  function next() { stopAudio(); practice.evaluate(); }
  function nextByTap() { if (!settling()) next(); }
  // Reached only when the answer was not checked by the app, so the learner's word decides.
  function evaluate(correct) {
    if (settling()) return;
    respond({ correct, type: 'self' });
  }
  async function answerInEnglish(text, type) {
    if (gradeRequest.current || mode !== 'speak' || paused || practice.revealed) return;
    const match = compareSpokenAnswer(text, card.answers);
    if (match === 'match') {
      setSpoken({ text, result: match });
      respond({ correct: true, type, score: 10 });
      return;
    }
    if (type !== 'speech' || !user?.id || !card.definition) {
      setSpoken({ text, result: match });
      practice.reveal();
      return;
    }
    const request = new AbortController();
    gradeRequest.current = request;
    setSpoken({ text, result: 'grading' });
    try {
      const score = await gradePracticeSpeech(user.id, {
        question: card.definition, expectedMeaning: card.word, transcript: text,
      }, request.signal);
      if (request.signal.aborted || gradeRequest.current !== request) return;
      setSpoken({ text, result: 'scored' });
      respond({ correct: score >= 8, type, score });
    } catch {
      if (request.signal.aborted || gradeRequest.current !== request) return;
      setSpoken({ text, result: 'error' });
      practice.reveal();
    } finally {
      if (gradeRequest.current === request) gradeRequest.current = null;
    }
  }
  useEffect(() => { heard.current = text => answerInEnglish(text, 'speech'); });
  // '되돌리기' takes the place of '다시 볼래요': the rest of the tap that answered must not take it back.
  function undoAnswer() {
    if (settling() || !practice.undoResult()) return;
    answeredCard.current = null;
    heading.current?.focus({ preventScroll: true });
  }
  function pause() { stopAudio(); setSceneOpen(false); setPaused(true); }
  function leave() { stopAudio(); navigate('/'); }
  function openWords() { stopAudio(); setSceneOpen(false); navigate('/words'); }

  const completed = Boolean(practice.session && !practice.currentId);
  const answers = Object.values(practice.session?.answers || {});
  const recalled = answers.filter(answer => answer.correct === true).length;
  const withHint = answers.filter(answer => answer.correct && answer.hinted).length;
  const progress = practice.session?.ids.length ? (answers.length / practice.session.ids.length) * 100 : 0;
  const source = practice.current?.annotation?.source;
  const rect = safeJsonParse(practice.scene, null);
  const sceneStart = rect?.sceneStart ?? rect?.timestamp;
  const instagram = instagramSource(source);
  const canPlayScene = typeof sceneStart === 'number' &&
    ((rect?.type === 'youtube_word' && source?.video_id) || (rect?.type === 'instagram_word' && instagram));
  // Opens the source at this card's word (its page or scene), where the viewer briefly lights it up.
  const focusId = practice.current?.annotation?.id;
  const sourcePath = source?.id
    ? `${sourceViewerPath(source)}${focusId != null ? `?focus=${encodeURIComponent(focusId)}` : ''}`
    : null;
  const maskedDefinition = mode === 'speak' && card.vocabulary ? maskAnswer(card.definition, card.answers) : card.definition;
  const result = practice.result;
  const feedbackActive = Boolean(result);
  const feedback = result && feedbackFor(result);
  const study = Boolean(feedback?.study);
  // What holds a right answer on screen: a pointer on the bubble or on '되돌리기', or keyboard focus
  // on '되돌리기'. Tied to the result it was made for, so a hold never carries into the next card.
  const [hold, setHold] = useState({ of: null, by: [] });
  const held = feedbackActive && hold.of === result && hold.by.length > 0;
  const holdOn = (name, on) => setHold(previous => {
    const by = (previous.of === result ? previous.by : []).filter(entry => entry !== name);
    return { of: result, by: on ? [...by, name] : by };
  });
  const holdProps = name => ({
    // A mouse that was already resting where the control appeared is not interest yet.
    onPointerEnter: event => { if (event.pointerType !== 'mouse' || !settling()) holdOn(`${name}:pointer`, true); },
    onPointerLeave: () => holdOn(`${name}:pointer`, false),
    onFocus: event => { if (event.target.matches?.(':focus-visible')) holdOn(`${name}:focus`, true); },
    onBlur: () => holdOn(`${name}:focus`, false),
  });

  // Desktop keys: 1..N pick a meaning, Space/Enter take the step's main action, Esc pauses.
  const step = result ? 'feedback' : practice.revealed ? 'revealed' : choice ? 'choice' : 'question';
  const onKey = useEffectEvent(event => {
    // A dialog or sheet open over the practice (the confirm sheet, a menu) keeps its keys.
    if (event.defaultPrevented || hasOpenLayer()) return;
    if (paused || practice.loading || practice.error || !practice.current) return;
    const action = practiceKeyAction({ key: event.key, repeat: event.repeat, altKey: event.altKey, ctrlKey: event.ctrlKey,
      metaKey: event.metaKey, isComposing: event.isComposing, target: keyTarget(event.target) },
    { step, choiceCount: choice?.options.length || 0, settingsOpen: settings && !feedbackActive, busy: practice.busy });
    if (!action) return;
    event.preventDefault();
    if (action.type === 'pick') pick(action.index);
    else if (action.type === 'pause') pause();
    else if (action.type === 'close-settings') { setSettings(false); settingsToggle.current?.focus({ preventScroll: true }); }
    else if (step === 'feedback') nextByTap();
    else if (step === 'revealed') evaluate(true);
    else if (recall) remember();
    else reveal();
  });
  useEffect(() => {
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // Unsaved results go out again on their own when the connection returns or the screen is
  // shown again; this line only says where they stand, and '지금 다시 저장' stays as the fallback.
  const unsavedNotice = practice.unsaved > 0 ? <p role="status" className="practice-message">
    {online ? `복습 결과 ${practice.unsaved}개를 아직 저장하지 못했어요. 연결되면 자동으로 다시 보낼게요.`
      : `오프라인이에요. 복습 결과 ${practice.unsaved}개는 연결되면 자동으로 저장돼요.`}{' '}
    <button className="practice-text-button" onClick={practice.retrySaves}>지금 다시 저장</button></p>
    : !online && practice.currentId && practice.session?.kind === 'daily' && <p role="status" className="practice-note">오프라인이에요. 답한 결과는 연결되면 자동으로 저장돼요.</p>;
  const reloadNotice = practice.notice && <p role="status" className="practice-note">{practice.notice}</p>;
  const locked = practice.busy || feedbackActive;
  // A one-tap removal stays reversible for a moment, wherever the batch lands next (even its finish screen).
  const undoNotice = practice.lastSuspended && <div role="status" className="practice-undo">
    <span className="practice-undo-text">복습에서 잠시 뺐어요 · <span className="practice-undo-word">‘{practice.lastSuspended.word}’</span></span>
    <button className="practice-text-button" onClick={practice.undoSuspend} disabled={practice.busy}>되돌리기</button></div>;
  const visibleChoices = result?.choices || choice;
  // One line of guidance at most, and only where it adds something the prompt does not say.
  const guidance = practice.session?.hintedIds.includes(practice.currentId) ? '이번 묶음을 마치면 힌트 없이 다시 풀 수 있어요.'
    : step === 'question' && practice.current && !practice.current.last_reviewed
      ? recall ? '처음 보는 표현이면 ‘기억 안 나요’로 답부터 봐도 괜찮아요.' : '처음 보는 표현은 답을 먼저 살펴봐도 괜찮아요.' : null;
  // The prompt above already names the step; a question card only adds where a saved sentence's expressions stand.
  const cardLabel = card.kind === 'pattern' && `표현${practice.parts.length > 1 ? ` ${practice.partIndex + 1} / ${practice.parts.length}` : ''}`;
  const sentence = card.kind === 'pattern' && <span className="practice-card-sentence" lang="en">
    {markSpans(card.sentence, card.spans).map((segment, index) => segment.strong ? <strong key={index}>{segment.text}</strong> : <span key={index}>{segment.text}</span>)}
    {practice.revealed && card.translation && <small>{card.translation}</small>}
  </span>;
  const choiceButtons = visibleChoices && <div className="practice-choices" ref={choicesRef} role="group" aria-label="뜻 고르기">{visibleChoices.options.map((option, index) => {
    const isAnswer = Boolean(result && index === visibleChoices.answer);
    const isPicked = Boolean(result && result.picked === option);
    return <button key={index} onClick={() => pick(index)} disabled={practice.busy || Boolean(result)} aria-keyshortcuts={String(index + 1)}
      className={result ? isAnswer ? `is-answer ${!result.correct ? 'is-answer-reveal' : ''}` : isPicked ? 'is-wrong' : 'is-muted' : ''}>
      <span className="practice-choice-mark" aria-hidden="true">{isAnswer ? '✓' : isPicked ? '×' : String(index + 1).padStart(2, '0')}</span>
      <span className="practice-choice-text">{option}</span>
      {isAnswer && <span className="practice-choice-tag">정답</span>}
      {isPicked && !isAnswer && <span className="practice-choice-tag">내 선택</span>}
    </button>;
  })}</div>;
  const face = visibleChoices ? <><span className="practice-card-label">{result ? '정답 확인' : '뜻 고르기'}</span><Headword card={card} />
    {choiceButtons}{sentence}</>
    : practice.revealed ? <><span className="practice-card-label">{result ? '정답 확인' : '정답'}</span><Headword card={card} />
    {card.phonetic && <span className="practice-phonetic">{card.phonetic}</span>}
    <span className={`practice-definition ${result ? `practice-answer-reveal ${!result.correct ? 'is-answer-reveal' : ''}` : ''}`}>
      {result && <span className="practice-answer-label">✓ 정답</span>}
      {card.definition || '원문에서 이 표현의 뜻을 다시 확인해 주세요.'}</span>
    {card.kind === 'pattern' ? sentence : card.sentence && <span className="practice-sentence" lang="en">{card.sentence}</span>}</>
    : mode === 'listen' ? <><span className="practice-sound-mark" aria-hidden="true">♫</span><span>들리는 표현은 어떤 뜻일까요?</span></>
    : <>{cardLabel && <span className="practice-card-label">{cardLabel}</span>}<strong className={mode === 'speak' && card.vocabulary ? 'practice-definition' : 'practice-word'} lang={mode === 'speak' && card.vocabulary ? undefined : 'en'}>{mode === 'speak' && card.vocabulary ? maskedDefinition : card.word}</strong>
      {sentence}</>;

  return <div className="practice-screen">
    {/* Practice keeps a minimal focus header (home, title, 내 단어장) so nothing competes with the card. */}
    <header className="practice-header">
      <button onClick={leave} disabled={practice.busy} aria-label="홈으로 돌아가기">← 홈</button>
      <span>오늘의 작은 복습</span>
      <button onClick={openWords} disabled={practice.busy}>내 단어장</button>
    </header>
    {/* Present before any answer, so the result put in it is announced (ReviewFeedback shows it). */}
    <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {!paused ? resultAnnouncement(result, card?.definition || card?.word) : ''}</p>

    {practice.loading ? <main className="practice-center"><BuddyLoader label="저장한 단어를 데려오고 있어요" /></main>
      : practice.error ? <main className="practice-center"><h1>잠깐, 연결을 확인해 주세요.</h1><p role="alert">{practice.error}</p>
        <button className="practice-primary" onClick={() => practice.load()}>다시 불러오기</button></main>
      : completed ? <main className="practice-center practice-finish">
        <span className="practice-eyebrow">조금 더 내 것으로</span>
        <Buddy className="practice-buddy" pose="correct" />
        <h1>{practice.session.kind === 'retry' ? '다시 도전했어요.' : practice.session.kind === 'sample' ? '이렇게 복습하면 돼요.' : '이번 묶음을 마쳤어요.'}</h1>
        <p className="practice-finish-count"><strong>{answers.length}개</strong> 확인했어요.</p>
        <div className="practice-result">
          <span>힌트 없이 맞힘 <strong>{recalled - withHint}</strong></span>
          {withHint > 0 && <span>힌트 보고 맞힘 <strong>{withHint}</strong></span>}
          <span>오답 <strong>{answers.length - recalled}</strong></span>
        </div>
        <p>{practice.session.kind === 'daily' ? '오늘 헷갈린 표현은 내일 다시 만나요.' : '이번 연습은 예정된 복습 간격에 영향을 주지 않아요.'}</p>
        {unsavedNotice}
        {reloadNotice}
        {undoNotice}
        {undoNotice && practice.saveError && <p role="alert" className="practice-message">{practice.saveError}</p>}
        <button className="practice-primary" onClick={leave}>여기서 마치기</button>
        {practice.retryItems.length > 0 && <button className="practice-secondary" onClick={() => { setPaused(false); practice.startRetry(); }}>
          {withHint ? '힌트를 봤거나 틀린' : '헷갈린'} {practice.retryItems.length}개 다시 해보기
        </button>}
        {practice.overview.due > 0 && <button className="practice-text-button" onClick={() => practice.load(true, practice.options)}>다음 묶음 시작 · 예정 항목 {practice.overview.due}개 남음</button>}
        <button className="practice-text-button" onClick={openWords}>내 단어장에서 골라 연습</button>
        {practice.session.kind !== 'daily' && <p className="practice-note">방금 다시 확인한 결과와 며칠 뒤의 기억은 달라요.</p>}
      </main>
      : !practice.current ? <main className="practice-center">
        <Buddy className="practice-buddy" />
        <h1>{practice.overview.total === 0 ? '단어 3개로 가볍게 시작해요.' : practice.overview.due ? '이번 조건에 맞는 항목이 없어요.' : '오늘 예정된 복습을 마쳤어요.'}</h1>
        <p>{practice.overview.total === 0 ? '샘플로 먼저 해보고, 내 자료에서 단어를 저장해 보세요.' : '필요한 단어를 직접 고르거나 읽던 자료를 이어가세요.'}</p>
        {practice.overview.total === 0 && <button className="practice-primary" onClick={practice.startSample}>샘플 3개 체험</button>}
        {practice.overview.due > 0 && <button className="practice-primary" onClick={() => practice.load(true)}>기본 조건으로 시작</button>}
        <button className="practice-secondary" onClick={leave}>{practice.overview.total === 0 ? '내 자료로 시작하기' : '자료 이어 읽기'}</button>
        <button className="practice-text-button" onClick={openWords}>내 단어장 보기</button>
      </main>
      : paused ? <main className="practice-center"><span className="practice-eyebrow">천천히 해도 돼요</span><h1>여기서 이어가면 돼요.</h1>
        <p>이미 확인한 결과는 남아 있어요. 이번 묶음은 {practice.session.ids.length - answers.length}개 남았어요.</p>
        <button className="practice-primary" onClick={() => setPaused(false)}>이어서 하기</button><button className="practice-secondary" onClick={leave}>오늘은 여기까지</button></main>
      : <main className={`practice-main ${feedbackActive ? 'is-feedback' : ''} ${study ? 'is-study' : ''}`}>
        <div className="practice-topline"><span className="practice-eyebrow">{practice.session.kind === 'retry' ? '다시 도전' : practice.session.kind === 'check' ? '고른 단어 연습' : practice.session.kind === 'sample' ? '샘플 3개' : '오늘 묶음'}</span>
          <span>{answers.length} / {practice.session.ids.length}</span></div>
        <div className="practice-progress" role="progressbar" aria-label="이번 묶음 진행" aria-valuenow={answers.length} aria-valuemin={0} aria-valuemax={practice.session.ids.length}><span style={{ width: `${progress}%` }} /></div>
        <div className="practice-mode-bar" aria-label="복습 방식">{MODES.map(([value, label]) =>
          <button key={value} aria-pressed={mode === value} disabled={practice.busy} onClick={() => changeMode(value)}>{label}</button>)}</div>
        <h1 className="practice-prompt" ref={heading} tabIndex={-1}>{feedback ? feedback.prompt
          : practice.revealed ? '떠올린 답과 비교해 보세요.' : choice ? '어느 뜻이었나요?' : mode === 'listen' ? '듣고, 뜻을 떠올려 보세요.' : mode === 'speak' && card.vocabulary ? '이 뜻의 영어 표현을 말해보세요.' : '뜻을 속으로 떠올려 보세요.'}</h1>

        <div className="practice-card-stage" key={cardKey}>
          {recall || practice.revealed ? <section className={`practice-card ${practice.revealed ? 'is-revealed' : choice ? 'is-flipped' : ''} ${feedbackActive ? 'is-feedback' : ''} ${study ? 'is-study' : ''}`}>{face}</section>
            : <button className="practice-card" onClick={reveal} disabled={practice.busy} aria-label="카드를 눌러 정답 보기">{face}</button>}
          {feedbackActive && <ReviewFeedback result={result} answer={card.definition || card.word} onAdvance={next} held={held} holdProps={holdProps('bubble')} />}
        </div>

        {mode === 'listen' && !practice.revealed && !choice && <button className="practice-secondary" onClick={() => {
          if (audio.playing()) { stopAudio(); return; }
          playByTap(card.speech);
        }}>{audio.speaking ? '재생 멈추기' : listened ? '한 번 더 듣기' : '소리 듣기'}</button>}
        {mode === 'speak' && !practice.revealed && <div className="practice-speech">
          <button className="practice-secondary" onClick={audio.listening ? audio.finish : audio.listen} disabled={!audio.supported || spoken?.result === 'grading'}>{spoken?.result === 'grading' ? '채점 중' : audio.listening ? '답변 보내기' : '마이크로 답하기'}</button>
          {audio.supported && <p className="practice-note">말한 답은 선택한 모델로 채점해요. Gemini를 쓰면 문제와 정답, 답변 텍스트를 보내요.</p>}
          {!audio.supported && <p className="practice-note">이 브라우저에서는 글자로 답하거나 조용히 복습할 수 있어요.</p>}
          {audio.transcript && <p role="status">들은 말: {audio.transcript}</p>}
          <form onSubmit={event => {
            event.preventDefault();
            if (!typedAnswer.trim()) return;
            stopAudio(); answerInEnglish(typedAnswer.trim(), 'typed');
          }}><label className="sr-only" htmlFor="practice-answer">영어 표현 입력</label><input id="practice-answer" autoComplete="off" value={typedAnswer} onChange={event => setTypedAnswer(event.target.value)} placeholder="글자로 답해도 괜찮아요" /><button disabled={!typedAnswer.trim()}>확인</button></form>
        </div>}
        {spoken && !result && practice.revealed && <p className="practice-spoken" role="status">내 답: <strong>{spoken.text}</strong><br />{spoken.result === 'error' ? '채점 결과를 받지 못했어요. 정답과 비교해서 직접 체크해 주세요.' : '표현이 다르게 들어왔어요. 정답과 비교해서 직접 체크해 주세요.'}</p>}
        {audio.error && <p className="practice-message" role="status">{audio.error}</p>}

        <div className="practice-context">
          {card.source && <span className="practice-source">{card.source}</span>}
          {!practice.revealed && !choice && card.kind === 'word' && card.sentence && <button className="practice-text-button" onClick={() => { setHintOpen(true); practice.hint(); }}>저장한 문장 힌트</button>}
          {hintOpen && !practice.revealed && <p className="practice-sentence" lang="en">
            {mode === 'quiet' ? card.sentence : maskAnswer(card.sentence, card.answers)}
          </p>}
          {mode !== 'quiet' && practice.revealed && <button className="practice-text-button" disabled={locked} onClick={() => audio.playing() ? stopAudio() : playByTap(card.speech)}>{audio.speaking ? '재생 멈추기' : '발음 듣기'}</button>}
          {mode !== 'quiet' && canPlayScene && <button className="practice-text-button" disabled={locked} onClick={() => { stopAudio(); setSceneOpen(value => !value); if (!practice.revealed) practice.hint(); }}>{sceneOpen ? '장면 닫기' : '저장한 영상 장면 보기'}</button>}
          {sceneOpen && mode !== 'quiet' && <Suspense fallback={<p role="status">장면을 불러오는 중…</p>}><ScenePlayer key={practice.currentId} videoId={source.video_id} instagram={instagram} sourceId={source.id} segmentIndex={rect.segmentIndex} fallbackStart={sceneStart} sceneStart={rect.sceneStart} sceneEnd={rect.sceneEnd} sceneVersion={rect.sceneVersion} /></Suspense>}
          {practice.revealed && sourcePath && <button className="practice-text-button" disabled={locked} onClick={() => { stopAudio(); navigate(sourcePath); }}>원문에서 다시 살펴보기 ↗</button>}
        </div>

        {practice.saveError && <p role="alert" className="practice-message">{practice.saveError}</p>}
        {unsavedNotice}
        {reloadNotice}
        {practice.storageWarning && <p role="status" className="practice-note">이 브라우저에 이어하기 위치를 보관하지 못했어요. 서버에 저장된 복습 결과는 유지돼요.</p>}
        {undoNotice}
        {/* A wrong answer waits for a tap anywhere (study moment); a right one moves on by itself, and '다음 카드' skips the wait. */}
        <div className={`practice-actions ${study ? 'practice-actions--feedback' : ''}`}>{feedback ? <>
            {feedback.undoable && <button key="undo" className="practice-secondary" onClick={undoAnswer} {...holdProps('undo')}>되돌리기</button>}
            {study ? <TapToContinueHint key="hint" />
              : <button key="next" className={feedback.undoable ? 'practice-primary' : 'practice-secondary'} onClick={nextByTap} aria-keyshortcuts="Enter">다음 카드<Key>Enter</Key></button>}
          </> : practice.revealed ? <>
            <button className="practice-secondary" onClick={() => evaluate(false)} disabled={practice.busy}>다시 볼래요</button>
            <button className="practice-primary" onClick={() => evaluate(true)} disabled={practice.busy} aria-keyshortcuts="Enter">맞혔어요<Key>Enter</Key></button>
          </> : choice ? <button className="practice-secondary" onClick={forget}>잘 모르겠어요</button>
          : recall ? <>
            <button className="practice-secondary" onClick={forget}>기억 안 나요</button>
            <button className="practice-primary" onClick={remember} aria-keyshortcuts="Enter">기억나요<Key>Enter</Key></button>
          </> : <button className="practice-primary" onClick={reveal} aria-keyshortcuts="Enter">정답 확인<Key>Enter</Key></button>}</div>
        {guidance && <p className="practice-note">{guidance}</p>}
        <div className="practice-footer"><button onClick={pause} disabled={practice.busy} aria-keyshortcuts="Escape">잠깐 쉬기<Key>Esc</Key></button><button ref={settingsToggle} onClick={() => setSettings(value => !value)} disabled={locked} aria-expanded={settings && !feedbackActive} aria-controls="practice-settings">더보기</button></div>
        {settings && !feedbackActive && <section className="practice-settings" id="practice-settings" ref={settingsRef} aria-label="더보기">
          {/* Rarely needed, so it waits here instead of sitting under every card. */}
          {practice.session.kind !== 'sample' && <div className="practice-settings-card">
            <button className="practice-secondary" onClick={() => { stopAudio(); setSettings(false); practice.suspend(); }} disabled={locked}>이 단어 잠시 빼기</button>
            <p className="practice-note">이 단어는 복습에서 잠시 빠져요. ‘내 단어장’에서 다시 넣을 수 있어요.</p>
          </div>}
          <h2 tabIndex={-1}>다음 묶음 정하기</h2>
          <label>한 번에<select value={practice.options.size} onChange={event => practice.setOptions({ ...practice.options, size: Number(event.target.value) })}>{BATCH_SIZES.map(size => <option key={size} value={size}>{size}개</option>)}</select></label>
          <label>새 표현은 최대<select value={practice.options.newLimit} onChange={event => practice.setOptions({ ...practice.options, newLimit: Number(event.target.value) })}>{NEW_LIMITS.map(size => <option key={size} value={size}>{size === 0 ? '지금은 복습만' : `${size}개`}</option>)}</select></label>
          <label>자료 범위<select value={practice.options.sourceId} onChange={event => practice.setOptions({ ...practice.options, sourceId: event.target.value })}><option value="">모든 자료</option>{Array.from(new Map(practice.dueItems.filter(item => item.annotation?.source?.id).map(item => [String(item.annotation.source.id), item.annotation.source])).values()).map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
          <p className="practice-note">고른 분량은 다음에도 그대로 써요. 이미 기록한 결과는 남고, 아직 확인하지 않은 항목은 다음에 다시 만나요.</p>
          <button className="practice-secondary" onClick={() => { resetAudio(); setSettings(false); practice.startWith(practice.options); }}>이 조건으로 시작</button>
        </section>}
      </main>}
  </div>;
}
