import { useImperativeHandle, useState } from 'react';

const Box = ({ box, className }) => (
  <rect x={`${box.x}%`} y={`${box.y}%`} width={`${box.width}%`} height={`${box.height}%`} className={className} />
);

/**
 * The word under a finger that is still down, then its sentence as the press
 * heads toward a long-press. Driven imperatively by the touch state machine
 * through `handleRef` ({ show(word), grow(lines), clear() }) so a press
 * re-renders only this group, never the whole viewer.
 */
export default function PressHighlight({ handleRef }) {
  const [press, setPress] = useState(null);
  useImperativeHandle(handleRef, () => ({
    show: word => setPress(word ? { word, lines: null } : null),
    grow: lines => setPress(current => (current ? { ...current, lines } : current)),
    clear: () => setPress(null),
  }), []);

  if (!press) return null;
  return (
    <g aria-hidden="true">
      {press.lines?.map((box, i) => <Box key={i} box={box} className="word-highlight sentence" />)}
      <Box box={press.word} className="word-highlight" />
    </g>
  );
}
