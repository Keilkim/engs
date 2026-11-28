// iOS speech in the app (AVSpeechSynthesizer via @capacitor-community/text-to-speech).
// src/utils/tts.ts routes here only when the installed app has the plugin; the web
// keeps the Web Speech API. Same contract as tts.ts: onStart, onEnd and onError are
// each called at most once per call, and new speech or a stop ends the call before it
// (its onEnd runs).
import { isPluginAvailable, loadPlugin } from './platform.js';

/** A speech engine over a plugin loader; the default one uses the app's TextToSpeech. */
export function createNativeSpeech({ available = () => isPluginAvailable('TextToSpeech', 'speak'), load = () => loadPlugin('TextToSpeech') } = {}) {
  // The call speaking now: { end } settles it with onEnd.
  let active = null;

  function stop() {
    const call = active;
    active = null;
    call?.end();
    if (available()) load().then(({ plugin }) => plugin.stop()).catch(() => {});
  }

  // Returns false, touching nothing, when there is no text or this app has no iOS speech
  // (the web, or an older installed app): the caller then uses the web's speech.
  function speak(text, { rate = 1.0, pitch = 1.0, volume = 1.0, onStart, onEnd, onError } = {}) {
    if (!text || !available()) return false;
    const previous = active;
    active = null;
    previous?.end();

    let settled = false;
    let started = false;
    const call = {};
    const finish = fn => {
      if (settled) return;
      settled = true;
      if (active === call) active = null;
      fn?.();
    };
    call.end = () => finish(onEnd);
    active = call;

    // Flush: whatever the engine still holds is cut off, as the web path cancels its queue.
    // `category` is part of the plugin's API, but its iOS code (8.x) does not apply it, so
    // whether speech plays with the silent switch on is not settled here; it is on the
    // device checklist in docs/web-vs-app.md.
    // A request the engine refuses is tried once more, then reported.
    const attempt = retried => load().then(({ plugin }) => {
      if (settled) return undefined;
      const spoken = plugin.speak({ text, lang: 'en-US', rate, pitch, volume, category: 'playback', queueStrategy: 0 });
      if (!started) {
        started = true;
        onStart?.();
      }
      return spoken;
    }).then(() => finish(onEnd), error => {
      if (settled) return;
      if (!retried) {
        attempt(true);
        return;
      }
      if (active === call) active = null;
      finish(() => onError?.({ error: 'synthesis-failed', message: String(error?.message || '') }));
    });

    attempt(false);
    return true;
  }

  return { available, speak, stop, isSpeaking: () => Boolean(active) };
}

const engine = createNativeSpeech();

export const nativeSpeechAvailable = () => engine.available();
export const speakNative = (text, options) => engine.speak(text, options);
export const stopNativeSpeech = () => engine.stop();
export const isNativeSpeaking = () => engine.isSpeaking();
