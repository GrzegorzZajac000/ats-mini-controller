'use client';

import { useCallback, useSyncExternalStore } from 'react';

/**
 * Whether a media query matches, kept in sync with changes. `serverValue` is
 * what prerendered HTML assumes (no window there).
 */
export default function useMediaQuery(query, serverValue = false) {
  const subscribe = useCallback(onChange => {
    const media = window.matchMedia(query);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => serverValue);
}

/** Below the tablet breakpoint (src/styles/_breakpoints.scss). */
export const MOBILE_QUERY = '(max-width: 639.98px)';

/** Tablet only, 640–1279 px (src/styles/_breakpoints.scss `tablet`). */
export const TABLET_QUERY = '(min-width: 640px) and (max-width: 1279.98px)';
