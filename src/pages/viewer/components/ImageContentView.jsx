import { memo } from 'react';
import DOMPurify from 'dompurify';
import { TranslatableText } from '../../../components/translatable';
import { PenCanvas } from '../../../components/pen-mode';
import { GrammarPatternRenderer } from './index';
import { GrammarSlotMarks } from './GrammarPatternRenderer';
import { safeJsonParse } from '../../../utils/errors';
import ReadingBookmark from './ReadingBookmark';
import PressHighlight from './PressHighlight';
import { lineRects } from './selectionLines';

// Convert path points to SVG path string
function pathToSvg(points) {
  if (!points || points.length < 2) return '';
  return points.map((p, i) =>
    `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`
  ).join(' ');
}

// Render vocabulary markers (green shadow + rounded)
function renderVocabMarkers(vocabAnnotations, highlightedVocabId) {
  return vocabAnnotations.map(annotation => {
    // A single corrupted selection_rect must not crash the whole overlay.
    const selectionData = safeJsonParse(annotation.selection_rect, null);
    if (!selectionData) return null;
    const bounds = selectionData.bounds || selectionData;
    if (!bounds || bounds.width === undefined) return null;

    const padX = 0.3;
    const heightScale = 0.7;
    const x = Math.max(0, bounds.x - padX);
    const y = bounds.y + bounds.height * (1 - heightScale) / 2;
    const w = bounds.width + padX * 2;
    const h = bounds.height * heightScale;

    const isHighlighted = highlightedVocabId === annotation.id;
    return (
      <g key={`vocab-${annotation.id}`}>
        <rect
          x={`${x}%`} y={`${y}%`}
          width={`${w}%`} height={`${h}%`}
          rx="0.5" ry="0.5"
          className={`vocab-marker-bg${isHighlighted ? ' highlighted' : ''}`}
          style={{ pointerEvents: 'none' }}
        />
      </g>
    );
  });
}

// Render selection highlight - line-by-line highlight
function renderSelectionHighlight(activeModal) {
  if (activeModal.type !== 'wordMenu') return null;

  if (activeModal.data.sentenceWords && activeModal.data.sentenceWords.length > 0) {
    return lineRects(activeModal.data.sentenceWords).map((line, i) => (
      <rect
        key={`sel-line-${i}`}
        x={`${line.x}%`}
        y={`${line.y}%`}
        width={`${line.width}%`}
        height={`${line.height}%`}
        className="selection-highlight"
      />
    ));
  }

  if (activeModal.data.wordBbox) {
    return (
      <rect
        x={`${activeModal.data.wordBbox.x}%`}
        y={`${activeModal.data.wordBbox.y}%`}
        width={`${activeModal.data.wordBbox.width}%`}
        height={`${activeModal.data.wordBbox.height}%`}
        className="selection-highlight"
      />
    );
  }

  return null;
}

// Render regular annotations (non-vocabulary, non-grammar) on the current page.
// Entries arrive pre-parsed ({ id, rect }) from useAnnotationHelpers.
function renderRegularAnnotations(entries) {
  return entries.map(({ id, rect }) => (rect.path
    ? <path key={id} d={pathToSvg(rect.path)} className="highlighter-stroke saved" />
    : <rect key={id} x={rect.x} y={rect.y} width={rect.width} height={rect.height} className="highlighter-rect saved" />
  ));
}

// Render grammar pattern arcs
function renderGrammarPatterns(grammarAnnotations, ocrWords) {
  return grammarAnnotations.map(annotation => (
    <GrammarPatternRenderer key={annotation.id} annotation={annotation} ocrWords={ocrWords} />
  ));
}

// Shared SVG overlay for all image variants. Memoized: its inputs are stable
// across pinch/pan frames, so a gesture re-renders only the transform.
const SvgOverlay = memo(function SvgOverlay({ pageAnnotations, highlightedVocabId, activeModal, ocrWords, pressHighlightRef }) {
  return (
    <svg className="highlighter-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
      {renderRegularAnnotations(pageAnnotations.other)}
      {renderVocabMarkers(pageAnnotations.vocab, highlightedVocabId)}
      {renderGrammarPatterns(pageAnnotations.grammar, ocrWords)}
      <PressHighlight handleRef={pressHighlightRef} />
      {renderSelectionHighlight(activeModal)}
    </svg>
  );
});
const PageSlotMarks = memo(GrammarSlotMarks);

// Shared pen canvas props
function PenCanvasSection({
  zoomWrapperRef, penModeActive, penColor, penStrokeWidth,
  currentPage, zoomScale, panOffset, penStrokes,
  onStrokeComplete, onStrokesDelete,
}) {
  return (
    <PenCanvas
      containerRef={zoomWrapperRef}
      penModeActive={penModeActive}
      penColor={penColor}
      strokeWidth={penStrokeWidth}
      currentPage={currentPage}
      zoomScale={zoomScale}
      panOffset={panOffset}
      strokes={penStrokes}
      onStrokeComplete={onStrokeComplete}
      onStrokesDelete={onStrokesDelete}
    />
  );
}

/**
 * ImageContentView - renders the main content area of the Viewer
 * Handles 4 layout variants: article, multi-page, single image, URL screenshot
 */
export default function ImageContentView({
  source, currentPage, setCurrentPage,
  ocrWords, readingBookmark, onRemoveBookmark,
  // Refs
  setImageContainer, zoomWrapperRef, scrollContainerRef, contentRef, mobileNavRef,
  // Zoom/Pan. gestureTransform overrides what is shown while a pinch goes
  // below the fitted size (state stays at 1 then).
  zoomScale, zoomOrigin, panOffset, gestureTransform, isShaking,
  // Press feedback handle (see PressHighlight)
  pressHighlightRef,
  // Mouse handlers
  handleImagePointerDown, handleImagePointerMove, handleImagePointerUp,
  // Pen mode
  penModeActive, penColor, penStrokeWidth, penStrokes,
  onStrokeComplete, onStrokesDelete,
  // Modal
  activeModal, highlightedVocabId,
  // Current page's annotations, pre-parsed by useAnnotationHelpers
  pageAnnotations,
  highlightVocabularyWords,
  // Minimap
  minimapViewportRef, minimapRef,
  handleMinimapMouseDown, handleMinimapMouseMove, handleMinimapMouseUp,
  handleMinimapTouchStart, handleMinimapTouchMove, handleMinimapTouchEnd,
  // Pages
  pages, hasPages, displayImage,
  // Sidebar toggle
  sidebarCollapsed, setSidebarCollapsed,
}) {
  const svgProps = { pageAnnotations, highlightedVocabId, activeModal, ocrWords, pressHighlightRef };

  const penProps = {
    zoomWrapperRef, penModeActive, penColor, penStrokeWidth,
    currentPage, zoomScale, panOffset, penStrokes,
    onStrokeComplete, onStrokesDelete,
  };

  const containerClass = (extra = '') =>
    `screenshot-container${extra}${isShaking ? ' shake' : ''}${zoomScale > 1 ? ' zoomed' : ''}`;

  const mouseHandlers = {
    onMouseDown: handleImagePointerDown,
    onMouseMove: handleImagePointerMove,
    onMouseUp: handleImagePointerUp,
    onAuxClick: (e) => e.preventDefault(),
  };

  const shown = gestureTransform || { s: zoomScale, x: panOffset.x, y: panOffset.y };
  const zoomStyle = {
    transform: `translate(${shown.x}px, ${shown.y}px) scale(${shown.s})`,
    transformOrigin: `${zoomOrigin.x}% ${zoomOrigin.y}%`,
    // The page tracks the fingers 1:1. Every frame of a pinch, pan, glide or
    // settle is written here already, so an easing would only make the page
    // trail the finger (this overrides the eased .zoom-wrapper rule in App.css).
    transition: 'none',
  };

  // For URL type with content, show article view
  if (source.type === 'url' && source.content) {
    return (
      <div className="article-viewer" ref={contentRef}>
        {source.screenshot && (
          <div className="article-header-image">
            <img src={source.screenshot} alt={source.title} />
          </div>
        )}
        <div
          className="article-content"
          dangerouslySetInnerHTML={{
            // Sanitize the external article HTML (after highlight <mark>s are
            // inserted). Legacy article links become plain text so tapping,
            // long-pressing or keyboard activation cannot leave the lesson.
            // Saved vocabulary/pattern marks remain interactive.
            __html: DOMPurify.sanitize(highlightVocabularyWords(source.content), {
              ADD_ATTR: ['data-vocab-id', 'data-pattern-id', 'data-pattern-idx'],
              FORBID_TAGS: ['a', 'form', 'input', 'button', 'select', 'textarea'],
            }),
          }}
        />
      </div>
    );
  }

  if (!displayImage) {
    return (
      <div className="no-screenshot">
        <div className="no-screenshot-placeholder">
          <span className="placeholder-letter">{source.type.charAt(0).toUpperCase()}</span>
        </div>
        <p className="no-screenshot-text">
          <TranslatableText textKey="viewer.noScreenshot">화면을 담아 오지 못했어요</TranslatableText>
        </p>
      </div>
    );
  }

  // Shared image + overlay + pen canvas core
  const renderImageCore = () => (
    <div ref={zoomWrapperRef} className="zoom-wrapper" style={zoomStyle}>
      <img src={displayImage} alt={source.title} className="screenshot-image" draggable={false} />
      <SvgOverlay {...svgProps} />
      <PageSlotMarks annotations={pageAnnotations.grammar} ocrWords={ocrWords} />
      <ReadingBookmark bookmark={readingBookmark?.kind === 'document' && readingBookmark.page === currentPage ? readingBookmark : null}
        onRemove={onRemoveBookmark} />
      <PenCanvasSection {...penProps} />
    </div>
  );

  // PDF/Image with multiple pages
  if (hasPages) {
    return (
      <div className={`screenshot-viewer with-sidebar${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
        <div className="sidebar-wrapper">
          <button className="sidebar-toggle-btn" onClick={() => setSidebarCollapsed(!sidebarCollapsed)}>
            {sidebarCollapsed ? '▶' : '◀'}
          </button>
          <div className="page-sidebar">
            <div className="page-sidebar-scroll">
            {pages.map((pageImg, index) => (
              <div
                key={index}
                className={`page-thumbnail ${currentPage === index ? 'active' : ''}`}
                onClick={() => setCurrentPage(index)}
              >
                <img src={pageImg} alt={`${index + 1}페이지`} loading="lazy" decoding="async" />
                <span className="page-number">{index + 1}</span>
              </div>
            ))}
            </div>
          </div>
        </div>

        <div className="screenshot-main">
          <div ref={setImageContainer} className={containerClass(' multi-page')} {...mouseHandlers}>
            {renderImageCore()}
          </div>

          <div className="page-indicator-bottom">
            {currentPage + 1} / {pages.length}
          </div>

          <div className="page-nav-mobile">
            <div className="page-nav-mobile-scroll" ref={mobileNavRef}>
              {pages.map((pageImg, index) => (
                <div
                  key={index}
                  className={`page-nav-mobile-thumb ${currentPage === index ? 'active' : ''}`}
                  onClick={() => setCurrentPage(index)}
                >
                  <img src={pageImg} alt={`${index + 1}페이지`} loading="lazy" decoding="async" />
                  <span className="page-nav-number">{index + 1}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

      </div>
    );
  }

  // Regular image (from gallery)
  if (source.type === 'image') {
    return (
      <div className="screenshot-viewer single-image">
        <div className="screenshot-main">
          <div ref={setImageContainer} className={containerClass()} {...mouseHandlers}>
            {renderImageCore()}
          </div>
        </div>
      </div>
    );
  }

  // URL screenshot (single long image) with minimap
  return (
    <div className={`screenshot-viewer with-minimap${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
      <div className="sidebar-wrapper">
        <button className="sidebar-toggle-btn" onClick={(e) => { e.stopPropagation(); setSidebarCollapsed(!sidebarCollapsed); }}>
          {sidebarCollapsed ? '▶' : '◀'}
        </button>
        <div
          className="minimap-sidebar"
          ref={minimapRef}
          onMouseDown={handleMinimapMouseDown}
          onMouseMove={handleMinimapMouseMove}
          onMouseUp={handleMinimapMouseUp}
          onMouseLeave={handleMinimapMouseUp}
          onTouchStart={handleMinimapTouchStart}
          onTouchMove={handleMinimapTouchMove}
          onTouchEnd={handleMinimapTouchEnd}
        >
          <div className="minimap-content">
            <div className="minimap-image-wrapper">
              <img src={displayImage} alt="" className="minimap-image" draggable={false} />
              {/* Position (top/height) is written imperatively via ref on scroll
                  so the box tracks scrolling in real time without re-rendering
                  this heavy tree. Do NOT bind top/height here (a re-render would
                  reset the imperative value). */}
              <div className="minimap-viewport" ref={minimapViewportRef} />
            </div>
          </div>
        </div>
      </div>

      <div className="screenshot-main">
        <div ref={scrollContainerRef} className="screenshot-scroll-container">
          <div ref={setImageContainer} className={containerClass()} {...mouseHandlers}>
            {renderImageCore()}
          </div>
        </div>
      </div>

    </div>
  );
}
