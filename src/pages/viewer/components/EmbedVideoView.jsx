import { useEffect, useRef, useState } from 'react';
import { useConfirm } from '../../../components/feedback';
import { instagramCaptionConfirm, transcribeInstagram } from '../../../services/ai/instagram';
import { formatTime } from '../../../services/ai/youtube';
import { captureSessionScope, assertSessionScope } from '../../../services/sessionScope';
import { updateSource } from '../../../services/source';
import { userFacingMessage } from '../../../i18n/userMessage';
import '../../../styles/components/viewer-notices.css';

export default function EmbedVideoView({ media, source, readingBookmark, onCaptions, onWord }) {
  const confirm = useConfirm();
  const request = useRef(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const segments = source.captions_data?.segments || [];
  useEffect(() => () => request.current?.abort(), []);

  async function createCaptions() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    try {
      if (!(await confirm(instagramCaptionConfirm()))) return;
      controller.signal.throwIfAborted();
      setCreating(true);
      setError('');
      const scope = await captureSessionScope();
      const signal = AbortSignal.any([controller.signal, scope.signal]);
      const captions = await transcribeInstagram(media.canonicalUrl, signal, scope);
      signal.throwIfAborted();
      assertSessionScope(scope);
      await updateSource(String(source.id), { captions_data: captions }, signal);
      signal.throwIfAborted();
      onCaptions(captions);
    } catch (err) {
      if (!controller.signal.aborted && err.name !== 'AbortError') {
        setError(userFacingMessage(err, { fallback: '자막을 만들지 못했어요. 잠시 후 다시 시도해 주세요.' }));
      }
    } finally {
      if (!controller.signal.aborted) setCreating(false);
      request.current = null;
    }
  }

  function lookUp(event, token, cue, segmentIndex) {
    const rect = event.currentTarget.getBoundingClientRect();
    const above = rect.bottom + 200 > window.innerHeight;
    onWord({ word: token, sentence: cue.text, segmentIndex, timestamp: cue.start, anchorEl: event.currentTarget,
      sourceType: 'instagram', placement: above ? 'above' : 'below',
      position: { x: (rect.left + rect.right) / 2, y: above ? rect.top - 8 : rect.bottom + 8 } });
  }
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
      {!segments.length && <button type="button" className="open-original-btn" disabled={creating} onClick={createCaptions}>
        {creating ? '자막 만드는 중…' : '음성 인식으로 자막 만들기'}
      </button>}
      {error && <p role="alert">{error}</p>}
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
          title={source.title || `${media.label} 영상`}
          allow="autoplay; clipboard-write; encrypted-media; picture-in-picture; web-share"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={() => setLoadedUrl(media.embedUrl)}
        />
      </div>
      {segments.length > 0 && <section className="instagram-captions" aria-label="영어 자막">
        <h2>영어 자막</h2>
        <ol>{segments.map((cue, i) => <li key={i}>
          <span className="instagram-caption-time">{formatTime(cue.start)}</span>
          <span>{cue.text.split(/(\s+)/).map((token, j) => /[a-z0-9]/i.test(token)
            ? <button type="button" key={j} onClick={e => lookUp(e, token, cue, i)}>{token}</button> : token)}</span>
        </li>)}</ol>
      </section>}
    </section>
  );
}
