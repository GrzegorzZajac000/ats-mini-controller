'use client';

// App code (not a port). The one source of the SDR UI's presentation:
// 'phone' below 640 px, 'tablet' 640–1279 px, 'desktop' from 1280 px, the
// shell's breakpoints (src/styles/_breakpoints.scss; CSS uses its mixins). A
// phone held sideways (844 × 390) is a tablet here, as it is to the ATS
// shell. The workspace is never server-rendered, so the first paint already
// has the right one.

import useMediaQuery, { MOBILE_QUERY, TABLET_QUERY } from '@/hooks/useMediaQuery';

/** @returns {'phone' | 'tablet' | 'desktop'} */
export function useSdrPresentation() {
  const phone = useMediaQuery(MOBILE_QUERY);
  const tablet = useMediaQuery(TABLET_QUERY);
  if (phone) return 'phone';
  return tablet ? 'tablet' : 'desktop';
}

export default useSdrPresentation;
