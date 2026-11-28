import { useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { deleteSource, prefetchSource } from '../../services/source';
import Buddy from '../../components/Buddy';
import SparkleIcon from '../../components/SparkleIcon';
import { SkeletonBlock, SkeletonImage } from '../../components/Skeleton';
import { classifyMediaUrl } from '../../lib/mediaUrl';
import { userFacingMessage } from '../../i18n/userMessage';
import ReadingProgressBar from '../../components/ReadingProgressBar';
import { readingProgress } from '../../utils/resumePosition';
import { useConfirm, useToast } from '../../components/feedback';

const SKELETON_ITEMS = Array.from({ length: 6 }, (_, i) => i);

// A link row can hold a video post (e.g. Instagram saved as 'url'); label and
// draw it as something to watch, not as a page.
function isWatchable(source) {
  return source.type === 'youtube' || (source.type === 'url' && !!classifyMediaUrl(source.file_path));
}

// What kind of thing a source is, in the learner's words (shown on the card and
// on Home's Continue card). Anything watchable reads as a video, whatever its host.
const KIND_LABELS = { pdf: 'PDF', image: '이미지', screenshot: '이미지', url: '웹페이지' };
// eslint-disable-next-line react-refresh/only-export-components
export function sourceKindLabel(source) {
  if (isWatchable(source)) return '영상';
  return KIND_LABELS[source?.type] || '자료';
}

// ", 40% 진행" for a card's label, matching its progress bar; '' when there is none.
// eslint-disable-next-line react-refresh/only-export-components
export function progressLabel(position) {
  const progress = readingProgress(position);
  return progress > 0 ? `, ${Math.round(progress * 100)}% 진행` : '';
}

const viewerPath = source => (source.type === 'youtube' ? `/youtube/${source.id}` : `/viewer/${source.id}`);

// Respond on press: the screen's code and the row start loading before the tap
// ends. A row can be megabytes (page images), and a finger that lands on a card
// to scroll must not download it: on touch the row is read only once the press
// has lasted a moment without turning into a scroll (pointercancel), or on release.
const TOUCH_WARM_DELAY_MS = 90;
let pressTimer = null;

function warmScreen(source) {
  const screen = source.type === 'youtube'
    ? import('../../pages/youtube-viewer/YouTubeViewer')
    : import('../../pages/viewer/Viewer');
  screen.catch(() => {});
}

function cancelPress() {
  clearTimeout(pressTimer);
  pressTimer = null;
}

// eslint-disable-next-line react-refresh/only-export-components
export function pressToWarm(source) {
  return {
    onPointerDown(event) {
      warmScreen(source);
      cancelPress();
      if (event.pointerType === 'mouse') prefetchSource(source.id);
      else pressTimer = setTimeout(() => { pressTimer = null; prefetchSource(source.id); }, TOUCH_WARM_DELAY_MS);
    },
    onPointerUp() {
      if (!pressTimer) return;
      cancelPress();
      prefetchSource(source.id);
    },
    onPointerCancel: cancelPress,
  };
}

/**
 * A source's card image, as the caller resolved it on `source.preview` (the list
 * carries text only): a URL, null for none (a kind placeholder), or undefined while
 * it is still being read (a skeleton). Fills its positioned, sized container, so
 * the library grid and Home's Continue card draw the same picture the same way.
 */
export function SourcePreview({ source }) {
  if (source.preview === undefined) return <SkeletonBlock className="skeleton-fill" />;
  return (
    <SkeletonImage
      src={source.preview}
      alt=""
      fallback={(
        <span className="source-icon-placeholder" aria-hidden="true">
          {isWatchable(source) ? '▶' : source.type?.toUpperCase().charAt(0) || 'S'}
        </span>
      )}
    />
  );
}

// The library card in its final geometry, in neutral blocks.
export function SourceCardSkeleton() {
  return (
    <div className="source-card source-card-skeleton" aria-hidden="true">
      <div className="source-thumbnail"><SkeletonBlock className="skeleton-fill" /></div>
      <div className="source-card-caption">
        <span className="source-card-type"><SkeletonBlock text width="48%" /></span>
        <span className="source-card-title">
          <span><SkeletonBlock text width="94%" /></span>
          <span><SkeletonBlock text width="58%" /></span>
        </span>
        <span className="source-card-bottom"><span><SkeletonBlock text width="30px" /></span><span>↗</span></span>
      </div>
    </div>
  );
}

// The grid's empty message for each reason it can be empty (useLibrarySearch emptyKind).
const EMPTY_COPY = {
  library: { title: '작은 호기심 하나면 충분해요.', hint: '좋아하는 영상, PDF, 글을 가져오면 거기서부터 함께해요.' },
  favorites: { title: '아직 즐겨찾기한 자료가 없어요.', hint: '자료 카드의 별을 누르면 여기에 모여요.' },
  search: { title: '찾는 자료가 없어요.', hint: '다른 제목으로 찾아보세요.' },
  'search-favorites': { title: '즐겨찾기 밖에 있어요.', hint: '즐겨찾기를 끄면 서재 전체에서 찾아 보여드려요.' },
};

export default function SourceGrid({ sources, loading, columnCount = 2, onSourceDeleted, onSourceUpdated, selectMode = false, selectedIds = [], onSelectToggle, onAdd, onClearSearch, onShowAll, emptyKind = 'library', positions = {}, originalTitles = null, onRevertTitle }) {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const toast = useToast();
  // Sources whose delete is on its way, so a second tap never sends another.
  const deleting = useRef(new Set());

  // 즐겨찾기 토글
  const handlePinToggle = useCallback((e, source) => {
    e.stopPropagation();
    if (onSourceUpdated) {
      onSourceUpdated(source.id, { pinned: !source.pinned });
    }
  }, [onSourceUpdated]);

  // 컬럼 수에 따른 버튼 크기 계산
  const buttonScale = Math.max(0.6, 1 - (columnCount - 2) * 0.1);

  if (loading) {
    return (
      <div className="source-grid" style={{ '--grid-columns': columnCount }} aria-busy="true" aria-label="서재를 불러오는 중">
        {SKELETON_ITEMS.map((i) => <SourceCardSkeleton key={i} />)}
      </div>
    );
  }

  if (!sources || sources.length === 0) {
    return (
      <div className="source-grid-empty">
        <Buddy className="empty-buddy" animated={false} />
        <h3>{EMPTY_COPY[emptyKind]?.title ?? EMPTY_COPY.library.title}</h3>
        <p className="empty-hint">{EMPTY_COPY[emptyKind]?.hint ?? EMPTY_COPY.library.hint}</p>
        {emptyKind === 'library' && onAdd && <button className="dust-text-button" onClick={onAdd}>첫 자료 추가하기 <span aria-hidden="true">↗</span></button>}
        {emptyKind === 'search-favorites' && onShowAll && <button type="button" className="dust-text-button" onClick={onShowAll}>즐겨찾기 끄기</button>}
        {emptyKind === 'search' && onClearSearch && <button type="button" className="dust-text-button" onClick={onClearSearch}>검색어 지우기</button>}
      </div>
    );
  }

  function handleSourceClick(source) {
    if (selectMode) {
      onSelectToggle?.(source.id);
      return;
    }
    navigate(viewerPath(source));
  }

  // The same question and failure line as the viewers' "이 자료 삭제": the app's confirm
  // sheet (it cannot be undone), and a status line with 다시 시도 that does not ask again.
  async function handleDelete(source, { confirmed = false } = {}) {
    if (deleting.current.has(source.id)) return;
    if (!confirmed && !(await confirm({
      title: '이 자료를 삭제할까요?',
      message: '저장한 단어와 표현, 그 복습 기록도 함께 사라지고 되돌릴 수 없어요.',
      confirmLabel: '삭제',
      tone: 'danger',
    }))) return;
    deleting.current.add(source.id);
    try {
      await deleteSource(source.id);
      onSourceDeleted?.();
    } catch (error) {
      toast.show({
        tone: 'error',
        message: userFacingMessage(error, { fallback: '삭제하지 못했어요. 다시 시도해 주세요.' }),
        action: { label: '다시 시도', onClick: () => handleDelete(source, { confirmed: true }) },
      });
    } finally {
      deleting.current.delete(source.id);
    }
  }

  function handleDeleteClick(e, source) {
    e.stopPropagation();
    void handleDelete(source);
  }

  // A title the AI chose (search indexing) keeps the learner's original; this card
  // action offers it back. The index keeps its record, so it can be offered again.
  async function handleRevertClick(e, source, original) {
    e.stopPropagation();
    if (!(await confirm({
      title: '원래 제목으로 돌릴까요?',
      message: `“${original}”(으)로 바뀌어요.`,
      confirmLabel: '원래 제목으로',
    }))) return;
    onRevertTitle?.(source, original);
  }

  return (
    <div className="source-grid" style={{ '--grid-columns': columnCount, '--btn-scale': buttonScale }}>
      {sources.map((source) => {
        const watchable = isWatchable(source);
        const isSelected = selectedIds.includes(source.id);
        const position = positions[String(source.id)];
        const original = !selectMode && onRevertTitle ? originalTitles?.get(String(source.id)) : null;
        const revertTo = original && original !== source.title ? original : null;

        return (
          <article
            key={source.id}
            className={`source-card ${selectMode ? 'select-mode' : ''} ${isSelected ? 'selected' : ''}`}
            data-type={source.type}
          >
            <div className="source-thumbnail">
              <SourcePreview source={source} />

              {/* 선택 모드 체크박스 (가운데) */}
              {selectMode && (
                <div className={`source-select-checkbox ${isSelected ? 'checked' : ''}`}>
                  {isSelected && (
                    <span aria-hidden="true">✓</span>
                  )}
                </div>
              )}

              {/* 즐겨찾기 버튼 (좌상단) - 선택 모드가 아닐 때만 */}
              {!selectMode && (
                <button
                  className={`source-pin-btn ${source.pinned ? 'active' : ''}`}
                  onClick={(e) => handlePinToggle(e, source)}
                  title={source.pinned ? '즐겨찾기 해제' : '즐겨찾기'}
                  aria-label={`${source.title || '제목 없음'} ${source.pinned ? '즐겨찾기 해제' : '즐겨찾기'}`}
                  aria-pressed={!!source.pinned}
                >
                  <SparkleIcon filled={!!source.pinned} className="pin-glyph" />
                </button>
              )}

              {/* Delete button (우상단) - 선택 모드가 아닐 때만 */}
              {!selectMode && (
                <button
                  className="source-delete-btn"
                  onClick={(e) => handleDeleteClick(e, source)}
                  title="삭제"
                  aria-label={`${source.title || '자료'} 삭제`}
                >
                  ×
                </button>
              )}
              <ReadingProgressBar position={position} className="on-thumbnail" />
            </div>
            <div className="source-card-caption">
              <span className="source-card-type" lang="en" aria-hidden="true">{watchable ? 'WATCH & LEARN' : source.type === 'pdf' ? 'A GOOD READ' : 'EXPLORE & LEARN'}</span>
              <h3 className="source-card-title" title={source.title}>{source.title || '제목 없음'}</h3>
              <span className="source-card-bottom">
                <span>{sourceKindLabel(source)}</span>
                {revertTo && (
                  <button
                    type="button"
                    className="source-title-revert"
                    onClick={(e) => handleRevertClick(e, source, revertTo)}
                    title="원래 제목으로"
                    aria-label={`${source.title || '자료'} 원래 제목으로`}
                  >
                    <span aria-hidden="true">↺</span>
                  </button>
                )}
                <span aria-hidden="true">↗</span>
              </span>
            </div>
            <button className="source-open-button" onClick={() => handleSourceClick(source)}
              {...(selectMode ? {} : pressToWarm(source))} aria-label={`${source.title || '자료'} ${selectMode ? '선택' : '열기'}${progressLabel(position)}`} aria-pressed={selectMode ? isSelected : undefined} />
          </article>
        );
      })}
    </div>
  );
}
