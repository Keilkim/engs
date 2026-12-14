import { useCallback, useState } from 'react';

// A failed read says nothing about whether an entry exists. Keep the analysis
// visible and retry only the dictionary query, without paying for another lookup.
export function useSavedCheck() {
  const [checking, setChecking] = useState(false);
  const [retryCheck, setRetry] = useState(null);
  const clearCheck = useCallback(() => {
    setChecking(false);
    setRetry(null);
  }, []);
  const check = useCallback(async function run(signal, read, apply, pending) {
    if (signal.aborted) return;
    setChecking(true);
    setRetry(null);
    const keys = await (pending || read()).catch(() => null);
    if (signal.aborted) return;
    if (keys) apply(keys);
    else setRetry(() => () => run(signal, read, apply));
    setChecking(false);
  }, []);
  return { checking, retryCheck, check, clearCheck };
}
