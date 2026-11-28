import { lazy, Suspense, useState, useEffect, useId, useMemo, useRef } from 'react';
import { SkeletonBlock } from './Skeleton';
import { useToast } from './feedback';
import { useAuth } from '../contexts/AuthContext';
import { userCache } from '../services/sessionScope';
import { useUndoableDelete } from './modals/useUndoableDelete';
import useBaseForms from '../hooks/useBaseForms';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { groupWordRows, sourceLabel, sourcesSummary } from '../pages/mypage/dictionaryGroups';
import { parseAnalysis, readGrammarAnalysis } from '../services/grammarAnalysis';
import { WORD_FORMS, wordForm } from '../utils/wordForms';
import {
  getVocabularyWithSource,
  getGrammarPatterns,
  getSentencePatterns,
  getDictionaryCounts,
  deleteAnnotation,
  markAnnotationDeletesPending,
  addManualVocabulary,
  createSentencePattern,
} from '../services/annotation';

// The underline marks need the NLP chunk: the list paints first and the marks join it.
const LazyPatternPieces = lazy(() => import('./PatternPieces'));
const PatternMarks = props => <Suspense fallback={null}><LazyPatternPieces {...props} /></Suspense>;
const text = value => (typeof value === 'string' ? value.trim() : '');

// The rows of `list` whose id is in `ids`, each with where it stood, so they can go back there.
const takenRows = (list, ids) => list.flatMap((row, index) => (ids.has(row.id) ? [{ row, index }] : []));
function putBack(list, taken) {
  const next = [...list];
  for (const { row, index } of taken) {
    if (!next.some(item => item.id === row.id)) next.splice(Math.min(index, next.length), 0, row);
  }
  return next;
}

// A centered form sheet: focus, Escape and the page scroll lock follow the app's other dialogs.
function DictionaryDialog({ title, onClose, onSubmit, children }) {
  const titleId = useId();
  const dialogRef = useDialogFocus(true, { onEscape: onClose });
  return (
    <div className="add-word-modal-overlay" onClick={onClose}>
      <form
        ref={dialogRef}
        className="add-word-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={e => e.stopPropagation()}
        onSubmit={e => { e.preventDefault(); onSubmit(); }}
      >
        <h3 id={titleId}>{title}</h3>
        {children}
      </form>
    </div>
  );
}

// The tab numbers the lists showed last time, per account (cleared with the account's other
// caches on sign-out), so they paint before any request answers.
const COUNTS_CACHE = 'dictionary-counts:v1';
const countOf = value => (Number.isInteger(value) && value >= 0 ? value : null);
function readCachedCounts(userId) {
  const stored = userCache.read(userId, COUNTS_CACHE, null);
  return { words: countOf(stored?.words), grammar: countOf(stored?.grammar), patterns: countOf(stored?.patterns) };
}

// "(12)" once the number is known. Until then the same characters, unseen, under a block:
// digits are tabular, so a guess of how many there will be (`digits`) is the final width.
function TabCount({ value, digits = 2 }) {
  return value === null
    ? <span className="tab-count tab-count-skeleton" aria-hidden="true">({'0'.repeat(digits)})</span>
    : <span className="tab-count">({value})</span>;
}
const digitsOf = value => (Number.isInteger(value) && value >= 0 ? String(value).length : undefined);

// One list row in its final geometry: the headword (for a word saved in several forms, the
// forms line under it), its meaning and the date/source line; for a saved sentence, the
// expression with its marked pieces, then the sentence and its translation. The delete
// button's room is kept.
function DictionaryRowSkeleton({ tab, index }) {
  const wide = ['34%', '52%', '28%', '44%', '38%'][index % 5];
  const definition = <div className="item-definition"><SkeletonBlock text width={index % 2 ? '64%' : '78%'} /></div>;
  return (
    <div className="dictionary-item dictionary-item-skeleton" aria-hidden="true">
      <div className="item-content">
        {tab === 'grammar' ? (
          <div className="item-pattern">
            <div className="item-word"><SkeletonBlock text width="58%" /></div>
            <div className="pattern-pieces"><SkeletonBlock text width="46%" /></div>
            {definition}
          </div>
        ) : (
          <>
            <div className="item-word"><SkeletonBlock text width={tab === 'words' ? wide : '58%'} /></div>
            {tab === 'words' && index % 3 === 1 && <div className="item-forms"><SkeletonBlock text width="40%" /></div>}
            {definition}
          </>
        )}
        {tab === 'grammar' && (
          <div className="item-context">
            <p className="item-sentence"><SkeletonBlock text width="88%" /></p>
            <p className="item-translation"><SkeletonBlock text width="70%" /></p>
          </div>
        )}
        <div className="item-meta">
          <SkeletonBlock text className="meta-date" width="72px" />
          <SkeletonBlock text className="meta-source" width="96px" />
        </div>
      </div>
      <span className="delete-btn" />
    </div>
  );
}
const SKELETON_ROWS = 5;

const DeleteGlyph = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);

// Selecting rows only means something where a caller can act on the selection (onSelectForChat).
export default function MyDictionary({ onSelectForChat }) {
  const selectable = Boolean(onSelectForChat);
  const toast = useToast();
  const removeUndoably = useUndoableDelete();
  const userId = useAuth().user?.id ?? null;
  // Tab numbers before the lists arrive: the last ones shown, then the server's counts.
  const [earlyCounts, setEarlyCounts] = useState(() => readCachedCounts(userId));
  // Saved word rows on the server, before they are grouped: only a width hint for the words
  // tab's placeholder (entries are never more than rows).
  const [wordRowsHint, setWordRowsHint] = useState(null);
  // Set once this visit adds or deletes a word: from then on the words tab counts the list live.
  const [wordsEdited, setWordsEdited] = useState(false);
  // Rows hidden while their delete waits out the undo window: a reload must not show them again.
  const hiddenIds = useRef(new Set());
  const [tab, setTab] = useState('words'); // 'words' | 'grammar' | 'patterns'
  const [vocabulary, setVocabulary] = useState([]);
  const [grammarPatterns, setGrammarPatterns] = useState([]);
  const [sentencePatterns, setSentencePatterns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [selectedIds, setSelectedIds] = useState(new Set());
  // Word entries whose saved occurrences are listed out (by group key).
  const [openGroups, setOpenGroups] = useState(new Set());
  const [showAddModal, setShowAddModal] = useState(false);
  const [newWord, setNewWord] = useState('');
  const [newDefinition, setNewDefinition] = useState('');
  const [adding, setAdding] = useState(false);
  // Pattern add modal state
  const [showPatternModal, setShowPatternModal] = useState(false);
  const [newPattern, setNewPattern] = useState('');
  const [newPatternExplanation, setNewPatternExplanation] = useState('');
  const [newPatternExample, setNewPatternExample] = useState('');

  useEffect(() => {
    loadData();
    // Alongside the lists, not after them: the counts answer in a fraction of the time.
    let live = true;
    getDictionaryCounts().then(fresh => {
      if (!live) return;
      setWordRowsHint(fresh.wordRows);
      // An exact server count replaces the cached one; an estimate (the entry count from the
      // stored base forms, or a row count) only fills a tab that has no number yet, so a tab
      // never shows a number its list then corrects.
      const pick = (cached, value, exact) => (value === null ? cached : exact || cached === null || value === 0 ? value : cached);
      setEarlyCounts(prev => ({
        words: pick(prev.words, fresh.words, false),
        grammar: pick(prev.grammar, fresh.grammar, fresh.exact),
        patterns: pick(prev.patterns, fresh.patterns, fresh.exact),
      }));
    }).catch(() => { /* the lists' own load reports failures */ });
    return () => { live = false; };
  }, []);

  // `refresh` re-reads after an add: the list on screen stays until the new one is in.
  async function loadData({ refresh = false } = {}) {
    if (!refresh) {
      setLoading(true);
      setLoadError(false);
    }
    try {
      const [vocabData, grammarData, patternData] = await Promise.all([
        getVocabularyWithSource(),
        getGrammarPatterns(),
        getSentencePatterns(),
      ]);
      const shown = rows => rows.filter(row => !hiddenIds.current.has(row.id));
      setVocabulary(shown(vocabData));
      setGrammarPatterns(shown(grammarData));
      setSentencePatterns(shown(patternData));
    } catch {
      // Distinguish "load failed" from "empty" so users don't think their
      // saved words were deleted. A failed refresh keeps the list that is there.
      if (refresh) toast.show({ tone: 'error', message: '목록을 새로 불러오지 못했어요.', action: { label: '다시 시도', onClick: () => loadData({ refresh: true }) } });
      else setLoadError(true);
    } finally {
      setLoading(false);
    }
  }

  // A word entry stands for every saved occurrence of it, so selecting it selects them all.
  function toggleSelect(ids) {
    setSelectedIds(prev => {
      const next = new Set(prev);
      const all = ids.every(id => next.has(id));
      ids.forEach(id => (all ? next.delete(id) : next.add(id)));
      return next;
    });
  }

  function toggleGroup(key) {
    setOpenGroups(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  // Deleting hides the rows at once and offers "되돌리기" for a few seconds (the same as the
  // viewers and the chat); the server delete runs when that window closes or the screen goes
  // away. Rows whose delete fails come back, with a retry that deletes only those.
  function handleDelete(ids, { message = '삭제했어요' } = {}) {
    const idSet = new Set(ids);
    const taken = { vocab: [], grammar: [], patterns: [] };
    const unhide = rowIds => {
      rowIds.forEach(id => hiddenIds.current.delete(id));
      markAnnotationDeletesPending(rowIds, false);
    };
    const restore = rowIds => {
      const back = new Set(rowIds);
      const only = list => list.filter(({ row }) => back.has(row.id));
      unhide(rowIds);
      setVocabulary(prev => putBack(prev, only(taken.vocab)));
      setGrammarPatterns(prev => putBack(prev, only(taken.grammar)));
      setSentencePatterns(prev => putBack(prev, only(taken.patterns)));
    };
    removeUndoably({
      key: `dictionary:${ids.join(',')}`,
      message,
      failMessage: '삭제하지 못했어요. 다시 시도해 주세요.',
      hide: () => {
        ids.forEach(id => hiddenIds.current.add(id));
        // Saving the same word meanwhile must not count these rows as its entry, and a review
        // card they own moves to a save of the word that stays (deleteAnnotation).
        markAnnotationDeletesPending(ids, true);
        setWordsEdited(true);
        setVocabulary(prev => { taken.vocab = takenRows(prev, idSet); return prev.filter(row => !idSet.has(row.id)); });
        setGrammarPatterns(prev => { taken.grammar = takenRows(prev, idSet); return prev.filter(row => !idSet.has(row.id)); });
        setSentencePatterns(prev => { taken.patterns = takenRows(prev, idSet); return prev.filter(row => !idSet.has(row.id)); });
        setSelectedIds(prev => new Set([...prev].filter(id => !idSet.has(id))));
      },
      restore: () => restore(ids),
      commit: async () => {
        const results = await Promise.allSettled(ids.map(id => deleteAnnotation(id)));
        const failed = ids.filter((_, index) => results[index].status === 'rejected');
        unhide(ids.filter(id => !failed.includes(id)));
        if (!failed.length) return;
        restore(failed);
        toast.show({
          tone: 'error',
          message: failed.length === ids.length ? '삭제하지 못했어요.' : `${failed.length}개는 삭제하지 못했어요.`,
          action: { label: '다시 시도', onClick: () => handleDelete(failed) },
        });
      },
    });
  }

  // One entry can hold several saves of a word ("went", "goes" under "go"): all of them go
  // together in one tap, like a single save, and the line says how many 되돌리기 brings back.
  function deleteGroup(group) {
    const ids = group.rows.map(row => row.item.id);
    handleDelete(ids, { message: ids.length > 1 ? `‘${group.head}’ ${ids.length}개를 삭제했어요` : '삭제했어요' });
  }

  async function handleAddWord() {
    if (!newWord.trim() || adding) return;
    setAdding(true);
    try {
      await addManualVocabulary(newWord.trim(), newDefinition.trim());
      setWordsEdited(true);
      setShowAddModal(false);
      setNewWord('');
      setNewDefinition('');
      await loadData({ refresh: true });
    } catch {
      // The form stays open with what was typed, so adding again is one tap away.
      toast.show({ tone: 'error', message: '단어를 추가하지 못했어요. 다시 시도해 주세요.' });
    } finally {
      setAdding(false);
    }
  }

  async function handleAddPattern() {
    if (!newPattern.trim() || adding) return;
    setAdding(true);
    try {
      // Split pattern by "..." to get parts (e.g., "not only...but also" → ["not only", "but also"])
      const parts = newPattern.split('...').map(p => p.trim()).filter(Boolean);
      await createSentencePattern(
        newPattern.trim(),
        parts.length > 0 ? parts : [newPattern.trim()],
        newPatternExplanation.trim(),
        newPatternExample.trim(),
      );
      setShowPatternModal(false);
      setNewPattern('');
      setNewPatternExplanation('');
      setNewPatternExample('');
      await loadData({ refresh: true });
    } catch {
      toast.show({ tone: 'error', message: '패턴을 추가하지 못했어요. 다시 시도해 주세요.' });
    } finally {
      setAdding(false);
    }
  }

  function getPatternInfo(item) {
    try {
      const json = JSON.parse(item.ai_analysis_json || '{}');
      return {
        pattern: json.pattern || item.selected_text || '',
        parts: json.parts || [],
        explanation: json.explanation || '',
        example: json.example || '',
      };
    } catch {
      return { pattern: '', parts: [], explanation: '', example: '' };
    }
  }

  function handleChatWithSelected() {
    if (selectedIds.size === 0) return;

    // Map each tab to its own list (Patterns tab was incorrectly filtering the
    // grammar list, sending an empty context to the AI tutor).
    const source = tab === 'words'
      ? vocabulary
      : tab === 'grammar'
      ? grammarPatterns
      : sentencePatterns;
    const items = source.filter(i => selectedIds.has(i.id));

    onSelectForChat?.(items, tab);
  }

  function formatDate(dateStr) {
    if (!dateStr) return '';
    const date = new Date(dateStr);
    return date.toLocaleDateString('ko-KR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  }

  // Parsed once per list, not on every render.
  const words = useMemo(() => vocabulary.map(item => {
    const analysis = parseAnalysis(item.ai_analysis_json);
    // Defensive: legacy corrupted rows stored an object here — never render a non-string.
    return { item, analysis, definition: typeof analysis.definition === 'string' ? analysis.definition : '' };
  }), [vocabulary]);
  // Words saved before base forms were stored get one inferred after the list is on screen.
  const legacy = useMemo(() => words
    .filter(({ analysis }) => !text(analysis.lemma) && !WORD_FORMS.includes(analysis.form))
    .map(({ item, analysis }) => ({ id: String(item.id), word: text(item.selected_text), sentence: text(analysis.sentence) })), [words]);
  const baseForms = useBaseForms(legacy);
  const wordRows = useMemo(() => words.map(row => {
    const inferred = baseForms[String(row.item.id)];
    return { ...row, form: wordForm(row.analysis, row.item.selected_text, inferred ? () => inferred : undefined) };
  }), [words, baseForms]);
  const wordGroups = useMemo(() => groupWordRows(wordRows), [wordRows]);
  const grammarRows = useMemo(() => grammarPatterns.map(item => ({ item, ...readGrammarAnalysis(item.ai_analysis_json, item.selected_text) })),
    [grammarPatterns]);

  // Each tab's number is what its list shows: entries for words, saved rows for the others.
  // Base forms worked out after load only ever merge entries, so until every one is in, the
  // words tab keeps the number it showed (last visit's settled count) rather than stepping
  // up to the unmerged count and back down; an add or delete this visit counts live at once.
  const listReady = !loading && !loadError;
  const formsSettled = useMemo(() => legacy.every(entry => entry.id in baseForms), [legacy, baseForms]);
  const counts = listReady
    ? {
      words: formsSettled || wordsEdited || earlyCounts.words === null ? wordGroups.length : earlyCounts.words,
      grammar: grammarPatterns.length,
      patterns: sentencePatterns.length,
    }
    : earlyCounts;
  const { words: wordCount, grammar: grammarCount, patterns: patternCount } = counts;
  // Only settled numbers are kept for next time, never one halfway through the merging.
  useEffect(() => {
    if (listReady && formsSettled) userCache.write(userId, COUNTS_CACHE, { words: wordCount, grammar: grammarCount, patterns: patternCount });
  }, [listReady, formsSettled, userId, wordCount, grammarCount, patternCount]);

  const currentItems = tab === 'words'
    ? wordGroups.map(group => ({ group, item: group.latest, key: `word:${group.key}`, ids: group.rows.map(row => row.item.id) }))
    : (tab === 'grammar' ? grammarRows : sentencePatterns.map(item => ({ item })))
      .map(row => ({ ...row, key: String(row.item.id), ids: [row.item.id] }));

  return (
    <div className="my-dictionary">
      <div className="dictionary-header">
        <div className="dictionary-tabs">
          <button
            className={`tab-btn ${tab === 'words' ? 'active' : ''}`}
            onClick={() => { setTab('words'); setSelectedIds(new Set()); }}
          >
            단어 <TabCount value={counts.words} digits={digitsOf(wordRowsHint)} />
          </button>
          <button
            className={`tab-btn ${tab === 'grammar' ? 'active' : ''}`}
            onClick={() => { setTab('grammar'); setSelectedIds(new Set()); }}
          >
            문법 <TabCount value={counts.grammar} />
          </button>
          <button
            className={`tab-btn ${tab === 'patterns' ? 'active' : ''}`}
            onClick={() => { setTab('patterns'); setSelectedIds(new Set()); }}
          >
            문장 패턴 <TabCount value={counts.patterns} />
          </button>
        </div>
        {tab === 'words' && (
          <button
            className="add-word-btn"
            onClick={() => setShowAddModal(true)}
          >
            + 추가
          </button>
        )}
        {tab === 'patterns' && (
          <button
            className="add-word-btn"
            onClick={() => setShowPatternModal(true)}
          >
            + 추가
          </button>
        )}
      </div>

      <div className="dictionary-list" aria-busy={loading || undefined}>
        {loading ? (
          <>
            <span className="sr-only" role="status">내 단어장을 불러오고 있어요</span>
            {Array.from({ length: SKELETON_ROWS }, (_, index) => <DictionaryRowSkeleton key={index} tab={tab} index={index} />)}
          </>
        ) : loadError ? (
          <div className="dictionary-empty">
            불러오지 못했어요.
            <button className="retry-btn" onClick={() => loadData()}>다시 시도</button>
          </div>
        ) : currentItems.length === 0 ? (
          <div className="dictionary-empty">
            {tab === 'words'
              ? '아직 저장한 단어가 없어요.'
              : tab === 'grammar'
              ? '아직 저장한 문법이 없어요.'
              : '아직 저장한 문장 패턴이 없어요.'}
          </div>
        ) : (
          currentItems.map(row => {
            const { item, group, ids } = row;
            const selected = selectable && ids.every(id => selectedIds.has(id));
            const expanded = Boolean(group) && group.rows.length > 1 && openGroups.has(group.key);
            const occurrencesId = group ? `dictionary-occurrences-${ids[0]}` : undefined;
            return (
            <div
              key={row.key}
              className={`dictionary-item ${selectable ? 'is-selectable' : ''} ${selected ? 'selected' : ''}`}
              onClick={selectable ? () => toggleSelect(ids) : undefined}
            >
              {selectable && (
                <input
                  type="checkbox"
                  className="item-checkbox"
                  checked={selected}
                  aria-label={`${group ? group.head : text(item.selected_text)} 선택`}
                  onChange={() => toggleSelect(ids)}
                  onClick={e => e.stopPropagation()}
                />
              )}
              <div className="item-content">
                {group ? (
                  <>
                    <div className="item-word" lang="en">{group.head}</div>
                    {group.forms.length > 0 && (
                      <div className="item-forms">
                        <span className="sr-only">저장한 형태: </span>
                        {group.forms.map((form, index) => (
                          <span key={form.surface} className="item-form">
                            {index > 0 && <span className="item-form-dot" aria-hidden="true">·</span>}
                            <span lang="en">{form.surface}</span>
                            {form.formLabel && <span className="item-form-chip">{form.formLabel}</span>}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="item-definition">{group.definition}</div>
                  </>
                ) : tab === 'grammar' ? (
                  row.patterns.length ? (
                    <>
                      {row.patterns.map((pattern, idx) => (
                        <div key={idx} className="item-pattern">
                          <div className="item-word">{pattern.title}</div>
                          <PatternMarks pattern={pattern.raw} sentence={row.sentence} />
                          {pattern.explanation && <div className="item-definition">{pattern.explanation}</div>}
                        </div>
                      ))}
                      <div className="item-context">
                        <p className="item-sentence" lang="en">{row.sentence}</p>
                        {row.translation && <p className="item-translation">{row.translation}</p>}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="item-word item-word--sentence" lang="en">{row.sentence}</div>
                      {row.translation && <div className="item-definition">{row.translation}</div>}
                    </>
                  )
                ) : (
                  <>
                    <div className="item-word" lang="en">{getPatternInfo(item).pattern}</div>
                    <div className="item-definition">{getPatternInfo(item).explanation}</div>
                    {getPatternInfo(item).example && (
                      <div className="item-example">예: “<span lang="en">{getPatternInfo(item).example}</span>”</div>
                    )}
                  </>
                )}
                <div className="item-meta">
                  <span className="meta-date">{formatDate(item.created_at)}</span>
                  <span className="meta-source">
                    {group ? sourcesSummary(group.sources) : sourceLabel(item)}
                  </span>
                </div>
                {group && group.rows.length > 1 && (
                  <button
                    type="button"
                    className="dictionary-occurrences-toggle"
                    aria-expanded={expanded}
                    aria-controls={occurrencesId}
                    onClick={e => { e.stopPropagation(); toggleGroup(group.key); }}
                  >
                    {group.rows.length}번 저장했어요
                    <span className="chevron" aria-hidden="true">›</span>
                  </button>
                )}
                {expanded && (
                  <ul className="dictionary-occurrences" id={occurrencesId} aria-label={`‘${group.head}’ 저장 기록`}>
                    {group.rows.map(occurrence => (
                      <li key={occurrence.item.id} className="dictionary-occurrence">
                        <div className="occurrence-content">
                          <div className="occurrence-word">
                            {occurrence.surface}
                            {occurrence.form.formLabel && <span className="item-form-chip">{occurrence.form.formLabel}</span>}
                          </div>
                          {text(occurrence.definition) && text(occurrence.definition) !== group.definition && (
                            <div className="item-definition">{text(occurrence.definition)}</div>
                          )}
                          {text(occurrence.analysis?.sentence) && <p className="item-sentence">{text(occurrence.analysis.sentence)}</p>}
                          <div className="item-meta">
                            <span className="meta-date">{formatDate(occurrence.item.created_at)}</span>
                            <span className="meta-source">{sourceLabel(occurrence.item)}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="delete-btn"
                          aria-label={`이 ‘${occurrence.surface}’ 삭제`}
                          onClick={e => { e.stopPropagation(); handleDelete([occurrence.item.id]); }}
                        >
                          <DeleteGlyph />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <button
                type="button"
                className="delete-btn"
                aria-label={group && group.rows.length > 1 ? `‘${group.head}’ 모두 삭제` : '삭제'}
                onClick={e => {
                  e.stopPropagation();
                  if (group) deleteGroup(group);
                  else handleDelete(ids);
                }}
              >
                <DeleteGlyph />
              </button>
            </div>
            );
          })
        )}
      </div>

      {selectedIds.size > 0 && onSelectForChat && (
        <button
          className="chat-with-selected-btn"
          onClick={handleChatWithSelected}
        >
          AI에게 묻기 ({selectedIds.size})
        </button>
      )}

      {showAddModal && (
        <DictionaryDialog title="단어 추가" onClose={() => setShowAddModal(false)} onSubmit={handleAddWord}>
          <input
            type="text"
            aria-label="단어"
            placeholder="단어"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={newWord}
            onChange={e => setNewWord(e.target.value)}
          />
          <textarea
            aria-label="뜻 (선택)"
            placeholder="뜻 (선택)"
            value={newDefinition}
            onChange={e => setNewDefinition(e.target.value)}
          />
          <div className="modal-buttons">
            <button type="button" onClick={() => setShowAddModal(false)}>취소</button>
            <button type="submit" disabled={!newWord.trim() || adding}>
              {adding ? '추가 중…' : '추가'}
            </button>
          </div>
        </DictionaryDialog>
      )}

      {showPatternModal && (
        <DictionaryDialog title="문장 패턴 추가" onClose={() => setShowPatternModal(false)} onSubmit={handleAddPattern}>
          <input
            type="text"
            aria-label="패턴"
            placeholder="패턴 (예: not only...but also)"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={newPattern}
            onChange={e => setNewPattern(e.target.value)}
          />
          <textarea
            aria-label="설명"
            placeholder="설명"
            value={newPatternExplanation}
            onChange={e => setNewPatternExplanation(e.target.value)}
          />
          <textarea
            aria-label="예문 (선택)"
            placeholder="예문 (선택)"
            value={newPatternExample}
            onChange={e => setNewPatternExample(e.target.value)}
          />
          <div className="modal-buttons">
            <button type="button" onClick={() => setShowPatternModal(false)}>취소</button>
            <button type="submit" disabled={!newPattern.trim() || adding}>
              {adding ? '추가 중…' : '추가'}
            </button>
          </div>
        </DictionaryDialog>
      )}
    </div>
  );
}
