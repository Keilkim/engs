// The interface speaks one language, chosen here. Every keyed string renders in
// it and falls back to English only while a translation is missing, so a
// learner never has to decode guidance before the lesson itself.
export const UI_LANGUAGE = 'ko';
export const FALLBACK_LANGUAGE = 'en';

// "a.b.c" → table.a.b.c, or null when any step is missing.
export function lookupEntry(table, key) {
  if (!table || typeof key !== 'string' || !key) return null;
  let node = table;
  for (const part of key.split('.')) {
    if (!node || typeof node !== 'object' || !(part in node)) return null;
    node = node[part];
  }
  return node && typeof node === 'object' ? node : null;
}

export function translate(table, key, { language = UI_LANGUAGE, fallback = '' } = {}) {
  const entry = lookupEntry(table, key);
  const text = entry?.[language] || entry?.[FALLBACK_LANGUAGE];
  return typeof text === 'string' && text ? text : fallback;
}
