// First-time, in-place hints: the first time a learner reaches a screen whose actions are
// gestures, one small note says what the gestures do, next to where they happen. Each hint
// is shown until it is closed or its gesture is used, then never again for that account.
// Pure (no React, no storage): the hook (hooks/useFirstHint) reads and writes the seen list.

export const HINT_IDS = {
  READER: 'reader', // a document opened in the viewer
  CAPTIONS: 'captions', // a video's caption list
};

/** The stored seen list as unique hint ids (anything else in storage is dropped). */
export function normalizeSeenHints(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(id => typeof id === 'string' && id))];
}

export function hasSeenHint(seen, id) {
  return normalizeSeenHints(seen).includes(id);
}

export function withHintSeen(seen, id) {
  const list = normalizeSeenHints(seen);
  return !id || list.includes(id) ? list : [...list, id];
}

/**
 * What the document hint says, from how the page is used. `pointer`: a mouse or trackpad
 * (else touch); `pages`: more than one page to turn; `bookmark`: the page can keep a bookmark.
 * The lines name the same gestures useTouchStateMachine / useDesktopGestures recognize.
 */
export function readerHintLines({ pointer = false, pages = false, bookmark = true } = {}) {
  const lines = pointer
    ? ['단어를 클릭하면 뜻을 보여줘요.', '꾹 누르고 있으면 그 문장의 문법을 풀어줘요.']
    : ['단어를 누르면 뜻을 보여줘요.', '길게 누르면 그 문장의 문법을 풀어줘요.'];
  if (bookmark) {
    lines.push(pointer
      ? 'B 키나 위의 북마크 버튼으로 지금 보는 곳을 기억해 둘 수 있어요.'
      : '옆으로 쓸거나 위의 북마크 버튼을 누르면 지금 보는 곳을 기억해요.');
  }
  if (pages) lines.push(pointer ? '←/→ 키나 휠로 쪽을 넘겨요.' : '위아래로 쓸어 넘기면 다른 쪽으로 가요.');
  return lines;
}

/** What the caption hint says (same idea as readerHintLines). */
export function captionHintLines({ pointer = false } = {}) {
  const lines = [
    pointer ? '자막을 클릭하면 그 부분으로 이동해요.' : '자막을 누르면 그 부분으로 이동해요.',
    '단어를 길게 누르면 뜻을 보고 복습할 단어로 저장할 수 있어요. 문법은 줄의 빈 곳을 길게 눌러 보세요.',
  ];
  if (pointer) lines.push('Space는 재생·일시정지, ←/→는 이전·다음 줄이에요.');
  return lines;
}
