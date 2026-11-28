import { supabase } from './supabase';
import { createSessionScopeTracker } from '../utils/sessionScope.js';
import { createUserCache, retainUserCache } from '../utils/userCache.js';

const tracker = createSessionScopeTracker();

function browserStorages() {
  try {
    return [localStorage, sessionStorage];
  } catch {
    return [];
  }
}
// Same rule as the auth storage adapter (supabase.ts): without auto-login the
// session ends with the browser, and so must the caches built for it.
export const userCache = createUserCache(() => (
  localStorage.getItem('autoLogin') === 'false' ? sessionStorage : localStorage
));
// Sign-out, account deletion and sign-outs from other tabs all pass through
// here, so a shared browser never keeps the previous account's caches.
tracker.subscribe(() => retainUserCache(browserStorages(), tracker.getSnapshot().userId));

let authEvents = 0;
supabase.auth.onAuthStateChange((_event, session) => {
  authEvents += 1;
  tracker.updateUser(session?.user?.id ?? null);
});

// An old initial read must never replace a more recent sign-in/sign-out event.
const initialVersion = authEvents;
const initialized = supabase.auth.getSession().then(({ data: { session }, error }) => {
  if (authEvents === initialVersion) tracker.updateUser(session?.user?.id ?? null);
  // A signed-out start notifies nobody, so sweep once here too. A failed read
  // (e.g. an offline token refresh) is not a sign-out and keeps the caches.
  if (!error) retainUserCache(browserStorages(), tracker.getSnapshot().userId);
}).catch(() => { /* captureSessionScope reports the unavailable login */ });

// Resolves (never rejects) once the snapshot reflects the stored session.
export const sessionScopeReady = initialized;
export const getSessionScopeSnapshot = tracker.getSnapshot;
export const subscribeSessionScope = tracker.subscribe;
export const assertSessionScope = tracker.assertCurrent;

// Local only: the user comes from the cached session, never a /auth/v1/user
// round trip, and every capture before startup waits on the same initial read.
export async function captureSessionScope() {
  // Pin an already-known account before the first async boundary. Otherwise a
  // click under A could resume after a same-tick account change and adopt B.
  const started = tracker.getSnapshot();
  if (started.userId) {
    tracker.assertCurrent(started);
    return started;
  }
  await initialized;
  const scope = tracker.getSnapshot();
  if (!scope.userId) throw new Error('로그인이 만료되었습니다. 다시 로그인해 주세요.');
  tracker.assertCurrent(scope);
  return scope;
}
