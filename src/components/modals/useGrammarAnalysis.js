import { useState, useCallback } from 'react';
import { analyzeGrammarPatterns } from '../../services/ai';
import { createAnnotation, getSavedPatternKeys } from '../../services/annotation';
import { expressionKey, isSavedPattern } from '../../services/savedPatterns';
import { logError } from '../../utils/errors';
import { saveFailureMessage } from './saveFailure';
import { useSavedCheck } from './useSavedCheck';
import { groupWordBoxes } from '../../utils/grammarMarkers';
import { validatePattern } from '../../services/ai/grammarPrompt';

/**
 * Hook for grammar pattern analysis, selection, and save logic
 */
export function useGrammarAnalysis({ word, wordBbox, sentenceWords, sourceId, currentPage, onSaved, onClose, sourceType, segmentIndex, wordIndex, timestamp, sceneStart, sceneEnd }) {
  const isVideo = sourceType === 'youtube' || sourceType === 'instagram';
  const [grammarData, setGrammarData] = useState(null);
  const [checkedPatterns, setCheckedPatterns] = useState([]);
  const [savedPatterns, setSavedPatterns] = useState(null);
  const { checking, retryCheck, check, clearCheck } = useSavedCheck();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Saving keeps the analysis on screen; a failed save is one inline line and Save retries.
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  const reset = useCallback(() => {
    setGrammarData(null);
    setCheckedPatterns([]);
    setSavedPatterns(null);
    clearCheck();
    setLoading(false);
    setError('');
    setSaving(false);
    setSaveError('');
  }, [clearCheck]);

  const loadExisting = useCallback((data, signal) => {
    setGrammarData(data);
    check(signal, () => getSavedPatternKeys(data.patterns || [], signal), setSavedPatterns);
  }, [check]);

  const handleAnalyze = useCallback(async (signal) => {
    if (!word) return;
    setError('');
    setSaveError('');
    setGrammarData(null); // clear stale data so nothing old flashes while loading
    setCheckedPatterns([]);
    setSavedPatterns(null);
    clearCheck();
    setLoading(true);

    try {
      const result = await analyzeGrammarPatterns(word, { signal });
      if (signal.aborted) return;
      const patterns = result.patterns || [];
      setGrammarData({
        originalText: word,
        translation: result.translation || '',
        patterns,
        degraded: result.degraded || false,
        reason: result.reason || '',
      });
      setLoading(false);
      if (!patterns.length) return;
      await check(signal, () => getSavedPatternKeys(patterns, signal), saved => {
        setSavedPatterns(saved);
        setCheckedPatterns(patterns.flatMap((pattern, i) => isSavedPattern(saved, pattern) ? [] : [i]));
      });
    } catch {
      if (signal.aborted) return;
      // Leave grammarData null so the UI shows a real "분석 실패" state
      // (a genuinely empty-but-successful analysis still returns normally).
      setError('grammarFailed');
      setGrammarData(null);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [word, check, clearCheck]);

  function togglePattern(index) {
    if (checking || retryCheck || saving || isSavedPattern(savedPatterns, grammarData?.patterns[index])) return;
    setCheckedPatterns(prev =>
      prev.includes(index)
        ? prev.filter(i => i !== index)
        : [...prev, index]
    );
  }

  function notePatternSaved(pattern) {
    const key = expressionKey(pattern);
    if (!key) return;
    setSavedPatterns(prev => ({
      grammar: prev?.grammar || new Set(),
      standalone: new Set([...(prev?.standalone || []), key]),
    }));
    setCheckedPatterns(prev => prev.filter(index => expressionKey(grammarData.patterns[index]) !== key));
  }

  async function handleSave() {
    if (!grammarData || loading || checking || retryCheck || saving) return;
    const selected = checkedPatterns.map(i => grammarData.patterns[i])
      .filter(pattern => pattern && !isSavedPattern(savedPatterns, pattern));
    if (grammarData.patterns.length ? !selected.length : !grammarData.translation) return;
    setSaving(true);
    setSaveError('');

    try {
      const selectedPatterns = selected.map(p => validatePattern(p, grammarData.originalText));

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
    grammarData, checkedPatterns, savedPatterns, checking, retryCheck, notePatternSaved, loading, error, saving, saveError,
    reset, loadExisting, handleAnalyze, handleSave, togglePattern,
  };
}
