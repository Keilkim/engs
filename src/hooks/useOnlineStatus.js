import { useSyncExternalStore } from 'react';

function subscribe(onChange) {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

// `navigator.onLine === false` reliably means "no network"; `true` only means "maybe".
// So this is used to soften copy and skip pointless work, never to block a retry.
const getSnapshot = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false);
const getServerSnapshot = () => true;

export default function useOnlineStatus() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
