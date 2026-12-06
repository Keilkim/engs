import { useState, useCallback, useEffect, useRef } from 'react';
import { getSource, touchSource } from '../../../services/source';
import { getAnnotations, getVocabulary, getSentencePatterns } from '../../../services/annotation';
import { safeJsonParse } from '../../../utils/errors';

// Embedded Instagram posts use the document viewer and can carry timed captions.
const VIEWER_COLUMNS = 'id, user_id, title, type, file_path, screenshot, thumbnail, pages, ocr_data, content, captions_data, source_language, pinned, to_read, created_at, last_accessed';

// Only an article (url + content) highlights the library-wide vocabulary in its HTML.
const isArticle = source => source?.type === 'url' && !!source.content;

/**
 * Hook for managing source data, annotations, and (for articles) vocabulary.
 * The heavy `pages` JSON is parsed once and kept only as the parsed array; the
 * source in state carries `pages: null` so the strings are never held twice.
 */
export function useSourceData(sourceId) {
  const [source, setSourceState] = useState(null);
  const [pages, setPages] = useState(null);
  const [annotations, setAnnotations] = useState([]);
  const [vocabulary, setVocabulary] = useState([]);
  const [sentencePatterns, setSentencePatterns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const articleRef = useRef(false);

  // Accept a full row (initial load, recovery): split off and parse its pages.
  const setSource = useCallback(row => {
    if (!row) {
      setSourceState(null);
      setPages(null);
      return;
    }
    const { pages: rawPages, ...rest } = row;
    if (rawPages !== undefined) setPages(rawPages ? safeJsonParse(rawPages, null) : null);
    setSourceState({ ...rest, pages: null });
  }, []);

  // Library-wide highlights for article HTML, fetched off the first-paint path.
  const loadArticleHighlights = useCallback(async () => {
    if (!articleRef.current) return;
    try {
      const [vocabData, patternsData] = await Promise.all([getVocabulary(), getSentencePatterns()]);
      setVocabulary(vocabData || []);
      setSentencePatterns(patternsData || []);
    } catch (err) {
      console.error('[useSourceData] highlight load error:', err);
    }
  }, []);

  const loadData = useCallback(async (currentSource = null) => {
    // Only show loading spinner on initial load (flicker prevention)
    if (!currentSource) setLoading(true);
    try {
      const [sourceData, annotationsData] = await Promise.all([
        getSource(sourceId, VIEWER_COLUMNS),
        getAnnotations(sourceId),
      ]);
      articleRef.current = isArticle(sourceData);
      setSource(sourceData);
      setAnnotations(annotationsData || []);
      return sourceData;
    } catch (err) {
      setError('자료를 불러오지 못했어요.');
      console.error('[useSourceData] loadData error:', err);
      return null;
    } finally {
      setLoading(false);
    }
  }, [sourceId, setSource]);

  // After the first paint: stamp "last opened" and load article highlights.
  useEffect(() => {
    if (!source?.id) return;
    touchSource(source.id);
    loadArticleHighlights();
  }, [source?.id, loadArticleHighlights]);

  // Backwards-compatible accessor returning the parsed pages (no re-parse).
  const getPages = useCallback(() => pages, [pages]);

  return {
    source,
    annotations,
    vocabulary,
    sentencePatterns,
    loading,
    error,
    loadData,
    loadArticleHighlights,
    setSource,
    setSourceState,
    setAnnotations,
    setVocabulary,
    pages,
    getPages,
  };
}
