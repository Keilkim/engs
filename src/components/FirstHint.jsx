import { useRef } from 'react';
import { useDismissable } from '../hooks/useDismissable';
import './first-hint.css';

/**
 * A small first-time note placed next to the gestures it explains (see useFirstHint).
 * Not a dialog: it never takes focus or blocks the page, and closes on "알겠어요"
 * (or Escape while focus is inside it).
 */
export default function FirstHint({ lines, onClose, className = '' }) {
  const ref = useRef(null);
  useDismissable(true, onClose, { within: ref });
  if (!lines?.length) return null;
  return (
    <div ref={ref} className={`first-hint${className ? ` ${className}` : ''}`} role="note" aria-label="처음 쓰는 방법">
      <ul className="first-hint-lines">
        {lines.map(line => <li key={line}>{line}</li>)}
      </ul>
      <button type="button" className="first-hint-close" onClick={onClose}>알겠어요</button>
    </div>
  );
}
