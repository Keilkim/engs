import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { SkeletonBlock } from '../Skeleton';
import { createPracticeStorage, currentPracticeId, isReturning, practicePreferences } from '../../services/reviewPractice';
import { getUserSetting, USER_SETTINGS_KEYS } from '../../services/settings';
import { defaultReviewOptions, practiceResumeIds, prefetchTodayReview } from '../../services/review';
import { hasSeenIntro } from '../../services/intro';
import PracticeGauges from './PracticeGauges';

// The account's remembered batch choices (mode, size, new cards): what the review screen will start with.
const readPreferences = userId => practicePreferences(getUserSetting(userId, USER_SETTINGS_KEYS.REVIEW_PRACTICE));

function readSavedPractice(userId) {
  try {
    return createPracticeStorage({ getItem: key => (localStorage.getItem('autoLogin') === 'false' ? sessionStorage : localStorage).getItem(key) }, userId).read();
  } catch {
    return null;
  }
}

/**
 * Read today's practice (and the review screen's code) ahead of the tap, so the
 * first card is already here when the screen opens. Cheap to call repeatedly:
 * a fresh prefetch is reused.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function warmReviewStart(userId) {
  if (!userId) return;
  import('../../pages/review/Review').catch(() => {});
  prefetchTodayReview(userId, { resumeIds: practiceResumeIds(readSavedPractice(userId)),
    preferences: readPreferences(userId) })?.catch(() => {});
}

// The card's final layout in neutral blocks: a title, a hint, the start button.
// A batch left unfinished on this device is read synchronously, so the skeleton
// already knows the card will be one line (how many are left) and a button.
function ReviewCardSkeleton({ pending, gauges }) {
  return (
    <section className="practice-home practice-home-skeleton" aria-label="오늘의 복습" aria-busy="true">
      <p className="practice-home-title"><SkeletonBlock text width={pending ? '58%' : '78%'} /></p>
      {!pending && <p className="practice-home-hint"><SkeletonBlock text width="92%" /></p>}
      <div className="practice-primary skeleton" aria-hidden="true" />
      {gauges}
    </section>
  );
}

// `progress` is reviewed cards per local date (null while unknown); the gauges'
// targets come from the same remembered batch size the start button uses.
export default function ReviewCard({ count = 0, loading, overview = {}, progress = null, progressLoading = false }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const saved = readSavedPractice(user?.id);
  const pending = saved && currentPracticeId(saved) ? saved.ids.filter(id => !saved.answers[id]).length : 0;
  const returning = isReturning(overview.lastReviewed);
  // The same size the review screen will pick (remembered choice, smaller after a long break).
  const preferences = readPreferences(user?.id);
  const size = Math.min(count, defaultReviewOptions(overview.lastReviewed, preferences).size);
  const firstVisit = overview.total === 0;
  // What today still offers: the due count (an unfinished batch's cards are still
  // due), so a day with fewer due cards than the target can reach 100%.
  const left = loading ? null : Math.max(count, pending);
  const gauges = <PracticeGauges days={progress} size={preferences.size ?? 5} left={left} loading={progressLoading} />;
  if (loading) return <ReviewCardSkeleton pending={pending > 0} gauges={gauges} />;
  // The sample is the first visit's introduction; once it (or the guide) is done, the card just waits for saved words.
  const sample = firstVisit && !pending && !hasSeenIntro(user);
  const waiting = firstVisit && !pending && !sample;
  // An unfinished batch needs one line, how many are left; the button resumes it.
  const title = pending ? `이번 묶음은 ${pending}개 남았어요.` : waiting ? '저장한 단어는 여기서 다시 만나요.' : firstVisit ? '단어 3개로 먼저 만나봐요.' : count ? returning ? `오랜만이어도, ${size}개부터 가볍게.` : '내가 저장한 말, 오늘 조금 더 내 것으로.' : '오늘의 복습을 마쳤어요.';
  const hint = pending ? null : waiting ? '읽던 자료에서 단어를 눌러 저장해 보세요.' : firstVisit ? '샘플을 체험하거나 내 자료에서 단어를 저장해 보세요.' : count ? `${size}개부터 시작해요. 소리 없이도, 한 손으로도 괜찮아요.` : '읽던 자료에서 새로운 표현을 만나보세요.';
  return <section className="practice-home" aria-label="오늘의 복습">
    <p className="practice-home-title">{title}</p>
    {hint && <p className="practice-home-hint">{hint}</p>}
    {(pending > 0 || count > 0 || sample) && <button className="practice-primary"
      onPointerDown={sample ? undefined : () => warmReviewStart(user?.id)}
      onClick={() => navigate(sample ? '/review?sample=1' : '/review')}>
      {pending ? `${pending}개 이어하기` : firstVisit ? '샘플 복습 시작' : `${size}개 복습 시작`} <span>조용히 →</span>
    </button>}
    {gauges}
  </section>;
}
