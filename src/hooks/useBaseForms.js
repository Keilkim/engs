import { useEffect, useRef, useState } from 'react';

const BATCH = 25;
const idle = () => new Promise(resolve => (window.requestIdleCallback || setTimeout)(() => resolve()));

/**
 * Base forms for saved words that predate stored lemmas, worked out after the list is on screen:
 * the NLP library loads on demand and words are tagged a batch at a time while the page is idle.
 * @param {{ id: string, word: string, sentence?: string }[]} entries memoized list of rows to infer
 * @returns {Record<string, { lemma: string, form: string }>} by id, filled in as batches finish
 */
export default function useBaseForms(entries) {
  const [found, setFound] = useState({});
  const asked = useRef(new Set());

  useEffect(() => {
    const pending = asked.current;
    const todo = entries.filter(entry => !pending.has(entry.id));
    if (!todo.length) return undefined;
    todo.forEach(entry => pending.add(entry.id));
    let live = true;
    let done = 0;
    (async () => {
      const { inferLemma } = await import('../utils/lemma.js');
      while (live && done < todo.length) {
        await idle();
        if (!live) return;
        const batch = todo.slice(done, done + BATCH);
        done += batch.length;
        const inferred = Object.fromEntries(batch.map(entry => [entry.id, inferLemma(entry.word, entry.sentence)]));
        setFound(previous => ({ ...previous, ...inferred }));
      }
    })().catch(() => {});
    // Rows not reached yet are asked again by the next run.
    return () => { live = false; todo.slice(done).forEach(entry => pending.delete(entry.id)); };
  }, [entries]);

  return found;
}
