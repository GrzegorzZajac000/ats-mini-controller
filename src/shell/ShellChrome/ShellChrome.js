'use client';

import { usePathname } from '@/i18n/navigation';
import { isBareRoute } from '../bareRoute';

/**
 * Renders the site chrome it wraps (header, footer) everywhere except on a
 * bare route (src/shell/bareRoute.js). The server components inside are
 * still rendered into the payload; on a bare route they are simply not
 * placed in the page.
 */
export default function ShellChrome({ children }) {
  const pathname = usePathname();
  return isBareRoute(pathname) ? null : children;
}
