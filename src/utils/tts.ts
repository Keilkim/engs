/**
 * Text-to-Speech utility for natural English pronunciation.
 * Uses Web Speech API with preferred high-quality voices. Inside the iOS app, when the
 * installed app has its speech plugin, the same calls use iOS speech instead
 * (src/native/speech.js, same callback contract); everywhere else nothing changes.
 */
import { isNativeSpeaking, nativeSpeechAvailable, speakNative, stopNativeSpeech } from '../native/index.js';

interface SpeakOptions {
  rate?: number;
  pitch?: number;
  volume?: number;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (event: SpeechSynthesisErrorEvent) => void;
}

// Preferred voices list (in priority order)
const PREFERRED_VOICES = [
  'Samantha', 'Karen', 'Daniel', 'Moira', // macOS high-quality
  'Google US English', 'Google UK English Female', // Chrome
  'Microsoft Zira', 'Microsoft David', // Windows
];

const synth = (): SpeechSynthesis | null => (typeof window !== 'undefined' && window.speechSynthesis) || null;

/**
 * Find the best available English voice.
 */
function findBestVoice(): SpeechSynthesisVoice | null {
  const voices = synth()?.getVoices() || [];

  // Try preferred voices first
  for (const name of PREFERRED_VOICES) {
    const voice = voices.find(v => v.name.includes(name) && v.lang.startsWith('en'));
    if (voice) return voice;
  }

  // Fallback: any English voice
  return voices.find(v => v.lang.startsWith('en-US')) ||
         voices.find(v => v.lang.startsWith('en')) ||
         null;
}

// The engine only reports events for utterances that stay referenced; Chrome can
// garbage-collect a local-only utterance and never fire its onend.
let current: SpeechSynthesisUtterance | null = null;

const busy = (engine: SpeechSynthesis) => engine.speaking || engine.pending;

// How long an utterance may take to start before it is treated as dropped.
const START_TIMEOUT_MS = 1500;

// Ends the call that is speaking now (its onEnd runs once) when new speech or a stop
// replaces it: the engine's own 'interrupted' event arrives after `current` moved on.
let endPrevious: (() => void) | null = null;
const interruptPrevious = () => {
  const end = endPrevious;
  endPrevious = null;
  end?.();
};

/**
 * Speak text using Web Speech API with natural English pronunciation.
 * Returns false when nothing could be queued (no text or no engine).
 *
 * Engines drop utterances silently in a few ways (a stale or unavailable voice,
 * a wedged queue after the page was away). So the queue is always cleared first,
 * the voice is chosen at call time, and an utterance that has not started within
 * START_TIMEOUT_MS is retried once with the engine's default voice for en-US.
 * Each call reports onStart/onEnd/onError at most once.
 */
export function speakText(text: string, options: SpeakOptions = {}): boolean {
  if (nativeSpeechAvailable()) {
    stopWebSpeech();
    return speakNative(text, options);
  }
  const engine = synth();
  if (!text || !engine) return false;
  interruptPrevious();

  const {
    rate = 1.0,
    pitch = 1.0,
    volume = 1.0,
    onStart,
    onEnd,
    onError,
  } = options;

  let started = false;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (fn?: () => void) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (endPrevious === endThis) endPrevious = null;
    fn?.();
  };
  const endThis = () => finish(onEnd);
  endPrevious = endThis;

  const attempt = (useVoice: boolean) => {
    // Clear the queue every time (a wedged queue keeps new speech silent), and wake
    // an engine that was paused (it accepts speak() but stays silent).
    engine.cancel();
    if (engine.paused) engine.resume();

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'en-US';
    utterance.rate = rate;
    utterance.pitch = pitch;
    utterance.volume = volume;
    const voice = useVoice ? findBestVoice() : null;
    if (voice) utterance.voice = voice;

    const release = () => { if (current === utterance) current = null; };
    utterance.onstart = () => {
      if (current !== utterance || settled) return;
      started = true;
      clearTimeout(timer);
      onStart?.();
    };
    utterance.onend = () => {
      if (current !== utterance) return;
      release();
      finish(onEnd);
    };
    utterance.onerror = event => {
      if (current !== utterance) return;
      release();
      // A chosen voice the engine cannot use: try once more with its default.
      if (!started && useVoice && voice && event.error !== 'interrupted' && event.error !== 'canceled') {
        attempt(false);
        return;
      }
      finish(() => onError?.(event));
    };

    current = utterance;
    engine.speak(utterance);
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (settled || started || current !== utterance) return;
      if (useVoice) attempt(false);
      else {
        release();
        engine.cancel();
        finish(() => onError?.({ error: 'synthesis-failed' } as SpeechSynthesisErrorEvent));
      }
    }, START_TIMEOUT_MS);
  };

  attempt(true);
  return true;
}

/**
 * Stop any ongoing speech.
 */
export function stopSpeaking(): void {
  if (nativeSpeechAvailable()) stopNativeSpeech();
  stopWebSpeech();
}

function stopWebSpeech(): void {
  const engine = synth();
  // Clear the reference first, so the cancelled utterance's events are ignored,
  // and end the call that was speaking.
  current = null;
  if (engine) engine.cancel();
  interruptPrevious();
}

/**
 * Whether the engine is actually speaking or about to (queued).
 */
export function isSpeaking(): boolean {
  if (nativeSpeechAvailable()) return isNativeSpeaking();
  const engine = synth();
  return Boolean(engine && busy(engine));
}

/**
 * Whether speech can be played here at all (the app's iOS speech or the Web Speech API).
 */
export function canSpeak(): boolean {
  return nativeSpeechAvailable() || Boolean(synth());
}

/**
 * Preload voices (call early to avoid delays on first speech).
 */
export function preloadVoices(): Promise<void> {
  return new Promise((resolve) => {
    const engine = synth();
    if (!engine) {
      resolve();
      return;
    }
    const voices = engine.getVoices();
    if (voices && voices.length > 0) {
      resolve();
    } else {
      // Use an event listener (not onvoiceschanged assignment) so we never
      // clobber a handler another part of the app may have registered.
      engine.addEventListener('voiceschanged', () => resolve(), { once: true });
    }
  });
}
