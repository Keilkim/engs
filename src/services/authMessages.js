// One calm Korean line for each kind of sign-in / sign-up failure. Supabase and the
// network report failures in English (and in several shapes), so they are sorted
// into a few kinds by code, status and message, never shown raw.
export const AUTH_MESSAGES = {
  unconfirmed: '이메일 인증을 마친 뒤 로그인해 주세요.',
  invalid: '이메일 또는 비밀번호가 맞지 않아요.',
  exists: '이미 가입된 이메일이에요. 로그인하거나 비밀번호를 다시 정해 주세요.',
  weakPassword: '비밀번호를 조금 더 길고 복잡하게 정해 주세요.',
  rateLimit: '시도가 많았어요. 잠시 후 다시 해 주세요.',
  network: '연결이 불안정해요. 인터넷을 확인하고 다시 시도해 주세요.',
  unknown: '잠시 문제가 생겼어요. 다시 시도해 주세요.',
};

export function authErrorKind(error, { online = true } = {}) {
  const text = `${error?.code || ''} ${error?.name || ''} ${error?.message || ''}`.toLowerCase();
  if (/not[\s_]?confirmed/.test(text)) return 'unconfirmed';
  if (/invalid[\s_](login|credentials|grant)|invalid email or password/.test(text)) return 'invalid';
  if (/already|exists/.test(text)) return 'exists';
  if (/weak[\s_]password|password should/.test(text)) return 'weakPassword';
  if (error?.status === 429 || /rate[\s_]?limit|too many/.test(text)) return 'rateLimit';
  if (!online || /network|fetch|timeout|offline/.test(text)) return 'network';
  return 'unknown';
}

// `fallback` replaces the generic line for the action at hand (e.g. "로그인하지 못했어요.").
export function authErrorMessage(error, { fallback, online } = {}) {
  const kind = authErrorKind(error, { online });
  return kind === 'unknown' && fallback ? fallback : AUTH_MESSAGES[kind];
}
