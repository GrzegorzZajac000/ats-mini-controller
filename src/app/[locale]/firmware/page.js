import { getFormatter, getTranslations, setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import JsonLd from '@/components/JsonLd/JsonLd';
import HandheldNotice from '@/components/FirmwareWizard/HandheldNotice';
import FirmwareWizardLoader from '@/components/FirmwareWizard/FirmwareWizardLoader';
import { breadcrumbLd } from '@/functions/jsonLd';
import { latestFirmwareRelease } from '@/functions/latestFirmwareRelease';
import { localeAlternates, pageSocialMetadata } from '@/functions/pageMetadata';
import { FIRMWARE_URL, SITE_NAME } from '@/const/site';
import S from './page.module.scss';

const ESPTOOL_URL = 'https://github.com/espressif/esptool-js';

/** @type {(props: { params: Promise<{ locale: string }> }) => Promise<import("next").Metadata>} */
export async function generateMetadata({ params }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'FirmwarePage' });
  const description = t('description');
  return {
    title: { absolute: t('metaTitle') },
    description,
    alternates: localeAlternates(locale, '/firmware'),
    ...pageSocialMetadata({
      type: 'website',
      url: `/${locale}/firmware`,
      title: t('ogTitle', { siteName: SITE_NAME }),
      description,
      locale,
    }),
  };
}

// The only param this page takes is `locale`, and the parent [locale] layout's
// generateStaticParams enumerates all four. Without this line a request for
// /xx/firmware renders the App Router on the Worker instead of 404ing at the
// edge — the same reason src/app/[locale]/guides/page.js carries it.
export const dynamicParams = false;

// A static shell. Everything that needs a browser — Web Serial, esptool-js,
// the release list — lives inside FirmwareWizardLoader's dynamic client chunk,
// so nothing here forces the page dynamic. The one network read is at build
// time: crawlers see which release was current when the site was published.
export default async function FirmwarePage({ params }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('FirmwarePage');
  const tMeta = await getTranslations('metadata');
  const format = await getFormatter();
  const latest = await latestFirmwareRelease();

  return (
    <main id="main-content" tabIndex={-1} className={S.wrap}>
      <JsonLd
        data={breadcrumbLd([
          { name: tMeta('breadcrumbs.home'), path: `/${locale}` },
          { name: tMeta('breadcrumbs.firmware'), path: `/${locale}/firmware` },
        ])}
      />
      <p className={S.backLink}>
        <Link href="/">{t('backToController')}</Link>
      </p>

      <h1>{t('title')}</h1>
      <p className={S.intro}>{t('intro')}</p>
      {latest && (
        <p className={S.intro}>
          {t('latestRelease', {
            version: latest.version,
            date: format.dateTime(new Date(latest.publishedAt), { dateStyle: 'medium', timeZone: 'UTC' }),
          })}
        </p>
      )}

      <HandheldNotice />

      {/* Above the wizard, not below it: both of these have to be read before
          anyone reaches a flash button, so neither may sit below the fold.
          They are two distinct requirements — the attribution names whose
          code and whose firmware this is, the warranty notice is this site's
          own statement about what flashing can do to the receiver. The MIT
          licence on the firmware disclaims warranty on behalf of ITS authors
          and says nothing about this page. */}
      <div className={S.notices}>
        <section className={S.warranty} aria-labelledby="fw-warranty-heading">
          <h2 id="fw-warranty-heading">{t('warranty.heading')}</h2>
          <p>{t('warranty.body')}</p>
        </section>
        <section className={S.attribution} aria-labelledby="fw-attribution-heading">
          <h2 id="fw-attribution-heading">{t('attribution.heading')}</h2>
          <p>
            {t.rich('attribution.esptool', {
              link: chunks => (
                <a href={ESPTOOL_URL} target="_blank" rel="noopener noreferrer">{chunks}</a>
              ),
            })}
          </p>
          <p>
            {t.rich('attribution.firmware', {
              link: chunks => (
                <a href={FIRMWARE_URL} target="_blank" rel="noopener noreferrer">{chunks}</a>
              ),
            })}
          </p>
          <p>{t('attribution.noEndorsement')}</p>
        </section>
      </div>

      <FirmwareWizardLoader />
    </main>
  );
}
