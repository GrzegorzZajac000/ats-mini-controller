'use client';

import { Link } from '@/i18n/navigation';
import { track } from './track';

// A link that reports its click and changes nothing else: href, rel, target
// and navigation stay as the caller wrote them, and a failing tracker cannot
// stop the click. `internal` renders the locale-aware Link instead of <a>.
// The server components that place affiliate and gear links pass `event` and
// `params` as plain data.
export default function TrackedLink({ event, params, internal = false, onClick, children, ...rest }) {
  const handleClick = e => {
    try { track(event, params); } catch { /* analytics must never block a click */ }
    onClick?.(e);
  };
  if (internal) return <Link {...rest} onClick={handleClick}>{children}</Link>;
  return <a {...rest} onClick={handleClick}>{children}</a>;
}
