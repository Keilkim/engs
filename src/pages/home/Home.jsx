import { useState, useEffect, useMemo, useCallback, useRef, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import SourceGrid, { pressToWarm, SourcePreview } from '../../containers/source-grid/SourceGrid';
import ReviewCard, { warmReviewStart } from '../../components/cards/ReviewCard';
import { SkeletonBlock, SkeletonImage } from '../../components/Skeleton';
import { useTranslation } from '../../i18n';
import AddSourceModal from '../../components/modals/AddSourceModal';
import { TranslatableText } from '../../components/translatable';
import useDecodeShelf from '../../hooks/useDecodeShelf';
import { shelfRelativeTime } from '../../services/shelf';
import useDiscoveryShelf from '../../hooks/useDiscoveryShelf';
import DiscoverShelf, { ShelfSkeletonRow } from '../../components/discover/DiscoverShelf';
import useHomeLibrary from './useHomeLibrary';
import useRecentBookmark from './useRecentBookmark';
import useLibrarySearch, { searchLibrary } from './useLibrarySearch';
import useContentSearch from './useContentSearch';
import SearchResults from './SearchResults';
import { peekSearchMeta, subscribeSearchMeta } from '../../services/search';
import useReadingProgress from '../../hooks/useReadingProgress';
import ReadingProgressBar from '../../components/ReadingProgressBar';
import HomeReveal from './HomeReveal';
import AppHeader from '../../components/AppHeader';
import Buddy from '../../components/Buddy';
import { useToast } from '../../components/feedback';
import SparkleIcon from '../../components/SparkleIcon';
import { syncReviewSurfaces } from '../../native/index.js';

// Fetch the review screen's code ahead of the tap (the module cache shares it with the route's lazy()).
const prefetchReview = () => { import('../review/Review').catch(() => {}); };

// Work that must never compete with Home's first paint.
function onIdle(work, timeout = 2000) {
  if (typeof requestIdleCallback === 'function') {
    const handle = requestIdleCallback(work, { timeout });
    return () => cancelIdleCallback(handle);
  }
  const handle = setTimeout(work, 1200);
  return () => clearTimeout(handle);
}

export default function Home() {
  const { user } = useAuth();
  const userId = user?.id;
  const navigate = useNavigate();
  // Paints from the per-account cache, then revalidates quietly. Review has its
  // own state: its entry must not wait on (or vanish with) the source list.
  const library = useHomeLibrary(user?.id);
  // Remembered reading/watching spots, drawn as thin progress bars on the cards.
  const positions = useReadingProgress(user?.id);
  const { sources, loading, loadError, review, reviewLoading, reviewError, patchSource, revalidate } = library;
  const reviewCount = review?.due || 0;
  const { t } = useTranslation();
  const toast = useToast();
  const [showAddModal, setShowAddModal] = useState(false);
  // 추천 줄에서 카드를 누르면 이 URL로 추가 모달을 프리필한다(동의 흐름 보존).
  const [addInitialUrl, setAddInitialUrl] = useState(null);
  const [addInitialKind, setAddInitialKind] = useState(null); // 'youtube' | 'pdf' | 'web'
  const [addInitialTitle, setAddInitialTitle] = useState(null);
  const [addFromShelf, setAddFromShelf] = useState(false);
  const shelf = useDecodeShelf();
  const discover = useDiscoveryShelf();
  // 발견 카드로 추가를 시작하면 그 후보 id를 기억했다가, 저장 성공 시 선호도(+)를 학습.
  const pendingDiscoverIdRef = useRef(null);

  // 검색 및 필터 상태
  const [searchQuery, setSearchQuery] = useState('');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [columnCount, setColumnCount] = useState(() => {
    const saved = localStorage.getItem('grid_column_count');
    const value = Number.parseInt(saved, 10);
    return Number.isFinite(value) ? Math.min(6, Math.max(2, value)) : 3;
  });


  // 컬럼 수 변경 핸들러
  function handleColumnChange(delta) {
    setColumnCount(prev => {
      const next = Math.min(6, Math.max(2, prev + delta));
      localStorage.setItem('grid_column_count', next);
      return next;
    });
  }

  // The gallery is the library under the favorites toggle. A query swaps it for the
  // search list: title matches on the device at once, then the server's ranked
  // matches by words and meaning (pinnedOnly follows the star).
  const gallery = useLibrarySearch('', sources, { favoritesOnly });
  const searching = searchQuery.trim().length > 0;
  const titleMatches = useMemo(
    () => (searching ? searchLibrary(sources, searchQuery, { favoritesOnly }) : []),
    [searching, sources, searchQuery, favoritesOnly],
  );
  const contentSearch = useContentSearch(searchQuery, { pinnedOnly: favoritesOnly });
  // Which titles the AI replaced (search indexing), so a card can offer the original back.
  const getSearchMeta = useCallback(() => peekSearchMeta(user?.id), [user?.id]);
  const searchMeta = useSyncExternalStore(subscribeSearchMeta, getSearchMeta, getSearchMeta);

  // 소스 상태 업데이트 핸들러 (낙관적 업데이트 + 실패 시 스냅샷 복원; 캐시도 함께).
  // 되돌아갔다면 조용히 한 줄로 알리고, 같은 변경을 다시 보낼 수 있게 한다.
  const handleSourceUpdated = useCallback(async function update(sourceId, updates) {
    if (await patchSource(sourceId, updates)) return;
    toast.show({
      tone: 'error',
      key: `source-update:${sourceId}`,
      message: '변경 내용을 저장하지 못해 원래대로 돌려놨어요.',
      action: { label: '다시 시도', onClick: () => update(sourceId, updates) },
    });
  }, [patchSource, toast]);

  const hasVideoSources = useMemo(() => sources.some(source => source.type === 'youtube'), [sources]);

  // 가장 최근에 학습한 소스 (이어서 학습하기 카드용)
  const recentSource = useMemo(() => {
    const accessed = sources.filter(s => s.last_accessed);
    if (accessed.length === 0) return null;
    return [...accessed].sort(
      (a, b) => new Date(b.last_accessed) - new Date(a.last_accessed)
    )[0];
  }, [sources]);

  const { bookmark: recentBookmark, progress: recentProgress } = useRecentBookmark(
    userId, recentSource?.id, positions[recentSource?.id],
  );

  function openRecentSource() {
    const path = recentSource.type === 'youtube' ? 'youtube' : 'viewer';
    navigate(`/${path}/${recentSource.id}?resume=bookmark`, { state: {
      resumeBookmark: recentBookmark ? { userId, sourceId: recentSource.id, position: recentBookmark } : null,
    } });
  }

  function openSource(source) {
    if (source.type === 'youtube') {
      navigate(`/youtube/${source.id}`);
    } else {
      navigate(`/viewer/${source.id}`);
    }
  }

  // The AI title goes, the learner's own comes back; the index keeps the record.
  const handleRevertTitle = useCallback((source, original) => {
    handleSourceUpdated(source.id, { title: original });
  }, [handleSourceUpdated]);

  // Deleting a source also removes its saved words' review items.
  const handleSourceDeleted = useCallback(() => { revalidate(); }, [revalidate]);

  // 해독 선반(유튜브) 카드 탭 → 기존 추가 모달을 해당 영상 URL로 프리필해 연다.
  function openShelfCard(item) {
    pendingDiscoverIdRef.current = null;
    setAddInitialUrl(`https://www.youtube.com/watch?v=${item.videoId}`);
    setAddInitialKind('youtube');
    setAddInitialTitle(null);
    setAddFromShelf(true);
    setShowAddModal(true);
  }

  // 발견 피드 카드 탭 → 타입(youtube/pdf/web)에 맞게 모달 프리필. 자동 추가는 절대 없음.
  function openDiscoverCard(item) {
    pendingDiscoverIdRef.current = item.id;
    setAddInitialUrl(item.url);
    setAddInitialKind(item.kind);
    setAddInitialTitle(item.title || null);
    setAddFromShelf(true);
    setShowAddModal(true);
  }

  function closeAddModal() {
    setShowAddModal(false);
    setAddInitialUrl(null);
    setAddInitialKind(null);
    setAddInitialTitle(null);
    setAddFromShelf(false);
    pendingDiscoverIdRef.current = null;
  }

  useEffect(() => {
    // 페이지 진입 시 스크롤 상단으로 이동
    window.scrollTo(0, 0);
    return onIdle(prefetchReview);
  }, []);

  // With cards due, read today's first batch while Home is idle, so 'n개 복습 시작' opens on a card.
  const hasDue = reviewCount > 0;
  useEffect(() => (userId && hasDue ? onIdle(() => warmReviewStart(userId)) : undefined), [userId, hasDue]);

  // In the iOS app the icon badge, the reminder and the widget follow the count shown here (no-op on the web).
  const dueShown = review ? reviewCount : null;
  useEffect(() => { if (userId && dueShown !== null) syncReviewSurfaces(userId); }, [userId, dueShown]);

  // Once the list has been revalidated, move a few inline previews to Storage, off the paint path.
  const { listSettled } = library;
  useEffect(() => {
    if (!listSettled || !userId) return undefined;
    const controller = new AbortController();
    const cancel = onIdle(() => {
      import('./thumbnailBackfill')
        .then(module => module.runThumbnailBackfill(userId, controller.signal))
        .catch(() => {});
    }, 4000);
    return () => { cancel(); controller.abort(); };
  }, [listSettled, userId]);

  // Then index a couple of sources saved before search existed (titles it changes
  // patch the cached list). Read once per settled list, never on the paint path.
  useEffect(() => {
    if (!listSettled || !userId) return undefined;
    const controller = new AbortController();
    const cancel = onIdle(() => {
      import('./searchBackfill')
        .then(module => module.runSearchBackfill(userId, controller.signal))
        .catch(() => {});
    }, 6000);
    return () => { cancel(); controller.abort(); };
  }, [listSettled, userId]);

  function handleAddSuccess() {
    // 발견 피드에서 시작한 추가면 그 후보에 긍정 선호도를 학습하고 카드를 뺀다.
    if (pendingDiscoverIdRef.current) {
      discover.choose(pendingDiscoverIdRef.current);
      pendingDiscoverIdRef.current = null;
    }
    revalidate();
  }


  return (
    <div className="home-screen">
      <AppHeader current="library" />

      {/* The gallery's column count, shared with Continue so its picture is one gallery column. */}
      <main className="home-content" style={{ '--grid-columns': columnCount }}>
        <section className="home-hero" aria-labelledby="home-title">
          <div className="hero-copy">
            <span className="eyebrow" lang="en"><span className="orange-dot" aria-hidden="true" />YOUR WORDS, A LITTLE MORE YOURS</span>
            <h1 id="home-title">작게 시작해도,<br /><span>기억은 남아요.</span></h1>
            {/* Without counts the card would claim "first visit" or "all done"; say what happened instead. */}
            {reviewError ? <section className="practice-home" aria-label="오늘의 복습">
              <p className="practice-home-hint">오늘의 복습을 불러오지 못했어요. 연결을 확인해 주세요.</p>
              <button className="practice-text-button" onClick={library.retryReview}>다시 불러오기</button>
            </section> : <ReviewCard count={reviewCount} overview={review || {}} loading={reviewLoading}
              progress={library.progress} progressLoading={library.progressLoading} />}
          </div>
          <div className="hero-art" aria-hidden="true">
            <span className="hero-hello" aria-hidden="true">hello, you<span>!</span></span>
            <Buddy className="hero-buddy" />
            <span className="hero-sticker"><span aria-hidden="true">✳</span> stay curious</span>
            <span className="art-spark hero-spark" aria-hidden="true">✳</span>
          </div>
        </section>

        {loadError ? (
          <section className="load-error-state">
            <p className="load-error-title">
              <TranslatableText textKey="home.loadErrorTitle">Couldn't load your library</TranslatableText>
            </p>
            <p className="load-error-hint">
              <TranslatableText textKey="home.loadErrorHint">
                Your data is safe. This looks like a temporary connection problem.
              </TranslatableText>
            </p>
            <button className="retry-button" onClick={library.retryList}>
              <TranslatableText textKey="home.retry">Try Again</TranslatableText>
            </button>
          </section>
        ) : (
        <>
        <div className="learning-overview">

        {/* Search and filters narrow only the grid below. Everything above the toolbar stays
            put, so the field being typed in (keyboard open) and the tapped toggle never move. */}
        {loading && (
          <section className="continue-section" aria-hidden="true">
            <div className="continue-card continue-card-skeleton">
              <span className="continue-thumb"><SkeletonBlock className="skeleton-fill" /></span>
              <span className="continue-text">
                <span className="continue-title"><SkeletonBlock text width="92%" /><br /><SkeletonBlock text width="54%" /></span>
                <span className="continue-cta"><SkeletonBlock text width="62%" /></span>
              </span>
            </div>
          </section>
        )}
        {!loading && recentSource && (
          <section className="continue-section" aria-label={t('home.continueLearning') || '이어서 보기'}>
            <button className="continue-card" {...pressToWarm(recentSource)} onClick={openRecentSource}>
              <span className="continue-thumb" data-type={recentSource.type}>
                <SourcePreview source={recentSource} />
                <ReadingProgressBar progress={recentProgress} className="on-thumbnail" />
              </span>
              <span className="continue-text">
                <span className="continue-title">{recentSource.title || '제목 없음'}</span>
                <span className="continue-detail">
                  {recentProgress != null && <span className="continue-percent">
                    {recentBookmark ? '북마크' : '마지막 위치'} {Math.round(recentProgress * 1000) / 10}%
                  </span>}
                  <TranslatableText className="continue-cta" textKey="home.pickUp">Pick up where you left off</TranslatableText>
                </span>
              </span>
            </button>
          </section>
        )}
          {!loading && !recentSource && (
            <section className="curiosity-card">
              <span className="overview-symbol" aria-hidden="true">✳</span>
              <div><h2><TranslatableText textKey="home.curiosityTitle">Follow your curiosity.</TranslatableText></h2><p><TranslatableText textKey="home.curiosityHint">A video you love. A story that stays.<br />Good English starts with good interests.</TranslatableText></p></div>
            </section>
          )}
        </div>

        {/* 다음 해독거리 추천 줄 — 이미 추가한 유튜브 채널의 새 업로드. 보여줄 게
            없으면 섹션 자체가 사라진다(빈 상태 문구도, 추가 유도도 없음). The skeleton
            holds the row while the first feed loads, as long as the library may still
            have videos to draw from; either way the section opens and closes by sliding
            (HomeReveal), so the library below never jumps. */}
        <HomeReveal open={shelf.items.length > 0 || (shelf.loading && (loading || hasVideoSources))}>
          <section className="shelf-section">
            <div className="section-header">
              <h2><TranslatableText textKey="home.shelfTitle">Next to Decode</TranslatableText></h2>
              <button className="shelf-refresh" onClick={shelf.refresh} disabled={shelf.items.length === 0}>
                <TranslatableText textKey="home.shelfRefresh">Refresh</TranslatableText>
              </button>
            </div>
            {shelf.items.length === 0 ? <ShelfSkeletonRow label="다음에 풀어볼 영상을 불러오는 중" /> : <div className="shelf-row">
              {shelf.items.map((item) => (
                <div key={item.videoId} className="shelf-card">
                  <button type="button" className="shelf-card-open" onClick={() => openShelfCard(item)} aria-label={`${item.title} 추가하기`}>
                    <span className="shelf-thumb">
                      <SkeletonImage src={item.thumbnail} alt="" />
                    </span>
                    <span className="shelf-title">{item.title}</span>
                    <span className="shelf-meta">
                      {item.channelName}
                      {item.published ? ` · ${shelfRelativeTime(item.published)}` : ''}
                    </span>
                  </button>
                  <button type="button" className="shelf-dismiss" aria-label="이 추천 건너뛰기" onClick={() => shelf.dismiss(item.videoId)}>
                    ✕
                  </button>
                </div>
              ))}
            </div>}
          </section>
        </HomeReveal>

        {/* 관심사 발견 피드 — 유튜브/PDF/웹 타입별 한 장씩. 보여줄 게 없으면 섹션이 접혀 사라진다. */}
        <HomeReveal open={discover.items.length > 0 || discover.loading}>
          <DiscoverShelf
            items={discover.items}
            loading={discover.loading}
            onOpen={openDiscoverCard}
            onDismiss={discover.dismiss}
            onRefresh={discover.refresh}
          />
        </HomeReveal>

        <section className="source-section">
          <div className="section-header library-heading">
            <div><span className="eyebrow" lang="en">COLLECT. EXPLORE. MAKE IT YOURS.</span><h2><TranslatableText textKey="home.learningSources">Your little library</TranslatableText><span className="source-count">{gallery.results.length}</span></h2></div>
            <button className="dust-text-button" onClick={() => setShowAddModal(true)}><TranslatableText textKey="home.addSource">Add a source</TranslatableText> <span aria-hidden="true">↗</span></button>
          </div>
          {/* One row: the favorites toggle, the search field, and (wide screens) the column count. */}
          <div className="library-toolbar">
            <button
              type="button"
              className={`favorites-toggle${favoritesOnly ? ' is-on' : ''}`}
              onClick={() => setFavoritesOnly(on => !on)}
              aria-pressed={favoritesOnly}
              aria-label="즐겨찾기만 보기"
            >
              <SparkleIcon filled={favoritesOnly} className="favorites-glyph" />
            </button>
            <div className="search-bar">
              <span className="search-glyph" aria-hidden="true">⌕</span>
              <input
                type="search"
                className="search-input"
                aria-label="서재에서 단어나 내용으로 찾기"
                placeholder="단어나 내용으로 찾기"
                enterKeyHint="search"
                autoComplete="off"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) contentSearch.flush(); }}
              />
              {searchQuery && <button type="button" className="search-clear-btn" aria-label="검색어 지우기" onClick={() => setSearchQuery('')}>×</button>}
            </div>
            <div className="column-control">
              <button
                type="button"
                className="column-btn"
                onClick={() => handleColumnChange(-1)}
                disabled={columnCount <= 2}
                aria-label="한 줄에 적게 보기"
              >
                −
              </button>
              <span className="column-count">{columnCount}</span>
              <button
                type="button"
                className="column-btn"
                onClick={() => handleColumnChange(1)}
                disabled={columnCount >= 6}
                aria-label="한 줄에 많이 보기"
              >
                +
              </button>
            </div>
          </div>
          {searching && !loading ? (
            <SearchResults
              search={contentSearch}
              sources={sources}
              titleMatches={titleMatches}
              favoritesOnly={favoritesOnly}
              onOpen={openSource}
              onClear={() => setSearchQuery('')}
              onShowAll={() => setFavoritesOnly(false)}
            />
          ) : (
          <SourceGrid
            sources={gallery.results}
            loading={loading}
            columnCount={columnCount}
            onSourceDeleted={handleSourceDeleted}
            onSourceUpdated={handleSourceUpdated}
            onAdd={() => setShowAddModal(true)}
            onClearSearch={() => setSearchQuery('')}
            onShowAll={() => setFavoritesOnly(false)}
            positions={positions}
            emptyKind={gallery.emptyKind}
            originalTitles={searchMeta?.originals}
            onRevertTitle={handleRevertTitle}
          />
          )}
        </section>
        </>
        )}
        <footer className="home-footer"><span lang="en">little by little, a world opens up.</span><span lang="en">orange dust <span aria-hidden="true">✳</span></span></footer>
      </main>

      <nav className="bottom-nav" aria-label="빠른 추가">
        <button
          className="nav-button add-button"
          onClick={() => setShowAddModal(true)}
          aria-label="자료 추가하기"
        >
          <span aria-hidden="true">+</span><span className="floating-add-label">자료 추가하기</span>
        </button>
      </nav>

      <AddSourceModal
        isOpen={showAddModal}
        onClose={closeAddModal}
        onSuccess={handleAddSuccess}
        initialUrl={addInitialUrl}
        initialKind={addInitialKind}
        initialTitle={addInitialTitle}
        fromShelf={addFromShelf}
      />
    </div>
  );
}
