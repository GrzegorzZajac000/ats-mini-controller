import { getTranslations } from 'next-intl/server';
import S from './AffiliateDisclosure.module.scss';

// FTC/ASA-style disclosure. Server-rendered so it is in the initial HTML on
// every /gear surface (crawlers and no-JS users see it too).
export default async function AffiliateDisclosure() {
  const t = await getTranslations('AffiliateDisclosure');
  return <p className={S.disclosure}>{t('disclosure')}</p>;
}
