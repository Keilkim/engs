import { useState, useCallback, useRef } from 'react';
import { transcribeYouTubeWithWhisper, buildWhisperConfirm, mapWhisperError } from '../services/ai/youtube';
import { useConfirm } from '../components/feedback';
import { attachWhisperTimings } from '../services/source';
import { getWordTimeline } from '../utils/captionWords';

// Cross-tab / retry guard so a re-tap or a second tab can't pay for the same
// transcription twice while one is already in flight.
const LOCK_PREFIX = 'whisper_upgrade_lock:';
const LOCK_TTL_MS = 30 * 60 * 1000; // 30 min — longer than any realistic transcription
// Storage can be blocked (private mode, site data off): then the in-memory
// guard below is the only lock, which still covers this tab.
const readLock = (key) => { try { return Number(localStorage.getItem(key) || 0); } catch { return 0; } };
const writeLock = (key) => { try { localStorage.setItem(key, String(Date.now())); } catch { /* blocked */ } };
const clearLock = (key) => { try { localStorage.removeItem(key); } catch { /* blocked */ } };

/**
 * Drives the paid "정밀 타이밍 업그레이드" (Whisper re-transcription) for an
 * EXISTING source that only has YouTube-caption timing. On success it attaches
 * the word timings non-destructively and hands the updated row back via
 * `onUpgraded` so the viewer can refresh without a refetch.
 *
 * States: idle → transcribing → saving → done | error.
 */
export function useWhisperUpgrade({ source, onUpgraded }) {
  const [status, setStatus] = useState('idle');
  const [progressMsg, setProgressMsg] = useState('');
  const [error, setError] = useState('');
  const runningRef = useRef(false);
  const confirm = useConfirm();

  const startUpgrade = useCallback(async () => {
    const videoId = source?.youtube_data?.video_id;
    if (!videoId || runningRef.current) return;

    // Already has word timings (upgraded elsewhere / whisper-sourced) → nothing to pay for.
    if (getWordTimeline(source.captions_data)) {
      setStatus('done');
      return;
    }

    const durationSec = source.youtube_data?.duration || 0;
    if (!(await confirm(buildWhisperConfirm(durationSec)))) return;

    const lockKey = LOCK_PREFIX + source.id;
    const existing = readLock(lockKey);
    if (existing && Date.now() - existing < LOCK_TTL_MS) {
      setStatus('error');
      setError('이미 업그레이드가 진행 중이에요. 잠시 후 다시 확인해 주세요.');
      return;
    }

    runningRef.current = true;
    writeLock(lockKey);
    setError('');
    setStatus('transcribing');
    try {
      const result = await transcribeYouTubeWithWhisper(videoId, 'en', setProgressMsg, durationSec);
      if (!result || !result.segments?.length) {
        setStatus('error');
        setError('이 영상에서 말소리를 찾지 못했어요.');
        return;
      }

      setStatus('saving');
      setProgressMsg('타이밍 저장 중…');
      const row = await attachWhisperTimings(source.id, source.captions_data, {
        segments: result.segments,
        language: result.language || 'en',
        duration: result.duration,
      });
      setStatus('done');
      setProgressMsg('');
      onUpgraded?.(row);
    } catch (err) {
      setStatus('error');
      setError(mapWhisperError(err));
    } finally {
      runningRef.current = false;
      clearLock(lockKey);
    }
  }, [source, onUpgraded, confirm]);

  return {
    status,
    progressMsg,
    error,
    isRunning: status === 'transcribing' || status === 'saving',
    startUpgrade,
  };
}

export default useWhisperUpgrade;
