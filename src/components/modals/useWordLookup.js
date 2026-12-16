import { useState, useCallback } from 'react';
import { speakText, stopSpeaking as stopTTS } from '../../utils/tts';
import { lookupWord } from '../../services/ai';
import { getSavedWordKeys, saveAnnotation } from '../../services/annotation';
import { baseWordOf, sameVocabulary, vocabularyKey } from '../../services/vocabularyKey';
import { logError } from '../../utils/errors';
import { saveFailureMessage } from './saveFailure';
import { useSavedCheck } from './useSavedCheck';
import { wordForm, WORD_FORMS } from '../../utils/wordForms';
// compromise is already loaded with the lookup (services/ai → grammar.js).
import { inferLemma } from '../../utils/lemma';

// Coerce any value into a safe display/storage string. Legacy rows sometimes
// stored the whole lookup result object under `definition`, which crashes React
// when rendered — never let a non-string escape into state or the DB.
function toDefinitionString(value) {
  return typeof value === 'string' ? value : '';
}

// Base form from a lookup result: 'base' stays explicit ("AI says not inflected").
function readBaseForm(result) {
  return {
    lemma: typeof result?.lemma === 'string' ? result.lemma.trim() : '',
    form: WORD_FORMS.includes(result?.form) ? result.form : '',
  };
}

/**
 * Hook for vocabulary word lookup, TTS, and save logic
 */
export function useWordLookup({ word, wordBbox, sourceId, currentPage, onSaved, onClose, sourceType, segmentIndex, wordIndex, timestamp, sceneStart, sceneEnd, sentence }) {
  const isYouTube = sourceType === 'youtube';
  const isChat = sourceType === 'chat';
  const isInstagram = sourceType === 'instagram';
  // Whether this word can be persisted at all (needs a location or a chat/YT context).
  const canSave = isYouTube || isInstagram || isChat || !!wordBbox;
  const [definition, setDefinition] = useState('');
  const [phonetic, setPhonetic] = useState('');
  // Dictionary form of `word` ("went" → { lemma: 'go', form: 'past' }).
  const [baseForm, setBaseForm] = useState({ lemma: '', form: '' });
  const [loading, setLoading] = useState(false);
  // Lookup failure (no meaning to show) and save failure (meaning shown, not stored) are
  // different states: a failed save keeps the meaning on screen and Save stays the retry.
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const { checking, retryCheck, check, clearCheck } = useSavedCheck();
  const [alreadySaved, setAlreadySaved] = useState('');
  const [speaking, setSpeaking] = useState(false);

  const reset = useCallback(() => {
    setDefinition('');
    setPhonetic('');
    setBaseForm({ lemma: '', form: '' });
    setLoading(false);
    setError('');
    setSaving(false);
    setSaveError('');
    clearCheck();
    setAlreadySaved('');
    setSpeaking(false);
  }, [clearCheck]);

  // `surface` is the saved selected_text. Rows saved before lookups stored a
  // base form get one inferred from their sentence.
  const loadExisting = useCallback((data, surface) => {
    // Defensive: guard against legacy corrupted rows where definition is an object.
    setDefinition(toDefinitionString(data.definition));
    setPhonetic(typeof data.phonetic === 'string' ? data.phonetic : '');
    const { lemma, form } = wordForm(data, surface, inferLemma);
    setBaseForm({ lemma, form });
  }, []);

  const handleLookup = useCallback(async (signal) => {
    if (!word) return;
    setDefinition(''); // clear stale so nothing old flashes while loading
    setPhonetic('');
    setBaseForm({ lemma: '', form: '' });
    setLoading(true);
    setError('');
    setSaveError('');
    setAlreadySaved('');
    clearCheck();
    try {
      const lookup = lookupWord(word, { sentence, signal });
      // Start the dictionary read during the slow lookup. Its result still
      // decides the sense and may correct the local base-form prediction.
      const guess = inferLemma(word, sentence);
      const predicted = baseWordOf(vocabularyKey(guess, word));
      const saved = getSavedWordKeys(predicted, signal).catch(() => null);
      const result = await lookup;
      if (signal.aborted) return;
      // Only ever store the string definition; surface lookup errors instead of
      // persisting garbage.
      if (result?.error) {
        setError('lookupFailed');
        setDefinition('');
        setPhonetic('');
        return;
      }
      setDefinition(toDefinitionString(result?.definition));
      setPhonetic(typeof result?.phonetic === 'string' ? result.phonetic : '');
      const base = readBaseForm(result);
      setBaseForm(base);
      setLoading(false);
      const key = vocabularyKey({ ...base, definition: result.definition }, word, () => guess);
      const actual = baseWordOf(key);
      await check(signal, () => getSavedWordKeys(actual, signal), keys => {
        if ([...keys].some(candidate => sameVocabulary(candidate, key))) setAlreadySaved(actual);
      }, actual === predicted ? saved : undefined);
    } catch (err) {
      if (signal.aborted) return;
      logError('useWordLookup.lookup', err);
      setError('lookupFailed');
      setDefinition('');
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [word, sentence, check, clearCheck]);

  async function handleSave() {
    if (!word || loading || checking || retryCheck || saving || alreadySaved) return;
    // Non-silent guard: if the word cannot be located/persisted, do nothing
    // (the Save button is hidden via `canSave` in this case).
    if (!canSave) return;

    setSaving(true);
    setSaveError('');

    try {
      // Reuse the definition already on screen; only look it up if we don't
      // have one yet (avoids a second external API call on every Save).
      let def = toDefinitionString(definition);
      let ph = typeof phonetic === 'string' ? phonetic : '';
      let base = baseForm;

      if (!def) {
        const result = await lookupWord(word, { sentence });
        if (result?.error) {
          setError('lookupFailed');
          setSaving(false);
          return;
        }
        def = toDefinitionString(result?.definition);
        ph = typeof result?.phonetic === 'string' ? result.phonetic : ph;
        base = readBaseForm(result);
        setDefinition(def);
        setPhonetic(ph);
        setBaseForm(base);
      }

      // Never persist an empty/garbage definition — tell the user instead.
      if (!def) {
        setError('lookupFailed');
        setSaving(false);
        return;
      }

      const selectionRect = isYouTube || isInstagram
        ? JSON.stringify({
            type: isInstagram ? 'instagram_word' : 'youtube_word',
            ...(isInstagram && { sceneVersion: 2 }),
            segmentIndex, // STORED-segment index (translated from the display row)
            wordIndex,
            timestamp,
            // Authoritative scene bounds captured from the tapped row (a pause
            // chunk is a better scene than a cue). Scene playback prefers these.
            ...(typeof sceneStart === 'number' ? { sceneStart } : {}),
            ...(typeof sceneEnd === 'number' ? { sceneEnd } : {}),
          })

        : isChat
        ? JSON.stringify({ type: 'chat_word' })
        : JSON.stringify({ bounds: wordBbox, page: currentPage });

      // `word` (and selected_text) stay the tapped form: position highlights and
      // caption matching look for it. The base form rides alongside; form 'base'
      // is kept so a later reader knows the AI judged it not inflected.
      const analysis = {
        isVocabulary: true,
        word,
        definition: def,
        phonetic: ph,
        ...(base.lemma ? { lemma: base.lemma } : {}),
        ...(base.form ? { form: base.form } : {}),
      };
      // Keep the source sentence for later context/recall when available.
      if (typeof sentence === 'string' && sentence.trim()) {
        analysis.sentence = sentence.trim();
      }

      const annotationData = {
        source_id: sourceId,
        type: 'highlight',
        selected_text: word,
        selection_rect: selectionRect,
        ai_analysis_json: JSON.stringify(analysis),
      };

      // Await persistence so we can (a) hand the real row (real id) to the
      // optimistic list and (b) surface failures instead of silently losing data.
      const { annotation: saved, alreadySaved: existing } = await saveAnnotation(annotationData);
      onSaved?.(saved);
      if (existing) {
        // Stay open long enough to say so; Close is the next tap.
        setAlreadySaved(existing);
        setSaving(false);
        return;
      }
      onClose(true);
    } catch (err) {
      logError('useWordLookup.save', err);
      // Nothing was optimistically added yet, so there is nothing to roll back. The menu stays
      // open with the meaning still shown; one inline line says what happened and Save retries.
      setSaveError(saveFailureMessage(err));
      setSaving(false);
    }
  }

  function speak(text) {
    if (!text || speaking) return;
    speakText(text, {
      onStart: () => setSpeaking(true),
      onEnd: () => setSpeaking(false),
      onError: () => setSpeaking(false),
    });
  }

  function stopSpeaking() {
    stopTTS();
    setSpeaking(false);
  }

  return {
    definition, phonetic, loading, checking, retryCheck, error, saving, saveError, alreadySaved, speaking, canSave,
    lemma: baseForm.lemma, form: baseForm.form,
    reset, loadExisting, handleLookup, handleSave,
    speak, stopSpeaking,
  };
}
