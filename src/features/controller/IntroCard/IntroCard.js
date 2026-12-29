'use client';

import { Activity, ArrowRight, Bookmark, Camera, ListMusic, NotebookPen, Radio } from 'lucide-react';
import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import S from './IntroCard.module.scss';

const FEATURES = [
  { id: 'tune', icon: Radio },
  { id: 'screen', icon: Camera },
  { id: 'memory', icon: Bookmark },
  { id: 'stations', icon: ListMusic },
  { id: 'scan', icon: Activity },
  { id: 'logbook', icon: NotebookPen },
];

const LINKS = [
  { href: '/guides', key: 'guides' },
  { href: '/firmware', key: 'firmware' },
  { href: '/about', key: 'about' },
];

/**
 * "What is ATS Mini Controller?": beside
 * the Connect card on desktop, under it elsewhere, while no radio is
 * connected — the page a first visitor lands on says what the app is and
 * what it can do before asking for a cable. Static text: no live regions,
 * no controls but three links.
 */
export default function IntroCard() {
  const t = useTranslations('Connect.intro');
  const tn = useTranslations('AppShell.nav');
  const ids = useId();
  return (
    <section className={S.card} aria-labelledby={`${ids}-title`}>
      <h2 id={`${ids}-title`} className={S.title}>{t('title')}</h2>
      <p className={S.body}>{t('body')}</p>
      <h3 className={S.srOnly}>{t('featuresHeading')}</h3>
      <ul className={S.features}>
        {FEATURES.map(({ id, icon: Icon }) => (
          <li key={id} className={S.feature}>
            <span className={S.iconTile} aria-hidden="true"><Icon className={S.icon} /></span>
            <span className={S.featureText}>
              <span className={S.featureTitle}>{t(`features.${id}.title`)}</span>
              <span className={S.featureBody}>{t(`features.${id}.text`)}</span>
            </span>
          </li>
        ))}
      </ul>
      <nav className={S.more} aria-labelledby={`${ids}-more`}>
        <h3 id={`${ids}-more`} className={S.moreHeading}>{t('moreHeading')}</h3>
        <ul className={S.links}>
          {LINKS.map(link => (
            <li key={link.key}>
              <Link href={link.href} className={S.link}>
                {tn(link.key)}
                <ArrowRight className={S.linkIcon} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </section>
  );
}
