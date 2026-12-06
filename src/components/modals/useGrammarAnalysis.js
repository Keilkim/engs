import { useState, useCallback, useRef } from 'react';
import { analyzeGrammarPatterns } from '../../services/ai';
import { createAnnotation } from '../../services/annotation';
import { logError } from '../../utils/errors';
import { saveFailureMessage } from './saveFailure';
import { groupWordBoxes } from '../../utils/grammarMarkers';
import { validatePattern } from '../../services/ai/grammarPrompt';

/**
 * Hook for grammar pattern analysis, selection, and save logic
 */
export function useGrammarAnalysis({ word, wordBbox, sentenceWords, sourceId, currentPage, onSaved, onClose, sourceType, segmentIndex, wordIndex, timestamp, sceneStart, sceneEnd }) {
  const isVideo = sourceType === 'youtube' || sourceType === 'instagram';
  const [grammarData, setGrammarData] = useState(null);
  const [checkedPatterns, setCheckedPatterns] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Saving keeps the analysis on screen; a failed save is one inline line and Save retries.
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  // Monotonic token for in-flight analyses. Every reset() or new handleAnalyze()
  // bumps it; a resolved analysis only writes state if its token is still current.
  // Without this, cancelling mid-analysis and immediately re-long-pressing the
  // same sentence let the FIRST (stale) Gemini response arrive after re-open and
  // flash the old result before the new one — the "결과가 2번 뜬다" bug.
  const analyzeSeqRef = useRef(0);

  const reset = useCallback(() => {
    analyzeSeqRef.current += 1; // invalidate any in-flight analysis
    setGrammarData(null);
    setCheckedPatterns([]);
    setLoading(false);
    setError('');
    setSaving(false);
    setSaveError('');
  }, []);

  const loadExisting = useCallback((data) => {
    setGrammarData(data);
  }, []);

  const handleAnalyze = useCallback(async () => {
    if (!word) return;
    const seq = ++analyzeSeqRef.current; // supersedes any earlier in-flight analysis
    setError('');
    setSaveError('');
    setGrammarData(null); // clear stale data so nothing old flashes while loading
    setLoading(true);

    try {
      const result = await analyzeGrammarPatterns(word);
      if (seq !== analyzeSeqRef.current) return; // superseded (closed/re-opened) → discard
      setGrammarData({
        originalText: word,
        translation: result.translation || '',
        patterns: result.patterns || [],
        degraded: result.degraded || false,
        reason: result.reason || '',
      });
      setCheckedPatterns(result.patterns?.map((_, i) => i) || []);
    } catch {
      if (seq !== analyzeSeqRef.current) return; // discard a stale failure too
      // Leave grammarData null so the UI shows a real "분석 실패" state
      // (a genuinely empty-but-successful analysis still returns normally).
      setError('grammarFailed');
      setGrammarData(null);
    } finally {
      if (seq === analyzeSeqRef.current) setLoading(false);
    }
  }, [word]);

  function togglePattern(index) {
    setCheckedPatterns(prev =>
      prev.includes(index)
        ? prev.filter(i => i !== index)
        : [...prev, index]
    );
  }

  async function handleSave() {
    // Allow saving when there is at least a translation, even with no patterns
    // (a sentence + its translation is still a useful review card).
    if (!grammarData || loading || saving) return;
    if (checkedPatterns.length === 0 && !grammarData.translation) return;
    setSaving(true);
    setSaveError('');

    try {
      const selectedPatterns = checkedPatterns
        .map(i => grammarData.patterns[i])
        .filter(Boolean)
        .map(p => validatePattern(p, grammarData.originalText));

      let selectionRect;
      if (isVideo) {
        selectionRect = JSON.stringify({
          type: sourceType === 'instagram' ? 'instagram_grammar' : 'youtube_grammar',
          segmentIndex, // STORED-segment index (translated from the display row)
          wordIndex,
          timestamp,
          ...(typeof sceneStart === 'number' ? { sceneStart } : {}),
          ...(typeof sceneEnd === 'number' ? { sceneEnd } : {}),
        });
      } else {
        const lineGroups = groupWordBoxes(sentenceWords || []);
        selectionRect = JSON.stringify({
          bounds: wordBbox,
          lines: lineGroups.length > 0 ? lineGroups : null,
          words: sentenceWords?.map(({ text, bbox }) => ({ text, bbox })) || null,
          page: currentPage,
        });
      }

      const annotationData = {
        source_id: sourceId,
        type: 'highlight',
        selected_text: word,
        selection_rect: selectionRect,
        ai_analysis_json: JSON.stringify({
          type: 'grammar',
          originalText: word,
          translation: grammarData.translation,
          patterns: selectedPatterns,
        }),
      };

      // The service confirms both writes and compensates a failed review insert
      // before this row can enter the displayed annotation list.
      const saved = await createAnnotation(annotationData);
      onSaved?.(saved);
      onClose(true);
    } catch (err) {
      logError('useGrammarAnalysis.save', err);
      // Nothing was optimistically added, so nothing to roll back. Keep the menu
      // open with the analysis shown; the inline line is the only signal.
      setSaveError(saveFailureMessage(err));
      setSaving(false);
    }
  }

  return {
    grammarData, checkedPatterns, loading, error, saving, saveError,
    reset, loadExisting, handleAnalyze, handleSave, togglePattern,
  };
}
