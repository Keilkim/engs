import { useMemo, useCallback } from 'react';
import { segmentIndexAt } from '../utils/captionSteps';

export function useCaptionSync(segments, currentTime) {
  // Binary search (utils/captionSteps): cheap even for very long (800+ line)
  // transcripts. Overlapping captions follow the newer line; a gap between lines
  // keeps the previous one active; before the first caption nothing is.
  const currentSegmentIndex = useMemo(() => segmentIndexAt(segments, currentTime), [segments, currentTime]);

  const isActiveIndex = useCallback((index) => {
    return index === currentSegmentIndex;
  }, [currentSegmentIndex]);

  return { currentSegmentIndex, isActiveIndex };
}

export default useCaptionSync;
