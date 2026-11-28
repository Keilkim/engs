import { useMemo } from 'react';
import { prepareSentence, sentencePieces } from '../utils/grammarRoles';

// The pattern inside the sentence: its own words in dark blue dashes, the
// words filling its replaceable parts in light blue with the placeholder
// (A, ~, V-ing …) written under them — the same marks as on the page.
// Pass `prepared` when one sentence serves several patterns; `sentence` alone also works.
export default function PatternPieces({ pattern, prepared, sentence }) {
  const ready = useMemo(() => prepared || (sentence ? prepareSentence(sentence) : null), [prepared, sentence]);
  const pieces = useMemo(() => (ready ? sentencePieces(pattern, ready) : []), [pattern, ready]);
  if (!pieces.length) return null;
  return (
    <span className="pattern-pieces">
      {pieces.map((piece, i) => (piece.role
        ? <span key={i} className={`pattern-piece is-${piece.role}`}>
          <span className="pattern-piece-text"><span className="pattern-piece-ink">{piece.text}</span></span>
          {piece.label && <span className="pattern-piece-label">{piece.label}</span>}
        </span>
        : <span key={i} className="pattern-piece-gap">{piece.text}</span>))}
    </span>
  );
}
