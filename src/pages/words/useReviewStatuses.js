import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '../../components/feedback';
import { getReviewStatuses, setReviewStatus } from '../../services/review';
import { reviewCardsByItem } from './reviewStatus';

/**
 * Every review card's state for 내 단어장, and the one change it offers: setting an entry
 * aside (잠시 빼기) or bringing it back (다시 복습). A change is applied once the server has it;
 * until then its cards are `pending` and their button waits.
 */
export default function useReviewStatuses() {
  const toast = useToast();
  const [cards, setCards] = useState(null); // null until the first read answers
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(() => new Set());
  const alive = useRef(true);
  const readVersion = useRef(0);

  const refresh = useCallback(async () => {
    const version = ++readVersion.current;
    try {
      const rows = await getReviewStatuses();
      if (!alive.current || version !== readVersion.current) return;
      setCards(rows);
      setFailed(false);
    } catch (failure) {
      if (!alive.current || version !== readVersion.current || failure?.name === 'AbortError') return;
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    refresh();
    return () => { alive.current = false; };
  }, [refresh]);

  /** Sets these cards to `status` ('active' | 'suspended'); resolves true once all of them are. */
  const setStatus = useCallback(async function change(targets, status) {
    const ids = targets.map(card => String(card.id));
    setPending(previous => new Set([...previous, ...ids]));
    const results = await Promise.allSettled(targets.map(card => setReviewStatus(card.id, status)));
    if (!alive.current) return false;
    const done = new Set(ids.filter((_, index) => results[index].status === 'fulfilled'));
    // A later read already in flight could paint the old state back over this change.
    readVersion.current += 1;
    setCards(previous => previous?.map(card => (done.has(String(card.id)) ? { ...card, status } : card)) ?? previous);
    setPending(previous => new Set([...previous].filter(id => !ids.includes(id))));
    if (done.size === ids.length) return true;
    toast.show({
      tone: 'error',
      message: status === 'active' ? '다시 넣지 못했어요.' : '잠시 빼지 못했어요.',
      action: { label: '다시 시도', onClick: () => change(targets.filter(card => !done.has(String(card.id))), status) },
    });
    return false;
  }, [toast]);

  const byItem = useMemo(() => reviewCardsByItem(cards), [cards]);
  return { cards, byItem, ready: cards !== null || failed, failed, pending, refresh, setStatus };
}
