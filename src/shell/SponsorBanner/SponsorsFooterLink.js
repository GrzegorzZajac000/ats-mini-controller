'use client';

import useSponsorsAccess from '@/hooks/useSponsorsAccess';
import { Link } from '@/i18n/navigation';

/** The footer's Sponsors entry, shown only where /sponsors is available. */
export default function SponsorsFooterLink({ label, className }) {
  const allowed = useSponsorsAccess();
  if (!allowed) return null;
  return <li><Link href="/sponsors" className={className} data-tone="support">{label}</Link></li>;
}
