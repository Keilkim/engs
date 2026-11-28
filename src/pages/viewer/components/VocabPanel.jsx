import { useMemo } from 'react';
import { safeJsonParse } from '../../../utils/errors';
import { TranslatableText } from '../../../components/translatable';
import { wordForm } from '../../../utils/wordForms';
// The viewer already loads compromise (grammar lookups), so no extra weight.
import { inferLemma } from '../../../utils/lemma';
import { annotationSpot, goToAnnotation } from '../hooks/annotationFocus';
import { useDialogFocus } from '../../../hooks/useDialogFocus';

export default function VocabPanel({
  getVocabularyAnnotations,
  showVocabPanel, setShowVocabPanel,
  currentPage, setCurrentPage,
  closeModal, highlightVocab,
  scrollContainerRef, zoomWrapperRef,
}) {
  const allVocab = getVocabularyAnnotations();
  // "went → go": computed once per open list, since legacy rows are inferred.
  const baseForms = useMemo(() => (showVocabPanel
    ? new Map(getVocabularyAnnotations().map(item => [
      item.id, wordForm(safeJsonParse(item.ai_analysis_json, {}), item.selected_text, inferLemma).lemma,
    ]))
    : null), [getVocabularyAnnotations, showVocabPanel]);
  // A sheet over the page: focus moves in, Escape closes it (shared dismiss layer).
  const panelRef = useDialogFocus(showVocabPanel && allVocab.length > 0, { onEscape: () => setShowVocabPanel(false) });

  if (allVocab.length === 0) return null;

  return (
    <>
      <button
        className="vocab-float-btn"
        onClick={() => setShowVocabPanel(!showVocabPanel)}
        aria-label={`저장한 단어 ${allVocab.length}개`}
        aria-expanded={showVocabPanel}
      >
        {allVocab.length}
      </button>

      {showVocabPanel && (
        <div className="vocab-panel-overlay" onClick={() => setShowVocabPanel(false)}>
          <div
            ref={panelRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="저장한 단어"
            className="vocab-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="vocab-panel-header">
              <h3>
                <TranslatableText textKey="viewer.savedWords">저장한 단어</TranslatableText>
                {' '}({allVocab.length})
              </h3>
              <button type="button" onClick={() => setShowVocabPanel(false)} aria-label="닫기">×</button>
            </div>
            <div className="vocab-panel-list">
              {allVocab.map((item) => {
                const pageNum = annotationSpot(item)?.page ?? 0;

                return (
                  <button
                    type="button"
                    key={item.id}
                    className="vocab-item"
                    onClick={() => {
                      closeModal();
                      goToAnnotation(item, { currentPage, setCurrentPage, highlight: highlightVocab,
                        scrollContainerRef, zoomWrapperRef });
                      setShowVocabPanel(false);
                    }}
                  >
                    <span className="vocab-word" lang="en">
                      {item.selected_text}{baseForms?.get(item.id) ? ` → ${baseForms.get(item.id)}` : ''}
                    </span>
                    <span className="vocab-page">p.{pageNum + 1}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
