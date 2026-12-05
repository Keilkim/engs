import { useState } from 'react';
import '../../../styles/components/viewer-notices.css';

// A video post from a host that offers no captions or player API (e.g. Instagram),
// played through the host's own embed. Tapping words needs captions, so a short
// note above the player says plainly what this source can and cannot do (with
// the details one tap away), with the way out to the host app right under it,
// both seen before the tall vertical frame.
export default function EmbedVideoView({ media, title, readingBookmark }) {
  const [showDetails, setShowDetails] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState(null);
  const { bookmark, ready, save, remove } = readingBookmark;
  const savedPercent = bookmark?.kind === 'progress' ? bookmark.percent : null;

  async function updateBookmark(position) {
    if (!ready || saving) return;
    setSaving(true);
    try {
      if (position) await save(position);
      else {
        await remove();
        setDraft(null);
      }
    } finally {
      setSaving(false);
    }
  }

  function submitBookmark(event) {
    event.preventDefault();
    const input = event.currentTarget.elements.namedItem('percent');
    if (input.validity.valid) void updateBookmark({ kind: 'progress', percent: input.valueAsNumber });
  }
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
      <details className="embed-progress-bookmark">
        <summary>{savedPercent === null ? '진도 북마크 추가' : `진도 북마크 · ${savedPercent}%`}</summary>
        <form onSubmit={submitBookmark} aria-busy={saving}>
          <label>본 지점
            <input name="percent" type="number" inputMode="numeric" min="0" max="100" step="1" required
              placeholder="0–100" value={draft ?? savedPercent ?? ''} onChange={event => setDraft(event.target.value)}
              disabled={!ready || saving}
              aria-label="본 지점 (0~100%)" />
            %
          </label>
          <button type="submit" disabled={!ready || saving}>저장</button>
          {savedPercent !== null && (
            <button type="button" disabled={!ready || saving} onClick={() => updateBookmark(null)}>삭제</button>
          )}
        </form>
      </details>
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
