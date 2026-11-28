// What a learner sees when something fails. Lines this app writes for people are
// Korean; anything else (a database, Storage, fetch or library error) is a system
// message in English and is never shown raw. It is sorted into a calm Korean line
// by what kind of failure it is, or replaced by the caller's line for the action.
const HANGUL = /[가-힣]/;

export const FAILURE_LINES = {
  network: '연결이 불안정해요. 인터넷을 확인하고 다시 시도해 주세요.',
  tooLarge: '자료가 너무 커서 저장하지 못했어요. 더 작게 나눠서 올려 주세요.',
  session: '로그인이 만료됐어요. 다시 로그인한 뒤 시도해 주세요.',
  unknown: '잠시 문제가 생겼어요. 다시 시도해 주세요.',
};

export function failureKind(error, { online = true } = {}) {
  const status = Number(error?.status ?? error?.statusCode);
  const text = `${error?.code || ''} ${error?.name || ''} ${error?.message || ''}`.toLowerCase();
  if (status === 401 || /jwt|session|not authenticated|unauthorized/.test(text)) return 'session';
  if (status === 413 || /payload|too large|exceed|request entity/.test(text)) return 'tooLarge';
  if (!online || /network|failed to fetch|load failed|timeout|offline/.test(text)) return 'network';
  return 'unknown';
}

/**
 * `fallback` is the line for the action at hand (e.g. '자료를 추가하지 못했어요.'),
 * used when the failure is of no particular kind.
 */
export function userFacingMessage(error, { fallback, online } = {}) {
  const message = typeof error === 'string' ? error : error?.message;
  if (typeof message === 'string' && HANGUL.test(message)) return message;
  const isOnline = online ?? (typeof navigator === 'undefined' || navigator.onLine !== false);
  const kind = failureKind(typeof error === 'string' ? { message: error } : error, { online: isOnline });
  return kind === 'unknown' && fallback ? fallback : FAILURE_LINES[kind];
}
