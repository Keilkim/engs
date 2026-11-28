// Parse every annotation's JSON once per `annotations` change. Render paths and
// hit tests read this index, so a pinch/pan frame never re-parses analysis JSON.

function parseObject(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string' || !value) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function kindOf(analysis, rect) {
  if (rect?.type === 'pen_stroke') return 'pen';
  if (analysis?.isVocabulary === true) return 'vocab';
  if (analysis?.type === 'grammar') return 'grammar';
  return 'other';
}

function entryOf(annotation) {
  const analysis = parseObject(annotation.ai_analysis_json);
  const rect = parseObject(annotation.selection_rect);
  return { annotation, analysis, rect, kind: kindOf(analysis, rect) };
}

/** 'vocab' | 'grammar' | 'pen' | 'other' for an annotation outside an index. */
export const annotationKind = annotation => entryOf(annotation).kind;

/** [{ annotation, analysis, rect, kind }] */
export function buildAnnotationIndex(annotations) {
  return (annotations || []).map(entryOf);
}

/**
 * Annotations of one kind. With a page, only those drawn on that page; without,
 * vocabulary needs geometry (it is listed by position) while grammar does not.
 */
export function annotationsOfKind(index, kind, page = null) {
  return index
    .filter(entry => entry.kind === kind
      && (page === null ? (kind !== 'vocab' || entry.rect) : entry.rect?.page === page))
    .map(entry => entry.annotation);
}

/** Saved pen strokes in the shape PenCanvas draws. */
export function penStrokesOf(index) {
  return index.filter(entry => entry.kind === 'pen').map(({ annotation, rect }) => ({
    id: annotation.id,
    points: rect.points,
    color: rect.color,
    strokeWidth: rect.strokeWidth,
    bounds: rect.bounds,
    page: rect.page,
    createdAt: annotation.created_at,
  }));
}

const contains = (box, x, y) => box
  && x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;

/**
 * Smallest saved vocabulary/grammar annotation under (x, y)% on `page`, preferring
 * grammar on a long press and vocabulary on a tap.
 */
export function findAnnotationAt(index, x, y, page, preferGrammar = false) {
  const hits = [];
  for (const entry of index) {
    const { rect, kind } = entry;
    if (!rect || kind === 'pen') continue;
    if (rect.page !== undefined && rect.page !== page) continue;
    const bounds = rect.bounds || rect;
    const hit = rect.lines?.length ? rect.lines.some(line => contains(line, x, y)) : contains(bounds, x, y);
    if (hit) hits.push({ annotation: entry.annotation, area: bounds.width * bounds.height, isVocab: kind === 'vocab' });
  }
  if (!hits.length) return null;
  hits.sort((a, b) => (a.isVocab !== b.isVocab ? (a.isVocab === preferGrammar ? 1 : -1) : a.area - b.area));
  return hits[0].annotation;
}
