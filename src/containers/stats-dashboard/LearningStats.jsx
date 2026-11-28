import { useEffect, useState } from 'react';
import { getWeeklyStats } from '../../services/stats';
import { SkeletonBlock } from '../../components/Skeleton';
import { statsPieces } from './learningStreak';

/**
 * The learning record in one quiet line: "복습 카드 128 · 오늘 12개 복습 · 3일 연속".
 * `cards` (the review card count) comes from the list the screen already reads, `loading` while
 * it is on its way; the week's reviews are read here. A failed read leaves out what it would have said.
 */
export default function LearningStats({ cards = null, loading = false }) {
  const [week, setWeek] = useState(undefined); // undefined: on its way; null: could not be read

  useEffect(() => {
    let live = true;
    getWeeklyStats().then(days => { if (live) setWeek(days); }).catch(() => { if (live) setWeek(null); });
    return () => { live = false; };
  }, []);

  if (loading || week === undefined) {
    return <p className="learning-stats" aria-hidden="true"><SkeletonBlock text width="210px" /></p>;
  }
  const pieces = statsPieces({ cards, week });
  if (!pieces.length) return null;
  return (
    <p className="learning-stats">
      <span className="sr-only">학습 기록: </span>
      {pieces.map((piece, index) => (
        <span key={piece}>
          {index > 0 && <span className="learning-stats-dot" aria-hidden="true"> · </span>}
          {piece}
        </span>
      ))}
    </p>
  );
}
