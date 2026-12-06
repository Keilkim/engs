import { useState, useEffect, useEffectEvent, useCallback, useRef, useMemo, useSyncExternalStore } from 'react';
import { useLocation, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import YouTube from 'react-youtube';
import InstagramPlayer from '../../components/youtube/InstagramPlayer';
import InstagramCaptionButton from '../../components/youtube/InstagramCaptionButton';
import { instagramSource } from '../../lib/mediaUrl';
import { VideoViewerSkeleton } from '../../components/ViewerSkeleton';
import ViewerHeader from '../../components/ViewerHeader';
import { useToast, useConfirm } from '../../components/feedback';
import { getSource, deleteSource, touchSource } from '../../services/source';
import { getAnnotations, deleteAnnotation, markAnnotationDeletesPending } from '../../services/annotation';
import useYouTubePlayer, { PLAYBACK_SPEEDS } from '../../hooks/useYouTubePlayer';
import useCaptionSync from '../../hooks/useCaptionSync';
import useGapExpandedPlayback from '../../hooks/useGapExpandedPlayback';
import { formatTime } from '../../services/ai/youtube';
import { useChat } from '../../hooks';
import { getSetting, setSetting, SETTINGS_KEYS } from '../../services/settings';
import { LANG_CODES, buildCaptionContext } from '../../services/ai';
import GeminiCaptionRepair from '../../components/youtube/GeminiCaptionRepair';
import { GEMINI_TIMING_VERSION } from '../../services/ai/publicVideoCaptions';
import CaptionDisplay from '../../components/youtube/CaptionDisplay';
import WordQuickMenu from '../../components/modals/WordQuickMenu';
import { useUndoableDelete, withoutRow, withRow } from '../../components/modals/useUndoableDelete';
import ChatPanel from '../../components/ChatPanel';
import WhisperUpgradeBanner from '../../components/youtube/WhisperUpgradeBanner';
import useWhisperUpgrade from '../../hooks/useWhisperUpgrade';
import { getWordTimeline } from '../../utils/captionWords';
import { buildPauseChunks } from '../../utils/pauseChunker';
import { wordForm } from '../../utils/wordForms';
import useReadingBookmark from '../../hooks/useReadingBookmark';
import useReadingPosition from '../../hooks/useReadingPosition';
import { latestPosition, navigationBookmark, resumeTarget } from '../../utils/resumePosition';
import { safeJsonParse } from '../../utils/errors';
import VideoTransport from '../../components/youtube/VideoTransport';
import FirstHint from '../../components/FirstHint';
import useFirstHint, { prefersPointerHints } from '../../hooks/useFirstHint';
import { HINT_IDS, captionHintLines } from '../../services/firstHints';
import { hasOpenLayer } from '../../hooks/useDismissable';
import { mayTakeShortcut } from '../../utils/keyTargets';
import { lineStepTime } from '../../utils/captionSteps';
import '../../styles/pages/youtube-viewer.css';
import { userFacingMessage } from '../../i18n/userMessage';

// Caption word (lowercased) → its saved vocabulary row. A saved word's stored base form
// ("run" for "running") maps to it too; an exact spelling match always wins over a
// base-form match.
function savedWordsOf(annotations) {
  const exact = new Map();
  const base = new Map();
  for (const ann of annotations) {
    try {
      const json = JSON.parse(ann.ai_analysis_json || '{}');
      if (!json.isVocabulary) continue;
      const key = ann.selected_text.toLowerCase();
      if (!exact.has(key)) exact.set(key, ann);
      const { lemma } = wordForm(json, ann.selected_text);
      if (lemma && !base.has(lemma.toLowerCase())) base.set(lemma.toLowerCase(), ann);
    } catch { /* ignore */ }
  }
  for (const [key, ann] of base) if (!exact.has(key)) exact.set(key, ann);
  return exact;
}

export default function YouTubeViewer() {
  const { id } = useParams();
  return <VideoSourceViewer key={id} id={id} />;
}

// Side-by-side needs room for a useful video next to the script: the script
// panel keeps 300px (+ the 20px divider), so the player width is capped to
// what is left (CSS mirrors this in .layout-right .youtube-player-container),
// and below this width the layout is always stacked and the toggle is hidden.
const SIDE_LAYOUT_QUERY = '(min-width: 600px)';
const SIDE_PANEL_MIN_PX = 320;
function subscribeSideLayout(onChange) {
  const mql = typeof window !== 'undefined' ? window.matchMedia?.(SIDE_LAYOUT_QUERY) : null;
  if (!mql?.addEventListener) return () => {};
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
}
const readSideLayout = () => typeof window !== 'undefined' && !!window.matchMedia?.(SIDE_LAYOUT_QUERY).matches;

// Local status lines (slow-mode intro, a failed word delete) clear after this.
const STATUS_MS = 6000;
// The first time slow mode is turned on, say once what it does differently.
// Device-local (localStorage), like the other viewer preferences.
const readSlowIntroSeen = () => {
  try { return getSetting(SETTINGS_KEYS.VIRTUAL_SLOW_INTRO_SEEN, 'false') === 'true'; } catch { return true; }
};
const markSlowIntroSeen = () => {
  try { setSetting(SETTINGS_KEYS.VIRTUAL_SLOW_INTRO_SEEN, 'true'); } catch { /* storage blocked: show it again next time */ }
};

// Shown only once slow mode has been waiting for audio for a moment, so the
// quick reloads after a caption tap (or a short mid-play stall) don't flash it.
// Remounted per kind of wait (key), so each one gets its own delay.
const SLOW_LOADING_DELAY_MS = 400;
const SLOW_WAIT_TEXT = {
  loading: '느린 소리를 준비하고 있어요. 영상은 잠시 멈춰 둘게요.',
  buffering: '다음 소리를 받고 있어요. 영상은 잠시 멈춰 둘게요.',
};
function SlowLoadingNotice({ kind }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SLOW_LOADING_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <p className="virtual-slow-notice is-loading" role="status">
      <span className="virtual-slow-ring" aria-hidden="true" />
      {SLOW_WAIT_TEXT[kind]}
    </p>
  );
}

// YouTube IFrame player states this page reads (see useYouTubePlayer).
const YT_BUFFERING = 3;
// How long a play press waits for the embed to start (or buffer) before the button gives up.
const PLAY_REQUEST_TIMEOUT_MS = 4000;

const slowSpeedTitle = (speed) => (speed < 1 ? '또박또박 느리게' : undefined);

function videoBookmark(mark, duration) {
  if (mark?.kind === 'progress' && duration > 0) {
    return { ...mark, kind: 'video', time: duration * mark.percent / 100, duration };
  }
  return mark?.kind === 'video' ? mark : null;
}

function VideoSourceViewer({ id }) {
  const navigate = useNavigate();

  // Caption-translation preference — read once at mount (settings only change on
  // the Settings page, which remounts this view on return). Persisted in
  // localStorage via the settings service.
  const [showCaptionTranslation] = useState(
    () => getSetting(SETTINGS_KEYS.CAPTION_SHOW_TRANSLATION, 'false') === 'true'
  );
  const [translationLangCode] = useState(() => {
    const lang = getSetting(SETTINGS_KEYS.TRANSLATION_LANGUAGE, 'Korean');
    return LANG_CODES[lang] || 'ko';
  });

  // Master gate for the "또박또박 느리게" feature (pause-chunk captions +
  // virtual-slow playback). Read once at mount; OFF (default) → the viewer
  // behaves exactly as before, and none of the new surfaces render.
  const [featureOn] = useState(
    () => getSetting(SETTINGS_KEYS.VIRTUAL_SLOW_MODE, 'false') === 'true'
  );
  const [upgradeDismissed, setUpgradeDismissed] = useState(false);
  // Caption row granularity (only meaningful when the master feature is ON and
  // the source has word timings): 'chunks' = pause-based breath units, 'cues' =
  // original source segments.
  const [rowMode, setRowMode] = useState(
    () => getSetting(SETTINGS_KEYS.CAPTION_ROW_MODE, 'chunks')
  );

  const [source, setSource] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [annotations, setAnnotations] = useState([]);
  // The source whose saved words have been read (a ?focus= word is found among them).
  const [annotationsFor, setAnnotationsFor] = useState(null);
  const removeUndoably = useUndoableDelete();
  const toast = useToast();
  const confirm = useConfirm();
  const [deleting, setDeleting] = useState(false);

  // One local status line (shares the slow-mode notice slot; the engine's own
  // fallback notice wins it).
  const [statusNotice, setStatusNotice] = useState('');
  const statusTimerRef = useRef(null);
  const showStatus = useCallback((text) => {
    clearTimeout(statusTimerRef.current);
    setStatusNotice(text);
    statusTimerRef.current = setTimeout(() => setStatusNotice(''), STATUS_MS);
  }, []);
  useEffect(() => () => clearTimeout(statusTimerRef.current), []);

  // Word menu state (separate from Viewer's touch system)
  const [selectedWord, setSelectedWord] = useState(null);
  const [wordPosition, setWordPosition] = useState(null);
  const [selectedSegmentIndex, setSelectedSegmentIndex] = useState(null);
  const [selectedRowIndex, setSelectedRowIndex] = useState(null);
  const [selectedWordIndex, setSelectedWordIndex] = useState(null);
  const [selectedTimestamp, setSelectedTimestamp] = useState(null);
  const [selectedSceneStart, setSelectedSceneStart] = useState(null);
  const [selectedSceneEnd, setSelectedSceneEnd] = useState(null);
  const [existingAnnotationForWord, setExistingAnnotationForWord] = useState(null);
  const [menuPlacement, setMenuPlacement] = useState('below');
  const [wordAnchorEl, setWordAnchorEl] = useState(null);

  // 탭한 자막 행 기준으로 팝업 위치/방향 결정: 아래 공간이 부족하면 행 '위'로
  // 뒤집어(화살표는 아래를 향함) 하단 자막에서도 어긋나지 않게 한다.
  const computeMenuAnchor = useCallback((rect, estHeight) => {
    const spaceBelow = window.innerHeight - rect.bottom;
    const above = spaceBelow < estHeight && rect.top > spaceBelow;
    return {
      x: rect.left + rect.width / 2,
      y: above ? rect.top - 8 : rect.bottom + 8,
      placement: above ? 'above' : 'below',
    };
  }, []);

  // Script panel position: 'right' = video left + script right (drag a vertical
  // divider to resize), 'bottom' = video top + script below (drag a horizontal
  // divider). Toggled from the transport's ⋯ menu. Default to side-by-side on
  // wide screens, stacked on narrow ones. In both cases the video keeps a
  // stable 16:9 ratio and letterboxes (never crops/zooms).
  const [layout, setLayout] = useState(
    () => (typeof window !== 'undefined' && window.innerWidth >= 900 ? 'right' : 'bottom')
  );
  const canSide = useSyncExternalStore(subscribeSideLayout, readSideLayout, () => false);
  const effectiveLayout = canSide ? layout : 'bottom';

  // Resizable split. `playerHeight` drives the bottom (stacked) layout, and
  // `playerWidth` drives the right (side-by-side) layout — kept independent so
  // switching layouts restores each split. Clamped so the script always keeps
  // a usable amount of space. Until the learner drags, the stacked player is
  // exactly as tall as its 16:9 video (CSS aspect-ratio, capped), so no rows of
  // black bars take space from the transcript.
  const [playerHeight, setPlayerHeight] = useState(null);
  const [playerWidth, setPlayerWidth] = useState(62);
  const [isDragging, setIsDragging] = useState(false);
  const containerRef = useRef(null);

  const handleDragStart = useCallback((e) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  useEffect(() => {
    if (!isDragging) return;

    const handleMove = (e) => {
      if (!containerRef.current) return;
      const containerRect = containerRef.current.getBoundingClientRect();
      if (!containerRect.width || !containerRect.height) return;
      if (effectiveLayout === 'right') {
        const clientX = e.touches ? e.touches[0].clientX : e.clientX;
        const mouseX = clientX - containerRect.left;
        const newWidth = (mouseX / containerRect.width) * 100;
        // Keep the script panel's minimum width (and at least ~25%) on the right.
        const maxWidth = Math.min(75, ((containerRect.width - SIDE_PANEL_MIN_PX) / containerRect.width) * 100);
        const minWidth = Math.min(35, maxWidth);
        setPlayerWidth(Math.min(Math.max(newWidth, minWidth), maxWidth));
      } else {
        const clientY = e.touches ? e.touches[0].clientY : e.clientY;
        const mouseY = clientY - containerRect.top;
        const newHeight = (mouseY / containerRect.height) * 100;
        // Never taller than the 16:9 video itself (taller is only black bars),
        // and keep at least ~28% for the captions below.
        const fitPct = ((containerRect.width * 9) / 16 / containerRect.height) * 100;
        const maxHeight = Math.min(72, fitPct);
        const minHeight = Math.min(30, maxHeight);
        setPlayerHeight(Math.min(Math.max(newHeight, minHeight), maxHeight));
      }
    };

    const handleEnd = () => setIsDragging(false);

    document.addEventListener('mousemove', handleMove);
    document.addEventListener('mouseup', handleEnd);
    document.addEventListener('touchmove', handleMove, { passive: false });
    document.addEventListener('touchend', handleEnd);

    return () => {
      document.removeEventListener('mousemove', handleMove);
      document.removeEventListener('mouseup', handleEnd);
      document.removeEventListener('touchmove', handleMove);
      document.removeEventListener('touchend', handleEnd);
    };
  }, [isDragging, effectiveLayout]);

  const instagram = useMemo(() => instagramSource(source), [source]);
  const isGemini = source?.captions_data?.source === 'gemini';
  const player = useYouTubePlayer(isGemini || instagram ? source?.captions_data?.segments : undefined);
  const readingBookmark = useReadingBookmark(id);
  // The automatically remembered playback spot; the bookmark stays an explicit mark.
  const remembered = useReadingPosition(id);
  const restoredBookmarkFor = useRef(null);
  // Opened on one saved word ('원문에서 다시 살펴보기' in review, ?focus=<annotation id>):
  // start at its scene and let the word glow once, instead of the remembered spot.
  const [searchParams, setSearchParams] = useSearchParams();
  const [focusId] = useState(() => searchParams.get('focus'));
  const resumeBookmark = searchParams.get('resume') === 'bookmark';
  const handoff = useLocation().state?.resumeBookmark;
  const { user } = useAuth();
  const [focusShown, setFocusShown] = useState(false);
  const markFocusShown = useCallback(() => setFocusShown(true), []);
  const {
    currentTime,
    isPlaying,
    onReady,
    onStateChange,
    onEnd,
    onPlaybackRateChange,
    seekTo,
    pauseVideo,
    playVideo,
    playbackRate,
    subRatesSupported,
  } = player;
  // The timeline thumb is being dragged (cheap seeks; captions jump, not glide).
  const [scrubbing, setScrubbing] = useState(false);
  const [slowIntroSeen, setSlowIntroSeen] = useState(readSlowIntroSeen);

  // Track if video was playing before pause (to resume on menu close)
  const wasPlayingRef = useRef(false);
  const [isGrammarMode, setIsGrammarMode] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function loadSource() {
      try {
        setLoading(true);
        setError(null);
        const data = await getSource(id);
        if (cancelled) return;

        // Opened through the wrong route (any non-video source): show it in the
        // viewer that handles it instead of asking the learner to.
        if (data && data.type !== 'youtube' && !instagramSource(data)) {
          navigate(`/viewer/${id}`, { replace: true });
          return;
        }

        setSource(data);
        if (!data) return;
        touchSource(data.id); // best-effort: feeds Home's 이어서 학습하기
        const annotationsData = await getAnnotations(id);
        if (!cancelled) setAnnotations(annotationsData || []);
      } catch (err) {
        console.error('[YouTubeViewer] Load error:', err);
        if (!cancelled) setError('영상을 불러오지 못했어요.');
      } finally {
        if (!cancelled) {
          setLoading(false);
          setAnnotationsFor(id);
        }
      }
    }

    if (id) loadSource();
    return () => { cancelled = true; };
  }, [id, reloadKey, navigate]);

  // One map drives both the "saved" underline and the long-press menu, so a word shown as
  // saved always opens as saved.
  const savedWordMap = useMemo(() => savedWordsOf(annotations), [annotations]);
  // Saved words hidden while their delete waits out the undo window, by annotation id.
  const pendingDeletesRef = useRef(new Map());

  const findExistingAnnotation = useCallback((word) => savedWordMap.get(word.toLowerCase()), [savedWordMap]);

  const videoId = source?.youtube_data?.video_id;
  const segments = useMemo(() => source?.captions_data?.segments || [], [source]);

  // Word-level timing (Whisper) availability — gates the pause-chunk display and
  // the virtual-slow buttons. null for plain YouTube-caption sources.
  const wordTimeline = useMemo(() => getWordTimeline(source?.captions_data), [source]);
  const hasWordTimeline = !!wordTimeline;
  const upgrade = useWhisperUpgrade({
    source,
    onUpgraded: (row) => setSource(row),
  });

  // Pause chunks (shared by the chunk-row display AND the virtual-slow audio
  // engine, so both agree). Computed whenever word timings exist, independent of
  // the display row-mode toggle. Passed the STORED segments so each chunk carries
  // a sourceSegmentIndex for annotation-index translation.
  const engineChunks = useMemo(
    () => (featureOn && wordTimeline ? buildPauseChunks(wordTimeline.whisperSegments, segments) : []),
    [featureOn, wordTimeline, segments]
  );

  // Display rows: pause chunks in chunk mode (master ON + word timings), else the
  // original stored segments (byte-identical, exactly as before).
  const useChunks = featureOn && rowMode === 'chunks' && !!wordTimeline;
  const rows = useChunks ? engineChunks : segments;

  // Virtual-slow ("또박또박 느리게") playback engine. Gated on the master feature,
  // word timings, and the embed actually honoring sub-1x rates.
  const virtualEnabled = featureOn && hasWordTimeline && subRatesSupported && !!videoId;
  const gap = useGapExpandedPlayback({
    videoId,
    // The player knows the length even when the add flow couldn't store one;
    // without it the audio cache would prefetch windows past the end.
    videoDuration: player.duration || source?.youtube_data?.duration || 0,
    chunks: engineChunks,
    player,
    enabled: virtualEnabled,
  });

  // Transport facade: while virtual-slow is active, playback control routes to the
  // engine (which drives the muted video); otherwise straight to the player.
  const transportIsPlaying = gap.virtualActive ? gap.virtualIsPlaying : isPlaying;
  const transportPause = useCallback(() => {
    if (gap.virtualActive) gap.virtualPause(); else pauseVideo();
  }, [gap.virtualActive, gap.virtualPause, pauseVideo]);
  const transportPlay = useCallback(() => {
    if (gap.virtualActive) gap.virtualPlay(); else playVideo();
  }, [gap.virtualActive, gap.virtualPlay, playVideo]);

  // Play pressed in normal mode: the embed answers asynchronously (and often
  // through BUFFERING), so the button shows the request at once and keeps
  // showing it until the player has moved on from the state it was pressed in.
  const [playRequestedFrom, setPlayRequestedFrom] = useState(null);
  if (playRequestedFrom !== null && player.playerState !== playRequestedFrom
    && player.playerState !== YT_BUFFERING) {
    setPlayRequestedFrom(null);
  }
  // An embed that never starts (embedding turned off, or iOS refusing a first play
  // from script) must not leave the button saying 일시정지: the request gives up after
  // a few seconds in which the player neither plays nor buffers (a slow load keeps it),
  // or as soon as the player reports an error.
  const playerState = player.playerState;
  useEffect(() => {
    if (playRequestedFrom === null || playerState === YT_BUFFERING) return undefined;
    const timer = setTimeout(() => setPlayRequestedFrom(null), PLAY_REQUEST_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [playRequestedFrom, playerState]);
  const handlePlayerError = useCallback(() => setPlayRequestedFrom(null), []);
  // `scrubbing`: a timeline drag tick. Outside slow mode it seeks without
  // fetching ahead (the release makes one full seek); slow mode's seek is
  // already coalesced.
  const handleSeek = useCallback((t, opts) => {
    const isScrub = !!opts?.scrubbing;
    setScrubbing(isScrub);
    if (gap.virtualActive) gap.virtualSeek(t); else seekTo(t, !isScrub);
  }, [gap.virtualActive, gap.virtualSeek, seekTo]);

  // Tapping the (shielded) video in slow mode is its play/pause. 'loading'
  // counts as playing: the learner asked for playback and is waiting for it.
  const slowPlayingOrLoading = gap.virtualIsPlaying || gap.virtualState === 'loading';
  const toggleSlowPlayback = useCallback(() => {
    if (slowPlayingOrLoading) transportPause(); else transportPlay();
  }, [slowPlayingOrLoading, transportPause, transportPlay]);
  // Slow mode waits on audio at entry/seek ('loading') or mid-play (buffering).
  const slowWait = gap.virtualActive
    ? (gap.virtualState === 'loading' ? 'loading' : gap.virtualBuffering ? 'buffering' : null)
    : null;

  // The transport's play/pause: what the learner asked for, not only what the
  // embed reports this instant.
  const transportShowsPlaying = gap.virtualActive
    ? slowPlayingOrLoading
    : isPlaying || playRequestedFrom !== null;
  const toggleTransport = () => {
    if (gap.virtualActive) { toggleSlowPlayback(); return; }
    if (transportShowsPlaying) {
      setPlayRequestedFrom(null);
      pauseVideo();
    } else {
      setPlayRequestedFrom(player.playerState);
      playVideo();
    }
  };

  const handleSpeedClick = useCallback((speed) => {
    if (virtualEnabled && speed < 1 && !gap.virtualActive && !slowIntroSeen) {
      setSlowIntroSeen(true);
      markSlowIntroSeen();
      showStatus('소리는 원래 속도로, 단어 사이만 넓혀 또박또박 들려줘요.');
    }
    gap.requestRate(speed);
  }, [virtualEnabled, gap, slowIntroSeen, showStatus]);

  // Clock/flags the captions render from — engine content time only once the
  // engine is actually PLAYING (during 'loading' the video plays via native
  // ARMING and virtualTime hasn't ticked yet, so fall back to the video clock).
  const virtualClockLive = gap.virtualActive && gap.virtualState !== 'loading';
  const displayTime = virtualClockLive ? gap.virtualTime : currentTime;
  const displayIsPlaying = virtualClockLive ? gap.virtualIsPlaying : isPlaying;

  // Desktop keys: Space plays and pauses, ←/→ go to the previous / next caption line.
  // Never while typing, on Space/Enter meant for a button reached with the keyboard, or
  // while a menu, panel or dialog is open (the timeline slider keeps its arrows while it
  // was reached with the keyboard; after a drag they step lines again).
  const onPageKey = useEffectEvent((event) => {
    if (loading || !source || !mayTakeShortcut(event, { covered: hasOpenLayer() })) return;
    if (event.code === 'Space') {
      event.preventDefault();
      if (!event.repeat) toggleTransport();
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const time = lineStepTime(rows, displayTime, event.key === 'ArrowRight' ? 1 : -1);
      if (time === null) return;
      event.preventDefault();
      handleSeek(time);
    }
  });
  useEffect(() => {
    window.addEventListener('keydown', onPageKey);
    return () => window.removeEventListener('keydown', onPageKey);
  }, []);

  const focus = useMemo(() => {
    const annotation = focusId ? annotations.find(item => String(item.id) === focusId) : null;
    const rect = annotation ? safeJsonParse(annotation.selection_rect, null) : null;
    const time = [rect?.timestamp, rect?.sceneStart].find(Number.isFinite);
    return time === undefined ? null : { time, text: annotation.selected_text || '' };
  }, [focusId, annotations]);

  // Remember where playback is as it moves (throttled in useReadingPosition) and at
  // once on pause or the end. Declared before the restore below, so the commit that
  // restores never records the not-yet-moved start.
  const { note: notePosition, flush: flushPosition } = remembered;
  const videoDuration = player.duration || source?.youtube_data?.duration || source?.captions_data?.duration || 0;
  useEffect(() => {
    if (restoredBookmarkFor.current !== id) return;
    notePosition({ kind: 'video', time: displayTime, ...(videoDuration > 0 && { duration: videoDuration }) });
  }, [id, displayTime, videoDuration, notePosition]);
  useEffect(() => {
    if (!transportIsPlaying) flushPosition();
  }, [transportIsPlaying, flushPosition]);

  // A focused word opens its line. Home's bookmark opens the exact marked second;
  // ordinary opens use the latest spot and restart a finished video.
  const learnerStarted = transportIsPlaying || displayTime > 1;
  useEffect(() => {
    if (!player.isReady || String(source?.id) !== String(id) || restoredBookmarkFor.current === id) return;
    if (focusId && annotationsFor !== id) return;
    const duration = player.duration || source?.youtube_data?.duration;
    const seek = time => handleSeek(duration > 0 ? Math.min(time, duration) : time);
    const clearRequest = () => {
      if (focusId || resumeBookmark) setSearchParams(params => {
        params.delete('focus');
        if (resumeBookmark) params.delete('resume');
        return params;
      }, { replace: true });
    };
    if (focus) {
      restoredBookmarkFor.current = id;
      const row = rows.find(item => item.start <= focus.time && focus.time < item.end);
      seek(row ? row.start : focus.time);
      clearRequest();
      return;
    }
    const mark = resumeBookmark && !readingBookmark.ready
      ? navigationBookmark(handoff, user?.id, id) : readingBookmark.bookmark;
    const bookmark = videoBookmark(mark, duration);
    const exact = resumeBookmark && bookmark;
    if (!learnerStarted && (!readingBookmark.settled || (!exact && !remembered.ready))) return;
    restoredBookmarkFor.current = id;
    clearRequest();
    if (learnerStarted) return;
    const target = exact || resumeTarget(latestPosition(bookmark, remembered.position));
    if (target?.kind === 'video') seek(target.time);
  }, [id, source?.id, source?.youtube_data?.duration, readingBookmark.settled, readingBookmark.ready, readingBookmark.bookmark,
    remembered.ready, remembered.position, focus, focusId, resumeBookmark, handoff, user?.id, annotationsFor, learnerStarted, rows, player.isReady,
    player.duration, handleSeek, setSearchParams]);

  // Press start → pause playback (engine or video) only if playing. Captions
  // call it from a long-press timer, so it reads the transport at call time
  // (through a ref), not from the render the press began in.
  const transportRef = useRef({ isPlaying: false, pause: () => {} });
  useEffect(() => {
    transportRef.current = { isPlaying: transportIsPlaying, pause: transportPause };
  });
  const handlePressStart = useCallback(() => {
    const transport = transportRef.current;
    wasPlayingRef.current = transport.isPlaying;
    if (transport.isPlaying) transport.pause();
  }, []);

  // The first video's captions: one note above the list on what a tap and a long
  // press do, until it is closed or a caption is pressed. It sits in the list's flow, so
  // it leaves only once that press is over (the finger lifted, or the menu it opened
  // closed): the line under the finger never jumps while it is held.
  const captionHint = useFirstHint(HINT_IDS.CAPTIONS, rows.length > 0);
  const { done: finishCaptionHint } = captionHint;
  const captionHintUsed = useRef(false);
  const handleCaptionPressStart = useCallback(() => {
    captionHintUsed.current = true;
    handlePressStart();
  }, [handlePressStart]);

  // Short tap or drag cancel (no menu opened) → resume playback
  const handlePressEndNoMenu = useCallback(() => {
    if (captionHintUsed.current) finishCaptionHint();
    if (wasPlayingRef.current) {
      transportPlay();
      wasPlayingRef.current = false;
    }
  }, [transportPlay, finishCaptionHint]);

  // CaptionLine passes the DISPLAY row index. Translate it to the STORED-segment
  // index (chunk rows carry sourceSegmentIndex; cue rows are 1:1) and capture the
  // row's authoritative scene bounds, so saved annotations stay valid even though
  // the visible rows are derived chunks. See useSceneBounds / annotation save path.
  const rowScene = useCallback((rowIndex) => {
    const row = rows[rowIndex];
    return {
      storedIndex: row?.sourceSegmentIndex ?? rowIndex,
      sceneStart: typeof row?.start === 'number' ? row.start : null,
      sceneEnd: typeof row?.end === 'number' ? row.end : null,
      text: row?.text,
    };
  }, [rows]);

  // Word long-press → vocab search
  const handleWordLongPress = useCallback((word, rect, rowIndex, wordIdx, timestamp, anchorEl) => {
    if (!word) return;
    let existing = findExistingAnnotation(word);
    if (!existing) {
      // The word was just deleted and its undo window is still open: opening it again takes
      // the delete back (as 되돌리기 would), so it opens as saved with its review card, rather
      // than offering a second save of a row that is about to go.
      const waiting = savedWordsOf([...pendingDeletesRef.current.values()]).get(word.toLowerCase());
      if (waiting && removeUndoably.undo(`annotation:${waiting.id}`)) existing = waiting;
    }
    const scene = rowScene(rowIndex);

    const anchor = computeMenuAnchor(rect, 240);
    setWordAnchorEl(anchorEl || null);
    setSelectedWord(word);
    setIsGrammarMode(false);
    setWordPosition({ x: anchor.x, y: anchor.y });
    setMenuPlacement(anchor.placement);
    setSelectedSegmentIndex(scene.storedIndex);
    setSelectedRowIndex(rowIndex);
    setSelectedSceneStart(scene.sceneStart);
    setSelectedSceneEnd(scene.sceneEnd);
    setSelectedWordIndex(wordIdx);
    setSelectedTimestamp(timestamp);
    setExistingAnnotationForWord(existing || null);
  }, [findExistingAnnotation, computeMenuAnchor, rowScene, removeUndoably]);

  // Line long-press → grammar search
  const handleLineLongPress = useCallback((sentenceText, rect, rowIndex, timestamp, anchorEl) => {
    if (!sentenceText) return;
    const scene = rowScene(rowIndex);

    const anchor = computeMenuAnchor(rect, 340);
    setWordAnchorEl(anchorEl || null);
    setSelectedWord(sentenceText);
    setIsGrammarMode(true);
    setWordPosition({ x: anchor.x, y: anchor.y });
    setMenuPlacement(anchor.placement);
    setSelectedSegmentIndex(scene.storedIndex);
    setSelectedRowIndex(rowIndex);
    setSelectedSceneStart(scene.sceneStart);
    setSelectedSceneEnd(scene.sceneEnd);
    setSelectedWordIndex(null);
    setSelectedTimestamp(timestamp);
    setExistingAnnotationForWord(null);
  }, [computeMenuAnchor, rowScene]);

  const closeWordModal = useCallback(() => {
    if (captionHintUsed.current) finishCaptionHint();
    setSelectedWord(null);
    setWordPosition(null);
    setWordAnchorEl(null);
    setSelectedSegmentIndex(null);
    setSelectedRowIndex(null);
    setSelectedWordIndex(null);
    setSelectedTimestamp(null);
    setSelectedSceneStart(null);
    setSelectedSceneEnd(null);
    setExistingAnnotationForWord(null);
    setIsGrammarMode(false);

    // Resume playback if it was playing before
    if (wasPlayingRef.current) {
      transportPlay();
      wasPlayingRef.current = false;
    }
  }, [transportPlay, finishCaptionHint]);

  // The lookup/grammar hooks await the insert and hand back the persisted row
  // (real id), so it can go straight into the list.
  const handleWordSaved = useCallback((saved) => {
    if (!saved) return;
    setAnnotations(prev => (prev.some(a => a.id === saved.id) ? prev : [...prev, saved]));
  }, []);

  // Deleting a saved word from its menu: it disappears at once and "되돌리기" brings it
  // back; the server delete runs once that window closes (same as the PDF/image viewer).
  const handleWordDeleted = useCallback(() => {
    const target = existingAnnotationForWord;
    if (!target) return;
    closeWordModal();
    removeUndoably({
      key: `annotation:${target.id}`,
      message: '단어를 삭제했어요',
      failMessage: '단어를 지우지 못했어요. 다시 시도해 주세요.',
      hide: () => {
        pendingDeletesRef.current.set(target.id, target);
        markAnnotationDeletesPending([target.id], true);
        setAnnotations(prev => withoutRow(prev, target.id));
      },
      restore: () => {
        pendingDeletesRef.current.delete(target.id);
        markAnnotationDeletesPending([target.id], false);
        setAnnotations(prev => withRow(prev, target));
      },
      commit: async () => {
        try {
          await deleteAnnotation(target.id);
        } finally {
          pendingDeletesRef.current.delete(target.id);
        }
      },
    });
  }, [existingAnnotationForWord, closeWordModal, removeUndoably]);

  // Deleting a source cannot be undone: ask once in the app's own sheet; a retry from the
  // status line after a failure does not ask again.
  const handleDelete = async ({ confirmed = false } = {}) => {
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
    } catch (error) {
      setDeleting(false);
      toast.show({
        tone: 'error',
        message: userFacingMessage(error, { fallback: '삭제하지 못했어요. 다시 시도해 주세요.' }),
        action: { label: '다시 시도', onClick: () => handleDelete({ confirmed: true }) },
      });
    }
  };

  const { currentSegmentIndex } = useCaptionSync(segments, currentTime);

  // Chat integration. Rather than the full transcript on every turn, send the
  // captions around the playback position plus timestamped samples spread over
  // the whole video, built when a message is sent.
  const getChatContext = useCallback(
    () => buildCaptionContext(segments, currentSegmentIndex, { stamp: formatTime }),
    [segments, currentSegmentIndex],
  );

  const chatHook = useChat({ sourceId: id, sourceContext: getChatContext, topicTitle: source?.title || '', citationStyle: 'timestamp' });

  // Auto-pause video when chat panel opens
  const chatWasPlayingRef = useRef(false);
  useEffect(() => {
    if (chatHook.showPanel) {
      chatWasPlayingRef.current = transportIsPlaying;
      transportPause();
    } else {
      if (chatWasPlayingRef.current) {
        transportPlay();
        chatWasPlayingRef.current = false;
      }
    }
  }, [chatHook.showPanel]);

  const opts = {
    height: '100%',
    width: '100%',
    playerVars: {
      autoplay: 0, modestbranding: 1, rel: 0, playsinline: 1,
      ...(!segments.length && { cc_load_policy: 1, cc_lang_pref: 'en' }),
    },
  };

  // The viewer's own layout while the video row loads (title and still from Home when it has
  // them), with a back button that already works.
  if (loading) return <VideoViewerSkeleton id={id} layout={effectiveLayout} />;

  if (error || !source) {
    return (
      <div className="youtube-viewer">
        <ViewerHeader title={source?.title} />
        <div className="youtube-viewer-error">
          <p role="alert">{error || '자료를 찾지 못했어요'}</p>
          {error && (
            <button type="button" onClick={() => setReloadKey(k => k + 1)}>다시 시도</button>
          )}
        </div>
      </div>
    );
  }

  // One status slot under the transport: slow mode's fallback notice first,
  // then local status, then the (delayed) wait line. Bookmark results use the status line.
  const slotNotice = gap.virtualNotice || statusNotice;

  // ⋯ menu entries this page owns (the transport adds slower speeds and the
  // bookmark itself). Destructive last.
  const menuSections = [
    {
      label: '자막',
      items: [
        featureOn && hasWordTimeline && {
          key: 'row-mode',
          label: '호흡 단위로 나누기',
          meta: '말이 쉬는 곳마다 줄을 나눠요',
          kind: 'check',
          checked: rowMode === 'chunks',
          onSelect: () => {
            const next = rowMode === 'chunks' ? 'cues' : 'chunks';
            setRowMode(next);
            setSetting(SETTINGS_KEYS.CAPTION_ROW_MODE, next);
          },
        },
        canSide && {
          key: 'layout-right', label: '자막을 오른쪽에', kind: 'radio',
          checked: layout === 'right', onSelect: () => setLayout('right'),
        },
        canSide && {
          key: 'layout-bottom', label: '자막을 아래에', kind: 'radio',
          checked: layout !== 'right', onSelect: () => setLayout('bottom'),
        },
      ].filter(Boolean),
    },
    {
      label: '자료',
      items: [{
        key: 'delete', label: deleting ? '삭제 중…' : '이 자료 삭제', tone: 'danger',
        disabled: deleting, onSelect: () => handleDelete(),
      }],
    },
  ];

  return (
    <div className="youtube-viewer">
      <ViewerHeader title={source.title} />

      <div className={`youtube-content layout-${effectiveLayout}`} ref={containerRef}>
        <div
          className={`youtube-player-container${playerHeight !== null ? ' sized' : ''}`}
          style={{
            ...(playerHeight !== null && { '--player-height': `${playerHeight}%` }),
            '--player-width': `${playerWidth}%`,
          }}
        >
          {instagram && <InstagramPlayer media={instagram} title={source.title} segments={segments}
            onReady={onReady} onStateChange={onStateChange} onEnd={onEnd}
            onPlaybackRateChange={onPlaybackRateChange} onTimeChange={player.onTimeChange}
            onUnavailable={player.onUnavailable} />}
          {videoId && (
            <YouTube
              videoId={videoId}
              opts={opts}
              onReady={onReady}
              onStateChange={onStateChange}
              onEnd={onEnd}
              onPlaybackRateChange={onPlaybackRateChange}
              onError={handlePlayerError}
              className="youtube-player"
            />
          )}
          {/* While virtual-slow is active the video is muted and engine-driven.
              A transparent overlay blocks the embed's own controls, whose tap
              would auto-unmute the player (double audio), and is itself the
              play/pause control, so playback can always be stopped and restarted
              (e.g. after the screen locked) without leaving slow mode. */}
          {gap.virtualActive && (
            <button
              type="button"
              className={`virtual-slow-overlay${slowPlayingOrLoading ? '' : ' is-paused'}`}
              aria-label={slowPlayingOrLoading ? '일시정지' : '재생'}
              onClick={toggleSlowPlayback}
            >
              {!slowPlayingOrLoading && (
                <span className="virtual-slow-play" aria-hidden="true">
                  <svg width="20" height="20" viewBox="0 0 20 20"><path d="M6 3.5v13l11-6.5z" fill="currentColor" /></svg>
                </span>
              )}
            </button>
          )}
        </div>

        {/* 영상/자막 크기 조절 핸들. 오른쪽 배치=세로 구분선(좌우 드래그),
            하단 배치=가로 구분선(위아래 드래그). */}
        <div
          className={`resize-handle ${isDragging ? 'dragging' : ''}`}
          onMouseDown={handleDragStart}
          onTouchStart={handleDragStart}
        >
          <div className="resize-handle-bar" />
        </div>

        <div className="youtube-side">
        <VideoTransport
          currentTime={displayTime}
          duration={videoDuration}
          onSeek={handleSeek}
          reading={{ ...readingBookmark, bookmark: videoBookmark(readingBookmark.bookmark, videoDuration) }}
          playing={transportShowsPlaying}
          waiting={!!slowWait}
          onTogglePlay={toggleTransport}
          speeds={PLAYBACK_SPEEDS}
          rate={playbackRate}
          rateLoading={!!slowWait}
          onRate={handleSpeedClick}
          speedTitle={virtualEnabled ? slowSpeedTitle : undefined}
          menuSections={menuSections}
        />
        {slotNotice
          ? <p className="virtual-slow-notice" role="status">{slotNotice}</p>
          : slowWait && <SlowLoadingNotice key={slowWait} kind={slowWait} />}

        {featureOn && source.type === 'youtube' && !hasWordTimeline && !upgradeDismissed && (
          <WhisperUpgradeBanner
            upgrade={upgrade}
            durationSec={source.youtube_data?.duration || 0}
            onDismiss={() => setUpgradeDismissed(true)}
          />
        )}

        {isGemini && (source.captions_data.timingVersion ?? 0) < GEMINI_TIMING_VERSION && videoDuration > 0 &&
          <GeminiCaptionRepair source={source} duration={videoDuration} onSaved={setSource} />}

        <div className="captions-container">
          {captionHint.shown && (
            <FirstHint
              className="above-captions"
              lines={captionHintLines({ pointer: prefersPointerHints() })}
              onClose={finishCaptionHint}
            />
          )}
          {instagram && !segments.length ? <InstagramCaptionButton sourceId={id} url={instagram.canonicalUrl}
            onSaved={captions => setSource(current => ({ ...current, captions_data: captions }))} /> : <CaptionDisplay
            // Remount on source change, row-mode toggle, AND a mid-session
            // upgrade flipping chunks on (useChunks), so the index-keyed
            // caption-translation state starts clean and never serves a wrong row.
            key={`${id}:${rowMode}:${useChunks}:${source.captions_data?.timingVersion || 0}`}
            segments={rows}
            sentenceTiming={(isGemini || !!instagram) && !useChunks}
            currentTime={displayTime}
            isPlaying={displayIsPlaying}
            // Normal mode's clock is a 200ms poll, so the word highlight
            // projects between polls; slow mode's engine clock ticks finely and
            // doesn't advance linearly (gaps are stretched), so it is used as is.
            clockRate={gap.virtualActive ? undefined : playbackRate}
            scrubbing={scrubbing}
            onSeek={handleSeek}
            onWordLongPress={handleWordLongPress}
            onLineLongPress={handleLineLongPress}
            onPressStart={handleCaptionPressStart}
            onPressEndNoMenu={handlePressEndNoMenu}
            savedWords={savedWordMap}
            focus={focusShown ? null : focus}
            onFocusShown={markFocusShown}
            showTranslation={showCaptionTranslation}
            translationLang={translationLangCode}
          />}
        </div>
        </div>
      </div>

      <WordQuickMenu
        isOpen={!!selectedWord}
        position={wordPosition}
        placement={menuPlacement}
        anchorEl={wordAnchorEl}
        word={selectedWord}
        isGrammarMode={isGrammarMode}
        sourceId={id}
        sourceType={instagram ? 'instagram' : 'youtube'}
        segmentIndex={selectedSegmentIndex}
        wordIndex={selectedWordIndex}
        timestamp={selectedTimestamp}
        sceneStart={selectedSceneStart}
        sceneEnd={selectedSceneEnd}
        // Sentence = the tapped DISPLAY row's text (the chunk the user studied),
        // not the stored cue — this string is persisted onto the saved card.
        sentence={rows?.[selectedRowIndex]?.text}
        existingAnnotation={existingAnnotationForWord}
        onClose={closeWordModal}
        onSaved={handleWordSaved}
        onDeleted={handleWordDeleted}
      />

      <ChatPanel chat={chatHook} sourceTitle={source?.title} />

    </div>
  );
}
