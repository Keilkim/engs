import { readingProgress } from '../utils/resumePosition';
import './reading-progress.css';

/**
 * A thin bar for how far into a source the learner got, from its remembered
 * position (page of pages, or seconds of the video). Nothing when that is unknown
 * or nothing has been read yet. `announce` adds the number for screen readers
 * (inside a button whose text is read out); otherwise it is decorative.
 */
export default function ReadingProgressBar({ position, className = '', announce = false }) {
  const progress = readingProgress(position);
  if (!(progress > 0)) return null;
  return (
    <span className={`reading-progress ${className}`.trim()} style={{ '--progress': progress }}
      aria-hidden={announce ? undefined : 'true'}>
      <span className="reading-progress-fill" aria-hidden="true" />
      {announce && <span className="reading-progress-text">{`${Math.round(progress * 100)}% 진행`}</span>}
    </span>
  );
}
