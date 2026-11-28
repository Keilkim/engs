/**
 * The favorites star (a four-point sparkle) drawn as a shape, so it fills its
 * circle at any size instead of floating in a font's line box. Filled when on,
 * an outline when off: the state reads by shape as well as by color.
 */
export default function SparkleIcon({ filled = false, className = '' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d="M12 2.2c.9 5.4 4.4 8.9 9.8 9.8-5.4.9-8.9 4.4-9.8 9.8-.9-5.4-4.4-8.9-9.8-9.8 5.4-.9 8.9-4.4 9.8-9.8Z"
        fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth={filled ? 0 : 1.7}
        strokeLinejoin="round"
      />
    </svg>
  );
}
