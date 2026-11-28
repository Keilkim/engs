// Shown under a reply that hit the output limit, so a cut-off answer doesn't read as complete.
// It is UI text stored with the reply (so it still shows after a reload), never something the
// tutor said: it is taken off again before the reply is read aloud or sent back as history.
export const CUT_OFF_NOTE = '(답변이 길어 여기서 끊겼어요)';

const SUFFIX = `\n\n${CUT_OFF_NOTE}`;

export const withCutOffNote = text => `${String(text).trimEnd()}${SUFFIX}`;

export function withoutCutOffNote(text) {
  const value = String(text ?? '');
  return value.endsWith(SUFFIX) ? value.slice(0, -SUFFIX.length) : value;
}
