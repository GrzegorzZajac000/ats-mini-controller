'use client';

import { Coffee, Heart } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { BUY_ME_A_COFFEE_URL, SITE_NAME } from '@/const/site';
import useSponsorsAccess from '@/hooks/useSponsorsAccess';
import { Link } from '@/i18n/navigation';
import Button from '@/ui/Button/Button';
import ExternalLink from '@/ui/ExternalLink/ExternalLink';
import S from './SponsorBanner.module.scss';

/**
 * Footer support banner. Only where the
 * sponsor pages are available (useSponsorsAccess). Static copy on purpose:
 * the live "last 30 days" figure would cost a Worker request on every page
 * view; it stays on /sponsors.
 */
export default function SponsorBanner() {
  const t = useTranslations('AppShell');
  const allowed = useSponsorsAccess();
  if (!allowed) return null;
  return (
    <section className={S.banner} aria-label={t('footer.bannerLabel')}>
      <span className={S.iconTile} aria-hidden="true"><Heart className={S.icon} /></span>
      <div className={S.text}>
        <h2 className={S.title}>{t('footer.bannerTitle', { siteName: SITE_NAME })}</h2>
        <p className={S.body}>{t('footer.bannerBody')}</p>
      </div>
      <div className={S.actions}>
        <Button as={Link} href="/sponsors" variant="ghost" icon={Heart}>{t('footer.sponsors')}</Button>
        <Button as={ExternalLink} href={BUY_ME_A_COFFEE_URL} bare showIcon={false} variant="support" icon={Coffee}>
          {t('nav.buyCoffee')}
        </Button>
      </div>
    </section>
  );
}
