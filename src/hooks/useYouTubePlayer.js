import { useState, useEffect, useRef, useCallback } from 'react';
import { nextCaptionPollMs } from '../utils/captionSteps';

const PLAYER_STATES = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
};

export const PLAYBACK_SPEEDS = [0.25, 0.5, 0.75, 1.0];

export function useYouTubePlayer(sentenceCues) {
  const playerRef = useRef(null);

  const [isReady, setIsReady] = useState(false);
  const [playerState, setPlayerState] = useState(PLAYER_STATES.UNSTARTED);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRateState] = useState(1.0);
  // Whether the embed actually honors sub-1.0 playback rates. Some environments
  // report getAvailablePlaybackRates() === [1]; the virtual-slow feature must be
  // gated on this or the muted video would run 4x faster than the audio plan.
  const [subRatesSupported, setSubRatesSupported] = useState(true);
  const pendingSeekRef = useRef(null); // For seeking from UNSTARTED state

  useEffect(() => {
    if (playerState !== PLAYER_STATES.PLAYING) return;
    let timer;
    function sample() {
      const time = playerRef.current?.getCurrentTime();
      if (Number.isFinite(time)) setCurrentTime(time);
      // Read the player's actual clock again when a sentence starts or ends.
      // Away from a boundary, keep the normal low-frequency polling.
      timer = setTimeout(sample, nextCaptionPollMs(sentenceCues, time, playbackRate));
    }
    sample();
    return () => clearTimeout(timer);
  }, [playerState, sentenceCues, playbackRate]);

  const onReady = useCallback((event) => {
    playerRef.current = event.target;
    setIsReady(true);
    setDuration(event.target.getDuration());
    try {
      const rates = event.target.getAvailablePlaybackRates?.();
      if (Array.isArray(rates)) setSubRatesSupported(rates.some((r) => r < 1));
    } catch { /* keep optimistic default */ }
  }, []);

  // Keep our rate state honest: IFrame rate changes are advisory/async, so mirror
  // the player's actual rate when it reports one (wire onPlaybackRateChange).
  const onPlaybackRateChange = useCallback((event) => {
    if (typeof event?.data === 'number') setPlaybackRateState(event.data);
  }, []);

  const mute = useCallback(() => { try { playerRef.current?.mute?.(); } catch { /* ignore */ } }, []);
  const unMute = useCallback(() => { try { playerRef.current?.unMute?.(); } catch { /* ignore */ } }, []);
  const isMuted = useCallback(() => {
    try { return !!playerRef.current?.isMuted?.(); } catch { return false; }
  }, []);
  // Volume is a SEPARATE lever from the muted flag: setting it to 0 keeps the
  // video silent even if a native-control tap flips `muted` back off — belt-and-
  // suspenders against the slowed video audio bleeding under the engine's spans.
  const setVolume = useCallback((v) => { try { playerRef.current?.setVolume?.(v); } catch { /* ignore */ } }, []);

  const onStateChange = useCallback((event) => {
    setPlayerState(event.data);
    if (event.target && event.data !== PLAYER_STATES.UNSTARTED) {
      const dur = event.target.getDuration();
      if (dur > 0 && dur !== duration) setDuration(dur);
      // Re-check sub-rate support once playback has actually started — some embeds
      // report getAvailablePlaybackRates() === [1] before the first play, which
      // would otherwise permanently disable virtual-slow for the session.
      if (event.data === PLAYER_STATES.PLAYING) {
        try {
          const rates = event.target.getAvailablePlaybackRates?.();
          if (Array.isArray(rates) && rates.some((r) => r < 1)) setSubRatesSupported(true);
        } catch { /* keep current */ }
      }
    }
    // Handle pending seek from UNSTARTED state: once player starts, seek (keep playing)
    if (pendingSeekRef.current !== null && (event.data === PLAYER_STATES.PLAYING || event.data === PLAYER_STATES.BUFFERING)) {
      const seekTime = pendingSeekRef.current;
      pendingSeekRef.current = null;
      event.target.seekTo(seekTime, true);
    }
  }, [duration]);

  const onUnavailable = useCallback(() => {
    playerRef.current = null;
    setIsReady(false);
    setPlayerState(PLAYER_STATES.UNSTARTED);
    setPlaybackRateState(1);
    pendingSeekRef.current = null;
  }, []);

  const onEnd = useCallback(() => {
    setPlayerState(PLAYER_STATES.ENDED);
  }, []);

  const seekTo = useCallback((seconds, allowSeekAhead = true) => {
    if (!playerRef.current) return;
    if (!playerRef.current.canSeekBeforePlay && (playerState === PLAYER_STATES.UNSTARTED || playerState === PLAYER_STATES.CUED)) {
      // UNSTARTED: don't force playback — remember the target and let the
      // onStateChange handler seek once the user presses play.
      pendingSeekRef.current = seconds;
    } else {
      playerRef.current.seekTo(seconds, allowSeekAhead);
    }
    setCurrentTime(seconds);
  }, [playerState]);

  const pauseVideo = useCallback(() => {
    if (playerRef.current && playerRef.current.pauseVideo) {
      playerRef.current.pauseVideo();
    }
  }, []);

  const playVideo = useCallback(() => {
    if (playerRef.current && playerRef.current.playVideo) {
      playerRef.current.playVideo();
    }
  }, []);

  const setPlaybackRate = useCallback((rate) => {
    if (playerRef.current) {
      playerRef.current.setPlaybackRate(rate);
      setPlaybackRateState(rate);
    }
  }, []);

  return {
    playerRef,
    isReady,
    currentTime,
    duration,
    playerState,
    isPlaying: playerState === PLAYER_STATES.PLAYING,
    playbackRate,
    subRatesSupported,
    onTimeChange: setCurrentTime,
    onUnavailable,
    onReady,
    onStateChange,
    onEnd,
    onPlaybackRateChange,
    seekTo,
    pauseVideo,
    playVideo,
    setPlaybackRate,
    mute,
    unMute,
    isMuted,
    setVolume,
  };
}

export default useYouTubePlayer;
