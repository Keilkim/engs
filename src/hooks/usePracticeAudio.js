import { useCallback, useEffect, useRef, useState } from 'react';
import { canSpeak, isSpeaking, speakText, stopSpeaking } from '../utils/tts';
import { endPracticeSpeech, listenForPracticeSpeech, practiceMicrophoneAvailable } from '../native/index.js';

// The first playback must come from a user action (iOS unlocks speech on a tap);
// later cards in listen mode play automatically. Never grade silence/errors.
// An utterance the engine never starts is retried once, then reported.
const PLAY_ERROR = '재생하지 못했어요. 다시 듣거나 글자로 계속해 주세요.';

// Whether a tap asked for sound during this visit of the app (a reload or a fresh open starts over).
// Sound may only start on its own after that, so a remembered '듣기' never speaks up unasked.
let askedThisVisit = false;
const noteAsked = () => { askedThisVisit = true; };
const soundAsked = () => askedThisVisit;

export default function usePracticeAudio(onTranscript) {
  const recognition = useRef(null);
  const generation = useRef(0);
  const callback = useRef(onTranscript);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState('');
  const [transcript, setTranscript] = useState('');
  const supported = practiceMicrophoneAvailable() || (typeof window !== 'undefined' && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition));
  useEffect(() => { callback.current = onTranscript; }, [onTranscript]);

  const stop = useCallback(() => {
    generation.current += 1;
    recognition.current?.abort();
    recognition.current = null;
    stopSpeaking();
    setListening(false);
    setSpeaking(false);
  }, []);

  useEffect(() => {
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', stop);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [stop]);

  // `byTap`: called from the learner's own tap, which also lets later cards play on their own.
  const play = useCallback((text, { byTap = false } = {}) => {
    if (byTap) noteAsked();
    stop();
    setError('');
    if (!canSpeak()) { setError('이 기기에서는 소리 재생이 어려워요. 글자로 계속할 수 있어요.'); return; }
    const token = generation.current;
    const live = () => token === generation.current;
    const fail = () => { setSpeaking(false); setError(PLAY_ERROR); };
    // speakText retries a dropped start itself (once, with the default voice) and then reports an error.
    // `speaking` follows the engine: set when it really starts, not when asked.
    const queued = speakText(text, {
      onStart: () => { if (live()) setSpeaking(true); },
      onEnd: () => { if (live()) setSpeaking(false); },
      onError: event => {
        if (!live()) return;
        // Cut off by other speech is not a failure worth an error message.
        if (event?.error === 'interrupted' || event?.error === 'canceled') setSpeaking(false);
        else fail();
      },
    });
    if (!queued) fail();
  }, [stop]);

  // The engine, not React state, decides whether a tap means "stop" or "play again".
  const playing = useCallback(() => speaking && isSpeaking(), [speaking]);

  const listen = useCallback(() => {
    stop();
    setError('');
    setTranscript('');
    if (!supported) { setError('이 브라우저는 음성 입력을 지원하지 않아요. 조용히 모드로 계속해 주세요.'); return; }
    if (practiceMicrophoneAvailable()) {
      const id = crypto.randomUUID();
      const token = generation.current;
      recognition.current = { abort: () => endPracticeSpeech(id), stop: () => endPracticeSpeech(id, true) };
      setListening(true);
      listenForPracticeSpeech(id).then(text => {
        if (token !== generation.current || !text) return;
        setTranscript(text);
        callback.current(text);
      }).catch(error => {
        if (token === generation.current) setError(error.message || '말소리를 듣지 못했어요.');
      }).finally(() => {
        if (token === generation.current) { recognition.current = null; setListening(false); }
      });
      return;
    }
    const Constructor = window.SpeechRecognition || window.webkitSpeechRecognition;
    const instance = new Constructor();
    const token = generation.current;
    instance.lang = 'en-US';
    instance.interimResults = true;
    instance.continuous = false;
    let received = false;
    instance.onstart = () => { if (token === generation.current) setListening(true); };
    instance.onresult = event => {
      if (token !== generation.current) return;
      const results = Array.from(event.results);
      const text = results.map(result => result[0].transcript).join(' ').trim();
      setTranscript(text);
      if (results.every(result => result.isFinal) && text && !received) {
        received = true;
        callback.current(text);
      }
    };
    instance.onerror = event => {
      if (token !== generation.current || event.error === 'aborted') return;
      setListening(false);
      setError(event.error === 'not-allowed' ? '마이크를 사용할 수 없어요. 조용히 모드로 계속할 수 있어요.' :
        '잘 듣지 못했어요. 오답으로 기록하지 않았어요. 다시 말하거나 답을 확인해 주세요.');
    };
    instance.onend = () => { if (token === generation.current) setListening(false); };
    recognition.current = instance;
    try { instance.start(); } catch { setError('음성 입력을 시작하지 못했어요. 터치로 계속해 주세요.'); }
  }, [stop, supported]);

  const reset = useCallback(() => { stop(); setError(''); setTranscript(''); }, [stop]);
  const finish = () => recognition.current?.stop();
  return { play, listen, finish, stop, reset, playing, listening, speaking, error, transcript, supported, soundAsked };
}
