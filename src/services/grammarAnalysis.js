// The one reader for a saved grammar annotation's ai_analysis_json.
// Current rows: { type:'grammar', originalText, translation, patterns:[{ words, segments, explanation, spans, variableSpans }] }.
// Older rows may only carry spans, or the pre-2025-12 { type, typeKr } labels.
const text = value => (typeof value === 'string' ? value.trim() : '');
const list = value => (Array.isArray(value) ? value : []).map(text).filter(Boolean);

export function parseAnalysis(raw) {
  if (raw && typeof raw === 'object') return raw;
  try { return JSON.parse(raw || '{}') || {}; } catch { return {}; }
}

// How a pattern is named everywhere (cards, lists, chat context): "take A into account", "not only … but also".
export function patternTitle(pattern) {
  return list(pattern?.words).join(' / ') || list(pattern?.spans).join(' … ') || text(pattern?.typeKr) || text(pattern?.type);
}

/**
 * @param {string|object} raw ai_analysis_json
 * @param {string} [fallbackSentence] selected_text, used when originalText is missing
 */
export function readGrammarAnalysis(raw, fallbackSentence = '') {
  const analysis = parseAnalysis(raw);
  const patterns = (Array.isArray(analysis.patterns) ? analysis.patterns : [])
    .map(pattern => ({
      title: patternTitle(pattern),
      explanation: text(pattern?.explanation),
      words: list(pattern?.words),
      spans: list(pattern?.spans),
      raw: pattern,
    }))
    .filter(pattern => pattern.title || pattern.explanation);
  return {
    sentence: text(analysis.originalText) || text(fallbackSentence),
    translation: text(analysis.translation),
    patterns,
  };
}
