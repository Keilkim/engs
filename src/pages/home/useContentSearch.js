import { useEffect, useState, useSyncExternalStore } from 'react';
import { searchSources } from '../../services/search';
import { createSearchSession } from './searchSession';

/**
 * Home's search by words and meaning: the session's state for `query` (debounced,
 * stale requests aborted) and its actions. The favorites toggle narrows the server
 * search too (pinnedOnly), so the results always agree with the star.
 */
export default function useContentSearch(query, { pinnedOnly = false } = {}) {
  const [session] = useState(() => createSearchSession({ fetchPage: searchSources }));
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);

  useEffect(() => {
    session.setQuery(query, { pinnedOnly });
  }, [session, query, pinnedOnly]);

  useEffect(() => () => session.dispose(), [session]);

  // "연결되면 다시 찾아볼게요": a search that failed only for the connection asks
  // again by itself once the browser is back online.
  useEffect(() => {
    const onOnline = () => session.reconnect();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [session]);

  return {
    ...state,
    loadMore: session.loadMore,
    retry: session.retry,
    flush: session.flush,
  };
}
