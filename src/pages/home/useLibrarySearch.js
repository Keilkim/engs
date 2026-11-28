import { useMemo } from 'react';

/**
 * Which of the library's sources answer a search. Today this is a local filter on
 * the title (case-insensitive substring); the favorites toggle narrows first. It is
 * the one place Home asks "what matches?", so a ranked (semantic) search can
 * replace the body without touching the toolbar or the grid.
 */
export function searchLibrary(sources, query, { favoritesOnly = false } = {}) {
  const pool = favoritesOnly ? sources.filter(source => source.pinned) : sources;
  const needle = query.trim().toLowerCase();
  if (!needle) return pool;
  return pool.filter(source => source.title?.toLowerCase().includes(needle));
}

/**
 * Which empty message fits when nothing matches. A query that finds nothing among the
 * favorites but would find something in the whole library says so ('search-favorites'),
 * because the star toggle's color is otherwise the only cue that it hides the match.
 */
export function emptyKindOf(sources, query, { favoritesOnly = false, results } = {}) {
  const searching = query.trim().length > 0;
  if (!searching) return favoritesOnly ? 'favorites' : 'library';
  const found = results ?? searchLibrary(sources, query, { favoritesOnly });
  if (favoritesOnly && found.length === 0 && searchLibrary(sources, query).length > 0) return 'search-favorites';
  return 'search';
}

/**
 * Home's search state for the grid: the matching sources, whether a query is
 * active, and which empty message fits when nothing matches.
 */
export default function useLibrarySearch(query, sources, { favoritesOnly = false } = {}) {
  return useMemo(() => {
    const results = searchLibrary(sources, query, { favoritesOnly });
    return {
      results,
      searching: query.trim().length > 0,
      emptyKind: emptyKindOf(sources, query, { favoritesOnly, results }),
    };
  }, [sources, query, favoritesOnly]);
}
