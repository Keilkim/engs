import { useState } from 'react';
import '../../../styles/components/viewer-notices.css';

// A video post from a host that offers no captions or player API (e.g. Instagram),
// played through the host's own embed. Tapping words needs captions, so a short
// note above the player says plainly what this source can and cannot do (with
// the details one tap away), with the way out to the host app right under it,
// both seen before the tall vertical frame.
export default function EmbedVideoView({ media, title }) {
  const [showDetails, setShowDetails] = useState(false);
  // The host's player fills in on its own schedule (or never, for a private
  // post); until it loads, a line in the frame says what is coming.
  const [loadedUrl, setLoadedUrl] = useState(null);
  const loaded = loadedUrl === media.embedUrl;
  return (
    <section className="embed-video-view" aria-label={`${media.label} 영상`}>
      <div className="viewer-notice embed-video-notice">
        <p>
          {media.label} 영상은 단어 탭·문장 학습이 아직 안 돼요.{' '}
          <button
            type="button"
            className="embed-video-more"
            aria-expanded={showDetails}
            aria-controls="embed-video-details"
            onClick={() => setShowDetails(v => !v)}
          >
            {showDetails ? '접기' : '자세히'}
          </button>
        </p>
        {showDetails && (
          <p id="embed-video-details" className="viewer-notice-sub">
            {media.label}에서는 자막을 가져올 수 없어서 그래요. 보다가 궁금한 표현은 AI 채팅에 물어보세요.
            비공개 게시물은 여기서 재생되지 않을 수 있어요.
          </p>
        )}
      </div>
      {/* The way out sits above the tall frame: on a short phone the frame
          (kept at least 280px wide) runs past the bottom of the screen, and
          the only working action shouldn't need a scroll to find. */}
      <a href={media.canonicalUrl} target="_blank" rel="noopener noreferrer" className="open-original-btn">
        {media.label}에서 열기
      </a>
      <div className="embed-video-frame" data-provider={media.provider}>
        <p className="embed-video-placeholder" aria-hidden={loaded}>
          {media.label} 플레이어를 불러오는 중이에요
        </p>
        <iframe
          className={loaded ? 'is-loaded' : undefined}
          src={media.embedUrl}
          title={title || `${media.label} 영상`}
          allow="autoplay; clipboard-write; encrypted-media; picture-in-picture; web-share"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={() => setLoadedUrl(media.embedUrl)}
        />
      </div>
    </section>
  );
}
