'use client';

import { useFormatter, useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import { BannerFrame } from './CookieBanner';
import S from './ConsentBanner.module.scss';

/**
 * A provider joined a purpose the person has on (bannerMode
 * 'update'): the same component in the same place with the same
 * rules, asking about that provider only. "Don’t allow" and "Allow" are
 * identical buttons; the provider stays off unless allowed.
 */
export default function UpdateBanner({ ref, vendors, decidedAt, onDeny, onAllow, onSettings }) {
  const t = useTranslations('Consent');
  const format = useFormatter();
  const date = format.dateTime(decidedAt, { dateStyle: 'medium' });
  const provider = vendor => (
    <div key={vendor.id} className={S.provider}>
      <p className={S.providerName}>{vendor.company}</p>
      <ul className={S.providerFacts}>
        {vendor.cookies.map(cookie => (
          <li key={cookie.name}>
            {t('update.cookie', { name: cookie.name, purpose: t(cookie.purposeKey), retention: t(cookie.retentionKey) })}
          </li>
        ))}
        <li>{t(vendor.transferKey)}</li>
      </ul>
    </div>
  );
  return (
    <BannerFrame
      ref={ref}
      title={t('update.title')}
      body={t('update.body', { date })}
      extra={vendors.map(provider)}
      onSettings={onSettings}
    >
      <Button variant="secondary" className={S.choice} onClick={onDeny}>{t('update.dontAllow')}</Button>
      <Button variant="secondary" className={S.choice} onClick={onAllow}>{t('update.allow')}</Button>
    </BannerFrame>
  );
}
