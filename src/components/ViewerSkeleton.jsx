import { useEffect, useSyncExternalStore } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import BuddyLoader from './BuddyLoader';
import { SkeletonBlock } from './Skeleton';
import { TranslatableText } from './translatable';
import { getSessionScopeSnapshot, subscribeSessionScope } from '../services/sessionScope';
import { loadHomeCache, peekHomeCache, subscribeHomeCache } from '../services/homeCache';
import { classifyMediaUrl } from '../lib/mediaUrl';
import '../styles/components/viewer-notices.css';
// The video viewer's own layout styles: the route can show this skeleton before the
// YouTubeViewer chunk (which also imports them) has arrived.
import '../styles/pages/youtube-viewer.css';
import './viewer-skeleton.css';

const NO_HINT = Object.freeze({ title: '', embed: null, hasFile: false });

// What Home's list already knows about this source (its title and link),
// read from the Home cache so the opening screen shows them before the row arrives. A
// cold start (a shared link, a reload) reads the cache's disk copy and fills in when it lands.
function useSourceHint(id) {
  const userId = useSyncExternalStore(subscribeSessionScope, () => getSessionScopeSnapshot().userId ?? null);
  const entry = useSyncExternalStore(subscribeHomeCache, () => peekHomeCache(userId));
  useEffect(() => {
    if (userId && !peekHomeCache(userId)) loadHomeCache(userId);
  }, [userId]);
  const row = entry?.sources?.find(source => String(source.id) === String(id));
  if (!row) return NO_HINT;
  const media = row.type === 'url' || row.type === 'screenshot' ? classifyMediaUrl(row.file_path) : null;
  return {
    title: typeof row.title === 'string' ? row.title : '',
    // A video post from a host without captions opens in its embedded player (Viewer).
    embed: media && media.provider !== 'youtube' ? media : null,
    hasFile: Boolean(row.file_path),
  };
}

/**
 * The header's controls, by the Viewer's own rules (Viewer.jsx): the bookmark on a page
 * (not an embedded video), 원본 열기 when there is a file and no embed, and 삭제 always.
 * Each is the real control's element and class with its words kept but unseen, so it is
 * exactly as wide as the control that replaces it and the centered title never moves.
 * (A legacy web article has no bookmark; the Home row cannot tell, so it is drawn as a page.)
 */
function HeaderActionsSkeleton({ embed, hasFile }) {
  return (
    <div className="viewer-actions" aria-hidden="true" inert>
      {!embed && (
        <button type="button" className="viewer-bookmark-btn viewer-skeleton-ghost" tabIndex={-1}>
          <svg width="12" height="16" viewBox="0 0 12 16" aria-hidden="true" />
          <span className="viewer-bookmark-label">북마크</span>
          <SkeletonBlock className="skeleton-fill" />
        </button>
      )}
      {hasFile && !embed && (
        <span className="viewer-open-original-btn viewer-skeleton-ghost">
          <TranslatableText textKey="viewer.openOriginal">원본 열기</TranslatableText>
          <SkeletonBlock className="skeleton-fill" />
        </span>
      )}
      <button type="button" className="viewer-delete-btn viewer-skeleton-ghost" tabIndex={-1}>
        <TranslatableText textKey="common.delete">삭제</TranslatableText>
        <SkeletonBlock className="skeleton-fill" />
      </button>
    </div>
  );
}

function Loader({ label }) {
  return (
    <div className="viewer-skeleton-loader">
      <BuddyLoader compact label={label} />
    </div>
  );
}

/**
 * The document viewer (PDF, image, web page, embedded video post) while its source loads:
 * the real header, with a back button that works at once, and the page in neutral blocks
 * with the loading character in the middle.
 */
const BODY_WIDTHS = ['100%', '94%', '98%', '62%', '100%', '91%', '96%', '84%', '48%', '97%', '88%', '70%'];

export default function ViewerSkeleton({ id, onBack }) {
  const { title, embed, hasFile } = useSourceHint(id);
  // Only the content is busy: the header, with the back button that already works, stays
  // readable to a screen reader.
  return (
    <div className="viewer-screen viewer-skeleton">
      <header className="viewer-header">
        <button className="back-button" onClick={onBack}>
          <TranslatableText textKey="nav.back">뒤로</TranslatableText>
        </button>
        <h1 className="viewer-title">{title || <SkeletonBlock text width="60%" />}</h1>
        <HeaderActionsSkeleton embed={embed} hasFile={hasFile} />
      </header>
      <main className="viewer-content" aria-busy="true">
        {embed ? (
          <section className="embed-video-view">
            <div className="viewer-notice embed-video-notice" aria-hidden="true">
              <p>
                <SkeletonBlock text width="92%" />
                <br />
                <SkeletonBlock text width="46%" />
              </p>
            </div>
            <SkeletonBlock className="viewer-skeleton-open" />
            <div className="embed-video-frame">
              <SkeletonBlock className="skeleton-fill" />
              <Loader label={`${embed.label} 영상을 불러오고 있어요`} />
            </div>
          </section>
        ) : (
          <div className="viewer-skeleton-page" aria-hidden="true">
            {/* The page's shape, not a picture of it: a preview column and body lines. */}
            <div className="viewer-skeleton-rail">
              <SkeletonBlock className="viewer-skeleton-thumb" />
              <SkeletonBlock className="viewer-skeleton-thumb" />
              <SkeletonBlock className="viewer-skeleton-thumb" />
            </div>
            <div className="viewer-skeleton-body">
              <SkeletonBlock text width="72%" className="viewer-skeleton-heading" />
              {BODY_WIDTHS.map((width, index) => <SkeletonBlock key={index} text width={width} />)}
            </div>
            <Loader label="읽던 자료를 펼치고 있어요" />
          </div>
        )}
      </main>
    </div>
  );
}

const CAPTION_WIDTHS = ['82%', '64%', '90%', '58%', '76%', '68%', '86%', '52%'];

/**
 * The video viewer while its source loads, in the layout it will open in: the header with a
 * working back button, the 16:9 player as a neutral block with the loading character, the transport row and caption lines.
 */
export function VideoViewerSkeleton({ id, layout = 'bottom', onBack }) {
  const { title } = useSourceHint(id);
  return (
    <div className="youtube-viewer youtube-viewer-skeleton">
      <header className="youtube-viewer-header">
        <button type="button" className="back-button" aria-label="뒤로" onClick={onBack}>←</button>
        <h1 className="title">{title || <SkeletonBlock text width="70%" />}</h1>
      </header>
      <div className={`youtube-content layout-${layout}`} aria-busy="true">
        <div className="youtube-player-container">
          <div className="youtube-player youtube-skeleton-player">
            <SkeletonBlock className="skeleton-fill" />
            <Loader label="영상과 표현을 준비하고 있어요" />
          </div>
        </div>
        <div className="resize-handle" aria-hidden="true"><div className="resize-handle-bar" /></div>
        <div className="youtube-side" aria-hidden="true">
          <div className="video-transport">
            <div className="transport-row">
              <span className="youtube-skeleton-control"><SkeletonBlock className="youtube-skeleton-round" /></span>
              <SkeletonBlock text className="youtube-skeleton-time" />
              <span className="youtube-skeleton-speeds">
                <SkeletonBlock text /><SkeletonBlock text /><SkeletonBlock text />
              </span>
              <span className="youtube-skeleton-control"><SkeletonBlock className="youtube-skeleton-round" /></span>
            </div>
            <div className="transport-scrubber"><SkeletonBlock className="youtube-skeleton-track" /></div>
          </div>
          <div className="caption-display">
            {CAPTION_WIDTHS.map((width, index) => (
              <div key={index} className="caption-line">
                <span className="caption-time"><SkeletonBlock text width="32px" /></span>
                <div className="caption-text">
                  <div className="caption-original"><SkeletonBlock text width={width} /></div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The opening screen while a viewer route's own code is still downloading (App.jsx's
 * Suspense around /viewer/:id and /youtube/:id): a shared link, a reload, or a first tap on
 * a slow network shows the same skeleton, with a working back button, that the viewer then
 * shows while its source loads. The video layout is the one the viewer opens in
 * (side by side from 900px wide, stacked below).
 */
export function ViewerRouteFallback({ video = false }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const onBack = () => navigate('/');
  if (!video) return <ViewerSkeleton id={id} onBack={onBack} />;
  const layout = typeof window !== 'undefined' && window.innerWidth >= 900 ? 'right' : 'bottom';
  return <VideoViewerSkeleton id={id} layout={layout} onBack={onBack} />;
}
