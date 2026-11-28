import { useState } from 'react';

/**
 * A placeholder block for content that is on its way. Give it the final
 * element's class (or size) so the real content lands without moving anything.
 * `text` renders it inline inside a line of text, so the line keeps the height
 * the real words will have.
 */
export function SkeletonBlock({ className = '', text = false, width, style }) {
  return (
    <span
      className={`skeleton${text ? ' skeleton-text-line' : ''}${className ? ` ${className}` : ''}`}
      style={width ? { ...style, width } : style}
      aria-hidden="true"
    />
  );
}

/**
 * An image that sits on a skeleton until it has loaded, then fades in; a broken
 * or missing image shows `fallback` instead. Size comes from the container
 * (reserve it with aspect-ratio), never from the image. When `src` changes
 * after an image is up (e.g. an inline preview replaced by its stored file),
 * the old image stays until the new one has loaded and the swap is instant.
 */
export function SkeletonImage({ src, alt = '', className = '', fallback = null, loading = 'lazy' }) {
  const [loaded, setLoaded] = useState(null);
  const [failed, setFailed] = useState(null);
  const [swapped, setSwapped] = useState(false);
  if (!src || failed === src) return fallback;
  const ready = loaded === src;
  const previous = !ready && loaded ? loaded : null;
  const classes = `skeleton-image${ready ? ' is-loaded' : ''}${ready && swapped ? ' is-instant' : ''}${className ? ` ${className}` : ''}`;
  return (
    <>
      {!ready && !previous && <SkeletonBlock className="skeleton-fill" />}
      {previous && <img src={previous} alt="" aria-hidden="true" draggable={false} className={`skeleton-image is-loaded is-instant${className ? ` ${className}` : ''}`} />}
      <img
        key={src}
        src={src}
        alt={alt}
        loading={loading}
        decoding="async"
        draggable={false}
        className={classes}
        onLoad={() => { setSwapped(Boolean(loaded)); setLoaded(src); }}
        onError={() => setFailed(src)}
      />
    </>
  );
}
