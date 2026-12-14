import { useMemo, useRef, useState } from 'react';
import { createSentencePattern } from '../../services/annotation';
import { expressionKey, isSavedPattern } from '../../services/savedPatterns';
import { prepareSentence } from '../../utils/grammarRoles';
import LookupSkeleton from './LookupSkeleton';
import PatternPieces from '../PatternPieces';
import { useToast } from '../feedback';

export default function GrammarModeContent({
  grammarData, checkedPatterns, loading, saving = false, saveError = '',
  savedPatterns, checking, retryCheck, onPatternSaved,
  existingAnnotation,
  onSave, onDelete, onClose, onRetry,
  onTogglePattern,
  ko,
}) {
  const toast = useToast();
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
    if (checking || retryCheck || saving || savedPatterns?.standalone.has(expressionKey(pattern))
      || pendingPatternIds.has(index) || handledPatterns.current.has(pattern)) return;
    handledPatterns.current.add(pattern);
    const parts = pattern.words || [];
    const patternText = parts.join('...');
    const explanation = pattern.explanation || '';
    const example = grammarData.originalText || '';
    setPending(index, true);
    try {
      await createSentencePattern(patternText, parts, explanation, example);
      onPatternSaved(pattern);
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
    const saved = savedPatterns?.standalone.has(expressionKey(pattern));
    return (
      <button
        className={`save-pattern-btn hit-44${saved ? ' saved' : ''}`}
        onClick={() => handleSaveAsPattern(pattern, i)}
        disabled={checking || !!retryCheck || saving || saved || pendingPatternIds.has(i)}
        aria-busy={pendingPatternIds.has(i) || undefined}
        title={saved ? '문장 패턴에 저장했어요' : '문장 패턴으로 저장'}
        aria-label={saved ? '문장 패턴에 저장했어요' : '문장 패턴으로 저장'}
      >
        {saved ? '✓' : '+P'}
      </button>
    );
  };

  const retry = retryCheck && <button className="retry-btn" onClick={retryCheck}>다시 확인</button>;
  const checkError = retryCheck && <p className="word-menu-save-error" role="alert">저장 여부를 확인하지 못했어요.</p>;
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
        {checkError}
        <div className="word-menu-actions">
          <button className="delete-btn" onClick={onDelete} disabled={loading}>
            삭제
          </button>
          {retry}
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
    const allSaved = hasPatterns && grammarData.patterns.every(pattern => isSavedPattern(savedPatterns, pattern));
    return (
      <>
        <div className="word-menu-body">
          {grammarData.translation && (
            <p className="grammar-translation">{grammarData.translation}</p>
          )}
          {hasPatterns ? (
            <div className="grammar-patterns">
              {grammarData.patterns.map((pattern, i) => {
                const saved = isSavedPattern(savedPatterns, pattern);
                return (
                  <div key={i} className="pattern-checkbox-row">
                    <label className={`pattern-checkbox${saved ? ' is-saved' : ''}`}>
                      <input
                        type="checkbox"
                        checked={!saved && checkedPatterns.includes(i)}
                        disabled={checking || !!retryCheck || saving || saved || pendingPatternIds.has(i)}
                        onChange={() => onTogglePattern(i)}
                      />
                      <div className="pattern-content">
                        <span className="pattern-words">{pattern.words?.join(' ')}
                          {saved && <span className="pattern-saved-label">저장됨</span>}
                        </span>
                        <PatternPieces pattern={pattern} prepared={prepared} />
                        <span className="pattern-explanation">{pattern.explanation}</span>
                      </div>
                    </label>
                    {patternButton(pattern, i)}
                  </div>
                );
              })}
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
        {checkError}
        <div className="word-menu-actions">
          {grammarData.degraded && onRetry && (
            <button className="retry-btn" onClick={onRetry} disabled={loading}>
              {ko('wordMenu.retry')}
            </button>
          )}
          {retry || <button
            className={`save-btn${allSaved ? ' is-saved' : ''}`}
            onClick={onSave}
            disabled={loading || checking || saving || pendingPatternIds.size > 0 || (hasPatterns ? checkedPatterns.length === 0 : !grammarData.translation)}
            aria-busy={checking || saving || undefined}
          >
            {checking ? '확인 중…' : allSaved ? '저장됨' : saving ? ko('grammar.saving') : saveError ? '다시 저장' : '저장'}
          </button>}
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
