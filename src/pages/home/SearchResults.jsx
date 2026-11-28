import { useMemo } from 'react';
import { pressToWarm, SourcePreview } from '../../containers/source-grid/SourceGrid';
import { SkeletonBlock } from '../../components/Skeleton';
import { SEARCH_PAGE_SIZE, focusSnippet, highlightParts, termsOf, wordsOf } from './searchSession';

const SKELETON_ROWS = Array.from({ length: SEARCH_PAGE_SIZE }, (_, i) => i);
// Title matches found on the device, shown at once while the server is asked.
const HINT_LIMIT = 8;

function Highlighted({ text, terms, words }) {
  return highlightParts(text, terms, words).map((part, i) => (part.hit
    ? <mark key={i} className="search-hit">{part.text}</mark>
    : <span key={i}>{part.text}</span>));
}

// A result row in its final geometry, in neutral blocks.
function ResultSkeleton() {
  return (
    <li className="search-result search-result-skeleton" aria-hidden="true">
      <span className="search-result-thumb"><SkeletonBlock className="skeleton-fill" /></span>
      <span className="search-result-text">
        <span className="search-result-title"><SkeletonBlock text width="78%" /></span>
        <span className="search-result-snippet"><SkeletonBlock text width="94%" /></span>
        <span className="search-result-match"><SkeletonBlock text width="52px" /></span>
      </span>
    </li>
  );
}

function ResultRow({ source, row, terms, words, onOpen }) {
  const title = source.title || '제목 없음';
  const snippet = focusSnippet(row.snippet, terms, { words });
  const marker = row.exact ? '정확히 일치' : '관련 있음';
  return (
    <li className="search-result" data-type={source.type}>
      <button
        type="button"
        className="search-result-open"
        {...pressToWarm(source)}
        onClick={() => onOpen(source)}
        aria-label={`${title}, ${marker}${snippet ? `, ${snippet}` : ''}`}
      >
        <span className="search-result-thumb" data-type={source.type} aria-hidden="true"><SourcePreview source={source} /></span>
        <span className="search-result-text" aria-hidden="true">
          <span className="search-result-title"><Highlighted text={title} terms={terms} /></span>
          <span className="search-result-snippet">{snippet ? <Highlighted text={snippet} terms={terms} /> : ' '}</span>
          <span className={`search-result-match${row.exact ? ' is-exact' : ''}`}>{marker}</span>
        </span>
      </button>
    </li>
  );
}

// What each failure means for the learner, and whether trying again can help.
const ERROR_COPY = {
  offline: { title: '연결이 끊겨 내용까지는 찾지 못했어요.', hint: '연결되면 다시 찾아볼게요.', retry: true },
  query: { title: '이 검색어로는 내용을 찾지 못했어요.', hint: '조금 짧게 줄여서 다시 찾아보세요.', retry: false },
  quota: { title: '오늘은 내용 검색을 많이 했어요.', hint: '내일 다시 찾아드릴게요. 제목으로는 계속 찾을 수 있어요.', retry: false },
  auth: { title: '다시 로그인하면 찾아드릴게요.', hint: '로그인 시간이 지났어요.', retry: false },
  error: { title: '지금은 내용으로 찾지 못했어요.', hint: '잠시 후 다시 시도해 주세요.', retry: true },
};

/**
 * The list Home shows instead of the gallery while a query is typed: title matches
 * on the device at once (a hint row), then the server's ranked matches four at a
 * time, each with its matched words highlighted.
 */
export default function SearchResults({ search, sources, titleMatches, favoritesOnly, onOpen, onClear, onShowAll }) {
  const byId = useMemo(() => new Map(sources.map(source => [String(source.id), source])), [sources]);
  const terms = useMemo(() => termsOf(search.query, search.terms), [search.query, search.terms]);
  const words = useMemo(() => wordsOf(terms, search.words), [terms, search.words]);
  const rows = useMemo(
    () => search.results.map(row => ({ row, source: byId.get(row.sourceId) })).filter(item => item.source),
    [search.results, byId],
  );
  const pending = search.status === 'pending';
  const failed = search.status === 'error';
  const ready = search.status === 'ready';
  const hints = (pending || failed) ? titleMatches.slice(0, HINT_LIMIT) : [];
  const errorCopy = failed ? ERROR_COPY[search.error] || ERROR_COPY.error : null;
  const announcement = pending ? '찾는 중이에요'
    : ready ? (rows.length ? `${rows.length}개 찾았어요${search.hasMore ? ', 더 있어요' : ''}` : '맞는 자료가 없어요')
      : errorCopy?.title || '';

  return (
    <section className="search-results" aria-label="검색 결과" aria-busy={pending || search.loadingMore}>
      {hints.length > 0 && (
        <div className="search-hints">
          <span className="search-hints-label">제목에서</span>
          <ul className="search-hint-row">
            {hints.map(source => (
              <li key={source.id}>
                <button type="button" className="search-hint" {...pressToWarm(source)} onClick={() => onOpen(source)}>
                  <Highlighted text={source.title || '제목 없음'} terms={terms} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {pending && <ol className="search-result-list">{SKELETON_ROWS.map(i => <ResultSkeleton key={i} />)}</ol>}

      {ready && rows.length > 0 && (
        <ol className="search-result-list">
          {rows.map(({ row, source }) => <ResultRow key={row.sourceId} source={source} row={row} terms={terms} words={words} onOpen={onOpen} />)}
          {search.loadingMore && SKELETON_ROWS.map(i => <ResultSkeleton key={`more-${i}`} />)}
        </ol>
      )}

      {ready && rows.length > 0 && search.moreError && (
        <div className="search-status">
          <p className="search-status-hint">{(ERROR_COPY[search.moreError] || ERROR_COPY.error).title}</p>
          {(ERROR_COPY[search.moreError] || ERROR_COPY.error).retry && <button type="button" className="dust-text-button" onClick={search.retry}>다시 시도</button>}
        </div>
      )}

      {ready && rows.length > 0 && search.hasMore && !search.loadingMore && !search.moreError && (
        <button type="button" className="search-more" onClick={search.loadMore}>더 찾기</button>
      )}

      {ready && rows.length === 0 && (
        <div className="search-status">
          <p className="search-status-title">맞는 자료를 찾지 못했어요.</p>
          <p className="search-status-hint">{favoritesOnly ? '즐겨찾기를 끄면 서재 전체에서 찾아요.' : '다른 단어로 찾아보세요.'}</p>
          {favoritesOnly
            ? <button type="button" className="dust-text-button" onClick={onShowAll}>즐겨찾기 끄기</button>
            : <button type="button" className="dust-text-button" onClick={onClear}>검색어 지우기</button>}
        </div>
      )}

      {errorCopy && (
        <div className="search-status">
          <p className="search-status-title">{errorCopy.title}</p>
          <p className="search-status-hint">{errorCopy.hint}</p>
          {errorCopy.retry && <button type="button" className="dust-text-button" onClick={search.retry}>다시 시도</button>}
        </div>
      )}

      <p className="search-announce" aria-live="polite">{announcement}</p>
    </section>
  );
}
