import { useLocale, useTranslations } from 'next-intl';
import cx from '@/ui/cx';
import S from './AppPreview.module.scss';

/**
 * What the controller looks like with a radio, for someone who has none
 * connected: under the Connect and intro cards, so it moves neither. The
 * pictures come from e2e/specs/content/app-shots.spec.mjs; they load only
 * when they come near the view.
 */
export default function AppPreview({ className }) {
  const t = useTranslations('Connect.preview');
  const locale = useLocale();
  return (
    <section className={cx(S.preview, className)} aria-labelledby="app-preview">
      <h2 id="app-preview" className={S.heading}>{t('heading')}</h2>
      <div className={S.shots}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/images/app/controller-${locale}.webp`} alt={t('desktopAlt')} width={1360} height={850} loading="lazy" decoding="async" />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/images/app/phone-${locale}.webp`} alt={t('phoneAlt')} width={585} height={1170} loading="lazy" decoding="async" />
      </div>
    </section>
  );
}
