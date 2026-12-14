import { cleanDisplayText } from '../../utils/textUtils';
import { wordForm } from '../../utils/wordForms';
import LookupSkeleton from './LookupSkeleton';

// Map internal (lookup) error codes to a user-facing Korean message.
function errorMessage(error, ko) {
  if (!error) return '';
  return ko(`wordMenu.${error}`, '오류가 발생했습니다. 다시 시도해 주세요.');
}

// "went → go  과거형": the tapped form (what the speaker button reads), then its
// dictionary form and what changed, which the definition describes.
function WordHeading({ surface, lemma, form }) {
  const shown = wordForm({ lemma, form }, cleanDisplayText(surface));
  return (
    <span className="word-heading">
      <span className="word-text" lang="en">{shown.surface}</span>
      {shown.lemma && <span className="word-lemma">→ <span lang="en">{shown.lemma}</span></span>}
      {shown.formLabel && <span className="word-form-chip">{shown.formLabel}</span>}
    </span>
  );
}

export default function VocabModeContent({
  word, definition, phonetic, lemma = '', form = '', loading, error, saving = false, saveError = '', speaking, canSave = true,
  checking = false, retryCheck, alreadySaved = '',
  existingAnnotation,
  onSave, onRetry, onDelete, onClose,
  onSpeak, onStopSpeaking,
  ko,
}) {
  // Defensive: never render a non-string definition (legacy corrupted rows
  // stored the whole lookup object here, which crashes React).
  const safeDefinition = typeof definition === 'string' ? definition : '';

  if (existingAnnotation) {
    return (
      <>
        {error && <div className="modal-error">{errorMessage(error, ko)}</div>}
        <div className="word-menu-header">
          <WordHeading surface={existingAnnotation.selected_text} lemma={lemma} form={form} />
          <button
            className={`listen-btn hit-44 ${speaking ? 'speaking' : ''}`}
            aria-label={speaking ? '발음 멈추기' : '발음 듣기'}
            onClick={() => speaking ? onStopSpeaking() : onSpeak(existingAnnotation.selected_text)}
          >
            {speaking ? '■' : '🔊'}
          </button>
        </div>
        <div className="word-menu-body">
          {phonetic && (
            <div className="word-phonetic">{phonetic}</div>
          )}
          <div className="word-definition">
            {safeDefinition || '저장된 뜻이 없어요'}
          </div>
        </div>
        <div className="word-menu-actions">
          {onDelete && <button className="delete-btn" onClick={onDelete} disabled={loading}>
            삭제
          </button>}
          <button className="save-btn is-saved" disabled>저장됨</button>
          <button className="close-btn" onClick={onClose}>
            닫기
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="word-menu-header">
        <WordHeading surface={word} lemma={lemma} form={form} />
        <button
          className={`listen-btn hit-44 ${speaking ? 'speaking' : ''}`}
          aria-label={speaking ? '발음 멈추기' : '발음 듣기'}
          onClick={() => speaking ? onStopSpeaking() : onSpeak(word)}
        >
          {speaking ? '■' : '🔊'}
        </button>
      </div>
      {loading ? (
        <LookupSkeleton variant="word" label={ko('wordMenu.lookingUp')} />
      ) : (
        <>
          {error ? (
            <div className="modal-error-state">
              {errorMessage(error, ko)}
              {onRetry && (
                <button className="retry-btn" onClick={onRetry}>
                  다시 시도
                </button>
              )}
            </div>
          ) : (
            safeDefinition && (
              <div className="word-menu-body">
                <div className="word-definition">{safeDefinition}</div>
              </div>
            )
          )}
          {/* A failed save keeps the meaning above; this one line is its only signal, and Save retries. */}
          {saveError && <p className="word-menu-save-error" role="alert">{saveError}</p>}
          {retryCheck && <p className="word-menu-save-error" role="alert">저장 여부를 확인하지 못했어요.</p>}
          <div className="word-menu-actions">
            {alreadySaved ? (
              <button className="save-btn is-saved" disabled>저장됨</button>
            ) : retryCheck ? (
              <button className="retry-btn" onClick={retryCheck}>다시 확인</button>
            ) : canSave ? (
              // Prevent saving an empty/errored card (would show blank on review).
              <button
                className="save-btn"
                onClick={onSave}
                disabled={loading || checking || saving || !!error || !safeDefinition}
                aria-busy={checking || saving || undefined}
              >
                {checking ? '확인 중…' : saving ? ko('grammar.saving') : saveError ? '다시 저장' : '저장'}
              </button>
            ) : (
              <span className="save-unavailable">여기서는 저장할 수 없어요</span>
            )}
            <button className="close-btn" onClick={onClose}>
              닫기
            </button>
          </div>
        </>
      )}
    </>
  );
}
