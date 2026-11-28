import { useMemo, useRef, useState } from 'react';
import { createSentencePattern } from '../../services/annotation';
import { prepareSentence } from '../../utils/grammarRoles';
import LookupSkeleton from './LookupSkeleton';
import PatternPieces from '../PatternPieces';
import { useToast } from '../feedback';

export default function GrammarModeContent({
  grammarData, checkedPatterns, loading, saving = false, saveError = '',
  existingAnnotation,
  onSave, onDelete, onClose, onRetry,
  onTogglePattern,
  ko,
}) {
  const toast = useToast();
  const [savedPatternIds, setSavedPatternIds] = useState(new Set());
  // Patterns whose save is in flight: a second tap must not store the same pattern twice.
  const [pendingPatternIds, setPendingPatternIds] = useState(new Set());
  // The same guard by pattern, read at call time: a retry from the status line runs an older
  // render's closure, which must still see a save that has since gone through (or is under way).
  const handledPatterns = useRef(new WeakSet());
  const sentence = grammarData?.originalText;
  const prepared = useMemo(() => (sentence ? prepareSentence(sentence) : null), [sentence]);
  const setPending = (index, on) => setPendingPatternIds(prev => {
    const next = new Set(prev);
    if (on) next.add(index); else next.delete(index);
    return next;
  });

  async function handleSaveAsPattern(pattern, index, retried = false) {
    if (savedPatternIds.has(index) || pendingPatternIds.has(index) || handledPatterns.current.has(pattern)) return;
    handledPatterns.current.add(pattern);
    const parts = pattern.words || [];
    const patternText = parts.join('...');
    const explanation = pattern.explanation || '';
    const example = grammarData.originalText || '';
    setPending(index, true);
    try {
      await createSentencePattern(patternText, parts, explanation, example);
      setSavedPatternIds(prev => new Set([...prev, index]));
      // A retry from the status line may land after the menu closed: confirm it there too.
      if (retried) toast.show({ tone: 'success', message: '문장 패턴에 저장했어요.' });
    } catch (err) {
      console.error('Failed to save pattern:', err);
      handledPatterns.current.delete(pattern);
      // The button stays as it was, so say so; the toast's retry works even after the menu closed.
      toast.show({
        tone: 'error',
        message: '문장 패턴을 저장하지 못했어요.',
        action: { label: '다시 시도', onClick: () => handleSaveAsPattern(pattern, index, true) },
      });
    } finally {
      setPending(index, false);
    }
  }

  const patternButton = (pattern, i) => {
    const saved = savedPatternIds.has(i);
    return (
      <button
        className={`save-pattern-btn hit-44${saved ? ' saved' : ''}`}
        onClick={() => handleSaveAsPattern(pattern, i)}
        disabled={saved || pendingPatternIds.has(i)}
        aria-busy={pendingPatternIds.has(i) || undefined}
        title={saved ? '문장 패턴에 저장했어요' : '문장 패턴으로 저장'}
        aria-label={saved ? '문장 패턴에 저장했어요' : '문장 패턴으로 저장'}
      >
        {saved ? '✓' : '+P'}
      </button>
    );
  };

  if (existingAnnotation && grammarData) {
    return (
      <>
        <div className="word-menu-body">
          {grammarData.translation && (
            <p className="grammar-translation">{grammarData.translation}</p>
          )}
          <div className="grammar-patterns">
            {grammarData.patterns?.map((pattern, i) => (
              <div key={i} className="pattern-item">
                <div className="pattern-content">
                  <span className="pattern-words">{pattern.words?.join(' ')}</span>
                  <PatternPieces pattern={pattern} prepared={prepared} />
                  <span className="pattern-explanation">{pattern.explanation}</span>
                </div>
                {patternButton(pattern, i)}
              </div>
            ))}
          </div>
        </div>
        <div className="word-menu-actions">
          <button className="delete-btn" onClick={onDelete} disabled={loading}>
            삭제
          </button>
          <button className="close-btn" onClick={onClose}>
            닫기
          </button>
        </div>
      </>
    );
  }

  if (loading) {
    return <LookupSkeleton variant="grammar" label={ko('wordMenu.analyzing')} />;
  }

  if (grammarData) {
    const hasPatterns = grammarData.patterns?.length > 0;
    return (
      <>
        <div className="word-menu-body">
          {grammarData.translation && (
            <p className="grammar-translation">{grammarData.translation}</p>
          )}
          {hasPatterns ? (
            <div className="grammar-patterns">
              {grammarData.patterns.map((pattern, i) => (
                <div key={i} className="pattern-checkbox-row">
                  <label className="pattern-checkbox">
                    <input
                      type="checkbox"
                      checked={checkedPatterns.includes(i)}
                      onChange={() => onTogglePattern(i)}
                    />
                    <div className="pattern-content">
                      <span className="pattern-words">{pattern.words?.join(' ')}</span>
                      <PatternPieces pattern={pattern} prepared={prepared} />
                      <span className="pattern-explanation">{pattern.explanation}</span>
                    </div>
                  </label>
                  {patternButton(pattern, i)}
                </div>
              ))}
            </div>
          ) : (
            <div className="empty-state">
              {grammarData.degraded
                ? ko('wordMenu.aiUnavailable')
                : (grammarData.translation ? ko('wordMenu.translationOnly') : ko('wordMenu.noPatterns'))}
              {grammarData.degraded && grammarData.reason && (
                <span className="empty-reason">{grammarData.reason}</span>
              )}
            </div>
          )}
        </div>
        {saveError && <p className="word-menu-save-error" role="alert">{saveError}</p>}
        <div className="word-menu-actions">
          {grammarData.degraded && onRetry && (
            <button className="retry-btn" onClick={onRetry} disabled={loading}>
              {ko('wordMenu.retry')}
            </button>
          )}
          <button
            className="save-btn"
            onClick={onSave}
            disabled={loading || saving || (hasPatterns ? checkedPatterns.length === 0 : !grammarData.translation)}
            aria-busy={saving || undefined}
          >
            {saving ? ko('grammar.saving') : saveError ? '다시 저장' : '저장'}
          </button>
          <button className="close-btn" onClick={onClose}>
            닫기
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="modal-error-state">{ko('wordMenu.grammarFailed')}</div>
      <div className="word-menu-actions">
        {onRetry && (
          <button className="retry-btn" onClick={onRetry} disabled={loading}>
            {ko('wordMenu.retry')}
          </button>
        )}
        <button className="close-btn" onClick={onClose}>
          닫기
        </button>
      </div>
    </>
  );
}
