/**
 * One box per text line for a run of OCR words ({ bbox } in page %), so a
 * highlight follows the text instead of covering the gap between lines.
 */
export function lineRects(words) {
  if (!Array.isArray(words) || words.length === 0) return [];
  const lines = [];
  let line = [words[0]];
  for (let i = 1; i < words.length; i++) {
    const prev = line[line.length - 1];
    const curr = words[i];
    const avgHeight = (prev.bbox.height + curr.bbox.height) / 2;
    if (Math.abs(curr.bbox.y - prev.bbox.y) > avgHeight * 0.5) {
      lines.push(line);
      line = [curr];
    } else {
      line.push(curr);
    }
  }
  lines.push(line);

  return lines.map((lineWords) => {
    const minX = Math.min(...lineWords.map(w => w.bbox.x));
    const maxX = Math.max(...lineWords.map(w => w.bbox.x + w.bbox.width));
    const minY = Math.min(...lineWords.map(w => w.bbox.y));
    const maxY = Math.max(...lineWords.map(w => w.bbox.y + w.bbox.height));
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  });
}
