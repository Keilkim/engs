// Match the expression the learner sees, preserving word order and slots.
// A manually added "not only...but also" and the two saved parts share a key.
export function patternKey(parts) {
  return (Array.isArray(parts) ? parts : [parts])
    .filter(part => typeof part === 'string' && part.trim())
    .join(' ')
    .normalize('NFKC').toLowerCase().replace(/[‘’]/g, "'")
    .replace(/\.{3,}/g, ' ').replace(/\s+/g, ' ').trim();
}

export const expressionKey = pattern => patternKey(pattern?.words) || patternKey(pattern?.spans);

export function isSavedPattern(saved, pattern) {
  const key = expressionKey(pattern);
  return saved?.grammar.has(key) || saved?.standalone.has(key) || false;
}

export function savedPatternKeys(rows) {
  const grammar = new Set();
  const standalone = new Set();
  for (const row of rows) {
    let data;
    try { data = JSON.parse(row.ai_analysis_json); } catch { continue; }
    if (data?.type === 'grammar' && Array.isArray(data.patterns)) {
      for (const pattern of data.patterns) {
        const key = expressionKey(pattern);
        if (key) grammar.add(key);
      }
    } else if (data?.type === 'sentence_pattern') {
      const key = patternKey(data.parts) || patternKey(data.pattern || row.selected_text);
      if (key) standalone.add(key);
    } else if (data?.isVocabulary === true) {
      // A multi-word expression may also have been entered by hand in Words.
      const key = patternKey(row.selected_text);
      if (key.includes(' ')) grammar.add(key);
    }
  }
  return { grammar, standalone };
}
