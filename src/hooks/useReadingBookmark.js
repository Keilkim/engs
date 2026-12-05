import { useCallback, useEffect, useRef, useState } from 'react';
import { readingBookmarks } from '../services/readingBookmark.js';
import { useToast } from '../components/feedback';
import { RESUME_WAIT_MS } from '../utils/resumePosition.js';

/**
 * The manual bookmark of one source. `ready` once it is loaded (saving needs that); `settled`
 * once the load finished, failed, or took longer than opening should wait (RESUME_WAIT_MS),
 * so a slow connection never holds the page and moves it later. What saving and removing did
 * is said on the app's status line.
 */
export default function useReadingBookmark(sourceId) {
  const toast = useToast();
  const [state, setState] = useState({ sourceId: null, bookmark: null, ready: false });
  const [waitedFor, setWaitedFor] = useState(null);
  const generation = useRef(0);
  const busy = useRef(false);
  const ready = state.sourceId === sourceId && state.ready;
  const bookmark = state.sourceId === sourceId ? state.bookmark : null;

  useEffect(() => {
    const token = ++generation.current;
    busy.current = false;
    let active = true;
    const timer = setTimeout(() => setWaitedFor(sourceId), RESUME_WAIT_MS);
    readingBookmarks.load(sourceId).then(value => {
      if (active) setState({ sourceId, bookmark: value, ready: true });
    }).catch(() => {
      if (!active) return;
      setState({ sourceId, bookmark: null, ready: false });
      toast.show({ tone: 'error', key: 'bookmark', message: '북마크를 불러오지 못했어요. 자료를 다시 열어 주세요.' });
    }).finally(() => clearTimeout(timer));
    return () => {
      active = false;
      clearTimeout(timer);
      if (generation.current === token) generation.current += 1;
    };
  }, [sourceId, toast]);

  const mutate = useCallback(async (position) => {
    if (!ready || busy.current) return;
    busy.current = true;
    const token = generation.current;
    try {
      const next = position
        ? await readingBookmarks.save(sourceId, position, bookmark?.id)
        : await readingBookmarks.remove(sourceId).then(() => null);
      if (generation.current === token) {
        setState({ sourceId, bookmark: next, ready: true });
        toast.show({ tone: 'success', key: 'bookmark',
          message: !position ? '북마크를 삭제했어요.' : position.kind === 'progress'
            ? `${position.percent}%에 북마크를 저장했어요.` : '북마크를 저장했어요. 다음에 여기서 이어 볼게요.' });
      }
    } catch {
      if (generation.current === token) toast.show({ tone: 'error', key: 'bookmark', message: '북마크를 변경하지 못했어요. 다시 시도해 주세요.' });
    } finally {
      if (generation.current === token) busy.current = false;
    }
  }, [ready, sourceId, bookmark?.id, toast]);

  // `settled`: nothing more to wait for before opening (no bookmark to resume when it failed or is late).
  return { bookmark, ready, settled: state.sourceId === sourceId || waitedFor === sourceId,
    save: mutate, remove: useCallback(() => mutate(null), [mutate]) };
}
