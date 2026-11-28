import { useCallback, useMemo } from 'react';
import { buildAnnotationIndex, annotationKind, annotationsOfKind, penStrokesOf, findAnnotationAt } from './annotationIndex';

/**
 * Annotation type checks and per-page lists, all read from one parsed index that
 * is rebuilt only when `annotations` changes (never per gesture frame).
 */
export function useAnnotationHelpers(annotations, currentPage) {
  const index = useMemo(() => buildAnnotationIndex(annotations), [annotations]);
  const kinds = useMemo(() => new Map(index.map(entry => [entry.annotation, entry.kind])), [index]);

  const kindOf = useCallback(annotation => kinds.get(annotation) ?? annotationKind(annotation), [kinds]);
  const isVocabularyAnnotation = useCallback(annotation => kindOf(annotation) === 'vocab', [kindOf]);
  const isGrammarAnnotation = useCallback(annotation => kindOf(annotation) === 'grammar', [kindOf]);

  const getVocabularyAnnotations = useCallback(
    (pageNum = null) => annotationsOfKind(index, 'vocab', pageNum), [index]);
  const getGrammarAnnotations = useCallback(
    (pageNum = null) => annotationsOfKind(index, 'grammar', pageNum), [index]);

  const findAnnotationAtPoint = useCallback(
    (x, y, preferGrammar = false) => findAnnotationAt(index, x, y, currentPage, preferGrammar),
    [index, currentPage]);

  // What the current page draws, computed once per page/annotation change.
  const pageAnnotations = useMemo(() => ({
    vocab: annotationsOfKind(index, 'vocab', currentPage),
    grammar: annotationsOfKind(index, 'grammar', currentPage),
    other: index
      .filter(entry => entry.kind === 'other' && entry.rect?.page === currentPage)
      .map(({ annotation, rect }) => ({ id: annotation.id, rect })),
  }), [index, currentPage]);

  const penStrokes = useMemo(() => penStrokesOf(index), [index]);

  return {
    isVocabularyAnnotation,
    isGrammarAnnotation,
    getVocabularyAnnotations,
    getGrammarAnnotations,
    findAnnotationAtPoint,
    pageAnnotations,
    penStrokes,
  };
}
