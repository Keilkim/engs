import { useEffect, useState } from 'react';
import { readingPositions } from '../services/readingPosition.js';

/**
 * Every source's remembered position ({ [sourceId]: position }) for the library's
 * progress bars: this browser's copies at once, then merged with the server's.
 */
export default function useReadingProgress(userId) {
  const [positions, setPositions] = useState(() => readingPositions.peekAll());

  useEffect(() => {
    if (!userId) return undefined;
    let active = true;
    readingPositions.loadAll().then(all => { if (active) setPositions(all); }).catch(() => {});
    return () => { active = false; };
  }, [userId]);

  return positions;
}
