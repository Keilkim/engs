// One sentence for a word/grammar save that did not go through. The writer's own message wins
// when it explains a pending cleanup (the next save tidies it up first).
export function saveFailureMessage(err) {
  return err?.code === 'ANNOTATION_CLEANUP_PENDING' && typeof err.message === 'string' && err.message
    ? err.message
    : '저장하지 못했어요. 연결을 확인하고 다시 저장해 주세요.';
}
