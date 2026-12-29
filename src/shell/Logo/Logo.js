/**
 * Brand mark. Fixed brand colours on its own dark tile, so it
 * reads on both themes; decorative wherever it sits next to the site name.
 */
export default function Logo({ size = 32, className }) {
  return (
    <svg className={className} viewBox="0 0 64 64" width={size} height={size} aria-hidden="true" focusable="false">
      <rect width="64" height="64" rx="12" fill="#1e1e1e" />
      <circle cx="32" cy="34" r="5" fill="#3cbe6c" />
      <g fill="none" stroke="#3cbe6c" strokeWidth="4" strokeLinecap="round">
        <path d="M21 45a15.5 15.5 0 0 1 0-22" />
        <path d="M43 23a15.5 15.5 0 0 1 0 22" />
        <path d="M13 51a26 26 0 0 1 0-34" stroke="#b5ffb5" strokeWidth="3.5" />
        <path d="M51 17a26 26 0 0 1 0 34" stroke="#b5ffb5" strokeWidth="3.5" />
      </g>
    </svg>
  );
}
