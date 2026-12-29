'use client';

import { Heart } from 'lucide-react';
import { useTranslations } from 'next-intl';
import useSponsorsAccess from '@/hooks/useSponsorsAccess';
import { Link } from '@/i18n/navigation';
import Button from '@/ui/Button/Button';

/**
 * Header "Sponsor" button. Rendered only when the
 * /sponsors page would load for this visitor (useSponsorsAccess: the WAF geo
 * rule answers the probe). It appears after hydration; it sits last in its
 * row so nothing else moves.
 */
export default function SponsorCta({ className }) {
  const t = useTranslations('AppShell');
  const allowed = useSponsorsAccess();
  if (!allowed) return null;
  return (
    <Button as={Link} href="/sponsors" variant="support" icon={Heart} className={className}>
      {t('sponsor.cta')}
    </Button>
  );
}
