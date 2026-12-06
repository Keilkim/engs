import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'react';
import { useParams, useNavigate, useSearchParams, useLocation } from 'react-router-dom';
import { deleteSource } from '../../services/source';
import { deleteAnnotation, markAnnotationDeletesPending } from '../../services/annotation';
import WordQuickMenu from '../../components/modals/WordQuickMenu';
import { useUndoableDelete, withoutRow, withRow } from '../../components/modals/useUndoableDelete';
import ChatPanel from '../../components/ChatPanel';
import ViewerSkeleton from '../../components/ViewerSkeleton';
import ViewerHeader from '../../components/ViewerHeader';
import { TranslatableText } from '../../components/translatable';
import { useToast, useConfirm } from '../../components/feedback';
import { useChat } from '../../hooks';
import { buildPageContext, pageCitationStyle } from '../../services/ai/sourceContext';
import { useSourceData, useOcrWords, useSentenceFinder, useMinimap, useAnnotationHelpers, useModalState, useVocabularyPanel, usePageNavigation, useDesktopGestures, useTouchStateMachine } from './hooks';
import { ImageContentView, VocabPanel } from './components';
import WebCaptureRecovery from './components/WebCaptureRecovery';
import EmbedVideoView from './components/EmbedVideoView';
import LegacyVideoNotice from './components/LegacyVideoNotice';
import ImportNotices from './components/ImportNotices';
import { classifyMediaUrl } from '../../lib/mediaUrl';
import { getMobileSafeAreaBottom } from '../../utils/positioning';
import useDocumentBookmark from './hooks/useDocumentBookmark';
import { useAuth } from '../../contexts/AuthContext';
import { navigationBookmark } from '../../utils/resumePosition';
import { annotationSpot, FOCUS_HIGHLIGHT_MS } from './hooks/annotationFocus';
import { useViewTransform, MIN_ZOOM, MAX_ZOOM } from './hooks/useViewTransform';
import { lineRects } from './components/selectionLines';
import { userFacingMessage } from '../../i18n/userMessage';
import { useDismissable, hasOpenLayer } from '../../hooks/useDismissable';
import useFirstHint, { prefersPointerHints } from '../../hooks/useFirstHint';
import FirstHint from '../../components/FirstHint';
import { HINT_IDS, readerHintLines } from '../../services/firstHints';
import { mayTakeShortcut } from '../../utils/keyTargets';
import { createWheelPager, wheelDeltaPx, canScrollToward } from '../../utils/wheelPaging';

// ↑/↓ scroll a long page by this much before they turn it.
const KEY_SCROLL_PX = 64;
const scrollBehavior = () => (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

// The nearest box from `node` up that can still scroll toward `delta` (a long page,
// the viewer's own scroll area), or null: then a wheel or arrow key may turn the page.
function scrollableToward(node, delta) {
  for (let el = node instanceof Element ? node : null; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    if ((overflowY === 'auto' || overflowY === 'scroll') && canScrollToward(el, delta)) return el;
  }
  return null;
}

export default function Viewer() {
  const { id } = useParams();
  return <SourceViewer key={id} id={id} />;
}

function SourceViewer({ id }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();

  // Source data (from custom hook)
  const {
    source, annotations, vocabulary, sentencePatterns, loading, error,
    loadData, loadArticleHighlights, pages, getPages,
    setSource, setSourceState, setAnnotations, setVocabulary,
  } = useSourceData(id);
  const removeUndoably = useUndoableDelete();

  const [deleting, setDeleting] = useState(false);
  const toast = useToast();
  const confirm = useConfirm();
  const contentRef = useRef(null);
  const imageContainerRef = useRef(null);
  // The .screenshot-container mounts only AFTER the source finishes loading (the
  // loading state renders a spinner instead of ImageContentView). A plain ref
  // wouldn't notify effects when it finally attaches, so the touch state machine
  // — whose listener effect keyed on the stable ref object — never re-ran and
  // left touch (long-press!) dead. This callback ref keeps imageContainerRef in
  // sync for direct readers AND publishes the node as state so effects re-bind
  // when it mounts or the layout swaps the container element.
  const [containerNode, setContainerNode] = useState(null);
  const setImageContainer = useCallback((node) => {
    imageContainerRef.current = node;
    setContainerNode(node);
  }, []);
  const zoomWrapperRef = useRef(null); // For accurate coordinate calculation when zoomed
  const touchStartRef = useRef(null); // For swipe detection
  const [isShaking, setIsShaking] = useState(false); // Boundary shake effect
  const [zoomScale, setZoomScale] = useState(1); // Pinch zoom scale
  // zoomOrigin fixed at (0,0) - pan handles zoom point instead
const zoomOrigin = { x: 0, y: 0 };
  const pinchStartRef = useRef(null); // For pinch zoom tracking
  const scrollContainerRef = useRef(null); // For scroll tracking

  // Page navigation (from custom hook)
  // `pages` is the shared memoized parse from useSourceData (no re-parsing here).
  const totalPages = pages ? pages.length : 0;
  const {
    currentPage, setCurrentPage,
    handlePrevPage, handleNextPage,
    mobileNavRef,
  } = usePageNavigation(totalPages);

  // Chat integration. The material is built when a message is sent, around the
  // page being read and the spot scrolled to on it (a long web screenshot is
  // one page), instead of re-parsing every page on each render.
  const getChatContext = useCallback(() => {
    const el = scrollContainerRef.current;
    const y = el?.scrollHeight ? ((el.scrollTop + el.clientHeight / 2) / el.scrollHeight) * 100 : undefined;
    return buildPageContext(source, { page: currentPage, y });
  }, [source, currentPage]);
  const chatHook = useChat({
    sourceId: id,
    sourceContext: getChatContext,
    topicTitle: source?.title || '',
    citationStyle: pageCitationStyle(source),
  });

  // Minimap navigation (from custom hook)
  const {
    minimapRef,
    minimapViewportRef,
    handleMinimapMouseDown,
    handleMinimapMouseMove,
    handleMinimapMouseUp,
    handleMinimapTouchStart,
    handleMinimapTouchMove,
    handleMinimapTouchEnd,
  } = useMinimap(scrollContainerRef, `${source?.id ?? ''}:${currentPage}`);

  // Panning state (for zoomed view navigation)
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const isPanning = useRef(false); // Currently panning (spacebar or middle button)
  const spacebarHeld = useRef(false); // Spacebar is held down
  const panStartRef = useRef(null); // { clientX, clientY, startPanX, startPanY }
  const twoFingerPanRef = useRef(null); // { centerX, centerY, startPanX, startPanY }
  const singleFingerPanRef = useRef(null); // For single finger panning when zoomed

  // What is on screen now, its limits, and the glide/spring back to rest.
  const {
    transformRef, gestureTransform, setGestureTransform,
    showTransform, clampPanOffset, getPanBounds,
    cancelMotion, releasePan, zoomTo, settle,
  } = useViewTransform({ imageContainerRef, zoomWrapperRef, zoomScale, setZoomScale, panOffset, setPanOffset });

  // Sidebar toggle state
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  // Pen mode is switched off; saved strokes are still drawn (from the loaded annotations).
  const penModeActive = false;
  const penColor = '#0A84FF';
  const penStrokeWidth = 1;

  // Note: Drawing mode removed - using tap/long-press for word selection instead

  // Centralized modal state (from custom hook)
  const {
    activeModal,
    highlightedVocabId,
    openModal,
    closeModal,
    highlightVocab,
  } = useModalState();
  // Escape closes a saved pattern's note like a tap outside does.
  useDismissable(activeModal.type === 'patternTooltip', closeModal);

  // Vocabulary panel state (from custom hook)
  const {
    showVocabPanel, setShowVocabPanel,
    showVocabWord,
    highlightAllContent,
  } = useVocabularyPanel(openModal, vocabulary, sentencePatterns);

  // OCR word data (from custom hook)
  const { ocrWords, findWordAtPoint } = useOcrWords(source, currentPage);
  const { findSentenceFromWord } = useSentenceFinder(ocrWords);

  // Press feedback: the word under a finger that is still down, and the
  // sentence a long-press would pick (drawn by PressHighlight).
  const pressHighlightRef = useRef(null);
  const getPressPreview = useCallback((clientX, clientY) => {
    const target = zoomWrapperRef.current || imageContainerRef.current;
    if (!target) return null;
    const rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const word = findWordAtPoint(((clientX - rect.left) / rect.width) * 100, ((clientY - rect.top) / rect.height) * 100);
    if (!word?.bbox) return null;
    return { word: word.bbox, sentence: lineRects(findSentenceFromWord(word)?.words) };
  }, [findWordAtPoint, findSentenceFromWord]);
  // Opened on one saved word ('원문에서 다시 살펴보기' in review, ?focus=<annotation id>):
  // open its page at it and let it glow, instead of the remembered reading spot.
  const [searchParams, setSearchParams] = useSearchParams();
  const focusId = searchParams.get('focus');
  const focus = useMemo(() => {
    const annotation = focusId ? annotations.find(item => String(item.id) === focusId) : null;
    const spot = annotation && annotationSpot(annotation);
    if (!spot) return null;
    return { ...spot, onArrive: () => {
      highlightVocab(annotation.id, FOCUS_HIGHLIGHT_MS);
      setSearchParams(params => { params.delete('focus'); return params; }, { replace: true });
    } };
  }, [focusId, annotations, highlightVocab, setSearchParams]);
  const readingBookmark = useDocumentBookmark({
    sourceId: id, source, containerNode, zoomWrapperRef, scrollContainerRef,
    zoomScale, currentPage, setCurrentPage, totalPages, focus,
    preferBookmark: searchParams.get('resume') === 'bookmark',
    homeBookmark: navigationBookmark(location.state?.resumeBookmark, user?.id, id),
  });

  // The first document opened: one note beside the page on what its gestures do,
  // shown until it is closed or one of them is used.
  const readerHint = useFirstHint(HINT_IDS.READER, !loading && !!source);
  const { done: finishReaderHint } = readerHint;
  const openWordMenu = useCallback((data) => {
    finishReaderHint();
    openModal('wordMenu', data);
  }, [finishReaderHint, openModal]);
  const { saveAtPoint: saveBookmarkAt, saveAtView: saveBookmarkHere } = readingBookmark;
  const saveBookmarkAtPoint = useCallback((x, y) => {
    finishReaderHint();
    saveBookmarkAt(x, y);
  }, [finishReaderHint, saveBookmarkAt]);
  const saveBookmarkAtView = useCallback(() => {
    finishReaderHint();
    saveBookmarkHere();
  }, [finishReaderHint, saveBookmarkHere]);

  // Annotation helpers (from custom hook)
  const {
    isVocabularyAnnotation,
    isGrammarAnnotation,
    getVocabularyAnnotations,
    findAnnotationAtPoint,
    pageAnnotations,
    penStrokes,
  } = useAnnotationHelpers(annotations, currentPage);

  const menuJustOpened = useRef(false); // Prevent menu from closing immediately
  const menuJustClosed = useRef(false); // Prevent new lookup when closing menu

  useEffect(() => {
    // 페이지 진입 시 스크롤 상단으로 이동
    window.scrollTo(0, 0);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
    setCurrentPage(0);
    loadData(source);
  }, [id]);


  function handleHighlightClick(e) {
    e.stopPropagation();
    // Pen mode disabled - no action needed
  }

  // Handle vocabulary highlight click
  function handleVocabHighlightClick(e) {
    const vocabId = e.target.getAttribute('data-vocab-id');
    const vocabItem = vocabulary.find(v => v.id === vocabId);

    if (vocabItem) {
      const markerRect = e.target.getBoundingClientRect();
      showVocabWord(vocabItem.selected_text, '', markerRect, vocabItem);
    }
  }

  // Handle pattern highlight click - show saved pattern info
  function handlePatternHighlightClick(e) {
    const patternId = e.target.getAttribute('data-pattern-id');
    const patternAnnotation = sentencePatterns.find(p => p.id === patternId);
    if (!patternAnnotation) return;

    try {
      const json = JSON.parse(patternAnnotation.ai_analysis_json || '{}');
      const markerRect = e.target.getBoundingClientRect();
      const viewportHeight = window.innerHeight;
      const spaceBelow = viewportHeight - markerRect.bottom;
      const placement = spaceBelow >= 200 ? 'below' : 'above';
      const posY = placement === 'below' ? markerRect.bottom + 12 : markerRect.top - 12;

      openModal('patternTooltip', {
        pattern: json.pattern || patternAnnotation.selected_text,
        explanation: json.explanation || '',
        example: json.example || '',
        position: { x: markerRect.left + markerRect.width / 2, y: posY },
        placement,
      });
    } catch {
      // ignore
    }
  }

  // Add click listeners to highlights after render
  useEffect(() => {
    if (contentRef.current) {
      // Regular annotation highlights
      const highlights = contentRef.current.querySelectorAll('mark.highlight');
      highlights.forEach((mark) => {
        mark.addEventListener('click', handleHighlightClick);
      });

      // Vocabulary highlights
      const vocabHighlights = contentRef.current.querySelectorAll('mark.vocab-highlight');
      vocabHighlights.forEach((mark) => {
        mark.addEventListener('click', handleVocabHighlightClick);
      });

      // Pattern highlights + superscript numbers
      const patternHighlights = contentRef.current.querySelectorAll('mark.pattern-highlight, sup.pattern-sup');
      patternHighlights.forEach((el) => {
        el.addEventListener('click', handlePatternHighlightClick);
      });

      return () => {
        highlights.forEach((mark) => {
          mark.removeEventListener('click', handleHighlightClick);
        });
        vocabHighlights.forEach((mark) => {
          mark.removeEventListener('click', handleVocabHighlightClick);
        });
        patternHighlights.forEach((el) => {
          el.removeEventListener('click', handlePatternHighlightClick);
        });
      };
    }
  }, [source, annotations, vocabulary, sentencePatterns]);






  // Handle word tap (short tap = vocabulary, long press = grammar/sentence)
  const handleWordTap = useCallback((clientX, clientY, isLongPress = false) => {
    console.log(`[handleWordTap] ${isLongPress ? 'LONG PRESS' : 'SHORT TAP'} at (${clientX}, ${clientY})`);

    // 메뉴가 방금 닫혔으면 새 검색 방지
    if (menuJustClosed.current) {
      return;
    }

    // 모달이 열려있으면 닫기만 하고 return
    if (activeModal.type === 'wordMenu') {
      closeModal();
      menuJustClosed.current = true;
      setTimeout(() => { menuJustClosed.current = false; }, 150);
      return;
    }

    // 펜 모드가 활성화되면 단어 탭 무시
    if (penModeActive) return;
    if (!imageContainerRef.current) return;

    const targetRef = zoomWrapperRef.current || imageContainerRef.current;
    const rect = targetRef.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * 100;
    const y = ((clientY - rect.top) / rect.height) * 100;

    console.log(`[handleWordTap] Relative position: (${x.toFixed(2)}%, ${y.toFixed(2)}%)`);

    // 저장된 annotation 클릭 → 해당 tooltip 표시
    // 롱프레스: grammar 우선, 짧은 탭: vocabulary 우선
    const existingAnnotation = findAnnotationAtPoint(x, y, isLongPress);
    console.log(`[handleWordTap] Found existing annotation:`, existingAnnotation?.id, existingAnnotation?.selected_text);

    if (existingAnnotation) {
      const isVocab = isVocabularyAnnotation(existingAnnotation);
      const isGrammar = isGrammarAnnotation(existingAnnotation);
      console.log(`[handleWordTap] Annotation type - isVocab: ${isVocab}, isGrammar: ${isGrammar}`);

      // 단어(vocab) 탭 - vocab tooltip 표시
      if (isVocab && !isLongPress) {
        try {
          const selectionData = JSON.parse(existingAnnotation.selection_rect);
          const bounds = selectionData.bounds || selectionData;

          // bounds(%)로 위치 계산
          const markerTopPx = rect.top + bounds.y * rect.height / 100;
          const markerBottomPx = rect.top + (bounds.y + bounds.height) * rect.height / 100;

          // 위/아래 공간 비교하여 placement 결정
          const viewportHeight = window.innerHeight;
          const safeAreaBottom = getMobileSafeAreaBottom();
          const spaceAbove = markerTopPx;
          const spaceBelow = viewportHeight - markerBottomPx - safeAreaBottom;
          const placement = spaceBelow >= 200 || spaceBelow > spaceAbove ? 'below' : 'above';

          const posX = clientX;
          const posY = placement === 'below'
            ? Math.min(markerBottomPx + 12, viewportHeight - safeAreaBottom - 50)
            : Math.max(markerTopPx - 12, 50);

          openWordMenu({
            word: existingAnnotation.selected_text,
            existingAnnotation,
            isGrammarMode: false,
            position: { x: posX, y: posY },
            placement,
            wordBbox: bounds, // 줌/팬 시 동적 위치 업데이트용
          });
          return;
        } catch {
          // fallback: 기존 방식
          const definition = existingAnnotation.ai_analysis_json
            ? JSON.parse(existingAnnotation.ai_analysis_json).definition || ''
            : '';
          const fakeRect = {
            left: clientX - 20,
            right: clientX + 20,
            top: clientY - 10,
            bottom: clientY + 10,
            width: 40,
          };
          showVocabWord(existingAnnotation.selected_text, definition, fakeRect, existingAnnotation);
          return;
        }
      }

      // 문법(grammar) 롱프레스 - 저장된 문법 tooltip 표시 (다시 분석하지 않음)
      if (isGrammar && isLongPress) {
        try {
          const selectionData = JSON.parse(existingAnnotation.selection_rect);
          const bounds = selectionData.bounds || selectionData;
          const lines = selectionData.lines;

          // 위/아래 위치 계산
          const firstLine = lines && lines.length > 0 ? lines[0] : bounds;
          const lastLine = lines && lines.length > 0 ? lines[lines.length - 1] : bounds;

          const markerTopPx = rect.top + firstLine.y * rect.height / 100;
          const markerBottomPx = rect.top + (lastLine.y + lastLine.height) * rect.height / 100;

          // 위/아래 공간 비교하여 placement 결정 (모바일 하단 주소창 고려)
          const viewportHeight = window.innerHeight;
          const safeAreaBottom = getMobileSafeAreaBottom();
          const spaceAbove = markerTopPx;
          const spaceBelow = viewportHeight - markerBottomPx - safeAreaBottom;
          const placement = spaceBelow >= 200 || spaceBelow > spaceAbove ? 'below' : 'above';

          // 모달 위치: 클릭한 X 위치 사용 (가장 정확), Y는 마킹 위/아래
          const posX = clientX;
          const posY = placement === 'below'
            ? Math.min(markerBottomPx + 12, viewportHeight - safeAreaBottom - 50)
            : Math.max(markerTopPx - 12, 50);

          // lines 데이터를 sentenceWords 형식으로 변환 (줄별 하이라이트용)
          const sentenceWords = lines && lines.length > 0
            ? lines.map((line, i) => ({ text: `line-${i}`, bbox: line }))
            : null;

          openWordMenu({
            word: existingAnnotation.selected_text,
            existingAnnotation: existingAnnotation,
            isGrammarMode: true,
            position: { x: posX, y: posY },
            placement,
            wordBbox: bounds, // 동적 위치 업데이트용
            sentenceWords, // 줄별 하이라이트용
          });
          return;
        } catch {
          // fallback to new analysis
        }
      }
    }

    // Find word at tap position via OCR
    const word = findWordAtPoint(x, y);
    if (!word) return;

    console.log(`[Tap] ${isLongPress ? 'Long press' : 'Tap'} on word: "${word.text}"`);

    // For long press (grammar mode), find the full sentence
    if (isLongPress) {
      const sentence = findSentenceFromWord(word);
      if (sentence) {
        menuJustOpened.current = true;
        setTimeout(() => { menuJustOpened.current = false; }, 100);

        // 개별 단어들 중 가장 위/아래 라인 찾기
        let minTopY = sentence.bbox.y;
        let maxBottomY = sentence.bbox.y + sentence.bbox.height;
        if (sentence.words && sentence.words.length > 0) {
          minTopY = Math.min(...sentence.words.map(w => w.bbox.y));
          maxBottomY = Math.max(...sentence.words.map(w => w.bbox.y + w.bbox.height));
        }

        // 마킹의 화면상 위치 계산 (줌/팬 고려)
        const markerTopPx = rect.top + (minTopY * rect.height / 100);
        const markerBottomPx = rect.top + (maxBottomY * rect.height / 100);

        // 위/아래 공간 비교하여 placement 결정 (모바일 하단 주소창 고려)
        const viewportHeight = window.innerHeight;
        const safeAreaBottom = getMobileSafeAreaBottom();
        const spaceAbove = markerTopPx;
        const spaceBelow = viewportHeight - markerBottomPx - safeAreaBottom;
        const placement = spaceBelow >= 200 || spaceBelow > spaceAbove ? 'below' : 'above';

        // 모달 위치: 클릭한 X 위치 사용 (가장 정확), Y는 마킹 위/아래
        const posX = clientX;
        const posY = placement === 'below'
          ? Math.min(markerBottomPx + 12, viewportHeight - safeAreaBottom - 50)
          : Math.max(markerTopPx - 12, 50);

        openWordMenu({
          position: { x: posX, y: posY },
          placement,
          word: sentence.text,
          wordBbox: sentence.bbox,
          sentenceWords: sentence.words,
          existingAnnotation: null,
          isGrammarMode: true,
        });
        return;
      }
    }

    // Short tap - vocabulary mode (single word)
    menuJustOpened.current = true;
    setTimeout(() => { menuJustOpened.current = false; }, 100);

    // 단어의 화면상 위치 계산 (줌/팬 고려)
    const wordTopY = word.bbox.y;
    const wordBottomY = word.bbox.y + word.bbox.height;
    const markerTopPx = rect.top + (wordTopY * rect.height / 100);
    const markerBottomPx = rect.top + (wordBottomY * rect.height / 100);

    // 위/아래 공간 비교하여 placement 결정 (모바일 하단 주소창 고려)
    const viewportHeight = window.innerHeight;
    const safeAreaBottom2 = getMobileSafeAreaBottom();
    const spaceAbove = markerTopPx;
    const spaceBelow = viewportHeight - markerBottomPx - safeAreaBottom2;
    const placement = spaceBelow >= 200 || spaceBelow > spaceAbove ? 'below' : 'above';

    // 모달 위치: 클릭한 X 위치 사용 (가장 정확), Y는 마킹 위/아래
    const posX = clientX;
    const posY = placement === 'below'
      ? Math.min(markerBottomPx + 12, viewportHeight - safeAreaBottom2 - 50)
      : Math.max(markerTopPx - 12, 50);

    openWordMenu({
      position: { x: posX, y: posY },
      placement,
      word: word.text,
      wordBbox: word.bbox,
      // Context for the lookup (picks the sense used here) and the saved card.
      sentence: findSentenceFromWord(word)?.text,
      existingAnnotation: null,
      isGrammarMode: false,
    });
  }, [penModeActive, findWordAtPoint, findAnnotationAtPoint, findSentenceFromWord, openWordMenu, activeModal, closeModal, isVocabularyAnnotation, isGrammarAnnotation, showVocabWord]);

  // Close word menu (with protection against immediate close)
  const closeWordMenu = useCallback((force = false) => {
    // Don't close if menu was just opened (prevents click-through issues)
    // Unless force is true (e.g., when saving)
    if (!force && menuJustOpened.current) {
      return;
    }
    closeModal();
    menuJustClosed.current = true;
    setTimeout(() => { menuJustClosed.current = false; }, 150);
  }, [closeModal]);

  // The menu hands over the already-persisted row: show it at once. Articles
  // also refresh their library-wide highlight list in the background.
  const handleWordMenuSaved = useCallback((saved) => {
    if (saved) setAnnotations(prev => [...prev, saved]);
    loadArticleHighlights();
  }, [setAnnotations, loadArticleHighlights]);

  // Deleting a saved word or expression from its menu: it disappears at once and
  // "되돌리기" brings it back; the server delete runs once that window closes.
  const handleWordMenuDelete = useCallback(() => {
    const target = activeModal.type === 'wordMenu' ? activeModal.data.existingAnnotation : null;
    if (!target) return;
    const what = isGrammarAnnotation(target) ? '표현을' : '단어를';
    closeWordMenu(true);
    removeUndoably({
      key: `annotation:${target.id}`,
      message: `${what} 삭제했어요`,
      failMessage: `${what} 지우지 못했어요. 다시 시도해 주세요.`,
      hide: () => {
        // Saving the word again meanwhile is a new entry, not this row on its way out.
        markAnnotationDeletesPending([target.id], true);
        setAnnotations(prev => withoutRow(prev, target.id));
        setVocabulary(prev => withoutRow(prev, target.id));
      },
      restore: () => {
        markAnnotationDeletesPending([target.id], false);
        setAnnotations(prev => withRow(prev, target));
        loadArticleHighlights();
      },
      commit: async () => {
        await deleteAnnotation(target.id);
        loadArticleHighlights();
      },
    });
  }, [activeModal, closeWordMenu, isGrammarAnnotation, removeUndoably, setAnnotations, setVocabulary, loadArticleHighlights]);

  // Desktop gesture handlers (from custom hook)
  const {
    handleImagePointerDown,
    handleImagePointerMove,
    handleImagePointerUp,
    triggerShake: _triggerShake,
  } = useDesktopGestures({
    imageContainerRef,
    handleWordTap,
    clampPanOffset, transformRef, showTransform, cancelMotion,
    isPanning, spacebarHeld, panStartRef,
    pinchStartRef, twoFingerPanRef, touchStartRef,
  });

  // Dragging outside the word menu while zoomed pans the page (the menu
  // follows its word via panOffset).
  const handleWordMenuPan = useCallback((dx, dy) => {
    cancelMotion();
    const { s, x, y } = transformRef.current;
    showTransform({ s, ...clampPanOffset(x + dx, y + dy, s) });
  }, [cancelMotion, clampPanOffset, showTransform, transformRef]);

  const triggerShake = useCallback(() => _triggerShake(setIsShaking), [_triggerShake]);

  // Get the display image (screenshot or original)
  function getDisplayImage() {
    if (pages && pages.length > 0) {
      return pages[currentPage];
    }
    if (source.screenshot) return source.screenshot;
    if (source.thumbnail) return source.thumbnail;
    if (source.type === 'image') return source.file_path;
    return null;
  }

  // One page turn, or a shake at either end (nothing more that way).
  const turnPage = useCallback((dir) => {
    const count = pages ? pages.length : 0;
    if (currentPage + dir < 0 || currentPage + dir >= count) {
      triggerShake();
      return;
    }
    if (dir > 0) handleNextPage(); else handlePrevPage();
  }, [pages, currentPage, handleNextPage, handlePrevPage, triggerShake]);

  // Desktop keys: ←/→ turn pages, ↑/↓ scroll a long page and turn it at its end,
  // B bookmarks this view, holding Space lets a drag pan the zoomed page. They never
  // take a key meant for something else: typing in a field, Space/Enter on a focused
  // button, or any key while a menu, panel or dialog is open over the page.
  useEffect(() => {
    function handleKeyDown(e) {
      if (!mayTakeShortcut(e, { covered: hasOpenLayer() })) return;

      // Spacebar for pan mode (held, so its repeats are taken too)
      if (e.code === 'Space') {
        e.preventDefault();
        if (e.repeat) return;
        spacebarHeld.current = true;
        if (imageContainerRef.current) {
          imageContainerRef.current.style.cursor = 'grab';
        }
        return;
      }

      // e.code, so the key works whatever the keyboard layout or input language (ㅠ).
      if (e.code === 'KeyB' && !e.shiftKey) {
        e.preventDefault();
        if (!e.repeat) saveBookmarkAtView();
        return;
      }

      const multiPage = pages && pages.length > 1;
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        const scroller = scrollableToward(imageContainerRef.current, dir);
        if (scroller) {
          e.preventDefault();
          scroller.scrollBy({ top: dir * KEY_SCROLL_PX, behavior: scrollBehavior() });
        } else if (multiPage) {
          e.preventDefault();
          if (!e.repeat) turnPage(dir);
        }
      } else if (multiPage && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        turnPage(e.key === 'ArrowRight' ? 1 : -1);
      }
    }

    function handleKeyUp(e) {
      if (e.code === 'Space') {
        spacebarHeld.current = false;
        isPanning.current = false;
        panStartRef.current = null;
        // Reset cursor
        if (imageContainerRef.current) {
          imageContainerRef.current.style.cursor = '';
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [pages, turnPage, saveBookmarkAtView]);

  // One wheel or trackpad gesture turns at most one page, and never while the page
  // itself can still scroll that way (utils/wheelPaging). Kept across renders, so a
  // flick's inertia arriving after the page turned is still the same gesture.
  const [wheelPager] = useState(createWheelPager);

  // Wheel handler: trackpad pinch zoom + page navigation (combined to prevent conflicts)
  useEffect(() => {
    const container = containerNode;
    if (!container) return;

    const isMultiPage = pages && pages.length > 1;
    let lastPinchTime = 0;

    const handleWheel = (e) => {
      // Trackpad pinch (ctrlKey) → zoom
      if (e.ctrlKey) {
        e.preventDefault();
        lastPinchTime = Date.now();
        cancelMotion();

        // Exponential, so a large wheel step zooms by a ratio instead of
        // collapsing to 1x; the page follows each event 1:1.
        const live = transformRef.current;
        const newScale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, live.s * Math.exp(-e.deltaY * 0.01)));
        if (newScale === live.s) return;

        const rect = container.getBoundingClientRect();
        const cx = e.clientX - rect.left;
        const cy = e.clientY - rect.top;
        const imageX = (cx - live.x) / live.s;
        const imageY = (cy - live.y) / live.s;

        showTransform({ s: newScale, ...clampPanOffset(cx - imageX * newScale, cy - imageY * newScale, newScale) });
        return;
      }

      // Page navigation (multi-page only)
      if (!isMultiPage) return;

      // Block page nav when zoomed or within cooldown after pinch
      if (zoomScale > 1 || Date.now() - lastPinchTime < 300) {
        e.preventDefault();
        return;
      }

      const dy = wheelDeltaPx(e.deltaY, e.deltaMode, container.clientHeight);
      const dx = wheelDeltaPx(e.deltaX, e.deltaMode, container.clientWidth);
      // Mostly sideways is not a page turn (and may be the browser's back swipe).
      if (Math.abs(dx) >= Math.abs(dy)) return;
      const step = wheelPager({ delta: dy, time: e.timeStamp, scrollable: !!scrollableToward(e.target, dy) });
      if (step === 'scroll') return;
      e.preventDefault();
      if (step === 'next') turnPage(1);
      else if (step === 'prev') turnPage(-1);
    };

    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => container.removeEventListener('wheel', handleWheel);
  }, [containerNode, pages, turnPage, wheelPager, zoomScale, clampPanOffset, cancelMotion, showTransform, transformRef]);

  // Reset zoom and pan when the page changes — during render, so the new page
  // never paints one frame at the old page's zoom.
  const [zoomPage, setZoomPage] = useState(currentPage);
  if (zoomPage !== currentPage) {
    setZoomPage(currentPage);
    setZoomScale(1);
    setPanOffset({ x: 0, y: 0 });
    setGestureTransform(null);
  }
  // ...and stop any glide/settle before it can paint the old page's
  // transform over the new page.
  useLayoutEffect(() => { cancelMotion(); }, [currentPage, cancelMotion]);

  // Minimap viewport indicator + minimap-content sync now live entirely in
  // useMinimap (rAF-throttled, written straight to the DOM). Keeping a second
  // scroll listener here re-rendered the whole viewer per tick and made the box
  // lag until scrolling stopped — so it was removed.

  // Touch state machine (from custom hook)
  useTouchStateMachine({
    imageContainerRef,
    containerNode, // re-binds touch listeners when the container mounts / swaps
    zoomScale,
    transformRef, showTransform, getPanBounds,
    cancelMotion, releasePan, zoomTo, settle,
    activeModal,
    penModeActive,
    handleWordTap,
    getPressPreview, pressHighlightRef,
    onBookmarkSwipe: saveBookmarkAtPoint,
    handleImagePointerDown,
    handleImagePointerMove,
    singleFingerPanRef,
    pinchStartRef,
    twoFingerPanRef,
    triggerShake,
    getPages, currentPage, setCurrentPage,
  });



  // The screen's own shape while the source loads (title and preview from Home when it has
  // them), with a back button that already works.
  if (loading) return <ViewerSkeleton id={id} />;

  if (error || !source) {
    return (
      <div className="viewer-screen">
        <ViewerHeader title={source?.title} />
        <div className="viewer-error">
          <p role="alert">{error || <TranslatableText textKey="viewer.sourceNotFound">자료를 찾지 못했어요</TranslatableText>}</p>
        </div>
      </div>
    );
  }

  // Deleting a source cannot be undone: ask once in the app's own sheet. A retry after a
  // failure (from the status line) does not ask again.
  async function handleDeleteSource({ confirmed = false } = {}) {
    if (deleting) return;
    if (!confirmed && !(await confirm({
      title: '이 자료를 삭제할까요?',
      message: '저장한 단어와 표현, 그 복습 기록도 함께 사라지고 되돌릴 수 없어요.',
      confirmLabel: '삭제',
      tone: 'danger',
    }))) return;
    setDeleting(true);
    try {
      await deleteSource(id);
      navigate('/');
    } catch (err) {
      console.error('Failed to delete source:', err);
      setDeleting(false);
      toast.show({
        tone: 'error',
        message: userFacingMessage(err, { fallback: '삭제하지 못했어요. 다시 시도해 주세요.' }),
        action: { label: '다시 시도', onClick: () => handleDeleteSource({ confirmed: true }) },
      });
    }
  }

  const hasPages = pages && pages.length > 1;
  // A stored link that is really a video: an Instagram post saved as 'url', or a
  // video captured as a screenshot before link detection was fixed.
  const media = source.type === 'url' || source.type === 'screenshot' ? classifyMediaUrl(source.file_path) : null;
  const embedMedia = media && media.provider !== 'youtube' ? media : null;
  // A page image (not an article or an embedded video) is where tap, long-press and the
  // bookmark live, so that is where the bookmark button and the first-time hint appear.
  const displayImage = (embedMedia || (source.type === 'url' && source.content)) ? null : getDisplayImage();
  const bookmarkHere = readingBookmark.bookmark?.kind === 'document' && readingBookmark.bookmark.page === currentPage;

  return (
    <div className="viewer-screen">
      <ViewerHeader title={source.title}>
        <div className="viewer-actions">
          {/* The gesture's visible twin: a sideways swipe on the page does the same. */}
          {displayImage && (
            <button
              type="button"
              className={`viewer-bookmark-btn${bookmarkHere ? ' is-set' : ''}`}
              onClick={saveBookmarkAtView}
              disabled={!readingBookmark.ready || zoomScale > 1}
              aria-label="지금 보는 곳 북마크"
              aria-keyshortcuts="B"
              title="지금 보는 곳 북마크 (B)"
            >
              <svg width="12" height="16" viewBox="0 0 12 16" aria-hidden="true">
                <path d="M1 1h10v14l-5-3-5 3z" fill={bookmarkHere ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
              </svg>
              <span className="viewer-bookmark-label">북마크</span>
            </button>
          )}
          {/* The embedded video view has its own full-width "open" button. */}
          {source.file_path && !embedMedia && (
            <a
              href={source.file_path}
              target="_blank"
              rel="noopener noreferrer"
              className="viewer-open-original-btn"
            >
              <TranslatableText textKey="viewer.openOriginal">원본 열기</TranslatableText>
            </a>
          )}
          <button
            className="viewer-delete-btn"
            onClick={() => handleDeleteSource()}
            disabled={deleting}
          >
            <TranslatableText textKey="common.delete">삭제</TranslatableText>
          </button>
        </div>
      </ViewerHeader>

      <main className="viewer-content">
        {media?.provider === 'youtube' && <LegacyVideoNotice media={media} />}
        {source.type === 'url' && source.file_path && !media && (
          <WebCaptureRecovery
            key={source.id}
            source={source}
            onRecovered={(updated) => {
              setSource(updated);
              setCurrentPage(0);
              cancelMotion();
              showTransform({ s: 1, x: 0, y: 0 });
            }}
          />
        )}
        {!embedMedia && (
          <ImportNotices
            source={source}
            pages={pages}
            onOcrUpdated={ocrData => setSourceState(current => (current ? { ...current, ocr_data: ocrData } : current))}
          />
        )}
        {/* After the notices above (they share the top of the reading area), so it only
            ever floats over the page itself, never over a notice or its button. */}
        {displayImage && readerHint.shown && (
          <div className="first-hint-anchor">
            <FirstHint
              className="over-reader"
              lines={readerHintLines({ pointer: prefersPointerHints(), pages: hasPages, bookmark: true })}
              onClose={finishReaderHint}
            />
          </div>
        )}
        {embedMedia ? (
          <EmbedVideoView key={id} media={embedMedia} source={source} readingBookmark={readingBookmark} onWord={openWordMenu}
            onCaptions={captions => setSourceState(current => current?.id === source.id ? { ...current, captions_data: captions } : current)} />
        ) : (
          <ImageContentView
            source={source}
            ocrWords={ocrWords}
            readingBookmark={readingBookmark.bookmark}
            onRemoveBookmark={readingBookmark.remove}
            currentPage={currentPage}
            setCurrentPage={setCurrentPage}
            setImageContainer={setImageContainer}
            zoomWrapperRef={zoomWrapperRef}
            scrollContainerRef={scrollContainerRef}
            contentRef={contentRef}
            mobileNavRef={mobileNavRef}
            zoomScale={zoomScale}
            zoomOrigin={zoomOrigin}
            panOffset={panOffset}
            gestureTransform={gestureTransform}
            pressHighlightRef={pressHighlightRef}
            isShaking={isShaking}
            handleImagePointerDown={handleImagePointerDown}
            handleImagePointerMove={handleImagePointerMove}
            handleImagePointerUp={handleImagePointerUp}
            penModeActive={penModeActive}
            penColor={penColor}
            penStrokeWidth={penStrokeWidth}
            penStrokes={penStrokes}
            activeModal={activeModal}
            highlightedVocabId={highlightedVocabId}
            pageAnnotations={pageAnnotations}
            highlightVocabularyWords={highlightAllContent}
            minimapViewportRef={minimapViewportRef}
            minimapRef={minimapRef}
            handleMinimapMouseDown={handleMinimapMouseDown}
            handleMinimapMouseMove={handleMinimapMouseMove}
            handleMinimapMouseUp={handleMinimapMouseUp}
            handleMinimapTouchStart={handleMinimapTouchStart}
            handleMinimapTouchMove={handleMinimapTouchMove}
            handleMinimapTouchEnd={handleMinimapTouchEnd}
            pages={pages}
            hasPages={hasPages}
            displayImage={displayImage}
            sidebarCollapsed={sidebarCollapsed}
            setSidebarCollapsed={setSidebarCollapsed}
          />
        )}

        {/* Memo markers displayed as floating indicators */}
        {annotations
          .filter((a) => a.type === 'memo')
          .map((memo, index) => (
            <div
              key={memo.id}
              className="memo-marker"
              style={{ top: `${100 + index * 40}px` }}
              title={memo.memo_content}
            >
              M
            </div>
          ))}
      </main>

      {zoomScale > 1 && (
        <button
          className="zoom-reset-btn"
          onClick={() => zoomTo(1)}
          aria-label="원래 크기로"
        >
          1:1
        </button>
      )}

      <VocabPanel
        getVocabularyAnnotations={getVocabularyAnnotations}
        showVocabPanel={showVocabPanel}
        setShowVocabPanel={setShowVocabPanel}
        currentPage={currentPage}
        setCurrentPage={setCurrentPage}
        closeModal={closeModal}
        highlightVocab={highlightVocab}
        scrollContainerRef={scrollContainerRef}
        zoomWrapperRef={zoomWrapperRef}
      />

      <ChatPanel chat={chatHook} sourceTitle={source?.title} />


      {/* Pattern Tooltip */}
      {activeModal.type === 'patternTooltip' && activeModal.data.pattern && (
        <>
          <div
            className="word-quick-menu-backdrop"
            onClick={closeModal}
          />
          <div
            className="pattern-tooltip"
            style={{
              position: 'fixed',
              left: activeModal.data.position.x,
              top: activeModal.data.position.y,
              transform: activeModal.data.placement === 'below'
                ? 'translateX(-50%)'
                : 'translate(-50%, -100%)',
              zIndex: 1000,
            }}
          >
            <div className="pattern-tooltip-header">{activeModal.data.pattern}</div>
            {activeModal.data.explanation && (
              <div className="pattern-tooltip-explanation">{activeModal.data.explanation}</div>
            )}
            {activeModal.data.example && (
              <div className="pattern-tooltip-example">예: "{activeModal.data.example}"</div>
            )}
          </div>
        </>
      )}

      {/* Word Quick Menu (tap/long-press) */}
      <WordQuickMenu
        isOpen={activeModal.type === 'wordMenu'}
        position={activeModal.data.position || { x: 0, y: 0 }}
        placement={activeModal.data.placement || 'below'}
        word={activeModal.data.word || ''}
        anchorEl={activeModal.data.anchorEl}
        sourceType={activeModal.data.sourceType}
        segmentIndex={activeModal.data.segmentIndex}
        timestamp={activeModal.data.timestamp}
        wordBbox={activeModal.data.wordBbox || null}
        sentenceWords={activeModal.data.sentenceWords || null}
        sentence={activeModal.data.sentence}
        sourceId={id}
        currentPage={currentPage}
        existingAnnotation={activeModal.data.existingAnnotation || null}
        isGrammarMode={activeModal.data.isGrammarMode || false}
        containerRef={zoomWrapperRef}
        zoomScale={zoomScale}
        panOffset={panOffset}
        onBackdropPan={zoomScale > 1 ? handleWordMenuPan : undefined}
        onClose={closeWordMenu}
        onSaved={handleWordMenuSaved}
        onDeleted={handleWordMenuDelete}
      />
    </div>
  );
}
