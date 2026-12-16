import InstagramPlayer from '../../components/youtube/InstagramPlayer';
import { useEffect, useCallback } from 'react';
import YouTube from 'react-youtube';
import useYouTubePlayer, { PLAYBACK_SPEEDS } from '../../hooks/useYouTubePlayer';
import useSceneBounds from '../../hooks/useSceneBounds';
import { TranslatableText } from '../../components/translatable';

// Start a touch before the word so the run-up is audible; keep a small tail past
// the sentence end so the final word isn't clipped.
const LEAD_IN = 0.8;
const TAIL = 0.4;
// When the sentence end is unknown (captions unavailable), stop after this long so
// playback doesn't run on into later scenes and distract from the card.
const FALLBACK_WINDOW = 7;

// Review mounts this player only after the learner asks to hear a saved scene.
export default function ScenePlayer({ videoId, instagram, sourceId, segmentIndex, fallbackStart, sceneStart, sceneEnd, sceneVersion }) {
  const bounds = useSceneBounds({ sourceId, segmentIndex, fallbackStart, sceneStart, sceneEnd, legacyReel: !!instagram && !sceneVersion });
  if (!bounds) return <p role="status">장면을 불러오는 중…</p>;
  return <SceneVideo videoId={videoId} instagram={instagram} {...bounds} />;
}

function SceneVideo({ videoId, instagram, start, end }) {
  const {
    currentTime,
    isPlaying,
    onReady,
    onStateChange, onTimeChange, onPlaybackRateChange, onUnavailable,
    onEnd,
    seekTo,
    playVideo,
    pauseVideo,
    playbackRate,
    setPlaybackRate,
  } = useYouTubePlayer();

  const seekStart = Math.max(0, (start ?? 0) - LEAD_IN);
  const stopAt = end != null ? end + TAIL : seekStart + FALLBACK_WINDOW;

  // Auto-pause once the sentence has played through.
  useEffect(() => {
    if (isPlaying && currentTime >= stopAt) {
      pauseVideo();
    }
  }, [isPlaying, currentTime, stopAt, pauseVideo]);

  const handleReady = useCallback((e) => {
    onReady(e);
    // playerVars.start is integer-only. Seek to the saved fractional time.
    seekTo(seekStart);
    playVideo();
  }, [onReady, seekTo, playVideo, seekStart]);

  const replay = useCallback(() => {
    seekTo(seekStart);
    playVideo();
  }, [seekTo, playVideo, seekStart]);

  const opts = {
    height: '100%',
    width: '100%',
    playerVars: {
      autoplay: 1,
      start: Math.floor(seekStart),
      modestbranding: 1,
      rel: 0,
      playsinline: 1,
    },
  };

  return (
    <div className="scene-player">
      <div className={instagram ? "scene-player-video instagram-scene" : "scene-player-video"}>
        {instagram ? <InstagramPlayer media={instagram} onReady={handleReady} onStateChange={onStateChange}
          onEnd={onEnd} onTimeChange={onTimeChange} onPlaybackRateChange={onPlaybackRateChange} onUnavailable={onUnavailable} /> : <YouTube
          videoId={videoId}
          opts={opts}
          onReady={handleReady}
          onStateChange={onStateChange}
          onEnd={onEnd}
          className="scene-youtube"
        />}
      </div>
      <div className="scene-player-controls">
        <button className="scene-replay-button" onClick={replay}>
          <span className="scene-play-icon" aria-hidden="true">↻</span>
          <TranslatableText textKey="review.replayScene">Replay</TranslatableText>
        </button>
        <div className="scene-speed-buttons">
          {PLAYBACK_SPEEDS.map((s) => (
            <button
              key={s}
              className={`scene-speed-button ${playbackRate === s ? 'active' : ''}`}
              onClick={() => setPlaybackRate(s)}
            >
              {s === 1 ? '1.0x' : `${s}x`}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
