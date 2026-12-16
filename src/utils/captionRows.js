const PUNCT_RE = /^[.,;:!?"'()[\]{}]+|[.,;:!?"'()[\]{}]+$/g;

// Normalize a token for text-based matching between the caption text and the
// Whisper word list (strips punctuation/spacing, lowercases).
const normalizeToken = (s) => (s || '').toLowerCase().replace(/[^a-z0-9']/g, '');

export const cleanCaptionWord = token => token.replace(PUNCT_RE, '');
const captionTokens = text => text.split(/\s+/).map(cleanCaptionWord).filter(Boolean);

// Always align within one original cue. A missing word must not shift the
// highlighting, seeks or saved word indices of a later cue in the same row.
export function captionWordTimings(segment, sentenceTiming) {
  if (!segment?.text || (sentenceTiming && !segment.words?.length)) return [];

  // Rendered words = whitespace-split tokens with surrounding punctuation
  // removed and empty (punctuation-only) tokens dropped.
  const tokens = captionTokens(segment.text);
  if (tokens.length === 0) return [];

  const segStart = segment.start;
  const segEnd = segment.end || segment.start + 3;
  const estimate = (i) => ({
    word: tokens[i],
    start: segStart + ((segEnd - segStart) * i) / tokens.length,
    end: segStart + ((segEnd - segStart) * (i + 1)) / tokens.length,
    index: i,
  });

  const whisper = segment.words;
  if (!whisper || whisper.length === 0) {
    // Fallback: estimate by uniform distribution
    return tokens.map((_, i) => estimate(i));
  }

  // Align Whisper words to rendered tokens by text (not raw index) so a
  // dropped/extra Whisper word or a punctuation-only token cannot shift every
  // subsequent timestamp. A short look-ahead absorbs minor mismatches; when
  // nothing lines up we fall back to a positional/estimated timing.
  const timings = [];
  let wi = 0;
  for (let ti = 0; ti < tokens.length; ti++) {
    const tnorm = normalizeToken(tokens[ti]);
    let matched = null;
    for (let scan = wi; scan < whisper.length && scan <= wi + 2; scan++) {
      if (normalizeToken(whisper[scan].word) === tnorm) {
        matched = whisper[scan];
        wi = scan + 1;
        break;
      }
    }
    if (!matched && wi < whisper.length) {
      matched = whisper[wi];
      wi += 1;
    }
    timings.push(
      matched
        ? { word: tokens[ti], start: matched.start, end: matched.end, index: ti }
        : estimate(ti)
    );
  }
  return timings;
}

// A pause in recognition is often the middle of an English sentence. Keep
// separate turns, music, long silences and unpunctuated monologues readable.
const ENDS_SENTENCE = /[.!?…。！？]["'’”)\]}]*$/;
const TITLE = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St)\.$/i;
const NEW_TURN = /^(?:[-–—]\s|>>|\[|♪|[\w ]{1,24}:\s)/;

function continues(row, next) {
  const text = next.text?.trim();
  if (!row.text || !text || NEW_TURN.test(text) || /^(?:♪|\[)/.test(row.text)) return false;
  if (ENDS_SENTENCE.test(row.text) && !TITLE.test(row.text)) return false;
  const gap = next.start - row.end;
  return gap >= -0.25 && gap <= 1.25 && next.start >= row.start && next.end > row.end &&
    next.end - row.start <= 18 && row.text.length + text.length < 300;
}

function rowWords(cue, sourceSegmentIndex) {
  const words = cue.words?.length ? captionWordTimings(cue, true)
    : captionTokens(cue.text).map((word, index) => ({ word, index }));
  return words.map(word => ({ ...word, sourceSegmentIndex }));
}

// Preserve authored captions and the original indices behind saved words.
// The first cue owns a generated row, each tapped word owns its own cue.
export function studyCaptionRows(captions) {
  const segments = captions?.segments ?? [];
  if (captions?.source !== 'whisper' && captions?.source !== 'gemini') return segments;
  const rows = [];
  for (let i = 0; i < segments.length; i++) {
    const cue = segments[i];
    const row = { id: cue.id, start: cue.start, end: cue.end, text: cue.text?.trim() || '', sourceSegmentIndex: i };
    while (i + 1 < segments.length && continues(row, segments[i + 1])) {
      const next = segments[++i];
      row.text += ' ' + next.text.trim();
      row.end = next.end;
    }
    if (i === row.sourceSegmentIndex) {
      row.words = cue.words;
    } else {
      row.wordTimings = segments.slice(row.sourceSegmentIndex, i + 1)
        .flatMap((part, offset) => rowWords(part, row.sourceSegmentIndex + offset));
    }
    rows.push(row);
  }
  return rows;
}

// Old Reel cards captured a single recognition cue. Expand only an exact
// match, never a custom pause chunk or a scene from a different transcript.
export function reelSentenceBounds(captions, index, start, end) {
  const cue = captions?.segments?.[index];
  if (captions?.source !== 'whisper' || !cue || cue.start !== start || cue.end !== end) return null;
  const row = studyCaptionRows(captions).findLast(item => item.sourceSegmentIndex <= index);
  return row ? { start: row.start, end: row.end } : null;
}
