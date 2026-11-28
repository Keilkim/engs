import { useNavigate } from 'react-router-dom';
import AppHeader from '../../components/AppHeader';
import MyDictionary from '../../components/MyDictionary';
import LearningStats from '../../containers/stats-dashboard/LearningStats';
import useReviewStatuses from './useReviewStatuses';
import './words.css';

// Warm the practice screen's code when a pick is made, so 따로 연습 opens on a loaded page.
const loadReview = () => import('../review/Review');

// 내 단어장: everything saved (words, grammar, sentence patterns) and where each stands in review,
// in one list. Picking entries in review and tapping 따로 연습 opens the practice with exactly those.
export default function Words() {
  const navigate = useNavigate();
  const review = useReviewStatuses();

  function practice(ids) {
    loadReview().catch(() => {});
    navigate('/review', { state: { practiceIds: ids } });
  }

  return (
    <div className="words-screen">
      <AppHeader current="words" />
      <main className="words-content">
        <h1 className="app-page-title">내 단어장</h1>
        <LearningStats cards={review.cards?.length ?? null} loading={!review.ready} />
        <MyDictionary review={review} onPractice={practice} />
      </main>
    </div>
  );
}
