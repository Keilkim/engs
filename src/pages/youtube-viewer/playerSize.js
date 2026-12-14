// The divider stores a percentage so the split survives a viewport resize.
export function stackedPlayerHeight(requestedPx, { width, height }, aspectRatio) {
  // Leave 28% for the controls and script. A wider frame can fill the
  // available width sooner, so let it shrink even if it already fits in 30%.
  const max = Math.min(72, 100 * width / aspectRatio / height);
  const min = Math.min(30, max * 2 / 3);
  return Math.min(max, Math.max(min, 100 * requestedPx / height));
}
