import { useEffect, useRef, useState } from 'react';
import { getInstagramPlayback } from '../../services/ai/instagram';
import './instagram-player.css';

function nativeControls(video) {
  return {
    canSeekBeforePlay: true,
    getDuration: () => video.duration,
    getCurrentTime: () => video.currentTime,
    getAvailablePlaybackRates: () => [0.25, 0.5, 0.75, 1],
    seekTo: seconds => { video.currentTime = Math.max(0, Math.min(seconds, video.duration)); },
    playVideo: () => { void video.play().catch(() => {}); },
    pauseVideo: () => video.pause(),
    setPlaybackRate: rate => { video.playbackRate = rate; },
  };
}

function NativeVideo({ playback, title, segments, onReady, onAspectRatioChange, onStateChange, onEnd, onTimeChange, onPlaybackRateChange, onError }) {
  const videoRef = useRef(null);
  const controls = useRef(null);
  const trackRef = useRef(null);

  useEffect(() => {
    if (!segments?.length || typeof VTTCue === 'undefined') return;
    const track = trackRef.current ||= videoRef.current.addTextTrack('captions', 'English', 'en');
    track.mode = 'showing';
    const cues = [];
    for (const { start, end, text } of segments) {
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || typeof text !== 'string' || !text) continue;
      const cue = new VTTCue(start, end, text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'));
      track.addCue(cue);
      cues.push(cue);
    }
    return () => { for (const cue of cues) track.removeCue(cue); };
  }, [segments]);

  function state(data) {
    if (controls.current) onStateChange({ target: controls.current, data });
  }

  return <video ref={videoRef} className="instagram-player" src={playback.url} controls playsInline preload="metadata"
    aria-label={title || '인스타그램 영상'} poster={playback.thumbnail}
    onLoadedMetadata={event => {
      const video = event.currentTarget;
      if (video.videoWidth && video.videoHeight) onAspectRatioChange?.(video.videoWidth / video.videoHeight);
      controls.current = nativeControls(video);
      onReady({ target: controls.current });
      state(2);
    }}
    onPlaying={() => state(1)} onPause={() => state(2)} onWaiting={() => state(3)}
    onSeeked={event => {
      onTimeChange?.(event.currentTarget.currentTime);
      if (event.currentTarget.paused) state(2);
    }}
    onTimeUpdate={event => { if (event.currentTarget.paused) onTimeChange?.(event.currentTarget.currentTime); }}
    onEnded={onEnd} onRateChange={event => onPlaybackRateChange?.({ data: event.currentTarget.playbackRate })}
    onError={onError} />;
}

export default function InstagramPlayer({ media, onUnavailable, ...props }) {
  const [playback, setPlayback] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [useEmbed, setUseEmbed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    getInstagramPlayback(media.canonicalUrl, controller.signal).then(result => {
      if (!controller.signal.aborted) setPlayback(result);
    }).catch(err => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [media.canonicalUrl, attempt]);

  // Photos, galleries and posts without a playable MP4 can still open in Instagram's embed.
  if (useEmbed) return <iframe title={props.title || '인스타그램 게시물'} src={media.embedUrl}
    className="instagram-embed-fallback" allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen />;
  if (error) return <div className="instagram-player-message">
    <p role="alert">{error}</p>
    <button type="button" onClick={() => { setPlayback(null); setError(''); setAttempt(value => value + 1); }}>다시 불러오기</button>
    <button type="button" onClick={() => setUseEmbed(true)}>원본 플레이어 보기</button>
    <a href={media.canonicalUrl} target="_blank" rel="noopener noreferrer">인스타그램에서 열기</a>
  </div>;
  if (!playback) return <p className="instagram-player-message" role="status">영상을 불러오는 중…</p>;
  return <NativeVideo {...props} playback={playback} onError={() => {
    props.onAspectRatioChange?.(null);
    onUnavailable?.();
    setError('인스타그램 영상을 재생하지 못했어요.');
  }} />;
}
