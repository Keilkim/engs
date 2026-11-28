import { useCallback, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { getUserSetting, setUserSetting, USER_SETTINGS_KEYS } from '../services/settings';
import { hasSeenHint, withHintSeen } from '../services/firstHints';

// A mouse or trackpad is the main pointer (hover + fine), so hints name clicks and keys.
export const prefersPointerHints = () => typeof window !== 'undefined'
  && !!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;

const readSeen = (userId, id) => hasSeenHint(getUserSetting(userId, USER_SETTINGS_KEYS.SEEN_HINTS, []), id);

/**
 * One first-time hint (services/firstHints) for the signed-in account. `active`: the
 * situation the hint is about has been reached (the content is on screen). Returns
 * { shown, done }: call done() when it is closed or its gesture is used, and it stays
 * gone for this account (per-account storage, like the other remembered choices).
 */
export default function useFirstHint(id, active = true) {
  const { user } = useAuth() || {};
  const userId = user?.id || null;
  const [state, setState] = useState(() => ({ userId, seen: readSeen(userId, id) }));
  if (state.userId !== userId) setState({ userId, seen: readSeen(userId, id) });

  const seen = state.seen;
  const done = useCallback(() => {
    if (seen) return;
    setState(prev => ({ ...prev, seen: true }));
    if (userId) {
      setUserSetting(userId, USER_SETTINGS_KEYS.SEEN_HINTS,
        withHintSeen(getUserSetting(userId, USER_SETTINGS_KEYS.SEEN_HINTS, []), id));
    }
  }, [seen, userId, id]);

  return { shown: !!userId && active && !seen, done };
}
