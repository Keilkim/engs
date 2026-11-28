import { lazy, Suspense, useState, useEffect, useId, useMemo, useRef } from 'react';
import { SkeletonBlock } from './Skeleton';
import { useToast } from './feedback';
import { useAuth } from '../contexts/AuthContext';
import { userCache } from '../services/sessionScope';
import { useUndoableDelete } from './modals/useUndoableDelete';
import useBaseForms from '../hooks/useBaseForms';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { groupWordRows, sourceLabel, sourcesSummary } from '../pages/words/dictionaryGroups';
import { entryReview, matchesEntry, PRACTICE_LIMIT, REVIEW_FILTERS, reviewWhen, searchText } from '../pages/words/reviewStatus';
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

const TABS = [['words', '단어'], ['grammar', '문법'], ['patterns', '문장 패턴']];
const EMPTY = { words: '아직 저장한 단어가 없어요.', grammar: '아직 저장한 문법이 없어요.', patterns: '아직 저장한 문장 패턴이 없어요.' };

// One list row in its final geometry: the check slot, the headword (for a word saved in several
// forms, the forms line under it), its meaning, the date/source line and the review line; for a
// saved sentence, the expression with its marked pieces, then the sentence and its translation.
// The delete button's room is kept.
function DictionaryRowSkeleton({ tab, index }) {
  const wide = ['34%', '52%', '28%', '44%', '38%'][index % 5];
  const definition = <div className="item-definition"><SkeletonBlock text width={index % 2 ? '64%' : '78%'} /></div>;
  return (
    <div className="dictionary-item dictionary-item-skeleton" aria-hidden="true">
      {tab !== 'patterns' && <span className="item-check" />}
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
        {tab !== 'patterns' && (
          <div className="item-review">
            <SkeletonBlock text className="item-review-state" width="64px" />
          </div>
        )}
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

function formatDate(dateStr) {
  if (!dateStr) return '';
  return new Date(dateStr).toLocaleDateString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

function patternInfo(item) {
  const json = parseAnalysis(item.ai_analysis_json);
  return {
    pattern: text(json.pattern) || text(item.selected_text),
    explanation: text(json.explanation),
    example: text(json.example),
  };
}

/**
 * 내 단어장's list: saved words, grammar and sentence patterns, each with where its review
 * card stands (from `review`, see pages/words/useReviewStatuses). Entries in review can be
 * picked (up to PRACTICE_LIMIT) and practiced on their own: `onPractice(reviewCardIds)`.
 */
export default function MyDictionary({ review, onPractice }) {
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
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [vocabulary, setVocabulary] = useState([]);
  const [grammarPatterns, setGrammarPatterns] = useState([]);
  const [sentencePatterns, setSentencePatterns] = useState([]);
  const [listLoading, setListLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  // Picked review cards (ids, in the order picked), kept across tabs and filters.
  const [picked, setPicked] = useState([]);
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
      setListLoading(true);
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
      setListLoading(false);
    }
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
    const taken = { vocab: [], grammar: [], patterns: [], picks: [] };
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
      // The picks these saves' cards had come back too, within the one-practice limit.
      const picks = taken.picks.filter(pick => back.has(pick.itemId)).map(pick => pick.cardId);
      if (picks.length) setPicked(prev => [...prev, ...picks.filter(id => !prev.includes(id))].slice(0, PRACTICE_LIMIT));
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
        // A deleted save's card leaves the picks with it: 따로 연습 must not open (and race
        // the delete on) a card of a word that is gone from the list.
        const cardItem = new Map(ids.flatMap(id => (review.byItem.get(String(id)) || []).map(card => [String(card.id), id])));
        if (cardItem.size) {
          setPicked(prev => {
            taken.picks = prev.filter(cardId => cardItem.has(cardId)).map(cardId => ({ cardId, itemId: cardItem.get(cardId) }));
            return prev.filter(cardId => !cardItem.has(cardId));
          });
        }
      },
      restore: () => restore(ids),
      commit: async () => {
        const results = await Promise.allSettled(ids.map(id => deleteAnnotation(id)));
        const failed = ids.filter((_, index) => results[index].status === 'rejected');
        unhide(ids.filter(id => !failed.includes(id)));
        // A deleted save's card went with it or moved to a save of the word that stays.
        if (failed.length < ids.length) review.refresh();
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
      // A new word gets a review card: both lists are read again.
      review.refresh();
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
  const patternRows = useMemo(() => sentencePatterns.map(item => ({ item, info: patternInfo(item) })), [sentencePatterns]);

  // Each tab's number is what its list shows: entries for words, saved rows for the others.
  // Base forms worked out after load only ever merge entries, so until every one is in, the
  // words tab keeps the number it showed (last visit's settled count) rather than stepping
  // up to the unmerged count and back down; an add or delete this visit counts live at once.
  const listReady = !listLoading && !loadError;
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

  // Every row of the tab with its review state and the text a search reads.
  const { byItem } = review;
  const tabEntries = useMemo(() => {
    const rows = tab === 'words'
      ? wordGroups.map(group => ({
        group, item: group.latest, key: `word:${group.key}`, ids: group.rows.map(row => row.item.id),
        search: searchText(group.head, group.forms.map(form => form.surface), group.definition, group.sources,
          group.rows.map(row => text(row.analysis?.sentence))),
      }))
      : tab === 'grammar'
        ? grammarRows.map(row => ({
          ...row, key: String(row.item.id), ids: [row.item.id],
          search: searchText(row.sentence, row.translation, row.patterns.flatMap(pattern => [pattern.title, pattern.explanation]), sourceLabel(row.item)),
        }))
        : patternRows.map(row => ({
          ...row, key: String(row.item.id), ids: [row.item.id],
          search: searchText(row.info.pattern, row.info.explanation, row.info.example),
        }));
    return rows.map(row => ({ ...row, review: entryReview(row.ids, byItem) }));
  }, [tab, wordGroups, grammarRows, patternRows, byItem]);

  // The review filter and the check column only where this tab has review cards (sentence
  // patterns have none), and while that is not known yet.
  const tabReviewed = !review.ready || tabEntries.some(row => row.review);
  const activeFilter = tabReviewed ? filter : 'all';
  const visible = tabEntries.filter(row => matchesEntry(row, { filter: activeFilter, query }));

  // A pick stays only while its card is in review (set aside or deleted since, it drops out).
  const inReview = useMemo(() => new Set((review.cards || []).filter(card => card.status === 'active').map(card => String(card.id))), [review.cards]);
  const chosen = picked.filter(id => inReview.has(id));
  const full = chosen.length >= PRACTICE_LIMIT;
  function togglePick(cardId) {
    setPicked(previous => (previous.includes(cardId) ? previous.filter(id => id !== cardId)
      : previous.filter(id => inReview.has(id)).length >= PRACTICE_LIMIT ? previous : [...previous, cardId]));
  }

  async function toggleReview(row) {
    const { status, card, active } = row.review;
    if (status === 'active') {
      // Out of review, out of the picks too.
      const ok = await review.setStatus(active, 'suspended');
      if (ok) setPicked(previous => previous.filter(id => !active.some(entry => String(entry.id) === id)));
    } else {
      await review.setStatus([card], 'active');
    }
  }

  const loading = listLoading || !review.ready;
  const label = row => (row.group ? row.group.head : tab === 'patterns' ? row.info.pattern : text(row.sentence || row.item.selected_text));
  const emptyMessage = query.trim()
    ? `‘${query.trim()}’에 맞는 항목이 없어요.`
    : activeFilter === 'active' ? '복습 중인 항목이 없어요.'
      : activeFilter === 'suspended' ? '잠시 뺀 항목이 없어요.'
        : EMPTY[tab];

  return (
    <div className={`my-dictionary ${chosen.length ? 'has-selection' : ''}`}>
      <div className="dictionary-header">
        <div className="dictionary-tabs" role="group" aria-label="종류">
          {TABS.map(([value, name]) => (
            <button
              key={value}
              type="button"
              className={`tab-btn ${tab === value ? 'active' : ''}`}
              aria-pressed={tab === value}
              onClick={() => setTab(value)}
            >
              {name} <TabCount value={counts[value]} digits={value === 'words' ? digitsOf(wordRowsHint) : undefined} />
            </button>
          ))}
        </div>
        {tab !== 'grammar' && (
          <button
            type="button"
            className="add-word-btn"
            onClick={() => (tab === 'words' ? setShowAddModal(true) : setShowPatternModal(true))}
          >
            + 추가
          </button>
        )}
      </div>

      <div className="dictionary-tools">
        <input
          type="search"
          className="dictionary-search"
          aria-label="내 단어장에서 찾기"
          placeholder="단어, 뜻, 자료 이름으로 찾기"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
        {tabReviewed && (
          <div className="dictionary-filter" role="group" aria-label="복습 상태">
            {REVIEW_FILTERS.map(([value, name]) => (
              <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>{name}</button>
            ))}
          </div>
        )}
        {review.failed && (
          <p className="dictionary-review-error" role="status">
            복습 상태를 불러오지 못했어요.
            <button type="button" className="retry-btn" onClick={review.refresh}>다시 시도</button>
          </p>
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
        ) : visible.length === 0 ? (
          <div className="dictionary-empty">{emptyMessage}</div>
        ) : (
          visible.map(row => {
            const { item, group } = row;
            const state = row.review;
            const cardId = state?.status === 'active' ? String(state.card.id) : null;
            const selected = Boolean(cardId) && chosen.includes(cardId);
            const pickable = Boolean(cardId) && (selected || !full);
            const changing = Boolean(state) && state.cards.some(card => review.pending.has(String(card.id)));
            const expanded = Boolean(group) && group.rows.length > 1 && openGroups.has(group.key);
            const occurrencesId = group ? `dictionary-occurrences-${row.ids[0]}` : undefined;
            return (
            <div
              key={row.key}
              className={`dictionary-item ${pickable ? 'is-selectable' : ''} ${selected ? 'selected' : ''}`}
              onClick={pickable ? () => togglePick(cardId) : undefined}
            >
              {/* The check sits on the headword's line, not the row's middle; an entry that is
                  not in review keeps the slot, so every row's text starts at the same edge. */}
              {tabReviewed && (
                <span className="item-check">
                  {cardId && (
                    <input
                      type="checkbox"
                      className="item-checkbox"
                      checked={selected}
                      disabled={!pickable}
                      aria-label={`${label(row)} 연습할 항목으로 고르기`}
                      onChange={() => togglePick(cardId)}
                      onClick={e => e.stopPropagation()}
                    />
                  )}
                </span>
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
                    <div className="item-word" lang="en">{row.info.pattern}</div>
                    <div className="item-definition">{row.info.explanation}</div>
                    {row.info.example && (
                      <div className="item-example">예: “<span lang="en">{row.info.example}</span>”</div>
                    )}
                  </>
                )}
                <div className="item-meta">
                  <span className="meta-date">{formatDate(item.created_at)}</span>
                  <span className="meta-source">
                    {group ? sourcesSummary(group.sources) : sourceLabel(item)}
                  </span>
                </div>
                {state && (
                  <div className="item-review">
                    <span className={`item-review-state is-${state.status}`}>
                      {state.status === 'active' ? reviewWhen(state.card.next_review_date) : '잠시 뺐어요'}
                    </span>
                    <button
                      type="button"
                      className="item-review-toggle"
                      disabled={changing}
                      aria-label={state.status === 'active' ? `${label(row)} 복습에서 잠시 빼기` : `${label(row)} 다시 복습하기`}
                      onClick={e => { e.stopPropagation(); toggleReview(row); }}
                    >
                      {changing ? '바꾸는 중…' : state.status === 'active' ? '잠시 빼기' : '다시 복습'}
                    </button>
                  </div>
                )}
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
                aria-label={group && group.rows.length > 1 ? `‘${group.head}’ 모두 삭제` : `${label(row)} 삭제`}
                onClick={e => {
                  e.stopPropagation();
                  if (group) deleteGroup(group);
                  else handleDelete(row.ids);
                }}
              >
                <DeleteGlyph />
              </button>
            </div>
            );
          })
        )}
      </div>

      {chosen.length > 0 && (
        <div className="dictionary-selection-bar" role="region" aria-label="고른 항목">
          <button type="button" className="selection-clear" aria-label="고른 항목 모두 해제" onClick={() => setPicked([])}>
            <DeleteGlyph />
          </button>
          <p className="selection-summary" aria-live="polite">
            <strong>{chosen.length}개 골랐어요</strong>
            <span>{full ? `한 번에 ${PRACTICE_LIMIT}개까지예요` : '복습 일정은 그대로예요'}</span>
          </p>
          <button type="button" className="selection-practice" onClick={() => onPractice(chosen)}>
            {chosen.length}개 따로 연습
          </button>
        </div>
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
