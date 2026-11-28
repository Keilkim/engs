import { useEffect, useMemo, useState } from 'react';
import { readingPositions } from '../services/readingPosition.js';
import { createPositionRecorder, RESUME_WAIT_MS } from '../utils/resumePosition.js';

// While the spot keeps moving (playback, scrolling), write it at most this often.
export const POSITION_SAVE_INTERVAL_MS = 10000;

/**
 * The automatically remembered spot in one source. `position` is what was saved
 * before (null for none) once `ready`: the server's copy, or this device's copy when the
 * server takes longer than RESUME_WAIT_MS to answer. `note(position)` remembers where the learner
 * is now (throttled), `flush()` writes it right away. Pending spots are also written
 * when the page goes to the background, is closed, or this viewer unmounts.
 */
export default function useReadingPosition(sourceId) {
  const [loaded, setLoaded] = useState({ sourceId: null, position: null });

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      const local = readingPositions.peekAll()[String(sourceId)] ?? null;
      setLoaded(current => (current.sourceId === sourceId ? current : { sourceId, position: local }));
    }, RESUME_WAIT_MS);
    readingPositions.load(sourceId)
      .then(position => { if (active) setLoaded({ sourceId, position }); })
      .catch(() => { if (active) setLoaded({ sourceId, position: null }); })
      .finally(() => clearTimeout(timer));
    return () => { active = false; clearTimeout(timer); };
  }, [sourceId]);

  const recorder = useMemo(() => createPositionRecorder({
    save: position => readingPositions.save(sourceId, position),
    interval: POSITION_SAVE_INTERVAL_MS,
  }), [sourceId]);

  useEffect(() => {
    const flush = () => recorder.flush();
    const onVisibility = () => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      flush();
      recorder.dispose();
    };
  }, [recorder]);

  const ready = loaded.sourceId === sourceId;
  return { ready, position: ready ? loaded.position : null, note: recorder.note, flush: recorder.flush };
}
