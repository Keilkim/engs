import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import ChatLog from '../containers/chat-log/ChatLog';
import WordQuickMenu from './modals/WordQuickMenu';
import { speakText, stopSpeaking, preloadVoices } from '../utils/tts';
import { getSetting, SETTINGS_KEYS, LEVEL_OPTIONS } from '../services/settings';
import { useVoiceInput } from '../hooks';
import { useDismissable } from '../hooks/useDismissable';
import usePageHidden from '../hooks/usePageHidden';
import { DustPuffs } from './BuddyLoader';
import { withoutCutOffNote } from '../services/ai/cutOffNote';
import { UNDO_WINDOW_MS } from '../services/deferredCommit';
import { useToast } from './feedback';

// Sheet drag (Apple's sheet feel: 1:1 tracking, momentum projection, a
// damped spring back). Velocities are px/s.
const DECELERATION = 0.99;
const project = (velocity) => (velocity / 1000) * DECELERATION / (1 - DECELERATION);
// Past the top the sheet stretches with resistance instead of lifting freely.
const rubberBand = (distance, dimension) => (1 - 1 / ((distance * 0.55) / dimension + 1)) * dimension;
const SHEET_SPRING = { damping: 0.8, response: 0.3 };
// Fallback in case transitionend never arrives (tab hidden, transition skipped).
const SHEET_EXIT_MS = 320;

const prefersReducedMotion = () => typeof window !== 'undefined'
  && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// Mobile Safari only lets speech start from a tap: a silent utterance inside the tap that
// begins (or, after the page was away, resumes) the voice conversation keeps the AI's voice allowed.
const unlockSpeech = () => {
  if (typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') return;
  const unlock = new SpeechSynthesisUtterance('');
  unlock.volume = 0;
  window.speechSynthesis.speak(unlock);
};

/**
 * Shared ChatPanel component for Viewer and YouTubeViewer
 * Supports both text chat and conversational voice mode
 */
export default function ChatPanel({ chat, sourceTitle }) {
  const {
    messages,
    loading,
    streamingText,
    showPanel,
    setShowPanel,
    handleSend,
    handleClear,
    undoClear,
    holdClear,
    clearPending,
    refreshHistory,
  } = chat;
  const toast = useToast();
  const clearToastRef = useRef(null);

  const [input, setInput] = useState('');
  const [conversationMode, setConversationMode] = useState(false);
  const [speechRate, setSpeechRate] = useState(() => {
    const saved = localStorage.getItem('chat_speech_rate');
    return saved ? parseFloat(saved) : 1.0;
  });
  const [speaking, setSpeaking] = useState(false);
  const [conversationPaused, setConversationPaused] = useState(false);
  // Paused because the page was hidden (not for a word lookup): waits for a tap to go on.
  const [pausedAway, setPausedAway] = useState(false);
  // Word quick menu state
  const [selectedWord, setSelectedWord] = useState(null);
  const [wordPosition, setWordPosition] = useState(null);
  const [wordAnchorEl, setWordAnchorEl] = useState(null);
  const [selectedSentence, setSelectedSentence] = useState(null);
  const [isGrammarMode, setIsGrammarMode] = useState(false);
  const inputRef = useRef(null);
  const overlayRef = useRef(null);
  const dragRef = useRef(null);
  const springRef = useRef(null);
  // Sheet lifecycle: mounted while open AND while it slides away.
  // 'entering' paints the off-screen pose; 'open' rests at transform:none (a
  // resting transform would become the containing block for the fixed word
  // menu inside); 'closing' slides out, then unmounts.
  const [sheet, setSheet] = useState(showPanel ? 'open' : 'closed');
  if (showPanel && (sheet === 'closed' || sheet === 'closing')) {
    // Reopening mid-exit retargets from wherever the sheet is.
    setSheet(sheet === 'closed' ? 'entering' : 'open');
  } else if (!showPanel && (sheet === 'open' || sheet === 'entering')) {
    setSheet('closing');
  }
  const prevStreamingRef = useRef('');
  const conversationModeRef = useRef(false);
  const conversationPausedRef = useRef(false);
  const loadingRef = useRef(false);
  const speakingRef = useRef(false);
  const isListeningRef = useRef(false);
  const prevLoadingRef = useRef(false);
  const spokeThisTurnRef = useRef(false);
  const speechRateRef = useRef(speechRate);
  const stopListeningQuietRef = useRef(null);
  // Track every pending setTimeout so we can clear them all on unmount.
  const timeoutsRef = useRef(new Set());
  const fallbackTimerRef = useRef(null);

  // Keep refs in sync
  useEffect(() => { conversationModeRef.current = conversationMode; }, [conversationMode]);
  useEffect(() => { conversationPausedRef.current = conversationPaused; }, [conversationPaused]);
  useEffect(() => { loadingRef.current = loading; }, [loading]);
  useEffect(() => { speakingRef.current = speaking; }, [speaking]);
  useEffect(() => { speechRateRef.current = speechRate; }, [speechRate]);

  // Managed timers: register every timeout so it can be cancelled on unmount.
  const managedSetTimeout = useCallback((fn, ms) => {
    const id = setTimeout(() => {
      timeoutsRef.current.delete(id);
      fn();
    }, ms);
    timeoutsRef.current.add(id);
    return id;
  }, []);
  const clearAllTimers = useCallback(() => {
    timeoutsRef.current.forEach(clearTimeout);
    timeoutsRef.current.clear();
    fallbackTimerRef.current = null;
  }, []);

  // Auto-send callback for voice input - stop listening quietly, force English.
  // Returns whether the text was actually dispatched (so useVoiceInput knows
  // whether to clear its buffer or keep the speech for a retry).
  const handleAutoSend = useCallback((text) => {
    if (text.trim() && !loadingRef.current) {
      stopListeningQuietRef.current?.();
      handleSend(text, { languageOverride: 'English', conversationMode: true });
      return true;
    }
    return false;
  }, [handleSend]);

  // Voice input with auto-send
  const {
    isListening,
    transcript,
    interimText,
    isSupported: voiceSupported,
    startListening,
    stopListening,
    stopListeningQuiet,
    clearTranscript,
  } = useVoiceInput({ onAutoSend: handleAutoSend });

  // Keep refs in sync
  useEffect(() => { stopListeningQuietRef.current = stopListeningQuiet; }, [stopListeningQuiet]);
  useEffect(() => { isListeningRef.current = isListening; }, [isListening]);

  const level = getSetting(SETTINGS_KEYS.ENGLISH_LEVEL, 'intermediate');
  const levelLabel = LEVEL_OPTIONS.find(o => o.value === level)?.label || level;

  // Preload TTS voices on mount
  useEffect(() => {
    preloadVoices();
  }, []);

  // Auto-resume listening after TTS finishes in conversation mode
  const resumeListeningAfterTts = useCallback(() => {
    setSpeaking(false);
    if (conversationModeRef.current && !conversationPausedRef.current) {
      // Small delay before resuming listening
      managedSetTimeout(() => {
        if (conversationModeRef.current && !conversationPausedRef.current) {
          startListening();
        }
      }, 500);
    }
  }, [startListening, managedSetTimeout]);

  // TTS for AI responses - auto-speak in conversation mode
  useEffect(() => {
    if (!conversationMode) { prevStreamingRef.current = streamingText; return; }

    // When streaming finishes (streamingText becomes empty and we have a new message)
    if (prevStreamingRef.current && !streamingText) {
      const lastMsg = messages[messages.length - 1];
      // A local error notice is Korean UI text, not the tutor's English reply;
      // the loading-recovery effect below reopens the mic instead.
      // A paused conversation (a word lookup, or the page hidden) stays quiet.
      if (lastMsg?.role === 'assistant' && !lastMsg.local && !conversationPausedRef.current) {
        // Mark that TTS is handling resume this turn so the loading-recovery
        // effect below doesn't also restart the mic (double startListening).
        spokeThisTurnRef.current = true;
        let ttsStarted = false;
        speakText(withoutCutOffNote(lastMsg.message), {
          rate: speechRateRef.current,
          onStart: () => {
            ttsStarted = true;
            // TTS actually started → cancel the fallback so it can't re-open the
            // mic under the AI's voice (echo → self-conversation loop).
            if (fallbackTimerRef.current != null) {
              clearTimeout(fallbackTimerRef.current);
              timeoutsRef.current.delete(fallbackTimerRef.current);
              fallbackTimerRef.current = null;
            }
            setSpeaking(true);
          },
          onEnd: resumeListeningAfterTts,
          onError: resumeListeningAfterTts,
        });
        // Fallback: if TTS doesn't start within 2s (e.g. mobile Safari blocks),
        // resume listening — but only when the synth isn't actually speaking or
        // pending, so we don't capture the AI's own audio.
        fallbackTimerRef.current = managedSetTimeout(() => {
          fallbackTimerRef.current = null;
          if (!ttsStarted && conversationModeRef.current && !conversationPausedRef.current
              && !window.speechSynthesis?.speaking && !window.speechSynthesis?.pending) {
            resumeListeningAfterTts();
          }
        }, 2000);
      }
    }
    prevStreamingRef.current = streamingText;
  }, [streamingText, messages, conversationMode, resumeListeningAfterTts, managedSetTimeout]);

  // Recover conversation mode if a stream fails before producing any text.
  // In that case the TTS effect never runs (nothing to speak) and the mic would
  // otherwise stay off forever. When loading finishes and nothing is speaking or
  // listening, resume listening.
  useEffect(() => {
    if (!conversationMode) { prevLoadingRef.current = loading; return; }
    const wasLoading = prevLoadingRef.current;
    prevLoadingRef.current = loading;

    // New turn beginning → reset the "TTS spoke" flag.
    if (!wasLoading && loading) {
      spokeThisTurnRef.current = false;
    }

    if (wasLoading && !loading && conversationModeRef.current && !conversationPausedRef.current) {
      managedSetTimeout(() => {
        // Only take over when TTS never ran this turn (stream failed before any
        // text) and nothing is already speaking or listening.
        if (!spokeThisTurnRef.current
            && conversationModeRef.current && !conversationPausedRef.current
            && !speakingRef.current && !isListeningRef.current
            && !window.speechSynthesis?.speaking && !window.speechSynthesis?.pending) {
          startListening();
        }
      }, 700);
    }
  }, [loading, conversationMode, startListening, managedSetTimeout]);

  // Cleanup on unmount: stop any speech and cancel all pending timers so a
  // detached closure can't restart the mic or keep speaking after navigation.
  useEffect(() => () => {
    stopSpeaking();
    clearAllTimers();
  }, [clearAllTimers]);

  // Start/stop conversation mode
  const toggleConversationMode = useCallback(() => {
    if (conversationMode) {
      // Stop everything
      stopListening();
      stopSpeaking();
      setSpeaking(false);
      setConversationMode(false);
      setConversationPaused(false);
      conversationPausedRef.current = false;
      setPausedAway(false);
    } else {
      // Start conversation mode - unlock audio with silent utterance (mobile Safari)
      unlockSpeech();
      preloadVoices();
      setConversationMode(true);
      startListening();
    }
  }, [conversationMode, startListening, stopListening]);

  const handleSpeedChange = useCallback((rate) => {
    setSpeechRate(rate);
    localStorage.setItem('chat_speech_rate', rate.toString());
  }, []);

  // The field stays editable while an answer streams (disabling it would blur
  // it and drop the phone keyboard), so a draft is only sent once the answer
  // is done; until then Enter keeps it in the box.
  const handleSubmit = useCallback(() => {
    if (!input.trim() || loading) return;
    handleSend(input);
    setInput('');
    clearTranscript();
    inputRef.current?.focus({ preventScroll: true });
  }, [input, loading, handleSend, clearTranscript]);

  const handleKeyDown = useCallback((e) => {
    // Enter that confirms a Korean/Japanese IME syllable is not a send.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  }, [handleSubmit]);

  const handleStopSpeaking = useCallback(() => {
    stopSpeaking();
    setSpeaking(false);
  }, []);

  // Clearing hides the conversation behind a "되돌리기" line; the server delete
  // runs only when that window closes (see chatSession).
  const handleClearChat = useCallback(() => {
    if (!handleClear()) return;
    stopSpeaking();
    setSpeaking(false);
    clearToastRef.current = toast.show({
      message: '대화를 지웠어요',
      action: { label: '되돌리기', onClick: () => undoClear?.(), undo: true },
      duration: UNDO_WINDOW_MS,
      onHold: on => holdClear?.(on),
      key: 'chat-clear',
    });
  }, [handleClear, undoClear, holdClear, toast]);

  // Once the clear commits (or is undone), its line can no longer offer an undo.
  useEffect(() => {
    if (clearPending || clearToastRef.current == null) return;
    toast.dismiss(clearToastRef.current);
    clearToastRef.current = null;
  }, [clearPending, toast]);

  // Leaving the source (or switching session) makes the clear final, so its line goes with
  // the panel: the toast lives above the router and would otherwise offer a dead undo.
  useEffect(() => () => {
    if (clearToastRef.current == null) return;
    toast.dismiss(clearToastRef.current);
    clearToastRef.current = null;
  }, [toast, undoClear]);

  const handleClose = useCallback(() => {
    setShowPanel(false);
    stopSpeaking();
    stopListening();
    setConversationMode(false);
    setSpeaking(false);
    setConversationPaused(false);
    conversationPausedRef.current = false;
    setPausedAway(false);
  }, [setShowPanel, stopListening]);

  // Escape closes the sheet when it is the top-most surface (a word menu opened
  // inside it closes first).
  useDismissable(showPanel, handleClose);

  // Enter: commit the off-screen pose, then move to rest so the slide runs.
  useLayoutEffect(() => {
    if (sheet !== 'entering') return;
    overlayRef.current?.getBoundingClientRect();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Start the enter transition before paint.
    setSheet('open');
  }, [sheet]);

  // Exit: unmount once the slide (or the reduced-motion fade) has finished.
  useEffect(() => {
    if (sheet !== 'closing') return undefined;
    // A spring still settling would fight the slide-out; the slide picks up
    // from wherever the spring left the sheet.
    if (springRef.current) {
      cancelAnimationFrame(springRef.current.frame);
      springRef.current = null;
      if (overlayRef.current) {
        overlayRef.current.style.transform = '';
        overlayRef.current.style.transition = '';
      }
    }
    const timer = setTimeout(() => setSheet((s) => (s === 'closing' ? 'closed' : s)), SHEET_EXIT_MS);
    return () => clearTimeout(timer);
  }, [sheet]);

  const handleSheetTransitionEnd = useCallback((e) => {
    if (e.target !== e.currentTarget) return;
    setSheet((s) => (s === 'closing' ? 'closed' : s));
  }, []);

  // Keep the sheet above the on-screen keyboard: the visual viewport shrinks
  // (and on iOS scrolls) when it opens, while this fixed sheet is laid out
  // against the layout viewport. Written straight to the element, no renders.
  const sheetMounted = sheet !== 'closed';
  useEffect(() => {
    const vv = window.visualViewport;
    const el = overlayRef.current;
    if (!sheetMounted || !vv || !el) return undefined;
    const sync = () => {
      const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      el.style.setProperty('--kb-inset', `${inset}px`);
      el.style.setProperty('--vv-h', `${vv.height}px`);
      el.classList.toggle('kb-open', inset > 0);
    };
    sync();
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
    };
  }, [sheetMounted]);

  const stopSpring = useCallback(() => {
    if (springRef.current) cancelAnimationFrame(springRef.current.frame);
    springRef.current = null;
  }, []);

  useEffect(() => stopSpring, [stopSpring]);

  // Spring the sheet back to rest from `from` px carrying `velocity` px/s.
  const springBack = useCallback((from, velocity) => {
    const el = overlayRef.current;
    if (!el) return;
    if (prefersReducedMotion()) {
      el.style.transform = '';
      el.style.transition = '';
      return;
    }
    const { damping, response } = SHEET_SPRING;
    const stiffness = (2 * Math.PI / response) ** 2;
    const friction = (4 * Math.PI * damping) / response;
    let x = from;
    let v = velocity;
    let last = performance.now();
    const step = (now) => {
      const dt = Math.min(0.032, (now - last) / 1000);
      last = now;
      v += (-stiffness * x - friction * v) * dt;
      x += v * dt;
      if (Math.abs(x) < 0.5 && Math.abs(v) < 20) {
        springRef.current = null;
        el.style.transform = '';
        el.style.transition = '';
        return;
      }
      el.style.transform = `translateY(${x}px)`;
      springRef.current = { frame: requestAnimationFrame(step), x: () => x };
    };
    springRef.current = { frame: requestAnimationFrame(step), x: () => x };
  }, []);

  // Drag-to-dismiss from the grabber and the header's empty area.
  const handleSheetPointerDown = useCallback((e) => {
    if (e.button !== 0 || e.target.closest('button, select, a, input, textarea')) return;
    const el = overlayRef.current;
    if (!el) return;
    // Grab a sheet that is still springing back from where it is now.
    const current = springRef.current ? springRef.current.x() : 0;
    stopSpring();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragRef.current = {
      id: e.pointerId,
      startY: e.clientY - current,
      offset: current,
      height: el.offsetHeight,
      moved: false,
      samples: [{ y: e.clientY, t: e.timeStamp }],
    };
  }, [stopSpring]);

  const handleSheetPointerMove = useCallback((e) => {
    const drag = dragRef.current;
    const el = overlayRef.current;
    if (!drag || drag.id !== e.pointerId || !el) return;
    const raw = e.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.abs(raw - drag.offset) < 4) return;
      drag.moved = true;
      inputRef.current?.blur();
      el.style.transition = 'none';
    }
    drag.offset = raw >= 0 ? raw : -rubberBand(-raw, drag.height);
    el.style.transform = `translateY(${drag.offset}px)`;
    drag.samples.push({ y: e.clientY, t: e.timeStamp });
    if (drag.samples.length > 6) drag.samples.shift();
  }, []);

  const handleSheetPointerUp = useCallback((e) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== e.pointerId) return;
    dragRef.current = null;
    if (!drag.moved) {
      if (drag.offset) springBack(drag.offset, 0);
      return;
    }
    const recent = drag.samples.filter((s) => e.timeStamp - s.t < 100);
    const first = recent[0] || drag.samples[0];
    const lastSample = drag.samples[drag.samples.length - 1];
    const dt = Math.max(1, lastSample.t - first.t);
    const velocity = e.type === 'pointercancel' ? 0 : ((lastSample.y - first.y) / dt) * 1000;
    const el = overlayRef.current;
    if (drag.offset + project(velocity) > 0.4 * drag.height) {
      // Hand the current offset to the closing transition (it starts from here).
      if (el) {
        el.style.transition = '';
        el.style.transform = '';
      }
      handleClose();
      return;
    }
    springBack(drag.offset, velocity);
  }, [handleClose, springBack]);

  // Pause conversation (word lookup in progress)
  const pauseConversation = useCallback(() => {
    if (!conversationModeRef.current) return;
    setConversationPaused(true);
    conversationPausedRef.current = true;
    stopSpeaking();
    setSpeaking(false);
    stopListeningQuiet(); // Stop without auto-sending accumulated text
  }, [stopListeningQuiet]);

  // Resume conversation (word lookup closed)
  const resumeConversation = useCallback(() => {
    if (!conversationModeRef.current || !conversationPausedRef.current) return;
    setConversationPaused(false);
    conversationPausedRef.current = false;
    setPausedAway(false);
    managedSetTimeout(() => {
      if (conversationModeRef.current && !conversationPausedRef.current) {
        startListening();
      }
    }, 300);
  }, [startListening, managedSetTimeout]);

  // Away from the page (another app, a locked screen, leaving): the AI's voice and the
  // microphone stop at once, and half-said speech is dropped rather than sent. The
  // conversation waits for a tap on the status bar, so the mic never reopens unasked.
  usePageHidden(useCallback(() => {
    if (!conversationModeRef.current) return;
    pauseConversation();
    setPausedAway(true);
  }, [pauseConversation]));

  // Chat message word short press → vocabulary lookup
  const handleChatWordPress = useCallback((word, rect, sentence, anchorEl) => {
    if (!word) return;
    pauseConversation();
    setSelectedWord(word);
    setSelectedSentence(sentence || null);
    setIsGrammarMode(false);
    setWordPosition({ x: rect.left + rect.width / 2, y: rect.bottom + 8 });
    setWordAnchorEl(anchorEl || null);
  }, [pauseConversation]);

  // Chat message long press → grammar analysis
  const handleChatSentenceLongPress = useCallback((text, rect, anchorEl) => {
    if (!text) return;
    pauseConversation();
    setSelectedWord(text);
    setSelectedSentence(null);
    setIsGrammarMode(true);
    setWordPosition({ x: rect.left + rect.width / 2, y: rect.bottom + 8 });
    setWordAnchorEl(anchorEl || null);
  }, [pauseConversation]);

  // Close word modal → resume conversation
  const closeWordModal = useCallback(() => {
    setSelectedWord(null);
    setWordPosition(null);
    setWordAnchorEl(null);
    setSelectedSentence(null);
    setIsGrammarMode(false);
    resumeConversation();
  }, [resumeConversation]);

  // Press started but no menu opened (cancelled)
  const handlePressStart = useCallback(() => {
    pauseConversation();
  }, [pauseConversation]);

  const handlePressEndNoMenu = useCallback(() => {
    resumeConversation();
  }, [resumeConversation]);

  // Display text: show interim voice text while listening
  const displayText = isListening ? (interimText || transcript || '') : '';

  const SPEED_OPTIONS = [0.5, 0.75, 1.0, 1.25, 1.5];

  return (
    <>
      {/* Floating chat button */}
      {!showPanel && (
        <button
          className="chat-float-btn"
          onClick={() => setShowPanel(true)}
          aria-label="AI에게 물어보기"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
          </svg>
        </button>
      )}

      {/* Chat panel overlay */}
      {sheetMounted && (
        <div
          ref={overlayRef}
          className="chat-panel-overlay"
          data-state={sheet}
          onTransitionEnd={handleSheetTransitionEnd}
        >
          <div className="chat-panel">
            {/* Drag zone: the grabber plus the header's empty area */}
            <div
              className="chat-sheet-drag"
              onPointerDown={handleSheetPointerDown}
              onPointerMove={handleSheetPointerMove}
              onPointerUp={handleSheetPointerUp}
              onPointerCancel={handleSheetPointerUp}
            >
            <div className="chat-sheet-grabber" aria-hidden="true" />
            {/* Header */}
            <div className="chat-panel-header">
              <div className="chat-panel-header-left">
                <span className="chat-level-badge">{levelLabel}</span>
                {sourceTitle && (
                  <span className="chat-source-title" title={sourceTitle}>
                    {sourceTitle.length > 20 ? sourceTitle.slice(0, 20) + '...' : sourceTitle}
                  </span>
                )}
              </div>
              <div className="chat-panel-header-right">
                {/* Clear chat: kept apart from Close (the speed control sits between
                    them), and undoable for a few seconds. */}
                <button
                  className="chat-header-btn"
                  onClick={handleClearChat}
                  disabled={!messages.length && !streamingText}
                  title="대화 지우기"
                  aria-label="대화 지우기"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <polyline points="3 6 5 6 21 6"/>
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                  </svg>
                </button>

                {/* Speed control */}
                <select
                  className="chat-speed-select"
                  aria-label="읽어주기 속도"
                  value={speechRate}
                  onChange={(e) => handleSpeedChange(parseFloat(e.target.value))}
                >
                  {SPEED_OPTIONS.map(s => (
                    <option key={s} value={s}>{s}x</option>
                  ))}
                </select>

                {/* Close */}
                <button
                  className="chat-header-btn"
                  onClick={handleClose}
                  title="채팅 닫기"
                  aria-label="채팅 닫기"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <line x1="18" y1="6" x2="6" y2="18"/>
                    <line x1="6" y1="6" x2="18" y2="18"/>
                  </svg>
                </button>
              </div>
            </div>
            </div>

            {/* Conversation mode status bar */}
            {/* A button whenever a press does something (stop the voice, go on after
                being away), so it is reachable with the keyboard too. */}
            {conversationMode && (() => {
              const barClass = `chat-conversation-bar ${conversationPaused ? 'paused' : speaking ? 'speaking' : isListening ? 'listening' : loading ? 'thinking' : ''}`;
              if (conversationPaused && pausedAway) {
                return (
                  <button type="button" className={`${barClass} is-action`} onClick={() => { unlockSpeech(); resumeConversation(); }}>
                    잠깐 멈췄어요 · 눌러서 다시 이야기하기
                  </button>
                );
              }
              if (speaking && !conversationPaused) {
                return (
                  <button type="button" className={`${barClass} is-action`} onClick={handleStopSpeaking}>
                    AI가 말하는 중이에요 (눌러서 멈추기)
                  </button>
                );
              }
              return (
                <div className={barClass} role="status">
                  {conversationPaused
                    ? '잠깐 멈췄어요 · 단어를 찾고 있어요'
                    : isListening
                      ? (displayText || '듣고 있어요...')
                      : loading
                        ? <>생각하는 중이에요 <DustPuffs /></>
                        : '말해 보세요'}
                </div>
              );
            })()}

            {/* Messages */}
            <div className="chat-panel-messages">
              <ChatLog
                messages={messages}
                streamingText={streamingText}
                onScrapToggle={refreshHistory}
                interactive
                onWordPress={handleChatWordPress}
                onSentenceLongPress={handleChatSentenceLongPress}
                onPressStart={handlePressStart}
                onPressEndNoMenu={handlePressEndNoMenu}
              />
            </div>

            {/* Input area */}
            <div className="chat-panel-input">
              {/* Conversation mode toggle (big mic button) */}
              {voiceSupported && (
                <button
                  className={`chat-conversation-btn hit-44 ${conversationMode ? 'active' : ''}`}
                  onClick={toggleConversationMode}
                  title={conversationMode ? '음성 대화 끝내기' : '음성 대화 시작'}
                  aria-label={conversationMode ? '음성 대화 끝내기' : '음성 대화 시작'}
                  aria-pressed={conversationMode}
                >
                  {conversationMode ? (
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <rect x="6" y="6" width="12" height="12" rx="2"/>
                    </svg>
                  ) : (
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                      <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>
                      <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
                      <line x1="12" y1="19" x2="12" y2="23"/>
                      <line x1="8" y1="23" x2="16" y2="23"/>
                    </svg>
                  )}
                </button>
              )}

              <textarea
                ref={inputRef}
                className="chat-input-field"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={conversationMode ? '음성 대화 중이에요...' : '이 자료에 대해 물어보세요...'}
                rows={1}
                disabled={conversationMode}
              />

              {/* Send button */}
              <button
                className="chat-send-btn hit-44"
                aria-label={loading ? '답변 준비 중' : '메시지 보내기'}
                // Never take focus from the field, so the keyboard stays up.
                onPointerDown={(e) => e.preventDefault()}
                onClick={handleSubmit}
                disabled={!input.trim() || loading || conversationMode}
              >
                {loading ? (
                  <DustPuffs />
                ) : (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <line x1="22" y1="2" x2="11" y2="13"/>
                    <polygon points="22 2 15 22 11 13 2 9 22 2"/>
                  </svg>
                )}
              </button>
            </div>

            {/* Word/grammar lookup modal */}
            <WordQuickMenu
              isOpen={!!selectedWord}
              position={wordPosition}
              placement="below"
              anchorEl={wordAnchorEl}
              sentence={selectedSentence || undefined}
              word={selectedWord || ''}
              wordBbox={null}
              sentenceWords={null}
              sourceId={null}
              currentPage={null}
              existingAnnotation={null}
              isGrammarMode={isGrammarMode}
              containerRef={null}
              zoomScale={1}
              panOffset={null}
              onClose={closeWordModal}
              onSaved={null}
              onDeleted={null}
              sourceType="chat"
            />
          </div>
        </div>
      )}
    </>
  );
}
