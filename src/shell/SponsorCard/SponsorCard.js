'use client';

import { Coffee, Heart, X } from 'lucide-react';
import { useId, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { BUY_ME_A_COFFEE_URL, SITE_NAME } from '@/const/site';
import { useSponsorsAccessState } from '@/hooks/useSponsorsAccess';
import { Link } from '@/i18n/navigation';
import Button from '@/ui/Button/Button';
import ExternalLink from '@/ui/ExternalLink/ExternalLink';
import IconButton from '@/ui/IconButton/IconButton';
import cx from '@/ui/cx';
import { dismissSponsorCard } from '../sponsorCardStore';
import useSponsorCardDismissed from '../useSponsorCardDismissed';
import S from './SponsorCard.module.scss';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Where focus goes when the card (and the Hide button with it) disappears:
// the next thing a keyboard user would have reached, never <body>.
function nextFocusable(card) {
  const scope = card.closest('dialog[open]') ?? document;
  for (const element of scope.querySelectorAll(FOCUSABLE)) {
    if (card.contains(element)) continue;
    if (!(card.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    if (element.closest('[inert]')) continue;
    if (element.checkVisibility && !element.checkVisibility()) continue;
    return element;
  }
  return null;
}

/**
 * Compact support card: controller
 * sidebar, mobile More sheet, tablet drawer. Only where the sponsor pages are
 * available (useSponsorsAccess), and gone for good on this device once the
 * visitor hides it (sponsorCardStore.js).
 *
 * `reserve`: while the access probe is still out, keep the card's box (not
 * its content: invisible and inert) so the content below does not jump when
 * the answer comes. For a card above other content; a card in a sheet opens
 * long after the answer and needs none.
 */
export default function SponsorCard({ titleAs: Title = 'h2', reserve = false, className }) {
  const t = useTranslations('AppShell.sponsorCard');
  const tn = useTranslations('AppShell.nav');
  const access = useSponsorsAccessState();
  const dismissed = useSponsorCardDismissed();
  const titleId = useId();
  const ref = useRef(null);

  if (dismissed || access === 'denied' || (access === 'unknown' && !reserve)) return null;
  const reserving = access === 'unknown';

  const hide = () => {
    const next = ref.current && nextFocusable(ref.current);
    dismissSponsorCard();
    next?.focus();
  };

  return (
    <section
      ref={ref}
      className={cx(S.card, reserving && S.reserving, className)}
      aria-labelledby={reserving ? undefined : titleId}
      aria-hidden={reserving || undefined}
      inert={reserving || undefined}
      data-sponsor-card=""
    >
      <div className={S.row}>
        <span className={S.iconTile} aria-hidden="true"><Heart className={S.icon} /></span>
        <div className={S.text}>
          <Title id={titleId} className={S.title}>{t('title', { siteName: SITE_NAME })}</Title>
          <p className={S.body}>{t('body')}</p>
        </div>
        <IconButton icon={X} label={t('hide')} className={S.hide} onClick={hide} />
      </div>
      <div className={S.actions}>
        <Button as={ExternalLink} href={BUY_ME_A_COFFEE_URL} bare showIcon={false} variant="support" icon={Coffee}>
          {tn('buyCoffee')}
        </Button>
        <Link href="/sponsors" className={S.link}>{t('why')}</Link>
      </div>
    </section>
  );
}
