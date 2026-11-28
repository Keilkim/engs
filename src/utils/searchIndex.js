// What the library search index is built from, shared by the server
// (api/_lib/searchText.js) and the app (src/services/search.js, source.ts).

// The index's version: the server writes it with every indexed source, and Home's
// back-fill re-indexes a source indexed under an older one. Bump it when the text a
// source is searched by, the chunking or the embedding model changes.
export const SEARCH_INDEX_VERSION = 1;

// The sources columns a source's searchable text is read from (sourceText). A
// write to any of them asks for the source to be indexed again; an unchanged text
// costs nothing there (same content hash).
export const SEARCH_TEXT_COLUMNS = Object.freeze(['content', 'ocr_data', 'captions_data', 'youtube_data']);

// The longest query the search answers (api/search.js refuses a longer one). A
// pasted paragraph is cut to it rather than refused.
export const SEARCH_MAX_QUERY_LENGTH = 200;

/** The query as it is sent: spaces squashed, at most SEARCH_MAX_QUERY_LENGTH characters. */
export function clampSearchQuery(query) {
  let text = String(query ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= SEARCH_MAX_QUERY_LENGTH) return text;
  text = text.slice(0, SEARCH_MAX_QUERY_LENGTH);
  // Never end on half of a surrogate pair (an emoji cut in two).
  if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
  return text.trimEnd();
}
