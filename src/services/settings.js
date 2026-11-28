import { supabase } from './supabase';
import { safeJsonParse } from '../utils/errors';
import { storagePathFromPublicUrl, clearSourceCaptionsCache } from './source';
import { captureSessionScope, assertSessionScope } from './sessionScope';
import { createUserCache } from '../utils/userCache.js';
import { removeUserStorageFiles } from '../lib/storageCleanup';
import { noteLibraryCleared, noteReviewItemsChanged } from './homeCache.js';

// Max ids per PostgREST .in() filter to avoid URL length limits on large deletes
const DELETE_CHUNK_SIZE = 200;

// Settings keys
export const SETTINGS_KEYS = {
  AI_CHAT_LANGUAGE: 'ai_chat_language',
  TRANSLATION_LANGUAGE: 'translation_language',
  ENGLISH_LEVEL: 'english_level',
  SHELF_INCLUDE_SHORTS: 'shelf_include_shorts', // 'true' | 'false' — show Shorts in the Home shelf
  DISCOVER_ENABLED: 'discover_enabled', // 'true' | 'false' — show the interest-discovery feed
  CAPTION_SHOW_TRANSLATION: 'caption_show_translation', // 'true' | 'false' — show inline translation under YouTube script lines
  // Master gate for the "또박또박 느리게" feature (pause-chunk captions +
  // virtual-slow gap-expanded playback). Default OFF → the app behaves exactly
  // as before; only when ON do those surfaces appear. Promote to default-on once
  // the audio engine is proven on-device.
  VIRTUAL_SLOW_MODE: 'virtual_slow_mode', // 'true' | 'false'
  // Sub-setting (only meaningful when VIRTUAL_SLOW_MODE is on): caption rows as
  // pause-based chunks vs the original source cues.
  CAPTION_ROW_MODE: 'caption_row_mode', // 'chunks' | 'cues'
  // 'true' once the learner has seen the one-time slow-mode intro on a video.
  VIRTUAL_SLOW_INTRO_SEEN: 'virtual_slow_intro_seen',
};

// Default values
export const DEFAULTS = {
  [SETTINGS_KEYS.AI_CHAT_LANGUAGE]: 'Korean',
  [SETTINGS_KEYS.TRANSLATION_LANGUAGE]: 'Korean',
  [SETTINGS_KEYS.ENGLISH_LEVEL]: 'intermediate',
  [SETTINGS_KEYS.SHELF_INCLUDE_SHORTS]: 'false',
  [SETTINGS_KEYS.DISCOVER_ENABLED]: 'true',
  [SETTINGS_KEYS.CAPTION_SHOW_TRANSLATION]: 'false',
  [SETTINGS_KEYS.VIRTUAL_SLOW_MODE]: 'false',
  [SETTINGS_KEYS.CAPTION_ROW_MODE]: 'chunks',
  [SETTINGS_KEYS.VIRTUAL_SLOW_INTRO_SEEN]: 'false',
};

// Language options
export const LANGUAGE_OPTIONS = {
  AI_CHAT: [
    { value: 'English', label: 'English' },
    { value: 'Korean', label: '한국어' },
    { value: 'Chinese', label: '中文' },
    { value: 'German', label: 'Deutsch' },
  ],
  TRANSLATION: [
    { value: 'Korean', label: '한국어' },
    { value: 'Chinese', label: '中文' },
    { value: 'German', label: 'Deutsch' },
  ],
};

// English level options
export const LEVEL_OPTIONS = [
  { value: 'beginner', label: '초급' },
  { value: 'intermediate', label: '중급' },
  { value: 'advanced', label: '고급' },
];

// Get setting from localStorage
export function getSetting(key, defaultValue = null) {
  const stored = localStorage.getItem(key);
  if (stored !== null) {
    return stored;
  }
  return defaultValue ?? DEFAULTS[key] ?? null;
}

// Set setting to localStorage
export function setSetting(key, value) {
  localStorage.setItem(key, value);
}

// Per-account settings: kept under the account's own cache key (utils/userCache), so a shared
// browser never carries one learner's choices into another account, and sign-out drops them.
// Same storage rule as the session's other caches: without auto-login they end with the browser.
const accountSettings = createUserCache(() => (localStorage.getItem('autoLogin') === 'false' ? sessionStorage : localStorage));
export const USER_SETTINGS_KEYS = {
  REVIEW_PRACTICE: 'review_practice', // { mode, size, newLimit } — see practicePreferences
  SEEN_HINTS: 'seen_hints', // first-time gesture hints already shown — see services/firstHints
};

export function getUserSetting(userId, key, fallback = null) {
  return accountSettings.read(userId, key, fallback);
}

export function setUserSetting(userId, key, value) {
  accountSettings.write(userId, key, value);
}

// Get all settings
export function getAllSettings() {
  return {
    [SETTINGS_KEYS.AI_CHAT_LANGUAGE]: getSetting(SETTINGS_KEYS.AI_CHAT_LANGUAGE),
    [SETTINGS_KEYS.TRANSLATION_LANGUAGE]: getSetting(SETTINGS_KEYS.TRANSLATION_LANGUAGE),
  };
}

// Reset all sources for user
export async function resetAllSources() {
  const scope = await captureSessionScope();
  clearSourceCaptionsCache();
  // Includes files left by failed imports, which have no source row to enumerate.
  await removeUserStorageFiles(supabase, scope.userId);
  assertSessionScope(scope);
  let previousBatch = '';
  // Re-read the first batch after each deletion, so PostgREST's row limit cannot
  // hide files and deleting rows never shifts an offset past unprocessed rows.
  while (true) {
    const { data: rows, error } = await supabase.from('sources')
      .select('id, type, file_path').eq('user_id', scope.userId)
      .order('id', { ascending: true }).limit(DELETE_CHUNK_SIZE);
    assertSessionScope(scope);
    if (error) throw error;
    if (!rows?.length) break;
    const batch = rows.map(row => row.id).join(',');
    if (batch === previousBatch) throw new Error('자료 삭제가 완료되지 않았어요. 다시 시도해 주세요.');
    previousBatch = batch;
    const paths = [...new Set(rows
      .filter(row => row.type === 'pdf' || row.type === 'image')
      .map(row => storagePathFromPublicUrl(row.file_path)).filter(Boolean))];
    if (paths.length) {
      const { error: storageError } = await supabase.storage.from('sources').remove(paths);
      assertSessionScope(scope);
      if (storageError) throw storageError;
    }
    const ids = rows.map(row => row.id);
    const { error: chatError } = await supabase.from('chat_logs').delete()
      .eq('user_id', scope.userId).in('source_id', ids);
    assertSessionScope(scope);
    if (chatError) throw chatError;
    const { error: sourceError } = await supabase.from('sources').delete()
      .eq('user_id', scope.userId).in('id', ids);
    assertSessionScope(scope);
    if (sourceError) throw sourceError;
  }

  // Source annotations/reviews cascade. The project reset also clears manual
  // dictionary entries and the general tutor history, as before.
  for (const table of ['annotations', 'review_items', 'chat_logs']) {
    const { error } = await supabase.from(table).delete().eq('user_id', scope.userId);
    assertSessionScope(scope);
    if (error) throw error;
  }
  clearSourceCaptionsCache();
  // Home's device copy (cards, previews whose files are gone, review counts) goes too.
  noteLibraryCleared(scope.userId);
  return true;
}

// Deletes every highlight whose analysis passes `matches`, walking the
// user's highlights by id so PostgREST's row cap can never hide some of them.
// The server filter only narrows the read; `matches` decides what is deleted.
// Review items cascade through the annotation FK. Returns the deleted count.
async function deleteHighlights(serverPattern, matches) {
  const scope = await captureSessionScope();
  try {
    return await deleteHighlightPages(scope, serverPattern, matches);
  } finally {
    // Some or all of the cards are gone: a prefetched practice and Home's counts are stale.
    noteReviewItemsChanged(scope.userId);
  }
}

async function deleteHighlightPages(scope, serverPattern, matches) {
  let cursor = 0;
  let deleted = 0;
  while (true) {
    const { data: rows, error } = await supabase.from('annotations')
      .select('id, ai_analysis_json').eq('user_id', scope.userId).eq('type', 'highlight')
      .ilike('ai_analysis_json', serverPattern).gt('id', cursor)
      .order('id', { ascending: true }).limit(DELETE_CHUNK_SIZE);
    assertSessionScope(scope);
    if (error) throw error;
    if (!rows?.length) return deleted;
    cursor = rows[rows.length - 1].id;
    const ids = rows.filter(row => matches(safeJsonParse(row.ai_analysis_json, {}) || {})).map(row => row.id);
    if (!ids.length) continue;
    const { data: removed, error: deleteError } = await supabase.from('annotations').delete()
      .eq('user_id', scope.userId).in('id', ids).select('id');
    assertSessionScope(scope);
    if (deleteError) throw deleteError;
    deleted += removed?.length || 0;
    if ((removed?.length || 0) === ids.length) continue;
    // A delete that silently skips rows (e.g. a policy) must not read as success, but a row
    // that vanished between the read and the delete (another tab, a source delete's
    // cascade) is gone either way: only rows that still exist count as not deleted.
    const gone = new Set((removed || []).map(row => String(row.id)));
    const missing = ids.filter(id => !gone.has(String(id)));
    const { data: still, error: checkError } = await supabase.from('annotations')
      .select('id').eq('user_id', scope.userId).in('id', missing);
    assertSessionScope(scope);
    if (checkError) throw checkError;
    if (still?.length) {
      throw new Error(`${deleted}개를 지웠지만 일부는 지우지 못했어요. 다시 시도해 주세요.`);
    }
  }
}

// Reset vocabulary only (highlight type with isVocabulary marker)
export function resetVocabulary() {
  return deleteHighlights('%"isVocabulary":true%', json => json.isVocabulary === true);
}

// Reset grammar cards only (highlight type with ai_analysis_json.type === 'grammar')
export function resetGrammar() {
  return deleteHighlights('%"type":"grammar"%', json => json.type === 'grammar');
}

// Clear all local settings
export function clearAllSettings() {
  Object.values(SETTINGS_KEYS).forEach(key => {
    localStorage.removeItem(key);
  });
}
