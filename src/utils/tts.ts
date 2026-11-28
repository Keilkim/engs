/**
 * Text-to-Speech utility for natural English pronunciation.
 * Uses Web Speech API with preferred high-quality voices.
 */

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

// Browsers fill the voice list asynchronously; choose once it is known so every
// utterance of a session uses the same voice instead of "default first, then another".
let bestVoice: SpeechSynthesisVoice | null = null;
let voicesWatched = false;
function watchVoices(): void {
  const engine = synth();
  if (voicesWatched || !engine) return;
  voicesWatched = true;
  bestVoice = findBestVoice();
  engine.addEventListener?.('voiceschanged', () => { bestVoice = findBestVoice(); });
}
watchVoices();

// The engine only reports events for utterances that stay referenced; Chrome can
// garbage-collect a local-only utterance and never fire its onend.
let current: SpeechSynthesisUtterance | null = null;

const busy = (engine: SpeechSynthesis) => engine.speaking || engine.pending;

/**
 * Speak text using Web Speech API with natural English pronunciation.
 * Returns false when nothing could be queued (no text or no engine).
 */
export function speakText(text: string, options: SpeakOptions = {}): boolean {
  const engine = synth();
  if (!text || !engine) return false;
  watchVoices();

  // Cancel only real playback: a cancel() right before speak() on an idle engine
  // is what some engines answer by dropping the new utterance.
  if (busy(engine)) engine.cancel();
  // A paused engine accepts speak() but stays silent until resumed.
  if (engine.paused) engine.resume();

  const {
    rate = 1.0,
    pitch = 1.0,
    volume = 1.0,
    onStart,
    onEnd,
    onError,
  } = options;

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'en-US';
  utterance.rate = rate;
  utterance.pitch = pitch;
  utterance.volume = volume;

  const voice = bestVoice || findBestVoice();
  if (voice) {
    utterance.voice = voice;
  }

  const release = () => { if (current === utterance) current = null; };
  utterance.onstart = () => onStart?.();
  utterance.onend = () => { release(); onEnd?.(); };
  utterance.onerror = event => { release(); onError?.(event); };

  current = utterance;
  engine.speak(utterance);
  return true;
}

/**
 * Stop any ongoing speech.
 */
export function stopSpeaking(): void {
  const engine = synth();
  if (engine && busy(engine)) engine.cancel();
  current = null;
}

/**
 * Whether the engine is actually speaking or about to (queued).
 */
export function isSpeaking(): boolean {
  const engine = synth();
  return Boolean(engine && busy(engine));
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
    watchVoices();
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
