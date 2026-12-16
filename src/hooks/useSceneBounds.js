import { useState, useEffect } from 'react';
import { getSourceCaptions } from '../services/source';
import { reelSentenceBounds } from '../utils/captionRows';

/**
 * Resolve the scene window [start, end] for a word saved from a video.
 *
 * Preferred path: annotations saved after the pause-chunk feature landed persist
 * authoritative `sceneStart`/`sceneEnd` (the exact bounds of the row the user
 * studied). Only older Reels need checking for a mid-sentence cut.
 *
 * Legacy path (older annotations, no scene bounds): look up the containing STORED
 * segment by `segmentIndex` to recover the sentence end. The stored `segments`
 * array is never mutated by the upgrade flow, so these indices stay valid forever.
 *
 * Either way, until a value resolves it falls back to `fallbackStart` (the word
 * timestamp) with no end, so playback still works — it just won't auto-stop.
 */
export default function useSceneBounds({ sourceId, segmentIndex, fallbackStart, sceneStart, sceneEnd, legacyReel }) {
  const hasExplicitBounds = typeof sceneStart === 'number';
  const checkSentence = legacyReel && hasExplicitBounds && sourceId != null && segmentIndex != null;
  const [checking, setChecking] = useState(checkSentence);

  // Seed with explicit bounds when available so there is no fetch and no flash.
  const [resolved, setResolved] = useState(
    hasExplicitBounds
      ? { start: sceneStart, end: typeof sceneEnd === 'number' ? sceneEnd : null }
      : null
  );

  useEffect(() => {
    if (hasExplicitBounds && !checkSentence) return;
    if (sourceId == null || segmentIndex == null) return;

    let cancelled = false;
    // Don't hold up the original clip on a slow or offline captions read.
    let timer;
    if (checkSentence) timer = setTimeout(() => { cancelled = true; setChecking(false); }, 1500);
    (async () => {
      try {
        const captions = await getSourceCaptions(sourceId);
        if (cancelled) return;
        if (checkSentence) {
          const bounds = reelSentenceBounds(captions, segmentIndex, sceneStart, sceneEnd);
          if (bounds) setResolved(bounds);
          return;
        }
        const seg = (captions?.originalSegments ?? captions?.segments)?.[segmentIndex];
        if (seg && typeof seg.start === 'number') {
          setResolved({
            start: seg.start,
            end: typeof seg.end === 'number' ? seg.end : null,
          });
        }
      } catch {
        // Keep the saved bounds or word timestamp.
      } finally {
        clearTimeout(timer);
        if (!cancelled && checkSentence) setChecking(false);
      }
    })();

    return () => { cancelled = true; clearTimeout(timer); };
  }, [sourceId, segmentIndex, hasExplicitBounds, checkSentence, sceneStart, sceneEnd]);

  if (checking) return null;
  return resolved ?? { start: fallbackStart, end: null };
}
