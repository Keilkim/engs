import { useState, useEffect, useRef, useCallback } from 'react';
import AudioWindowCache from '../services/audio/audioWindowCache';
import GapExpandedEngine from '../services/audio/gapExpandedEngine';

// App-lifetime AudioContext. Created lazily inside a user gesture and NEVER
// closed on unmount — iOS suspend/resume is flaky and decoded buffers survive a
// re-entry, so keeping it makes toggling slow-mode instant.
let sharedCtx = null;
function getCtx() {
  if (sharedCtx && sharedCtx.state !== 'closed') return sharedCtx;
  const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
  sharedCtx = AC ? new AC() : null;
  return sharedCtx;
}

// iOS: declare 'playback' so the ring/silent switch doesn't mute Web Audio while
// virtual-slow is active, and restore 'auto' on exit so it doesn't outlive the
// feature (else other app sounds would also ignore the silent switch).
function setAudioSession(type) {
  try { if (navigator.audioSession) navigator.audioSession.type = type; } catch { /* unsupported */ }
}

// The slow-mode audio comes from yt-dlp on Railway, which can queue or rotate
// through player clients for minutes. Past this, give up and play normally
// rather than leave the user waiting in silence.
const LOAD_TIMEOUT_MS = 25000;
// Drags, arrow keys and quick caption taps each ask for a seek; only the last
// one in a burst should fetch an audio window.
const SEEK_SETTLE_MS = 250;
const NOTICE_MS = 6000;
const FALLBACK_NOTICE = '느린 소리를 불러오지 못해 보통 속도로 재생할게요.';

/**
 * Wraps the gap-expanded engine as a drop-in for the speed buttons:
 *  - requestRate(r): r<1 && enabled → virtual-slow (native articulation + gaps);
 *    otherwise plain native playbackRate. r===1 exits virtual mode.
 *  - virtualActive / virtualState / virtualTime for clock + UI swaps.
 *  - virtualPlay/Pause/Seek to route the viewer's transport when active.
 *
 * `enabled` = master feature ON && source has word timings && embed honors sub-1x
 * rates. When false, requestRate falls back to native time-stretch.
 */
export function useGapExpandedPlayback({ videoId, videoDuration, chunks, player, enabled }) {
  const [virtualState, setVirtualState] = useState('idle');
  const [virtualTime, setVirtualTime] = useState(0);
  // Korean status line shown when slow mode had to fall back to normal playback.
  const [virtualNotice, setVirtualNotice] = useState('');
  // Mid-playback stall: the engine holds the clock and the muted picture while
  // the next audio window downloads. Orthogonal to virtualState ('playing').
  const [virtualBuffering, setVirtualBuffering] = useState(false);
  // Derived: any live engine state means virtual mode is on. (Deriving instead of
  // a second state avoids setState-in-effect churn and keeps the two in lockstep.)
  const virtualActive = virtualState === 'loading' || virtualState === 'playing'
    || virtualState === 'buffering' || virtualState === 'paused';

  const engineRef = useRef(null);
  const cacheRef = useRef(null);
  const builtVideoRef = useRef(null);
  const chunksRef = useRef(chunks);
  const rateRef = useRef(0.5);
  const loadTimerRef = useRef(null);
  const seekTimerRef = useRef(null);
  // The coalesced seek still waiting for SEEK_SETTLE_MS; play/pause/rate/exit apply it first.
  const pendingSeekRef = useRef(null);
  const noticeTimerRef = useRef(null);
  const exitVirtualRef = useRef(() => {});
  useEffect(() => { chunksRef.current = chunks; }, [chunks]);

  const showNotice = useCallback((text) => {
    clearTimeout(noticeTimerRef.current);
    setVirtualNotice(text);
    if (text) noticeTimerRef.current = setTimeout(() => setVirtualNotice(''), NOTICE_MS);
  }, []);

  // Deadline for the audio window the engine is waiting on (first load or a
  // seek reload). Re-armed per load; cleared as soon as the engine leaves
  // 'loading'.
  const armLoadDeadline = useCallback(() => {
    clearTimeout(loadTimerRef.current);
    loadTimerRef.current = setTimeout(() => {
      if (engineRef.current?.getState() !== 'loading') return;
      exitVirtualRef.current();
      showNotice(FALLBACK_NOTICE);
    }, LOAD_TIMEOUT_MS);
  }, [showNotice]);
  const clearLoadDeadline = useCallback(() => clearTimeout(loadTimerRef.current), []);

  // Latest player behind a ref (updated in an effect, not during render) so the
  // engine's stable adapter always calls the current player callbacks.
  const playerRef = useRef(player);
  useEffect(() => { playerRef.current = player; });
  const videoAdapter = useRef({
    mute: () => playerRef.current.mute?.(),
    unMute: () => playerRef.current.unMute?.(),
    isMuted: () => playerRef.current.isMuted?.(),
    seekTo: (t) => playerRef.current.seekTo?.(t, true),
    playVideo: () => playerRef.current.playVideo?.(),
    pauseVideo: () => playerRef.current.pauseVideo?.(),
    setPlaybackRate: (r) => playerRef.current.setPlaybackRate?.(r),
    setVolume: (v) => playerRef.current.setVolume?.(v),
    getCurrentTime: () => playerRef.current.playerRef?.current?.getCurrentTime?.() ?? 0,
  });

  const teardownEngine = useCallback(() => {
    clearLoadDeadline();
    clearTimeout(seekTimerRef.current);
    pendingSeekRef.current = null;
    try { engineRef.current?.destroy(); } catch { /* ignore */ }
    try { cacheRef.current?.dispose(); } catch { /* ignore */ }
    engineRef.current = null;
    cacheRef.current = null;
    builtVideoRef.current = null;
    setAudioSession('auto');
  }, [clearLoadDeadline]);

  const ensureEngine = useCallback((ctx) => {
    if (engineRef.current && builtVideoRef.current === videoId) return engineRef.current;
    teardownEngine();
    // A new engine starts unstalled; it only reports changes from there.
    setVirtualBuffering(false);
    const cache = new AudioWindowCache({ videoId, ctx, videoDuration });
    const engine = new GapExpandedEngine({
      ctx,
      cache,
      chunks: chunksRef.current,
      videoAdapter: videoAdapter.current,
      callbacks: {
        statechange: (s) => {
          if (s === 'loading') armLoadDeadline(); else clearLoadDeadline();
          // Played to the end: the engine hands the video back at normal speed,
          // so stop overriding the silent switch as an exit would.
          if (s === 'ended') setAudioSession('auto');
          setVirtualState(s);
        },
        bufferingchange: (b) => setVirtualBuffering(!!b),
        timeupdate: (t) => setVirtualTime(t),
        // A failed window (load error, stall timeout) leaves the video held
        // where the engine stopped; carry on from there at normal speed.
        error: () => {
          exitVirtualRef.current();
          showNotice(FALLBACK_NOTICE);
        },
      },
    });
    cacheRef.current = cache;
    engineRef.current = engine;
    builtVideoRef.current = videoId;
    return engine;
  }, [videoId, videoDuration, teardownEngine, armLoadDeadline, clearLoadDeadline, showNotice]);

  // Applies the coalesced seek now, if one is waiting. Anything that acts on the engine's
  // position (play, pause, a rate change) runs this first, so a seek made just before it
  // (a caption tap is pause → seek → play in one gesture) is never dropped.
  const flushSeek = useCallback(() => {
    clearTimeout(seekTimerRef.current);
    const target = pendingSeekRef.current;
    pendingSeekRef.current = null;
    const engine = engineRef.current;
    if (target == null || !engine) return;
    engine.seek(target);
    if (engine.getState() !== 'loading') return;
    // Hold the picture while the new window loads, as on entry. A seek during
    // a load stays 'loading' (no statechange), so restart its deadline too.
    videoAdapter.current.pauseVideo();
    armLoadDeadline();
  }, [armLoadDeadline]);

  // Exit virtual mode → restore normal 1.0x video. `reason` distinguishes a clean
  // user exit from an error/ended auto-exit (kept for future UX differences).
  const exitVirtual = useCallback(() => {
    clearLoadDeadline();
    clearTimeout(seekTimerRef.current);
    const pending = pendingSeekRef.current;
    pendingSeekRef.current = null;
    const eng = engineRef.current;
    // A seek still settling is where the learner asked to be. Otherwise: a failed
    // engine's clock has run on past where it stopped; the held video still sits
    // at the right spot.
    const content = pending ?? (eng && eng.getState() !== 'error' ? eng.getContentTime() : videoAdapter.current.getCurrentTime());
    try { eng?.destroy(); } catch { /* ignore */ }
    try {
      // Seek while muted so no wrong-position audio leaks, then restore volume +
      // unmute so normal 1.0x playback is audible again.
      player.mute?.();
      player.seekTo?.(content, true);
      player.setPlaybackRate?.(1.0);
      player.setVolume?.(100);
      player.unMute?.();
      player.playVideo?.();
    } catch { /* ignore */ }
    setAudioSession('auto'); // stop overriding the silent switch once we're done
    setVirtualBuffering(false);
    setVirtualState('idle');
  }, [player, clearLoadDeadline]);
  useEffect(() => { exitVirtualRef.current = exitVirtual; }, [exitVirtual]);

  const requestRate = useCallback((r) => {
    showNotice('');
    // 1.0x — leave virtual mode (or plain native for non-virtual sources).
    if (r >= 1) {
      if (virtualActive) exitVirtual();
      else player.setPlaybackRate?.(1.0);
      return;
    }
    // Sub-1x on a source that can't do virtual slow → native time-stretch.
    if (!enabled) {
      player.setPlaybackRate?.(r);
      return;
    }
    rateRef.current = r;
    // Already virtual → just change rate (engine re-plans from current position).
    if (virtualActive && engineRef.current) {
      flushSeek();
      engineRef.current.setRate(r);
      return;
    }
    // Enter virtual mode. MUST create/resume the AudioContext inside this gesture.
    const ctx = getCtx();
    if (!ctx) { player.setPlaybackRate?.(r); return; }
    setAudioSession('playback');
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    // HOLD the video while the first audio window loads, instead of muting it
    // and letting it run on slowed: a silent, moving video looks broken, and it
    // drifts away from where the engine will start. The engine mutes, seeks and
    // plays it once its audio is ready (or the load deadline falls back to
    // normal playback). The rate is applied now (silent while paused) so the
    // speed button shows the pending choice in its loading state.
    player.pauseVideo?.();
    player.setPlaybackRate?.(r);
    const engine = ensureEngine(ctx);
    const content = videoAdapter.current.getCurrentTime();
    engine.enable(r, content); // synchronously flips state → 'loading' (virtualActive derives true)
  }, [enabled, virtualActive, exitVirtual, ensureEngine, flushSeek, player, showNotice]);

  const virtualPlay = useCallback(() => {
    // iOS suspends the context on screen lock and only lets a gesture resume it,
    // so resume synchronously here (play() runs inside the tap) before any await.
    const ctx = getCtx();
    if (ctx?.state === 'suspended' || ctx?.state === 'interrupted') ctx.resume().catch(() => {});
    flushSeek();
    engineRef.current?.play();
  }, [flushSeek]);
  const virtualPause = useCallback(() => {
    flushSeek();
    engineRef.current?.pause();
  }, [flushSeek]);
  // Coalesced: every engine seek re-plans and fetches the target audio window,
  // so a burst of seeks keeps only the last. The muted picture (and the clock
  // shown, paused or playing) moves right away, so the scrubber, caption highlight and a
  // bookmark taken now all read the new position.
  const virtualSeek = useCallback((t) => {
    videoAdapter.current.seekTo(t);
    setVirtualTime(t);
    clearTimeout(seekTimerRef.current);
    pendingSeekRef.current = t;
    seekTimerRef.current = setTimeout(flushSeek, SEEK_SETTLE_MS);
  }, [flushSeek]);

  // Hard-stop when the page is hidden (mobile throttles timers / suspends audio);
  // only a fresh user tap re-enters.
  useEffect(() => {
    if (!virtualActive) return;
    const onHide = () => { if (document.visibilityState === 'hidden') engineRef.current?.pause(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onHide);
    };
  }, [virtualActive]);

  // Teardown on unmount (never closes the shared ctx).
  useEffect(() => () => {
    teardownEngine();
    clearTimeout(noticeTimerRef.current);
  }, [teardownEngine]);
  // If the source changes while active, exit cleanly.
  useEffect(() => {
    if (builtVideoRef.current && builtVideoRef.current !== videoId) teardownEngine();
  }, [videoId, teardownEngine]);

  return {
    virtualActive,
    virtualState,
    virtualTime,
    virtualNotice,
    // Only meaningful while active (the engine clears it on pause/seek/exit).
    virtualBuffering: virtualActive && virtualBuffering,
    virtualIsPlaying: virtualState === 'playing' || virtualState === 'buffering',
    requestRate,
    virtualPlay,
    virtualPause,
    virtualSeek,
  };
}

export default useGapExpandedPlayback;
