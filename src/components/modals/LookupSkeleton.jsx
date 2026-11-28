import { SkeletonBlock } from '../Skeleton';

const WORD_LINES = ['92%', '78%', '56%'];
const PATTERN_LINES = ['44%', '86%', '64%'];

/**
 * The word or grammar menu while the meaning is on its way: the shape of the answer
 * (meaning lines, or translation and pattern rows with their checkboxes) as skeleton
 * blocks, and what is happening ("찾는 중…" / "분석 중…") centered over it.
 */
export default function LookupSkeleton({ variant = 'word', label }) {
  return (
    <div className="lookup-skeleton" aria-busy="true">
      <div className="lookup-skeleton-shape" aria-hidden="true">
        {variant === 'grammar' ? (
          <>
            <SkeletonBlock text width="96%" />
            <SkeletonBlock text width="70%" />
            {[0, 1].map(row => (
              <div key={row} className="lookup-skeleton-pattern">
                <SkeletonBlock className="lookup-skeleton-check" />
                <div className="lookup-skeleton-lines">
                  {PATTERN_LINES.map((width, index) => <SkeletonBlock key={index} text width={width} />)}
                </div>
              </div>
            ))}
          </>
        ) : (
          WORD_LINES.map((width, index) => <SkeletonBlock key={index} text width={width} />)
        )}
        <SkeletonBlock className="lookup-skeleton-action" />
      </div>
      <p className="lookup-skeleton-label" role="status"><span>{label}</span></p>
    </div>
  );
}
