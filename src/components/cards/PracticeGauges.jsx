import { progressGauges } from '../../utils/practiceProgress';
import { SkeletonBlock } from '../Skeleton';

/**
 * One quiet row under today's review: 오늘, 이번 주, 이번 달 against the calm targets,
 * each a segmented bar with its percent at the right. Past 100% a bar stays full and
 * the extra goes round again in a deeper orange ("+13%"). While the days are still
 * on their way the row is already in its final shape (empty bars, a placeholder
 * percent); with no days to show at all it is left out. `left` is how many cards
 * today still offers (null when unknown), so a finished short day reads as 100%.
 */
export default function PracticeGauges({ days, size, left = null, loading = false }) {
  if (!days && !loading) return null;
  const gauges = progressGauges(days, size, new Date(), { left });
  const pending = !days;
  return (
    <div className="practice-gauges" role="group" aria-label="복습 권장량" aria-busy={pending || undefined}>
      {gauges.map(gauge => (
        <div key={gauge.key} className="practice-gauge" role={pending ? undefined : 'img'} aria-label={pending ? undefined : gauge.ariaLabel}>
          <span className="practice-gauge-label" aria-hidden="true">{gauge.label}</span>
          <span className={`practice-gauge-value${gauge.over ? ' is-over' : ''}`} aria-hidden="true">
            {pending ? <SkeletonBlock text width="26px" /> : gauge.text}
          </span>
          <span className="practice-gauge-track" aria-hidden="true">
            {gauge.segments.map((segment, index) => (
              <span key={index} className="practice-gauge-segment">
                <span className="practice-gauge-fill" style={{ '--fill': pending ? 0 : segment.fill }} />
                <span className="practice-gauge-lap" style={{ '--fill': pending ? 0 : segment.lap }} />
              </span>
            ))}
          </span>
        </div>
      ))}
    </div>
  );
}
