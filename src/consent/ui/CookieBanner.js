'use client';

import { Cookie } from 'lucide-react';
import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { Link, usePathname } from '@/i18n/navigation';
import { isBareRoute } from '@/shell/bareRoute';
import Button from '@/ui/Button/Button';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import S from './ConsentBanner.module.scss';

/**
 * The frame both banners share: a labelled region,
 * never a dialog, so it takes no focus on load, traps nothing and leaves the
 * page usable behind it. There is no close button: the only ways out are the
 * two equal choices. `children` are those two buttons; `extra` sits between
 * the text and the links (the update banner's provider card).
 */
export function BannerFrame({ ref, title, body, extra, onSettings, children }) {
  const t = useTranslations('Consent.banner');
  const tu = useTranslations('UI');
  const pathname = usePathname();
  const titleId = useId();
  const bodyId = useId();
  // A guest page can hold a live listening session, and a same-tab link would
  // end it (the guest page's own privacy links do the same).
  const newTab = isBareRoute(pathname);
  return (
    <section ref={ref} className={S.banner} aria-labelledby={titleId} aria-describedby={bodyId} data-motion="" data-consent-banner="">
      <span className={S.icon} aria-hidden="true"><Cookie /></span>
      <div className={S.text}>
        <h2 id={titleId} className={S.title}>{title}</h2>
        <p id={bodyId} className={S.body}>{body}</p>
        {extra}
        <div className={S.links}>
          <button type="button" className={S.link} aria-haspopup="dialog" onClick={onSettings}>{t('settings')}</button>
          <Link href="/privacy-policy" className={S.link} {...(newTab ? { target: '_blank', rel: 'noopener' } : {})}>
            {t('privacy')}
            {newTab && <VisuallyHidden> {tu('opensInNewTab')}</VisuallyHidden>}
          </Link>
        </div>
      </div>
      <div className={S.actions}>{children}</div>
    </section>
  );
}

/** First visit, or a refusal that is 6 months old (bannerMode 'first'). */
export default function CookieBanner({ ref, onReject, onAccept, onSettings }) {
  const t = useTranslations('Consent.banner');
  return (
    <BannerFrame ref={ref} title={t('title')} body={t('body')} onSettings={onSettings}>
      <Button variant="secondary" className={S.choice} onClick={onReject}>{t('rejectAll')}</Button>
      <Button variant="secondary" className={S.choice} onClick={onAccept}>{t('acceptAll')}</Button>
    </BannerFrame>
  );
}
