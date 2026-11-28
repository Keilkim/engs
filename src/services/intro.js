// Whether this account has already met the app once — by finishing the guide or
// the sample review. The account flag follows the learner across devices; the
// local copy (per account) answers at once and covers a save that failed.
const ACCOUNT_FLAG = 'onboarding_completed';
const localKey = userId => `${ACCOUNT_FLAG}:${userId}`;

function browserStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

export function hasSeenIntro(user, storage = browserStorage()) {
  if (!user?.id) return false;
  if (user.user_metadata?.[ACCOUNT_FLAG] === true) return true;
  try { return storage?.getItem(localKey(user.id)) === 'true'; } catch { return false; }
}

// Marks it once; never blocks the caller (the local copy stands in if the save fails).
// `save` writes account metadata (auth's updateProfile); it is passed in so this stays pure.
export function markIntroSeen(user, save, storage = browserStorage()) {
  if (!user?.id) return;
  try { storage?.setItem(localKey(user.id), 'true'); } catch { /* private mode: the account flag still lands */ }
  if (user.user_metadata?.[ACCOUNT_FLAG] === true) return;
  if (typeof save === 'function') Promise.resolve().then(() => save({ [ACCOUNT_FLAG]: true })).catch(() => {});
}
